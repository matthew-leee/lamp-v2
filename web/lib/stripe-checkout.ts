import { createHash, createHmac } from "node:crypto";

/**
 * STRIPE-01 / PAY-01 production hardening — pure helpers for the card
 * checkout routes. Everything here is a function of its arguments (env map,
 * clock, request headers) so the fail-closed rules are unit-testable with
 * `node:test` and never depend on ambient process state.
 */

/** The subset of `process.env` these helpers read. */
export type StripeEnv = Readonly<Record<string, string | undefined>>;

/**
 * Local/CI-only signing key for the simulated card path and the return-URL
 * session verification. NEVER used in production: there, an unset or weak
 * `STRIPE_WEBHOOK_SECRET` disables those paths instead (fail closed).
 */
export const DEV_FALLBACK_STRIPE_WEBHOOK_SECRET =
  "whsec_test_secret_0123456789abcdef";

/** Mirrors the Rust API's `MIN_STRIPE_WEBHOOK_SECRET_BYTES` (16). */
export const MIN_STRIPE_WEBHOOK_SECRET_LENGTH = 16;

/**
 * Stripe refuses `expires_at` less than 30 min after session creation; the
 * extra 30 s absorbs clock skew between this server and Stripe.
 */
export const STRIPE_SESSION_MIN_LEAD_SECS = 30 * 60 + 30;
/** Stripe refuses `expires_at` > 24 h out; one minute of headroom. */
export const STRIPE_SESSION_MAX_LEAD_SECS = 24 * 60 * 60 - 60;
/** The hosted session always dies at least this long BEFORE the stock hold. */
export const STRIPE_SESSION_HOLD_MARGIN_SECS = 60;

export function isProductionRuntime(env: StripeEnv): boolean {
  return env.NODE_ENV === "production";
}

/**
 * The simulated in-page test card (4242 / 0002) settles an order WITHOUT any
 * gateway. It is a local/CI convenience only: refused in every production
 * runtime (even with `STRIPE_SECRET_KEY` unset), and refused whenever a real
 * Stripe key is configured so payments must go through Stripe.
 */
export function allowSimulatedCardCheckout(env: StripeEnv): boolean {
  if (isProductionRuntime(env)) return false;
  return !env.STRIPE_SECRET_KEY?.trim();
}

/**
 * The key the web tier signs its own settlement messages to the Rust payment
 * authority with. Production: the configured secret, only when it is at
 * least 16 characters AND is not the published dev key — otherwise `null`.
 * Non-production: the configured secret, or the dev fallback when unset so
 * local dev / CI keep working. A set-but-weak secret is `null` everywhere
 * (the Rust API would refuse it anyway).
 */
export function resolveStripeWebhookSecret(env: StripeEnv): string | null {
  const configured = env.STRIPE_WEBHOOK_SECRET?.trim() ?? "";
  const production = isProductionRuntime(env);
  if (!configured) {
    return production ? null : DEV_FALLBACK_STRIPE_WEBHOOK_SECRET;
  }
  if (configured.length < MIN_STRIPE_WEBHOOK_SECRET_LENGTH) return null;
  if (production && configured === DEV_FALLBACK_STRIPE_WEBHOOK_SECRET) return null;
  return configured;
}

/**
 * Reserved / special-use / private-use suffixes that never name a public
 * site (RFC 2606, RFC 6761, RFC 6762, RFC 8375, and common private-network
 * conventions). A hostname equal to, or ending with, any of these is refused.
 */
const NON_PUBLIC_SUFFIXES = [
  "localhost",
  "local",
  "internal",
  "localdomain",
  "lan",
  "home",
  "home.arpa",
  "arpa",
  "invalid",
  "test",
  "example",
  "corp",
  "intranet",
  "private",
  // RFC 2606 / RFC 6761 reserved second-level example domains.
  "example.com",
  "example.net",
  "example.org",
];

