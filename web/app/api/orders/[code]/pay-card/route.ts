import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { getApiBaseUrl, loadStorefrontData } from "@/lib/api";
import {
  claimPaidOrderEmail,
  dispatchTransactionalEmail,
  recordOrderEmailDelivery,
} from "@/lib/email-receipt";
import {
  buildOrderReceiptEmail,
  type ReceiptOrderLike,
} from "@/lib/order-email";
import { formatProductTitle } from "@/lib/format";
import {
  allowSimulatedCardCheckout,
  buildStripeCheckoutIdempotencyKey,
  checkStripeExpiresAtWindow,
  computeStripeSessionExpiresAt,
  expireStripeCheckoutSession,
  isHostedStripeCheckoutReadyLive,
  mapStorefrontLocaleToStripe,
  resolveStripeReturnOrigin,
  resolveStripeWebhookSecret,
} from "@/lib/stripe-checkout";
import {
  isLocale,
  resolveLocaleSiteCopy,
  ui,
  type Locale,
} from "@/lib/i18n";

export const dynamic = "force-dynamic";

/** The Rust settlement reply (`POST /api/webhooks/stripe`). */
interface SettlementReply {
  ok?: boolean;
  idempotent?: boolean;
  status?: string;
  customer_email?: string;
  customer_name?: string;
  locale?: string;
  paid_email_sent?: boolean;
  error?: string;
}

/**
 * What the BROWSER may see of a settlement: never the buyer's name or email
 * (the Rust reply carries them for the server-side receipt only).
 */
function publicSettlement(data: SettlementReply) {
  return {
    ok: data.ok,
    idempotent: Boolean(data.idempotent),
    status: data.status,
  };
}

function cardGatewayUnavailable(isZh: boolean): Response {
  return Response.json(
    {
      error: isZh
        ? "信用卡付款閘道尚未設定，請改用轉數快 (FPS) 付款。"
        : "Card payment gateway is not configured. Please select HK FPS.",
    },
    { status: 503 },
  );
}

function paymentConfigUnavailable(isZh: boolean): Response {
  return Response.json(
    {
      error: isZh
        ? "暫時無法讀取付款設定，請稍後再試。"
        : "Payment configuration temporarily unavailable. Please try again.",
    },
    { status: 503 },
  );
}

function cancellationInProgress(isZh: boolean): Response {
  return Response.json(
    {
      error: isZh
        ? "此留貨正在取消中，無法再開啟信用卡付款。"
        : "This hold is being cancelled, so card payment can no longer be started.",
      reason: "cancel_locked",
    },
    { status: 409 },
  );
}

function holdTooShort(isZh: boolean, reason: string): Response {
  return Response.json(
    {
      error: isZh
        ? "此留貨餘下時間不足以開啟 Stripe 結帳。請取消此留貨並重新下單，或改用香港轉數快 (FPS) 付款。"
        : "Too little time is left on this hold to open Stripe Checkout. Please cancel this hold and reserve again, or pay with HK FPS.",
      reason,
    },
    { status: 409 },
  );
}

/**
 * The Stripe Checkout Session already bound to this order (server-side
 * only API). `null` = the binding could not be read (fail closed).
 */
async function loadStoredStripeSession(
  apiBase: string,
  orderCode: string,
): Promise<{ session_id: string; checkout_url: string; cancel_locked: boolean } | null> {
  try {
    const res = await fetch(
      `${apiBase}/api/orders/${encodeURIComponent(orderCode)}/stripe-session`,
      { cache: "no-store" },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      session_id?: string;
      checkout_url?: string;
      cancel_locked?: boolean;
    };
    return {
      session_id: typeof data.session_id === "string" ? data.session_id : "",
      checkout_url: typeof data.checkout_url === "string" ? data.checkout_url : "",
      cancel_locked: data.cancel_locked === true,
    };
  } catch {
    return null;
  }
}

