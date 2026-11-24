import {
  confirmOrderStripeSessionsClosed,
  isProductionRuntime,
  type StripeEnv,
} from "./stripe-checkout.ts";

/**
 * Why a hold could not be made safe to release. `status` is the HTTP status
 * the caller should answer with.
 */
export type CardHoldCloseFailure =
  | { ok: false; code: "not_found"; status: 404 }
  | { ok: false; code: "not_reserved"; status: 409 }
  | { ok: false; code: "lock_failed"; status: 503 }
  | { ok: false; code: "gateway_unavailable"; status: 503 }
  | { ok: false; code: "already_paid"; status: 409 }
  | { ok: false; code: "stripe_unconfirmed"; status: 502 }
  | { ok: false; code: "mark_closed_failed"; status: 503 };

export type CardHoldCloseResult = { ok: true; paymentMethod: string } | CardHoldCloseFailure;

/**
 * The ONE pre-release protocol shared by customer cancel and admin release
 * (STOCK-01 / STRIPE-01): stock of a hold is released only once no Stripe
 * payment link of it can still be paid. The Rust API enforces the same
 * invariant at the stock-mutation boundary (`/cancel` and the admin
 * `/release` answer 409 until both steps below are recorded).
 *
 * 1. `lock-cancel` — no Stripe session can be prepared or bound for the
 *    order from now on (idempotent, permanent). Failure stops everything.
 * 2. For a CARD hold: every session of the order is confirmed closed at
 *    Stripe — the bound one, or (no binding) any legacy / unrecorded one
 *    found by searching Stripe ([`confirmOrderStripeSessionsClosed`]). A
 *    missing `STRIPE_SECRET_KEY` fails closed in production (and whenever a
 *    session is bound); only local dev without Stripe keys and without a
 *    bound session skips the check. The order's `created_at` (from the
 *    lock) bounds the Stripe search, so no session of it can age out.
 * 3. `mark-closed` — records the confirmation the Rust release gate needs.
 */
export async function closeCardHoldBeforeRelease(opts: {
  apiBase: string;
  orderCode: string;
  env: StripeEnv;
  fetchImpl?: typeof fetch;
}): Promise<CardHoldCloseResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const orderPath = `${opts.apiBase.replace(/\/+$/, "")}/api/orders/${encodeURIComponent(opts.orderCode)}`;

  let lock: { payment_method?: unknown; session_id?: unknown; created_at?: unknown };
  try {
    const res = await fetchImpl(`${orderPath}/stripe-session/lock-cancel`, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (res.status === 404) return { ok: false, code: "not_found", status: 404 };
    if (res.status === 409) return { ok: false, code: "not_reserved", status: 409 };
    if (!res.ok) return { ok: false, code: "lock_failed", status: 503 };
    lock = (await res.json()) as typeof lock;
  } catch {
    return { ok: false, code: "lock_failed", status: 503 };
  }

  const paymentMethod = typeof lock.payment_method === "string" ? lock.payment_method : "";
  if (paymentMethod !== "card") return { ok: true, paymentMethod };

  const boundSessionId = typeof lock.session_id === "string" ? lock.session_id : "";
  const secretKey = opts.env.STRIPE_SECRET_KEY?.trim() ?? "";
  if (secretKey) {
    const closed = await confirmOrderStripeSessionsClosed({
      secretKey,
      orderCode: opts.orderCode,
      boundSessionId,
      orderCreatedAtIso: typeof lock.created_at === "string" ? lock.created_at : null,
      fetchImpl,
    });
    if (closed === "paid") return { ok: false, code: "already_paid", status: 409 };
    if (closed !== "expired") return { ok: false, code: "stripe_unconfirmed", status: 502 };
  } else if (isProductionRuntime(opts.env) || boundSessionId) {
    return { ok: false, code: "gateway_unavailable", status: 503 };
  }

  try {
    const res = await fetchImpl(`${orderPath}/stripe-session/mark-closed`, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) return { ok: false, code: "mark_closed_failed", status: 503 };
  } catch {
    return { ok: false, code: "mark_closed_failed", status: 503 };
  }
  return { ok: true, paymentMethod };
}