/**
 * Whether a URL hostname is a PUBLIC DNS name: lower-cased, brackets and
 * trailing dots stripped, it must contain a dot, must not equal or end in a
 * reserved / private-use suffix (`NON_PUBLIC_SUFFIXES`: `.localhost`,
 * `.local`, `.internal`, `.localdomain`, `.lan`, `.home`, `.home.arpa`,
 * `.arpa`, `.invalid`, `.test`, `.example`, `.corp`, `.intranet`,
 * `.private`, and the reserved `example.com` / `example.net` /
 * `example.org`) and must not be ANY IP literal — every IPv6 form (anything
 * with `:`) and every IPv4 form (dotted quad, or the numeric/hex shorthands
 * `new URL` normalises to one).
 */
export function isPublicHostname(rawHostname: string): boolean {
  const host = rawHostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (!host || !host.includes(".")) return false;
  if (host.includes(":")) return false;
  if (/^[0-9.]+$/.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  const labels = host.split(".");
  if (labels.some((label) => label === "")) return false;
  const tld = labels[labels.length - 1]!;
  if (NON_PUBLIC_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) {
    return false;
  }
  // An all-numeric (or hex-looking IPv4 shorthand) final label is never a TLD.
  if (/^(0x[0-9a-f]*|\d+)$/.test(tld)) return false;
  return true;
}

/**
 * `http(s)://host[:port][/path]` with no trailing slash, or `null`. With
 * `requirePublicHttps`, only an `https:` URL whose host is a public DNS name
 * ([`isPublicHostname`]) qualifies (the production return-URL rule).
 */
function normalizeOrigin(
  raw: string | null | undefined,
  requirePublicHttps = false,
): string | null {
  const trimmed = (raw ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    if (requirePublicHttps) {
      if (url.protocol !== "https:") return null;
      if (!isPublicHostname(url.hostname)) return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

/** Origin derived from the incoming request (proxy headers first). */
function requestOrigin(
  headers: { get(name: string): string | null },
  requestUrl: string,
): string | null {
  let fallbackProto = "http";
  let fallbackHost = "";
  try {
    const url = new URL(requestUrl);
    fallbackProto = url.protocol.replace(":", "");
    fallbackHost = url.host;
  } catch {
    // An unparsable request URL leaves only the headers to go on.
  }
  // Proxies may append values (`https,http`): the first hop is the client's.
  const first = (value: string | null) => value?.split(",")[0]?.trim() || "";
  const proto = (first(headers.get("x-forwarded-proto")) || fallbackProto).toLowerCase();
  const host =
    first(headers.get("x-forwarded-host")) ||
    first(headers.get("host")) ||
    fallbackHost;
  if (proto !== "http" && proto !== "https") return null;
  if (!/^[A-Za-z0-9.\-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/.test(host)) {
    return null;
  }
  return normalizeOrigin(`${proto}://${host}`);
}

const NO_HEADERS = { get: () => null };

/**
 * The public origin Stripe sends the buyer back to (`success_url` /
 * `cancel_url`).
 *
 * Production: ONLY the canonical `siteUrl` (settings `site.url` ->
 * `NEXT_PUBLIC_SITE_URL`), and only when it is `https:`, credential-free and
 * its host is a public DNS name — no IP literal, no dot-less or reserved
 * local name (`isPublicHostname`). Request headers (`Host`,
 * `X-Forwarded-Host`) and the request URL are never consulted, so a spoofed
 * header can never redirect a paying buyer off-site; anything else is `null`
 * (the caller fails closed with 503).
 *
 * Non-production: the request origin first (`localhost:3002`, dev tunnels),
 * then `siteUrl`.
 */
export function resolveStripeReturnOrigin(opts: {
  env: StripeEnv;
  siteUrl: string | null | undefined;
  headers?: { get(name: string): string | null };
  requestUrl?: string;
}): string | null {
  if (isProductionRuntime(opts.env)) {
    return normalizeOrigin(opts.siteUrl, true);
  }
  return (
    requestOrigin(opts.headers ?? NO_HEADERS, opts.requestUrl ?? "") ??
    normalizeOrigin(opts.siteUrl)
  );
}

/**
 * Whether a NEW hosted Stripe Checkout Session may be opened: a Stripe
 * secret key, a usable settlement signing key, and — in production — a
 * canonical public HTTPS return URL. Without all three a buyer could pay on
 * Stripe and land on a broken return / unverifiable settlement, so the
 * storefront must not offer (and the route must not create) the session.
 */
export function isHostedStripeCheckoutReady(
  env: StripeEnv,
  siteUrl: string | null | undefined,
): boolean {
  if (!env.STRIPE_SECRET_KEY?.trim()) return false;
  if (resolveStripeWebhookSecret(env) === null) return false;
  if (isProductionRuntime(env)) {
    return resolveStripeReturnOrigin({ env, siteUrl }) !== null;
  }
  return true;
}

/** The probe body signed for `POST /api/orders/stripe-readiness`. */
export const STRIPE_READINESS_PROBE = '{"probe":"stripe_readiness"}';

/** `Stripe-Signature` header (`t=<unix>,v1=<hmac-sha256 hex>`) for a body. */
export function signStripePayload(secret: string, body: string, nowSec: number): string {
  const t = Math.floor(nowSec);
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

/**
 * Cryptographic cross-tier readiness check: signs [`STRIPE_READINESS_PROBE`]
 * with THIS tier's webhook secret and asks the Rust payment authority to
 * verify it with its own (`POST /api/orders/stripe-readiness`). `true` only
 * on `200 { ok: true, stripe_webhook_configured: true }` — i.e. both tiers
 * hold the SAME usable secret, so the settlement the web tier signs (and
 * Stripe's own webhook) will verify. A missing / dev / mismatched secret on
 * either side, a timeout or an unreachable API is `false`.
 */
export async function probeRustStripeReadiness(
  apiBase: string,
  webhookSecret: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; nowSec?: number } = {},
): Promise<boolean> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(`${apiBase.replace(/\/+$/, "")}/api/orders/stripe-readiness`, {
      method: "POST",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "Stripe-Signature": signStripePayload(
          webhookSecret,
          STRIPE_READINESS_PROBE,
          opts.nowSec ?? Date.now() / 1000,
        ),
      },
      body: STRIPE_READINESS_PROBE,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 2000),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: unknown; stripe_webhook_configured?: unknown };
    return data.ok === true && data.stripe_webhook_configured === true;
  } catch {
    return false;
  }
}

/**
 * [`isHostedStripeCheckoutReady`] plus — in production — the cryptographic
 * proof that the Rust payment authority verifies signatures made with this
 * tier's webhook secret ([`probeRustStripeReadiness`]). Both tiers must be
 * able to settle before a buyer is sent to pay.
 */
export async function isHostedStripeCheckoutReadyLive(
  env: StripeEnv,
  siteUrl: string | null | undefined,
  apiBase: string,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<boolean> {
  if (!isHostedStripeCheckoutReady(env, siteUrl)) return false;
  if (!isProductionRuntime(env)) return true;
  const secret = resolveStripeWebhookSecret(env);
  if (!secret) return false;
  return probeRustStripeReadiness(apiBase, secret, opts);
}

export type StripeExpiryRefusal =
  | "invalid_expiry"
  | "expired"
  | "too_short"
  | "too_long";

export type StripeSessionExpiry =
  | { ok: true; expiresAt: number }
  | { ok: false; reason: StripeExpiryRefusal };

/**
 * Whether a session `expires_at` is acceptable to Stripe RIGHT NOW: at
 * least 30 min 30 s away (Stripe's 30-minute minimum + clock skew) and at
 * most 24 h - 60 s away. Used both for a freshly derived value and for the
 * `expires_at` inside a persisted creation body before it is (re)sent.
 */
export function checkStripeExpiresAtWindow(
  expiresAt: number,
  nowSec: number,
): StripeSessionExpiry {
  const now = Math.floor(nowSec);
  if (!Number.isSafeInteger(expiresAt)) return { ok: false, reason: "invalid_expiry" };
  if (expiresAt <= now) return { ok: false, reason: "expired" };
  if (expiresAt < now + STRIPE_SESSION_MIN_LEAD_SECS) return { ok: false, reason: "too_short" };
  if (expiresAt > now + STRIPE_SESSION_MAX_LEAD_SECS) return { ok: false, reason: "too_long" };
  return { ok: true, expiresAt };
}

/**
 * `expires_at` for the (single) Stripe Checkout Session of a card hold,
 * derived PURELY from the hold: `order.expires_at - 60 s` — never from the
 * clock — so the hosted page always dies strictly BEFORE the stock hold and
 * the value is identical for the same order on every retry. The clock only
 * decides whether that value is acceptable now ([`checkStripeExpiresAtWindow`]).
 * The 35-minute default hold exists for exactly this: the 30-minute Stripe
 * minimum + a 5-minute buffer.
 *
 * Refused (no session is created) when the hold expiry is missing or
 * unparsable (`invalid_expiry`), the derived value is already past
 * (`expired`), too close for Stripe's minimum plus 30 s of skew
 * (`too_short`) — the buyer must then cancel and reserve again, or pay by
 * HK FPS — or beyond Stripe's 24 h maximum (`too_long`, a hold longer than
 * a day).
 */
export function computeStripeSessionExpiresAt(
  orderExpiresAtIso: string | null | undefined,
  nowSec: number,
): StripeSessionExpiry {
  const orderMs =
    typeof orderExpiresAtIso === "string" && orderExpiresAtIso.trim()
      ? Date.parse(orderExpiresAtIso)
      : Number.NaN;
  if (!Number.isFinite(orderMs)) return { ok: false, reason: "invalid_expiry" };
  const expiresAt = Math.floor(orderMs / 1000) - STRIPE_SESSION_HOLD_MARGIN_SECS;
  return checkStripeExpiresAtWindow(expiresAt, nowSec);
}

/**
 * The ONE stable Stripe `Idempotency-Key` for an order's Checkout Session:
 * `checkout_session_v2_<order code>` — deliberately the SAME key the
 * pre-hardening release used, so a reservation that already opened a
 * session before this rollout can never get a second payable one: Stripe
 * either replays that exact session or refuses the (different) parameters.
 * It never varies by clock, locale or copy, and the creation body itself is
 * persisted before the first call, so every retry is byte-identical. A code
 * with characters outside `[A-Za-z0-9_-]` (never issued by the API) is
 * sanitised and disambiguated with a hash; the key stays <= 255 chars.
 */
export function buildStripeCheckoutIdempotencyKey(orderCode: string): string {
  const readable = orderCode.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120);
  if (readable === orderCode) return `checkout_session_v2_${orderCode}`;
  const digest = createHash("sha256").update(orderCode).digest("hex").slice(0, 32);
  return `checkout_session_v2_${readable}_${digest}`;
}

/** Storefront locale -> Stripe Checkout `locale` (`auto` for anything else). */
export function mapStorefrontLocaleToStripe(locale: string): string {
  if (locale === "zh-HK") return "zh-HK";
  if (locale === "en") return "en";
  return "auto";
}

/**
 * Best-effort `POST /v1/checkout/sessions/{id}/expire`: makes a session's
 * hosted link unpayable (cancelled order, or a session that lost the
 * binding race). Never throws; `true` only when Stripe confirmed it.
 */
export async function expireStripeCheckoutSession(opts: {
  secretKey: string;
  sessionId: string;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  if (!opts.secretKey.trim() || !/^cs_[A-Za-z0-9_]+$/.test(opts.sessionId)) {
    return false;
  }
  try {
    const res = await fetchImpl(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(opts.sessionId)}/expire`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${opts.secretKey.trim()}` },
        cache: "no-store",
      },
    );
    if (!res.ok) {
      console.error(
        `[stripe-checkout] Could not expire Checkout Session ${opts.sessionId}: HTTP ${res.status}`,
      );
    }
    return res.ok;
  } catch (err) {
    console.error("[stripe-checkout] Checkout Session expire request failed:", err);
    return false;
  }
}