/**
 * Answers from the order's ONE stored session: still open -> hand out its
 * hosted URL again; paid -> tell the page to refresh; expired / otherwise
 * finished -> refuse (a stale hold never silently gets a second session).
 */
async function respondWithStoredSession(
  secretKey: string,
  sessionId: string,
  isZh: boolean,
): Promise<Response> {
  const res = await fetch(
    `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
    { headers: { Authorization: `Bearer ${secretKey}` }, cache: "no-store" },
  );
  const session = (await res.json().catch(() => ({}))) as {
    id?: string;
    url?: string | null;
    status?: string;
    payment_status?: string;
    error?: { message?: string };
  };
  if (!res.ok) {
    console.error(
      `[pay-card/route] Could not retrieve Stripe session ${sessionId} (HTTP ${res.status}):`,
      session.error?.message ?? "unknown error",
    );
    return Response.json(
      {
        error: isZh
          ? "未能開啟 Stripe 結帳頁面，請稍後再試或聯絡我們。"
          : "Could not open Stripe Checkout. Please try again shortly or contact us.",
      },
      { status: 502 },
    );
  }
  if (session.status === "open" && session.url) {
    return Response.json(
      { ok: true, checkout_url: session.url, session_id: session.id ?? sessionId },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (session.status === "complete" && session.payment_status === "paid") {
    return Response.json(
      {
        error: isZh
          ? "此訂單已完成付款，正在更新狀態。"
          : "This order has already been paid — refreshing status.",
        reason: "already_paid",
      },
      { status: 409 },
    );
  }
  if (session.status === "expired") {
    return Response.json(
      {
        error: isZh
          ? "你的 Stripe 結帳頁面已逾時。請取消此留貨並重新下單。"
          : "Your checkout session has expired. Please cancel this hold and reserve again.",
        reason: "session_expired",
      },
      { status: 409 },
    );
  }
  // Complete but not yet paid (a delayed payment method still processing).
  return Response.json(
    {
      error: isZh
        ? "你的付款正在處理中，確認後我們會以電郵通知你。"
        : "Your payment is still processing. We will email you once it is confirmed.",
      reason: "payment_processing",
    },
    { status: 409 },
  );
}

/**
 * Fail-closed answer when the web tier has no trustworthy key to sign its
 * settlement message to the Rust payment authority with (production with an
 * unset or weak `STRIPE_WEBHOOK_SECRET`): never sign with the test key.
 */
function webhookSecretUnavailable(isZh: boolean): Response {
  return Response.json(
    {
      error: isZh
        ? "Stripe 付款核實尚未設定，請稍後再試或聯絡我們。"
        : "Stripe webhook verification is not configured",
    },
    { status: 503 },
  );
}

/**
 * `webhookData.locale` is the language the buyer used when ordering (stored
 * on the order row, findings G02); the request locale is only the fallback.
 */
function resolveEmailLocale(
  candidate: string | undefined,
  fallback: Locale,
): Locale {
  return typeof candidate === "string" && isLocale(candidate)
    ? candidate
    : fallback;
}

async function sendPaidConfirmationIfSettled(opts: {
  orderCode: string;
  recipientEmail?: string;
  locale: Locale;
  alreadySent?: boolean;
}) {
  // `alreadySent` is the durable delivery-ledger answer
  // (`paid_email_sent_at IS NOT NULL`): never send a second receipt to a
  // customer who was already told their payment landed (findings G02).
  if (opts.alreadySent) return;
  try {
    const apiBase = getApiBaseUrl();
    const [orderRes, storefront] = await Promise.all([
      fetch(`${apiBase}/api/orders/${encodeURIComponent(opts.orderCode)}`, {
        cache: "no-store",
      }),
      loadStorefrontData(),
    ]);
    if (!orderRes.ok) return;
    const order = (await orderRes.json()) as ReceiptOrderLike;
    if (order.status !== "paid" && order.status !== "fulfilled") return;

    // Exactly-once dispatch (G02): only the atomic paid-email claim winner
    // may send — a concurrent settlement path may have got there first.
    const claimed = await claimPaidOrderEmail(apiBase, order.order_code);
    if (!claimed) return;

    // Claim won: ANY failure from here on must RELEASE the claim through the
    // delivery ledger (try/catch claim release), or the receipt would stay
    // "in flight" until the claim lease expires instead of being retried.
    try {
      const { catalogue, config, siteContent } = storefront;
      const receipt = buildOrderReceiptEmail(
        order,
        catalogue,
        config,
        opts.locale,
        { siteContent },
      );
      const result = await dispatchTransactionalEmail({
        to: opts.recipientEmail,
        subject: receipt.subject,
        html: receipt.html,
        brandName: config.brandName,
      });
      // Record the outcome: `dispatched: false` RELEASES the claim and stores
      // the failure reason so "Re-send Receipt" can repair it.
      await recordOrderEmailDelivery(apiBase, order.order_code, result);
    } catch (err) {
      console.error("[pay-card/route] Paid confirmation dispatch error:", err);
      await recordOrderEmailDelivery(apiBase, order.order_code, {
        dispatched: false,
        transport: "preview-only",
        detail:
          err instanceof Error
            ? err.message
            : "Paid confirmation dispatch error",
      });
    }
  } catch (err) {
    console.error("[pay-card/route] Paid confirmation email error:", err);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  const { code } = await params;
  let body: {
    mode?: "stripe_checkout" | "verify_session" | "direct";
    sessionId?: string;
    locale?: string;
    customerEmail?: string;
    cardholderName?: string;
    cardNumber?: string;
    expiry?: string;
    cvc?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid payment request" }, { status: 400 });
  }

  const locale: Locale =
    typeof body.locale === "string" && isLocale(body.locale) ? body.locale : "en";
  const isZh = locale === "zh-HK";
  const apiBase = getApiBaseUrl();

  // CARD-TOGGLE-01: `verify_session` is deliberately EXEMPT from the operator
  // toggle. The buyer has already been through the hosted Stripe page and may
  // already have been charged, so settlement verification must always be able
  // to run; every other card path is refused while Card is greyed out.
  // Fail CLOSED: if the storefront config cannot be loaded we cannot prove the
  // operator has Card enabled, so every non-verification path is refused with
  // 503 instead of silently falling back to "Card allowed".
  const storefrontPromise =
    body.mode === "verify_session"
      ? null
      : loadStorefrontData().catch(() => null);

  // 1. Fetch authoritative order amount, currency, and line items from the Rust API
  const orderRes = await fetch(
    `${apiBase}/api/orders/${encodeURIComponent(code)}`,
    { cache: "no-store" },
  );
  if (!orderRes.ok) {
    const err = await orderRes.json().catch(() => ({ error: "Order not found" }));
    return Response.json(err, { status: orderRes.status });
  }
  const order = (await orderRes.json()) as {
    order_code: string;
    product_slug: string;
    quantity: number;
    unit_price_cents: number;
    subtotal_cents?: number;
    payment_fee_cents?: number;
    total_cents: number;
    currency: string;
    payment_method?: string;
    locale?: string;
    status: string;
    expires_at?: string;
    items?: Array<{
      product_slug: string;
      quantity: number;
      unit_price_cents: number;
      line_total_cents: number;
    }>;
  };

  // PAY-01: only a CARD reservation can be paid by card — on every mode,
  // including session verification (the Rust webhook refuses it as well).
  if (order.payment_method !== "card") {
    return Response.json(
      {
        error: isZh
          ? "此訂單選用香港轉數快 (FPS) 付款，無法使用信用卡結帳。"
          : "This reservation uses HK FPS and cannot be paid by card.",
        reason: "not_card_order",
      },
      { status: 409 },
    );
  }

  // PAY-FEE-01: the DB-authoritative subtotal + Stripe commission. Legacy
  // orders omit `subtotal_cents`, so it is derived from the total minus fee.
  const paymentFeeCents = Number(order.payment_fee_cents ?? 0);
  const subtotalCents = Number(
    order.subtotal_cents ?? order.total_cents - paymentFeeCents,
  );

  // CARD-TOGGLE-01: the server-side half of the grey-out. The storefront can
  // hide/disable every Card control, but a stale tab or a direct POST must be
  // refused here too, or the toggle would only be cosmetic.
  const storefront = storefrontPromise ? await storefrontPromise : null;
  if (body.mode !== "verify_session" && !storefront) {
    return Response.json(
      {
        error: isZh
          ? "暫時無法讀取付款設定，請稍後再試。"
          : "Payment configuration temporarily unavailable. Please try again.",
      },
      { status: 503 },
    );
  }
  if (storefront && !storefront.config.cardEnabled) {
    return Response.json(
      {
        error: isZh
          ? "信用卡結帳暫未開放，請改用轉數快 (FPS) 付款。"
          : "Card checkout is currently disabled — please select FPS.",
      },
      { status: 409 },
    );
  }

  const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";

  // MODE A: open (or reuse) THE hosted Stripe Checkout Session of this order.
  if (body.mode === "stripe_checkout" && stripeSecretKey) {
    // Reuse the config already loaded for the CARD-TOGGLE-01 guard instead of
    // paying for a second round-trip. The guard above already failed closed,
    // so `storefront` is guaranteed non-null on this path.
    const { catalogue, config, siteContent } = storefront!;

    // Production never opens a hosted session it could not settle or return
    // from: signing key + canonical HTTPS return URL here, AND the Rust
    // payment authority's own confirmation that it can verify the webhook.
    if (!(await isHostedStripeCheckoutReadyLive(process.env, config.siteUrl, apiBase))) {
      return cardGatewayUnavailable(isZh);
    }
    if (order.status !== "reserved") {
      return Response.json(
        {
          error: isZh
            ? "此訂單並非處於待付款留貨狀態。"
            : "Order is no longer in a reservable payment state.",
        },
        { status: 409 },
      );
    }

    try {
      // At most ONE payable session per order: a stored session is reused
      // (or its final state reported) — never replaced by a second one.
      const stored = await loadStoredStripeSession(apiBase, order.order_code);
      if (stored === null) {
        return paymentConfigUnavailable(isZh);
      }
      if (stored.cancel_locked) {
        return cancellationInProgress(isZh);
      }
      if (stored.session_id) {
        return await respondWithStoredSession(
          stripeSecretKey,
          stored.session_id,
          isZh,
        );
      }

      const nowSecs = Math.floor(Date.now() / 1000);
      const sessionExpiry = computeStripeSessionExpiresAt(order.expires_at, nowSecs);
      if (!sessionExpiry.ok) {
        if (sessionExpiry.reason === "invalid_expiry" || sessionExpiry.reason === "too_long") {
          console.error(
            `[pay-card/route] Order ${order.order_code} hold expiry is unusable for Stripe (${sessionExpiry.reason})`,
          );
          return paymentConfigUnavailable(isZh);
        }
        return holdTooShort(isZh, sessionExpiry.reason);
      }

      const publicOrigin = resolveStripeReturnOrigin({
        env: process.env,
        siteUrl: config.siteUrl,
        headers: request.headers,
        requestUrl: request.url,
      });
      if (!publicOrigin) {
        return cardGatewayUnavailable(isZh);
      }

      // Every parameter is derived from the order itself (its own locale,
      // hold expiry and item snapshot).
      const orderLocale: Locale =
        typeof order.locale === "string" && isLocale(order.locale)
          ? order.locale
          : locale;
      const rawItems =
        order.items && order.items.length > 0
          ? order.items
          : [
              {
                product_slug: order.product_slug,
                quantity: order.quantity,
                unit_price_cents: order.unit_price_cents,
                line_total_cents: subtotalCents,
              },
            ];

      const form = new URLSearchParams();
      form.set("mode", "payment");
      form.set("client_reference_id", order.order_code);
      form.set("metadata[order_code]", order.order_code);
      // The PaymentIntent (and its payment_intent.* webhooks) carries the
      // order code too, so every settlement event can name its order.
      form.set("payment_intent_data[metadata][order_code]", order.order_code);
      form.set("payment_intent_data[description]", `Order ${order.order_code}`);
      form.set("expires_at", String(sessionExpiry.expiresAt));
      form.set("locale", mapStorefrontLocaleToStripe(orderLocale));
      form.set(
        "success_url",
        `${publicOrigin}/${orderLocale}/checkout/${encodeURIComponent(order.order_code)}?session_id={CHECKOUT_SESSION_ID}`,
      );
      form.set(
        "cancel_url",
        `${publicOrigin}/${orderLocale}/checkout/${encodeURIComponent(order.order_code)}`,
      );

      rawItems.forEach((it, idx) => {
        const prod = catalogue.products.find((p) => p.slug === it.product_slug);
        const copy = prod?.content[orderLocale] ?? {};
        const name = prod
          ? formatProductTitle(prod.model, copy.model_alt, copy.colourway, orderLocale)
          : it.product_slug;
        form.set(
          `line_items[${idx}][price_data][currency]`,
          order.currency.toLowerCase(),
        );
        form.set(
          `line_items[${idx}][price_data][unit_amount]`,
          String(it.unit_price_cents),
        );
        form.set(`line_items[${idx}][price_data][product_data][name]`, name);
        form.set(`line_items[${idx}][quantity]`, String(it.quantity));
      });

      // PAY-FEE-01: the commission pass-through is a real, separately named
      // Stripe line item, so the hosted checkout total matches the DB
      // `total_cents` (and the localised buyer sees exactly what the fee is).
      if (paymentFeeCents > 0) {
        const feeIdx = rawItems.length;
        form.set(
          `line_items[${feeIdx}][price_data][currency]`,
          order.currency.toLowerCase(),
        );
        form.set(
          `line_items[${feeIdx}][price_data][unit_amount]`,
          String(paymentFeeCents),
        );
        form.set(
          `line_items[${feeIdx}][price_data][product_data][name]`,
          resolveLocaleSiteCopy(
            siteContent,
            "checkout.summary.stripeFee",
            ui.checkoutSummaryStripeFee,
            orderLocale,
          ),
        );
        form.set(`line_items[${feeIdx}][quantity]`, "1");
      }

      // Persist the creation body BEFORE calling Stripe (first writer wins).
      // A retry gets the ORIGINAL body back and resends it byte-for-byte under
      // the same Idempotency-Key, so a dropped Stripe response can never turn
      // into a parameter-mismatch 400 — or a second session — after a
      // catalogue, copy or site URL edit.
      const prepareRes = await fetch(
        `${apiBase}/api/orders/${encodeURIComponent(order.order_code)}/stripe-session/prepare`,
        {
          method: "POST",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ form_body: form.toString() }),
        },
      );
      const prepared = (await prepareRes.json().catch(() => ({}))) as {
        form_body?: string;
        session_id?: string;
        error?: string;
      };
      if (!prepareRes.ok) {
        if (prepareRes.status === 409 && prepared.error?.includes("locked for cancellation")) {
          return cancellationInProgress(isZh);
        }
        if (prepareRes.status === 409 || prepareRes.status === 404) {
          return Response.json(
            {
              error: isZh
                ? "此訂單並非處於待付款留貨狀態。"
                : "Order is no longer in a reservable payment state.",
            },
            { status: 409 },
          );
        }
        return paymentConfigUnavailable(isZh);
      }
      if (prepared.session_id) {
        // A concurrent request created and bound the session meanwhile.
        return await respondWithStoredSession(stripeSecretKey, prepared.session_id, isZh);
      }
      const persistedBody = prepared.form_body ?? "";
      const persistedExpiry = checkStripeExpiresAtWindow(
        Number(new URLSearchParams(persistedBody).get("expires_at")),
        nowSecs,
      );
      if (
        persistedBody &&
        !persistedExpiry.ok &&
        (persistedExpiry.reason === "too_short" || persistedExpiry.reason === "expired")
      ) {
        // The original attempt's expiry is now too close for Stripe.
        return holdTooShort(isZh, persistedExpiry.reason);
      }
      if (!persistedBody || !persistedExpiry.ok) {
        console.error(
          `[pay-card/route] Persisted Stripe form body for ${order.order_code} is unusable`,
        );
        return paymentConfigUnavailable(isZh);
      }

      const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${stripeSecretKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": buildStripeCheckoutIdempotencyKey(order.order_code),
        },
        body: persistedBody,
      });
      const sessionData = (await stripeRes.json().catch(() => ({}))) as {
        id?: string;
        url?: string;
        error?: { message?: string };
      };
      if (!stripeRes.ok || !sessionData.url || !sessionData.id) {
        console.error(
          `[pay-card/route] Stripe Checkout Session create failed for ${order.order_code} (HTTP ${stripeRes.status}):`,
          sessionData.error?.message ?? "no session url in response",
        );
        return Response.json(
          {
            error: isZh
              ? "未能建立 Stripe 結帳頁面，請稍後再試或聯絡我們。"
              : "Could not open Stripe Checkout. Please try again shortly or contact us.",
          },
          { status: 502 },
        );
      }

      // Bind it — first writer wins. A concurrent request that bound a
      // different session first makes ours redundant: expire it so only one
      // payable link exists, and hand the buyer the stored one.
      const bindRes = await fetch(
        `${apiBase}/api/orders/${encodeURIComponent(order.order_code)}/stripe-session`,
        {
          method: "POST",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            session_id: sessionData.id,
            checkout_url: sessionData.url,
          }),
        },
      );
      const binding = (await bindRes.json().catch(() => ({}))) as {
        session_id?: string;
        checkout_url?: string;
      };
      if (!bindRes.ok) {
        console.error(
          `[pay-card/route] Could not bind Stripe session for ${order.order_code}: HTTP ${bindRes.status}`,
        );
        if (bindRes.status === 409 || bindRes.status === 404) {
          // The hold is gone or being cancelled: its session must not stay payable.
          await expireStripeCheckoutSession({
            secretKey: stripeSecretKey,
            sessionId: sessionData.id,
          });
          return Response.json(
            {
              error: isZh
                ? "此訂單並非處於待付款留貨狀態。"
                : "Order is no longer in a reservable payment state.",
            },
            { status: 409 },
          );
        }
        // Transient: the next click re-sends the persisted body under the
        // same key, gets this same session back from Stripe and binds it.
        return paymentConfigUnavailable(isZh);
      }
      if (binding.session_id && binding.session_id !== sessionData.id) {
        await expireStripeCheckoutSession({
          secretKey: stripeSecretKey,
          sessionId: sessionData.id,
        });
        return await respondWithStoredSession(
          stripeSecretKey,
          binding.session_id,
          isZh,
        );
      }
      return Response.json(
        { ok: true, checkout_url: sessionData.url, session_id: sessionData.id },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    } catch (err) {
      console.error("[pay-card/route] Stripe Checkout gateway error:", err);
      return Response.json(
        {
          error: isZh
            ? "Stripe 結帳閘道暫時無法連線。"
            : "Stripe Checkout gateway unreachable",
        },
        { status: 502 },
      );
    }
  }

  // MODE B: Verify return session_id against Stripe API (STRIPE-01 return verification)
  if (body.mode === "verify_session" && body.sessionId && stripeSecretKey) {
    const webhookSecret = resolveStripeWebhookSecret(process.env);
    if (!webhookSecret) return webhookSecretUnavailable(isZh);
    try {
      const stripeRes = await fetch(
        `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(body.sessionId)}`,
        {
          headers: { Authorization: `Bearer ${stripeSecretKey}` },
          cache: "no-store",
        },
      );
      if (!stripeRes.ok) {
        return Response.json(
          {
            error: isZh
              ? "未能核實 Stripe 結帳工作階段。"
              : "Could not verify Stripe Checkout Session",
          },
          { status: 400 },
        );
      }
      const sessionObj = (await stripeRes.json()) as {
        id: string;
        payment_status?: string;
        amount_total?: number;
        currency?: string;
        customer_details?: { email?: string };
        metadata?: { order_code?: string };
        client_reference_id?: string;
      };
      const sessionOrderCode =
        sessionObj.metadata?.order_code ?? sessionObj.client_reference_id ?? "";
      if (
        sessionObj.payment_status !== "paid" ||
        sessionOrderCode !== order.order_code
      ) {
        return Response.json(
          {
            error: isZh
              ? "此 Stripe 結帳工作階段尚未完成付款。"
              : "Stripe session is not paid for this order",
          },
          { status: 400 },
        );
      }

      // STRIPE-01: the settled session must match the DB-authoritative order
      // amount and currency before any settlement message is forwarded.
      if (
        sessionObj.amount_total !== order.total_cents ||
        (sessionObj.currency ?? "").toLowerCase() !==
          order.currency.toLowerCase()
      ) {
        return Response.json(
          {
            error: isZh
              ? "Stripe 付款金額或貨幣與訂單不符。"
              : "Stripe session amount or currency mismatch",
          },
          { status: 400 },
        );
      }

      const timestamp = Math.floor(Date.now() / 1000);
      const eventPayload = JSON.stringify({
        id: `evt_session_${sessionObj.id}`,
        type: "checkout.session.completed",
        data: {
          object: {
            payment_status: "paid",
            metadata: { order_code: order.order_code },
            amount_total: sessionObj.amount_total,
            currency: sessionObj.currency ?? order.currency,
          },
        },
      });
      const hmac = crypto
        .createHmac("sha256", webhookSecret)
        .update(`${timestamp}.${eventPayload}`)
        .digest("hex");

      const webhookRes = await fetch(`${apiBase}/api/webhooks/stripe`, {
        method: "POST",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": `t=${timestamp},v1=${hmac}`,
        },
        body: eventPayload,
      });
      const webhookData = (await webhookRes.json().catch(() => ({}))) as SettlementReply;
      revalidatePath("/", "layout");

      if (webhookRes.ok && webhookData.status === "paid") {
        await sendPaidConfirmationIfSettled({
          orderCode: order.order_code,
          recipientEmail:
            webhookData.customer_email ||
            sessionObj.customer_details?.email ||
            body.customerEmail,
          locale: resolveEmailLocale(webhookData.locale, locale),
          alreadySent: webhookData.paid_email_sent,
        });
      }

      return Response.json(
        { ok: webhookRes.ok, webhook: publicSettlement(webhookData) },
        { status: webhookRes.status, headers: { "Cache-Control": "no-store" } },
      );
    } catch {
      return Response.json(
        {
          error: isZh
            ? "核實 Stripe 付款狀態時發生錯誤。"
            : "Failed to verify Stripe session",
        },
        { status: 502 },
      );
    }
  }

  // SECURITY GUARD (STRIPE-01 / PAY-01): When real STRIPE_SECRET_KEY is configured,
  // simulated direct card settlement is disabled so payments must go through Stripe.
  if (stripeSecretKey) {
    return Response.json(
      {
        error: isZh
          ? "已啟用正式 Stripe 結帳，請使用上方「前往 Stripe 付款」按鈕完成交易。"
          : "Real Stripe Checkout is enabled. Please use the Stripe Checkout button to complete payment.",
      },
      { status: 400 },
    );
  }

  // MODE C: Local test fallback card settlement when STRIPE_SECRET_KEY is unset.
  // Never in production: a production runtime without a Stripe key has NO
  // card gateway, so the simulated card must not settle real orders.
  if (!allowSimulatedCardCheckout(process.env)) {
    return cardGatewayUnavailable(isZh);
  }
  const webhookSecret = resolveStripeWebhookSecret(process.env);
  if (!webhookSecret) return webhookSecretUnavailable(isZh);

  const digits = (body.cardNumber ?? "").replace(/\D/g, "");
  const cardholder = (body.cardholderName ?? "").trim();
  const expiry = (body.expiry ?? "").trim();
  const cvc = (body.cvc ?? "").replace(/\D/g, "");

  if (!cardholder) {
    return Response.json(
      {
        error: isZh ? "請填寫持卡人姓名。" : "Cardholder name is required.",
      },
      { status: 400 },
    );
  }
  if (digits.length < 13 || digits.length > 19) {
    return Response.json(
      {
        error: isZh
          ? "請輸入有效的 16 位信用卡號碼。"
          : "Please enter a valid 16-digit card number.",
      },
      { status: 400 },
    );
  }
  // Simulated Stripe decline test card (4000 0000 0000 0002) for error-recovery verification
  if (digits.endsWith("0002")) {
    return Response.json(
      {
        error: isZh
          ? "發卡銀行拒絕此交易，請核對信用卡資料或改用其他信用卡。"
          : "Your card was declined by the issuing bank. Please check your details or try another card.",
      },
      { status: 402 },
    );
  }
  if (!/^\d{2}\s*\/\s*\d{2}$/.test(expiry)) {
    return Response.json(
      {
        error: isZh
          ? "到期日格式須為 MM/YY。"
          : "Expiry date must be in MM/YY format.",
      },
      { status: 400 },
    );
  }
  if (cvc.length < 3 || cvc.length > 4) {
    return Response.json(
      {
        error: isZh
          ? "安全碼 (CVC) 須為 3 或 4 位數字。"
          : "Security code (CVC) must be 3 or 4 digits.",
      },
      { status: 400 },
    );
  }

  // Construct & sign a Stripe Event envelope (PAY-01)
  const timestamp = Math.floor(Date.now() / 1000);
  const eventPayload = JSON.stringify({
    id: `evt_card_${order.order_code}`,
    type: "checkout.session.completed",
    data: {
      object: {
        payment_status: "paid",
        metadata: { order_code: order.order_code },
        amount_total: order.total_cents,
        currency: order.currency,
      },
    },
  });

  const hmac = crypto
    .createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${eventPayload}`)
    .digest("hex");

  const webhookRes = await fetch(`${apiBase}/api/webhooks/stripe`, {
    method: "POST",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      "Stripe-Signature": `t=${timestamp},v1=${hmac}`,
    },
    body: eventPayload,
  });

  const webhookData = (await webhookRes.json().catch(() => ({}))) as SettlementReply;
  if (!webhookRes.ok) {
    return Response.json(
      { error: webhookData.error ?? (isZh ? "付款未能確認。" : "Payment could not be confirmed.") },
      { status: webhookRes.status },
    );
  }

  revalidatePath("/", "layout");

  if (webhookData.status === "paid") {
    // The Rust API now returns `customer_email` on settlement (findings G02),
    // so the direct test-card path can no longer silently skip the receipt.
    await sendPaidConfirmationIfSettled({
      orderCode: order.order_code,
      recipientEmail: webhookData.customer_email || body.customerEmail,
      locale: resolveEmailLocale(webhookData.locale, locale),
      alreadySent: webhookData.paid_email_sent,
    });
  }

  // Re-read updated order status
  const updatedRes = await fetch(
    `${apiBase}/api/orders/${encodeURIComponent(code)}`,
    { cache: "no-store" },
  );
  const updatedOrder = await updatedRes.json().catch(() => order);

  return Response.json(
    { ok: true, webhook: publicSettlement(webhookData), order: updatedOrder },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