/**
 * Makes sure a Checkout Session can no longer be paid, for a cancellation:
 * `POST .../expire`, and on anything but a confirmed `expired` answer,
 * re-read the session. `"expired"` = safe to release stock; `"paid"` = the
 * buyer paid, or a payment is still processing (never release);
 * `"unconfirmed"` = could not confirm either way (network / Stripe error /
 * still open) — the caller must NOT release stock.
 */
export type StripeCloseOutcome = "expired" | "paid" | "unconfirmed";

export async function confirmStripeCheckoutSessionClosed(opts: {
  secretKey: string;
  sessionId: string;
  fetchImpl?: typeof fetch;
}): Promise<StripeCloseOutcome> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const secretKey = opts.secretKey.trim();
  if (!secretKey || !/^cs_[A-Za-z0-9_]+$/.test(opts.sessionId)) return "unconfirmed";
  const url = `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(opts.sessionId)}`;
  const auth = { Authorization: `Bearer ${secretKey}` };
  type SessionState = { status?: string; payment_status?: string };
  try {
    const expireRes = await fetchImpl(`${url}/expire`, {
      method: "POST",
      headers: auth,
      cache: "no-store",
    });
    const expired = (await expireRes.json().catch(() => ({}))) as SessionState;
    if (expireRes.ok && expired.status === "expired") return "expired";
  } catch (err) {
    console.error("[stripe-checkout] Checkout Session expire request failed:", err);
  }
  try {
    const readRes = await fetchImpl(url, { headers: auth, cache: "no-store" });
    if (!readRes.ok) return "unconfirmed";
    const session = (await readRes.json().catch(() => ({}))) as SessionState;
    if (session.status === "complete" || session.payment_status === "paid") return "paid";
    if (session.status === "expired") return "expired";
    return "unconfirmed";
  } catch (err) {
    console.error("[stripe-checkout] Checkout Session read failed:", err);
    return "unconfirmed";
  }
}

/**
 * The session search starts this long before the order's own `created_at`
 * (clock skew between the database and Stripe): a session of the order can
 * never have been created earlier than the order itself.
 */
const STRIPE_SESSION_SCAN_SKEW_SECS = 60;
/** Upper bound on list pages scanned per status (100 sessions per page). */
const STRIPE_SESSION_SCAN_MAX_PAGES = 50;

interface ListedStripeSession {
  id?: string;
  status?: string;
  payment_status?: string;
  client_reference_id?: string | null;
  metadata?: { order_code?: string } | null;
}

/**
 * Every Checkout Session of `status` created in the scan window that
 * belongs to `orderCode` (`client_reference_id` or `metadata.order_code`),
 * following `has_more` / `starting_after`. `null` = the list could not be
 * read completely (non-2xx, network, invalid JSON, page cap) — fail closed.
 */
async function listOrderStripeSessions(opts: {
  secretKey: string;
  orderCode: string;
  status: "open" | "complete";
  createdGte: number;
  fetchImpl: typeof fetch;
}): Promise<ListedStripeSession[] | null> {
  const matches: ListedStripeSession[] = [];
  let startingAfter = "";
  for (let page = 0; page < STRIPE_SESSION_SCAN_MAX_PAGES; page += 1) {
    const query = new URLSearchParams({
      status: opts.status,
      limit: "100",
      "created[gte]": String(opts.createdGte),
    });
    if (startingAfter) query.set("starting_after", startingAfter);
    let body: { data?: unknown; has_more?: unknown };
    try {
      const res = await opts.fetchImpl(
        `https://api.stripe.com/v1/checkout/sessions?${query.toString()}`,
        { headers: { Authorization: `Bearer ${opts.secretKey}` }, cache: "no-store" },
      );
      if (!res.ok) return null;
      body = (await res.json()) as typeof body;
    } catch (err) {
      console.error("[stripe-checkout] Checkout Session list failed:", err);
      return null;
    }
    if (!Array.isArray(body.data) || typeof body.has_more !== "boolean") return null;
    const sessions = body.data as ListedStripeSession[];
    for (const session of sessions) {
      if (
        session &&
        (session.client_reference_id === opts.orderCode ||
          session.metadata?.order_code === opts.orderCode)
      ) {
        matches.push(session);
      }
    }
    if (!body.has_more) return matches;
    const last = sessions[sessions.length - 1]?.id;
    if (typeof last !== "string" || !last) return null;
    startingAfter = last;
  }
  console.error(
    `[stripe-checkout] Checkout Session scan for ${opts.orderCode} exceeded ${STRIPE_SESSION_SCAN_MAX_PAGES} pages`,
  );
  return null;
}

/**
 * Before a card hold's stock is released: make sure NO Checkout Session of
 * the order can still be paid.
 *
 * - A bound session (`boundSessionId`) is expired and confirmed.
 * - With no binding (a pre-rollout `v2` session, or any link the database
 *   never recorded), Stripe itself is searched from the ORDER's creation
 *   (`orderCreatedAtIso` - 60 s), never a rolling window — so a paid
 *   session can never age out of reconciliation however old the hold is:
 *   every OPEN session of the order (`client_reference_id` /
 *   `metadata.order_code`) must be expired and confirmed, and a COMPLETE
 *   session of the order means money was taken (`paid`) or is still
 *   processing (`unconfirmed`). A missing or unparsable creation time is
 *   `"unconfirmed"` (fail closed).
 *
 * `"expired"` only when every session is confirmed closed (or none exist);
 * any list or expiry failure is `"unconfirmed"` — never release then.
 */
export async function confirmOrderStripeSessionsClosed(opts: {
  secretKey: string;
  orderCode: string;
  boundSessionId: string;
  /** The order's own `created_at` (from `lock-cancel`). */
  orderCreatedAtIso?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<StripeCloseOutcome> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const secretKey = opts.secretKey.trim();
  if (!secretKey || !opts.orderCode) return "unconfirmed";
  if (opts.boundSessionId) {
    return confirmStripeCheckoutSessionClosed({
      secretKey,
      sessionId: opts.boundSessionId,
      fetchImpl,
    });
  }
  const createdMs =
    typeof opts.orderCreatedAtIso === "string" && opts.orderCreatedAtIso.trim()
      ? Date.parse(opts.orderCreatedAtIso)
      : Number.NaN;
  if (!Number.isFinite(createdMs)) return "unconfirmed";
  const createdGte = Math.max(
    0,
    Math.floor(createdMs / 1000) - STRIPE_SESSION_SCAN_SKEW_SECS,
  );
  const open = await listOrderStripeSessions({
    secretKey,
    orderCode: opts.orderCode,
    status: "open",
    createdGte,
    fetchImpl,
  });
  if (open === null) return "unconfirmed";
  let outcome: StripeCloseOutcome = "expired";
  for (const session of open) {
    if (typeof session.id !== "string") return "unconfirmed";
    const closed = await confirmStripeCheckoutSessionClosed({
      secretKey,
      sessionId: session.id,
      fetchImpl,
    });
    if (closed === "paid") return "paid";
    if (closed === "unconfirmed") outcome = "unconfirmed";
  }
  if (outcome !== "expired") return outcome;
  const complete = await listOrderStripeSessions({
    secretKey,
    orderCode: opts.orderCode,
    status: "complete",
    createdGte,
    fetchImpl,
  });
  if (complete === null) return "unconfirmed";
  if (complete.some((session) => session.payment_status === "paid")) return "paid";
  if (complete.length > 0) return "unconfirmed";
  return "expired";
}
