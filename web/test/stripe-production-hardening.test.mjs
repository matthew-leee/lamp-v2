/**
 * STRIPE-01 / PAY-01 production hardening.
 *
 * The card checkout must fail CLOSED in production: no simulated test card,
 * no published test signing key, no header-derived or non-public return URL,
 * exactly one payable hosted Stripe Checkout Session per order that never
 * outlives the stock hold (created from ONE persisted, byte-identical form
 * body under the pre-rollout `v2` idempotency key), stock released on cancel
 * only once Stripe confirms the session is closed, card-only settlement and
 * no buyer PII in browser-facing JSON.
 *
 * Most of this file is BEHAVIOURAL: the pure helpers are exercised directly,
 * and the real `pay-card`, `cancel` and `webhooks/stripe` route handlers are
 * imported (via `support/next-route-hooks.mjs`, which maps the `@/` alias and
 * stubs `next/cache`) and driven against a mocked `globalThis.fetch` that
 * plays both the Rust API and Stripe — including Stripe's idempotency rule
 * (same key + different body = 400).
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  DEV_FALLBACK_STRIPE_WEBHOOK_SECRET,
  allowSimulatedCardCheckout,
  buildStripeCheckoutIdempotencyKey,
  checkStripeExpiresAtWindow,
  computeStripeSessionExpiresAt,
  STRIPE_READINESS_PROBE,
  confirmOrderStripeSessionsClosed,
  confirmStripeCheckoutSessionClosed,
  expireStripeCheckoutSession,
  isHostedStripeCheckoutReady,
  isHostedStripeCheckoutReadyLive,
  isProductionRuntime,
  isPublicHostname,
  mapStorefrontLocaleToStripe,
  probeRustStripeReadiness,
  resolveStripeReturnOrigin,
  resolveStripeWebhookSecret,
  signStripePayload,
} from "../lib/stripe-checkout.ts";
import { closeCardHoldBeforeRelease } from "../lib/card-hold-release.ts";

register(new URL("./support/next-route-hooks.mjs", import.meta.url));

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(webRoot, "..");
const importRoute = (rel) => import(pathToFileURL(path.join(webRoot, rel)).href);

const payCardRoute = await importRoute("app/api/orders/[code]/pay-card/route.ts");
const cancelRoute = await importRoute("app/api/orders/[code]/cancel/route.ts");
const webhookRoute = await importRoute("app/api/webhooks/stripe/route.ts");
const adminOrderRoute = await importRoute("app/admin/api/orders/[id]/route.ts");

const STRONG_SECRET = "whsec_live_secret_abcdefghijklmnop";
const API = "http://api.test";
const SITE = "https://shop.storefront.hk";
const CODE = "ORD-1A2B-3C";
const BUYER_EMAIL = "ada@example.com";
const BUYER_NAME = "Ada Buyer";
const STRIPE_SESSIONS = "https://api.stripe.com/v1/checkout/sessions";

const headers = (map) => ({
  get: (name) => map[name.toLowerCase()] ?? null,
});
const nowSec = () => Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------------------
// Environment + fetch sandbox
// ---------------------------------------------------------------------------

const MANAGED_ENV = [
  "NODE_ENV",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "NEXT_PUBLIC_API_URL",
  "NEXT_PUBLIC_SITE_URL",
  "NEXT_PUBLIC_CARD_CHECKOUT_ENABLED",
  "CARD_CHECKOUT_ENABLED",
  "SMTP_HOST",
  "RESEND_API_KEY",
];
let savedEnv;
let savedFetch;
let savedConsoleError;
let savedConsoleWarn;
let consoleErrors;

beforeEach(() => {
  savedEnv = Object.fromEntries(MANAGED_ENV.map((k) => [k, process.env[k]]));
  for (const k of MANAGED_ENV) delete process.env[k];
  process.env.NEXT_PUBLIC_API_URL = API;
  savedFetch = globalThis.fetch;
  globalThis.__revalidatePathCalls = [];
  globalThis.__adminCookie = undefined;
  consoleErrors = [];
  savedConsoleError = console.error;
  savedConsoleWarn = console.warn;
  console.error = (...args) => consoleErrors.push(args.map(String).join(" "));
  console.warn = () => {};
});

afterEach(() => {
  for (const k of MANAGED_ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  globalThis.fetch = savedFetch;
  console.error = savedConsoleError;
  console.warn = savedConsoleWarn;
});

function setEnv(vars) {
  for (const [k, v] of Object.entries(vars)) process.env[k] = v;
}

function resetEnv(vars) {
  for (const k of MANAGED_ENV) if (k !== "NEXT_PUBLIC_API_URL") delete process.env[k];
  setEnv(vars);
}

const PRODUCTION_STRIPE = {
  NODE_ENV: "production",
  STRIPE_SECRET_KEY: "sk_test_fake_key",
  STRIPE_WEBHOOK_SECRET: STRONG_SECRET,
};

function cardOrder(overrides = {}) {
  return {
    order_code: CODE,
    product_slug: "lamp-a",
    quantity: 1,
    unit_price_cents: 161_500,
    subtotal_cents: 161_500,
    payment_fee_cents: 6_000,
    total_cents: 167_500,
    currency: "HKD",
    payment_method: "card",
    locale: "zh-HK",
    status: "reserved",
    fps_reference: "",
    expires_at: new Date((nowSec() + 35 * 60) * 1000).toISOString(),
    created_at: new Date().toISOString(),
    items: [
      {
        product_id: 1,
        product_slug: "lamp-a",
        quantity: 1,
        unit_price_cents: 161_500,
        line_total_cents: 161_500,
      },
    ],
    ...overrides,
  };
}

function product(model = "Model A") {
  return {
    slug: "lamp-a",
    brand: "Studio",
    model,
    price_cents: 161_500,
    family: "table",
    active: true,
    art_variant: "none",
    art_hue: 0,
    image_day_url: "",
    image_lit_url: "",
    designer: "",
    design_year: "",
    dimensions: "",
    light_source: "",
    content: { en: {}, "zh-HK": {} },
    reference_price: null,
    pieces: [],
    units_in_drop: 1,
  };
}

/**
 * A fake Rust API + Stripe. Every outbound request is recorded in `calls`;
 * an unexpected request answers 599 and is recorded in `unexpected`.
 * Stripe's idempotency layer is modelled faithfully: the first create under
 * a key saves (body, session); a replay with the SAME body returns that
 * session, a replay with a DIFFERENT body is a 400 idempotency_error.
 */
function installBackend(opts = {}) {
  const state = {
    order: opts.order ?? cardOrder(),
    settings: opts.settings ?? { "site.url": SITE },
    product: product(),
    siteContent: {},
    stored: { session_id: "", checkout_url: "", ...(opts.stored ?? {}) },
    formBody: opts.formBody ?? "",
    cancelLocked: opts.cancelLocked ?? false,
    gatewayClosed: false,
    // The secret the fake Rust API verifies with (`null` = none configured).
    rustSecret: opts.rustSecret === undefined ? STRONG_SECRET : opts.rustSecret,
    stripeSessions: { ...(opts.stripeSessions ?? {}) },
    idempotent: new Map(),
    dropNextCreateResponse: opts.dropNextCreateResponse ?? false,
    calls: [],
    unexpected: [],
  };
  const json = (body, status = 200) => Response.json(body, { status });
  // The Rust stock-release gate: a card hold needs lock + gateway close.
  const rustRelease = () => {
    if (state.order.status !== "reserved") return json({ error: "order is not reserved" }, 409);
    if (state.order.payment_method === "card" && !(state.cancelLocked && state.gatewayClosed)) {
      return json({ error: "card hold must be locked and confirmed closed at stripe before releasing stock" }, 409);
    }
    state.order = { ...state.order, status: "cancelled" };
    return json(state.order);
  };
  const orderBase = `${API}/api/orders/${encodeURIComponent(state.order.order_code)}`;

  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    const method = (init.method ?? "GET").toUpperCase();
    const hdrs = Object.fromEntries(
      Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    );
    const call = { url, method, headers: hdrs, body: init.body };
    state.calls.push(call);

    if (url === `${API}/api/orders/stripe-readiness` && method === "POST") {
      if (opts.readinessDown) throw new Error("connect ECONNREFUSED");
      if (!state.rustSecret) return json({ error: "stripe webhook not configured" }, 503);
      const [, t, v1] = (hdrs["stripe-signature"] ?? "").match(/^t=(\d+),v1=([0-9a-f]{64})$/) ?? [];
      const expected = t && crypto.createHmac("sha256", state.rustSecret).update(`${t}.${init.body}`).digest("hex");
      if (!t || v1 !== expected || Math.abs(Number(t) - nowSec()) > 300) {
        return json({ error: "invalid stripe signature" }, 401);
      }
      return json({ ok: true, stripe_webhook_configured: true });
    }
    if (url === `${API}/api/admin/whoami`) {
      return hdrs.cookie ? json({ username: "operator" }) : json({ error: "unauthorized" }, 401);
    }
    if (url === `${API}/api/admin/orders` && method === "GET") {
      if (opts.adminListStatus) return json({ error: "x" }, opts.adminListStatus);
      return json([{ id: 7, ...state.order }]);
    }
    if (url === `${API}/api/admin/orders/7/release` && method === "POST") {
      state.calls.at(-1).release = true;
      return rustRelease();
    }
    if (url === `${API}/api/catalogue`) return json({ total_pieces: 1, products: [state.product] });
    if (url === `${API}/api/site-content`) return json({ content: state.siteContent });
    if (url === `${API}/api/settings`) return json(state.settings);
    if (url === orderBase && method === "GET") return json(state.order);
    if (url === `${orderBase}/stripe-session` && method === "GET") {
      if (opts.storedReadStatus) return json({ error: "x" }, opts.storedReadStatus);
      return json({
        order_code: state.order.order_code,
        ...state.stored,
        bound: false,
        cancel_locked: state.cancelLocked,
      });
    }
    if (url === `${orderBase}/stripe-session/prepare` && method === "POST") {
      if (state.cancelLocked) return json({ error: "stripe checkout is locked for cancellation" }, 409);
      if (state.order.status !== "reserved" || state.order.payment_method !== "card") {
        return json({ error: "order is not a reserved card order" }, 409);
      }
      const { form_body } = JSON.parse(init.body);
      if (!state.formBody && !state.stored.session_id) {
        state.formBody = form_body;
        return json({ order_code: state.order.order_code, form_body, prepared: true, session_id: "", checkout_url: "" });
      }
      return json({ order_code: state.order.order_code, form_body: state.formBody, prepared: false, ...state.stored });
    }
    if (url === `${orderBase}/stripe-session` && method === "POST") {
      const body = JSON.parse(init.body);
      if (opts.bindStatus) return json({ error: "order is not a reserved card order" }, opts.bindStatus);
      if (state.cancelLocked) return json({ error: "stripe checkout is locked for cancellation" }, 409);
      if (opts.raceWinner && !state.stored.session_id) state.stored = { ...opts.raceWinner };
      if (state.stored.session_id) {
        return json({ order_code: state.order.order_code, ...state.stored, bound: false, cancel_locked: false });
      }
      state.stored = { session_id: body.session_id, checkout_url: body.checkout_url };
      return json({ order_code: state.order.order_code, ...state.stored, bound: true, cancel_locked: false });
    }
    if (url === `${orderBase}/stripe-session/lock-cancel` && method === "POST") {
      if (opts.lockStatus) return json({ error: "x" }, opts.lockStatus);
      if (opts.lockThrows) throw new Error("connect ECONNREFUSED");
      if (state.order.status !== "reserved") return json({ error: "order is not reserved" }, 409);
      const card = state.order.payment_method === "card";
      if (card) state.cancelLocked = true;
      return json({
        ok: true,
        order_code: state.order.order_code,
        payment_method: state.order.payment_method,
        status: state.order.status,
        session_id: card ? state.stored.session_id : "",
        ...("lockCreatedAt" in opts
          ? opts.lockCreatedAt === undefined
            ? {}
            : { created_at: opts.lockCreatedAt }
          : { created_at: state.order.created_at }),
      });
    }
    if (url === `${orderBase}/stripe-session/mark-closed` && method === "POST") {
      if (opts.markClosedStatus) return json({ error: "x" }, opts.markClosedStatus);
      if (state.order.status !== "reserved" || state.order.payment_method !== "card" || !state.cancelLocked) {
        return json({ error: "order is not a cancel-locked reserved card order" }, 409);
      }
      state.gatewayClosed = true;
      return json({ ok: true });
    }
    if (url === `${orderBase}/cancel` && method === "POST") {
      if (opts.cancelStatus) return json({ error: "order is not reserved" }, opts.cancelStatus);
      return rustRelease();
    }
    if (url === `${orderBase}/email-delivery`) return json({ claimed: false });
    if (url === `${API}/api/webhooks/stripe` && method === "POST") {
      return json(
        opts.webhookReply ?? {
          ok: true,
          idempotent: false,
          status: "paid",
          order_code: state.order.order_code,
          customer_name: BUYER_NAME,
          customer_email: BUYER_EMAIL,
          locale: "zh-HK",
          paid_email_sent: false,
        },
        opts.webhookStatus ?? 200,
      );
    }
    if (url === STRIPE_SESSIONS && method === "POST") {
      if (opts.createError) {
        return json({ error: { message: "Invalid expires_at: must be in the future (raw Stripe English)" } }, 400);
      }
      const key = hdrs["idempotency-key"];
      const saved = state.idempotent.get(key);
      if (saved && saved.body !== init.body) {
        return json(
          { error: { type: "idempotency_error", message: "Keys for idempotent requests can only be used with the same parameters" } },
          400,
        );
      }
      if (!saved) {
        const id = `cs_test_${state.idempotent.size + 1}`;
        const session = { id, url: `https://checkout.stripe.com/c/pay/${id}`, status: "open", payment_status: "unpaid" };
        state.idempotent.set(key, { body: init.body, session });
        state.stripeSessions[id] = session;
      }
      if (state.dropNextCreateResponse) {
        state.dropNextCreateResponse = false;
        throw new Error("socket hang up (response lost after Stripe created the session)");
      }
      return json(state.idempotent.get(key).session);
    }
    if (url.startsWith(`${STRIPE_SESSIONS}?`) && method === "GET") {
      if (opts.listFails === "network") throw new Error("ETIMEDOUT");
      if (opts.listFails === "500") return json({ error: { message: "api_error" } }, 500);
      if (opts.listFails === "json") return new Response("<html>", { status: 200 });
      const query = new URL(url).searchParams;
      assert.ok(
        query.has("created[gte]") && Number(query.get("created[gte]")) >= 0,
        "the scan is bounded by created[gte]",
      );
      const gte = Number(query.get("created[gte]"));
      // Stripe's `created[gte]` filter, faithfully: a session older than the
      // bound is invisible to the scan.
      const all = Object.values(state.stripeSessions).filter(
        (x) => x.status === query.get("status") && (x.created ?? nowSec()) >= gte,
      );
      const after = query.get("starting_after");
      const start = after ? all.findIndex((x) => x.id === after) + 1 : 0;
      const pageSize = Math.min(Number(query.get("limit")), opts.listPageSize ?? 100);
      const data = all.slice(start, start + pageSize);
      return json({ object: "list", data, has_more: start + pageSize < all.length });
    }
    const sessionMatch = url.match(/^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/);
    if (sessionMatch) {
      const id = decodeURIComponent(sessionMatch[1]);
      const isExpire = Boolean(sessionMatch[2]) && method === "POST";
      if (isExpire && opts.expireFails === "network") throw new Error("ETIMEDOUT");
      if (isExpire && opts.expireFails === "500") return json({ error: { message: "api_error" } }, 500);
      if (!isExpire && opts.readFails === "network") throw new Error("ETIMEDOUT");
      if (!isExpire && opts.readFails === "500") return json({ error: { message: "api_error" } }, 500);
      const session = state.stripeSessions[id];
      if (!session) return json({ error: { message: "No such checkout.session" } }, 404);
      if (isExpire) {
        if (session.status !== "open") {
          return json({ error: { message: `Only open sessions can be expired (status: ${session.status})` } }, 400);
        }
        session.status = "expired";
        session.url = null;
        return json(session);
      }
      return json(session);
    }
    state.unexpected.push(call);
    return json({ error: "unexpected request in test" }, 599);
  };
  return state;
}

function payCard(body, { host = "localhost:3002", extraHeaders = {} } = {}) {
  return payCardRoute.POST(
    new Request(`http://${host}/api/orders/${CODE}/pay-card`, {
      method: "POST",
      headers: { "content-type": "application/json", host, ...extraHeaders },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ code: CODE }) },
  );
}

async function readJson(res) {
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
}

const stripeCalls = (state) => state.calls.filter((c) => c.url.startsWith("https://api.stripe.com/"));
const createCalls = (state) => state.calls.filter((c) => c.url === STRIPE_SESSIONS && c.method === "POST");
const webhookCalls = (state) => state.calls.filter((c) => c.url === `${API}/api/webhooks/stripe`);
const cancelCalls = (state) => state.calls.filter((c) => c.url.endsWith(`/api/orders/${CODE}/cancel`));
const listCalls = (state) => state.calls.filter((c) => c.url.startsWith(`${STRIPE_SESSIONS}?`));
const callIndex = (state, predicate) => state.calls.findIndex(predicate);

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test("isProductionRuntime is true only for NODE_ENV=production", () => {
  assert.equal(isProductionRuntime({ NODE_ENV: "production" }), true);
  for (const NODE_ENV of [undefined, "", "development", "test", "Production"]) {
    assert.equal(isProductionRuntime({ NODE_ENV }), false, String(NODE_ENV));
  }
});

test("allowSimulatedCardCheckout is never true in production", () => {
  for (const STRIPE_SECRET_KEY of [undefined, "", "   ", "sk_live_x"]) {
    assert.equal(allowSimulatedCardCheckout({ NODE_ENV: "production", STRIPE_SECRET_KEY }), false);
  }
  assert.equal(allowSimulatedCardCheckout({}), true);
  assert.equal(allowSimulatedCardCheckout({ NODE_ENV: "development" }), true);
  assert.equal(allowSimulatedCardCheckout({ NODE_ENV: "test", STRIPE_SECRET_KEY: " " }), true);
  assert.equal(
    allowSimulatedCardCheckout({ NODE_ENV: "development", STRIPE_SECRET_KEY: "sk_test_x" }),
    false,
    "a real key means real Stripe Checkout, even locally",
  );
});

test("resolveStripeWebhookSecret rejects missing, weak and the published dev key in production", () => {
  assert.equal(DEV_FALLBACK_STRIPE_WEBHOOK_SECRET, "whsec_test_secret_0123456789abcdef");
  const prod = (STRIPE_WEBHOOK_SECRET) =>
    resolveStripeWebhookSecret({ NODE_ENV: "production", STRIPE_WEBHOOK_SECRET });
  assert.equal(prod(undefined), null);
  assert.equal(prod("  "), null);
  assert.equal(prod("short-15-chars!"), null);
  assert.equal(prod(DEV_FALLBACK_STRIPE_WEBHOOK_SECRET), null);
  assert.equal(prod(` ${DEV_FALLBACK_STRIPE_WEBHOOK_SECRET}\n`), null);
  assert.equal(prod(` ${STRONG_SECRET}\n`), STRONG_SECRET);
  assert.equal(prod("0123456789abcdef"), "0123456789abcdef", "16 characters is the floor");
});

test("resolveStripeWebhookSecret keeps local dev/CI working outside production", () => {
  assert.equal(resolveStripeWebhookSecret({}), DEV_FALLBACK_STRIPE_WEBHOOK_SECRET);
  assert.equal(
    resolveStripeWebhookSecret({ NODE_ENV: "development", STRIPE_WEBHOOK_SECRET: DEV_FALLBACK_STRIPE_WEBHOOK_SECRET }),
    DEV_FALLBACK_STRIPE_WEBHOOK_SECRET,
  );
  assert.equal(resolveStripeWebhookSecret({ NODE_ENV: "development", STRIPE_WEBHOOK_SECRET: STRONG_SECRET }), STRONG_SECRET);
  assert.equal(
    resolveStripeWebhookSecret({ NODE_ENV: "development", STRIPE_WEBHOOK_SECRET: "weak" }),
    null,
    "a configured-but-weak secret is never silently swapped for the dev key",
  );
});

test("isPublicHostname accepts only public DNS names", () => {
  for (const ok of ["storefront.hk", "shop.storefront.hk", "89-167-15-159.sslip.io", "a.b.co", "example.hk"]) {
    assert.equal(isPublicHostname(ok), true, ok);
  }
  for (const bad of [
    "",
    "localhost",
    "localhost.",
    "intranet",
    "app.localhost",
    "printer.local",
    "api.internal",
    "127.0.0.1",
    "10.0.0.1",
    "192.168.1.1",
    "172.16.0.1",
    "0.0.0.0",
    "169.254.169.254",
    "[::1]",
    "::1",
    "[::ffff:127.0.0.1]",
    "[::ffff:7f00:1]",
    "[fc00::1]",
    "[fe80::1]",
    "example.123",
    "example.0x7f",
    "a..b",
    "shop.home.arpa",
    "shop.invalid",
    "shop.test",
    "shop.example",
    "shop.localdomain",
    "shop.corp",
    "shop.lan",
    "shop.home",
    "1.0.0.10.in-addr.arpa",
    "shop.intranet",
    "shop.private",
    "example.com",
    "shop.example.com",
    "example.net",
    "shop.example.org",
    "EXAMPLE.ORG.",
    "SHOP.TEST.",
    "example",
    "test",
  ]) {
    assert.equal(isPublicHostname(bad), false, `${JSON.stringify(bad)} must be refused`);
  }
});

test("resolveStripeReturnOrigin in production uses ONLY a public https siteUrl", () => {
  const spoofed = headers({ host: "evil.example", "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" });
  const prod = (siteUrl) =>
    resolveStripeReturnOrigin({ env: { NODE_ENV: "production" }, siteUrl, headers: spoofed, requestUrl: "https://evil.example/x" });
  assert.equal(prod(" https://shop.storefront.hk/ "), "https://shop.storefront.hk");
  assert.equal(prod("https://storefront.hk"), "https://storefront.hk");
  assert.equal(prod("https://89-167-15-159.sslip.io"), "https://89-167-15-159.sslip.io");
  assert.equal(prod("https://storefront.hk/store"), "https://storefront.hk/store");
  for (const bad of [
    "",
    null,
    undefined,
    "shop.storefront.hk",
    "http://shop.storefront.hk",
    "javascript:alert(1)",
    "https://user:pw@shop.storefront.hk",
    "https://example.com",
    "https://shop.example.com",
    "https://example.net",
    "https://shop.example.org",
    "https://localhost",
    "https://localhost.",
    "https://localhost:3002",
    "https://intranet",
    "https://127.0.0.1",
    "https://127.1.2.3",
    "https://10.0.0.1",
    "https://192.168.1.1",
    "https://172.16.0.1",
    "https://0.0.0.0",
    "https://2130706433",
    "https://0x7f.1",
    "https://[::1]",
    "https://[::ffff:127.0.0.1]",
    "https://[fe80::1]",
    "https://app.localhost",
    "https://nas.local",
    "https://shop.home.arpa",
    "https://shop.invalid",
    "https://shop.test",
    "https://shop.example",
    "https://shop.localdomain",
    "https://shop.corp",
  ]) {
    assert.equal(prod(bad), null, `siteUrl ${JSON.stringify(bad)} must fail closed, never fall back to headers`);
  }
});

test("resolveStripeReturnOrigin keeps the request origin in local dev", () => {
  assert.equal(
    resolveStripeReturnOrigin({
      env: { NODE_ENV: "development" },
      siteUrl: SITE,
      headers: headers({ host: "localhost:3002" }),
      requestUrl: "http://localhost:3002/api/orders/X/pay-card",
    }),
    "http://localhost:3002",
  );
  assert.equal(
    resolveStripeReturnOrigin({
      env: {},
      siteUrl: "http://localhost:3002",
      headers: headers({ "x-forwarded-host": "dev.89-167-15-159.sslip.io, proxy.internal", "x-forwarded-proto": "https,http" }),
      requestUrl: "http://127.0.0.1:3002/x",
    }),
    "https://dev.89-167-15-159.sslip.io",
  );
  assert.equal(
    resolveStripeReturnOrigin({ env: {}, siteUrl: "http://localhost:3002/", headers: headers({ host: "bad host/../x" }), requestUrl: "nope" }),
    "http://localhost:3002",
  );
  assert.equal(
    resolveStripeReturnOrigin({ env: {}, siteUrl: "", headers: headers({ host: "bad host", "x-forwarded-proto": "gopher" }), requestUrl: "nope" }),
    null,
  );
});

test("isHostedStripeCheckoutReady needs key + signing secret + (production) canonical https URL", () => {
  const prod = { NODE_ENV: "production", STRIPE_SECRET_KEY: "sk_live_x", STRIPE_WEBHOOK_SECRET: STRONG_SECRET };
  assert.equal(isHostedStripeCheckoutReady(prod, SITE), true);
  assert.equal(isHostedStripeCheckoutReady({ ...prod, STRIPE_SECRET_KEY: "" }, SITE), false);
  assert.equal(isHostedStripeCheckoutReady({ ...prod, STRIPE_WEBHOOK_SECRET: "" }, SITE), false);
  assert.equal(isHostedStripeCheckoutReady({ ...prod, STRIPE_WEBHOOK_SECRET: DEV_FALLBACK_STRIPE_WEBHOOK_SECRET }, SITE), false);
  assert.equal(isHostedStripeCheckoutReady(prod, "http://shop.storefront.hk"), false);
  assert.equal(isHostedStripeCheckoutReady(prod, "https://shop.example.com"), false);
  assert.equal(isHostedStripeCheckoutReady(prod, "https://10.0.0.1"), false);
  assert.equal(isHostedStripeCheckoutReady({ STRIPE_SECRET_KEY: "sk_test_x" }, "http://localhost:3002"), true);
  assert.equal(isHostedStripeCheckoutReady({}, SITE), false);
});

test("Rust readiness probe: only a signature Rust verifies with ITS secret counts", async () => {
  // Both tiers share the secret -> ready.
  let state = installBackend();
  assert.equal(await probeRustStripeReadiness(API, STRONG_SECRET), true);
  const [probe] = state.calls;
  assert.equal(probe.url, `${API}/api/orders/stripe-readiness`);
  assert.equal(probe.body, STRIPE_READINESS_PROBE);
  assert.equal(probe.headers["stripe-signature"].split(",")[0], `t=${probe.headers["stripe-signature"].match(/t=(\d+)/)[1]}`);
  // Mismatched secret (401), no secret on Rust (503), API down: not ready.
  assert.equal(await probeRustStripeReadiness(API, "whsec_web_tier_holds_another_secret"), false);
  state = installBackend({ rustSecret: null });
  assert.equal(await probeRustStripeReadiness(API, STRONG_SECRET), false);
  state = installBackend({ readinessDown: true });
  assert.equal(await probeRustStripeReadiness(API, STRONG_SECRET), false);
  // Only the exact positive answer counts.
  for (const body of [{ ok: true }, { stripe_webhook_configured: true }, { ok: "true", stripe_webhook_configured: "true" }]) {
    const fetchImpl = async () => Response.json(body);
    assert.equal(await probeRustStripeReadiness(API, STRONG_SECRET, { fetchImpl }), false);
  }
  const hung = (_url, init) =>
    new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  assert.equal(await probeRustStripeReadiness(API, STRONG_SECRET, { fetchImpl: hung, timeoutMs: 20 }), false);
  // The signature helper matches Stripe's scheme.
  assert.equal(
    signStripePayload("k", "body", 1_700_000_000.9),
    `t=1700000000,v1=${crypto.createHmac("sha256", "k").update("1700000000.body").digest("hex")}`,
  );

  const prod = { NODE_ENV: "production", STRIPE_SECRET_KEY: "sk_live_x", STRIPE_WEBHOOK_SECRET: STRONG_SECRET };
  installBackend();
  assert.equal(await isHostedStripeCheckoutReadyLive(prod, SITE, API), true);
  installBackend({ rustSecret: "whsec_rust_tier_holds_another_secret" });
  assert.equal(await isHostedStripeCheckoutReadyLive(prod, SITE, API), false, "mismatched secrets");
  // Outside production the probe is not consulted.
  state = installBackend({ readinessDown: true });
  assert.equal(await isHostedStripeCheckoutReadyLive({ STRIPE_SECRET_KEY: "sk_test_x" }, SITE, API), true);
  assert.deepEqual(state.calls, []);
});

const NOW = 1_800_000_000;
const iso = (sec) => new Date(sec * 1000).toISOString();

test("computeStripeSessionExpiresAt is derived purely from the hold: hold - 60 s", () => {
  assert.deepEqual(computeStripeSessionExpiresAt(iso(NOW + 35 * 60), NOW), { ok: true, expiresAt: NOW + 34 * 60 });
  // Identical later on (no clock in the value itself).
  assert.deepEqual(computeStripeSessionExpiresAt(iso(NOW + 35 * 60), NOW + 150), { ok: true, expiresAt: NOW + 34 * 60 });
  // The earliest acceptable instant: exactly 30 min 30 s of lead.
  assert.deepEqual(computeStripeSessionExpiresAt(iso(NOW + 31 * 60 + 30), NOW), { ok: true, expiresAt: NOW + 30 * 60 + 30 });
  // The latest acceptable instant: exactly 24 h - 60 s of lead.
  assert.deepEqual(computeStripeSessionExpiresAt(iso(NOW + 24 * 3600), NOW), { ok: true, expiresAt: NOW + 24 * 3600 - 60 });
  for (const holdSecs of [31 * 60 + 30, 35 * 60, 2 * 3600, 24 * 3600]) {
    const result = computeStripeSessionExpiresAt(iso(NOW + holdSecs), NOW);
    assert.equal(result.ok, true, String(holdSecs));
    assert.equal(result.expiresAt, NOW + holdSecs - 60, "never outlives the stock hold");
  }
});

test("computeStripeSessionExpiresAt refuses missing, lapsed, too-short and too-long holds", () => {
  for (const raw of [undefined, null, "", "  ", "not-a-date"]) {
    assert.deepEqual(computeStripeSessionExpiresAt(raw, NOW), { ok: false, reason: "invalid_expiry" });
  }
  assert.deepEqual(computeStripeSessionExpiresAt(iso(NOW), NOW), { ok: false, reason: "expired" });
  assert.deepEqual(computeStripeSessionExpiresAt(iso(NOW + 60), NOW), { ok: false, reason: "expired" });
  // Buyer waited > 3.5 minutes on a 35-minute hold.
  assert.deepEqual(computeStripeSessionExpiresAt(iso(NOW + 35 * 60), NOW + 211), { ok: false, reason: "too_short" });
  assert.deepEqual(computeStripeSessionExpiresAt(iso(NOW + 31 * 60 + 29), NOW), { ok: false, reason: "too_short" });
  // A hold longer than a day is never clamped (that would break determinism).
  assert.deepEqual(computeStripeSessionExpiresAt(iso(NOW + 24 * 3600 + 1), NOW), { ok: false, reason: "too_long" });
  assert.deepEqual(checkStripeExpiresAtWindow(Number.NaN, NOW), { ok: false, reason: "invalid_expiry" });
  assert.deepEqual(checkStripeExpiresAtWindow(NOW + 1.5, NOW), { ok: false, reason: "invalid_expiry" });
});

test("buildStripeCheckoutIdempotencyKey keeps the pre-rollout v2 key, one per order", () => {
  assert.equal(buildStripeCheckoutIdempotencyKey(CODE), `checkout_session_v2_${CODE}`);
  assert.equal(buildStripeCheckoutIdempotencyKey(CODE), buildStripeCheckoutIdempotencyKey(CODE));
  assert.notEqual(buildStripeCheckoutIdempotencyKey("ORD-1"), buildStripeCheckoutIdempotencyKey("ORD-2"));
  const hostile = buildStripeCheckoutIdempotencyKey(`ORD-${"x".repeat(500)}\r\n<script>`);
  assert.ok(hostile.length <= 255);
  assert.match(hostile, /^checkout_session_v2_[A-Za-z0-9_-]+$/);
  assert.notEqual(buildStripeCheckoutIdempotencyKey("ORD 1"), buildStripeCheckoutIdempotencyKey("ORD1"));
});

test("mapStorefrontLocaleToStripe maps both storefront locales", () => {
  assert.equal(mapStorefrontLocaleToStripe("zh-HK"), "zh-HK");
  assert.equal(mapStorefrontLocaleToStripe("en"), "en");
  assert.equal(mapStorefrontLocaleToStripe("fr"), "auto");
});

test("expireStripeCheckoutSession is best-effort and validates its input", async () => {
  const state = installBackend({ stripeSessions: { cs_test_9: { id: "cs_test_9", status: "open", url: "https://checkout.stripe.com/x" } } });
  assert.equal(await expireStripeCheckoutSession({ secretKey: "sk_x", sessionId: "cs_test_9" }), true);
  assert.equal(state.stripeSessions.cs_test_9.status, "expired");
  assert.equal(await expireStripeCheckoutSession({ secretKey: "sk_x", sessionId: "cs_missing" }), false);
  assert.equal(await expireStripeCheckoutSession({ secretKey: "", sessionId: "cs_test_9" }), false);
  assert.equal(await expireStripeCheckoutSession({ secretKey: "sk_x", sessionId: "../charges" }), false);
  globalThis.fetch = async () => {
    throw new Error("network down");
  };
  assert.equal(await expireStripeCheckoutSession({ secretKey: "sk_x", sessionId: "cs_test_9" }), false);
});

test("confirmStripeCheckoutSessionClosed only reports expired when Stripe says so", async () => {
  const open = () => ({ cs_a: { id: "cs_a", status: "open", payment_status: "unpaid", url: "https://checkout.stripe.com/a" } });
  installBackend({ stripeSessions: open() });
  assert.equal(await confirmStripeCheckoutSessionClosed({ secretKey: "sk_x", sessionId: "cs_a" }), "expired");
  installBackend({ stripeSessions: { cs_a: { id: "cs_a", status: "expired", payment_status: "unpaid" } } });
  assert.equal(await confirmStripeCheckoutSessionClosed({ secretKey: "sk_x", sessionId: "cs_a" }), "expired", "already expired");
  installBackend({ stripeSessions: { cs_a: { id: "cs_a", status: "complete", payment_status: "paid" } } });
  assert.equal(await confirmStripeCheckoutSessionClosed({ secretKey: "sk_x", sessionId: "cs_a" }), "paid");
  for (const [expireFails, readFails] of [["500", "500"], ["network", "network"], ["500", undefined]]) {
    installBackend({ stripeSessions: open(), expireFails, readFails });
    assert.equal(
      await confirmStripeCheckoutSessionClosed({ secretKey: "sk_x", sessionId: "cs_a" }),
      "unconfirmed",
      `expire ${expireFails} / read ${readFails ?? "open"} must not count as closed`,
    );
  }
  assert.equal(await confirmStripeCheckoutSessionClosed({ secretKey: "", sessionId: "cs_a" }), "unconfirmed");
});

// ---------------------------------------------------------------------------
// pay-card route — MODE A (hosted Stripe Checkout)
// ---------------------------------------------------------------------------

test("MODE A (production): one session from a persisted, order-derived body", async () => {
  setEnv(PRODUCTION_STRIPE);
  const state = installBackend();
  const res = await readJson(
    await payCard({ mode: "stripe_checkout", locale: "en" }, { extraHeaders: { "x-forwarded-host": "evil.example" } }),
  );
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body, {
    ok: true,
    checkout_url: "https://checkout.stripe.com/c/pay/cs_test_1",
    session_id: "cs_test_1",
  });
  assert.deepEqual(state.unexpected, []);

  // Cross-tier readiness was proven, the body persisted, THEN Stripe called.
  const ready = callIndex(state, (c) => c.url === `${API}/api/orders/stripe-readiness`);
  const prepare = callIndex(state, (c) => c.url.endsWith("/stripe-session/prepare"));
  const create = callIndex(state, (c) => c.url === STRIPE_SESSIONS);
  assert.ok(ready >= 0 && ready < prepare && prepare < create, "readiness -> prepare -> create");

  const [createCall] = createCalls(state);
  assert.equal(createCall.headers["idempotency-key"], `checkout_session_v2_${CODE}`);
  assert.equal(createCall.body, state.formBody, "Stripe gets the persisted body verbatim");
  const form = new URLSearchParams(createCall.body);
  const holdUnix = Math.floor(Date.parse(state.order.expires_at) / 1000);
  assert.equal(Number(form.get("expires_at")), holdUnix - 60, "expires_at = hold - 60 s");
  assert.equal(form.get("locale"), "zh-HK", "the ORDER's locale wins over the request body's");
  assert.equal(form.get("success_url"), `${SITE}/zh-HK/checkout/${CODE}?session_id={CHECKOUT_SESSION_ID}`);
  assert.equal(form.get("cancel_url"), `${SITE}/zh-HK/checkout/${CODE}`);
  assert.equal(form.get("client_reference_id"), CODE);
  assert.equal(form.get("metadata[order_code]"), CODE);
  assert.equal(form.get("payment_intent_data[metadata][order_code]"), CODE);
  assert.equal(form.get("payment_intent_data[description]"), `Order ${CODE}`);
  assert.equal(form.get("line_items[0][price_data][unit_amount]"), "161500");
  assert.equal(form.get("line_items[0][price_data][currency]"), "hkd");
  assert.equal(form.get("line_items[1][price_data][unit_amount]"), "6000", "PAY-FEE-01 fee line");
  assert.equal(form.get("line_items[2][quantity]"), null);
  assert.equal(state.stored.session_id, "cs_test_1", "the session was bound");
});

test("MODE A: a retry after a dropped Stripe response resends the persisted body even after copy edits", async () => {
  setEnv(PRODUCTION_STRIPE);
  const state = installBackend({ dropNextCreateResponse: true });
  const first = await readJson(await payCard({ mode: "stripe_checkout", locale: "en" }));
  assert.equal(first.status, 502, first.text);
  assert.equal(state.stored.session_id, "", "nothing was bound: the response was lost");
  const originalBody = state.formBody;

  // The operator renames the product and edits the fee label meanwhile.
  state.product = product("Renamed Model");
  state.siteContent = { "checkout.summary.stripeFee": { en: "Card fee (edited)", "zh-HK": "手續費（已修改）" } };

  const second = await readJson(await payCard({ mode: "stripe_checkout", locale: "en" }));
  assert.equal(second.status, 200, second.text);
  assert.equal(second.body.session_id, "cs_test_1", "Stripe replayed the ORIGINAL session");
  const creates = createCalls(state);
  assert.equal(creates.length, 2);
  assert.equal(creates[1].body, creates[0].body, "byte-for-byte identical retry");
  assert.equal(creates[1].body, originalBody);
  assert.doesNotMatch(creates[1].body, /Renamed/);
  assert.equal(Object.keys(state.stripeSessions).length, 1, "exactly one session exists at Stripe");

  // Sanity: the mock really enforces Stripe's parameter check.
  const mismatch = await globalThis.fetch(STRIPE_SESSIONS, {
    method: "POST",
    headers: { "Idempotency-Key": `checkout_session_v2_${CODE}` },
    body: `${originalBody}&x=1`,
  });
  assert.equal(mismatch.status, 400);
});

test("MODE A: a second click reuses the bound session (zero duplicate payable sessions)", async () => {
  setEnv(PRODUCTION_STRIPE);
  const state = installBackend();
  const first = await readJson(await payCard({ mode: "stripe_checkout", locale: "zh-HK" }));
  const second = await readJson(await payCard({ mode: "stripe_checkout", locale: "en" }));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.body.checkout_url, first.body.checkout_url);
  assert.equal(createCalls(state).length, 1, "the second click must not create a session");
  assert.ok(state.calls.some((c) => c.url === `${STRIPE_SESSIONS}/cs_test_1` && c.method === "GET"));
});

test("MODE A: a finished stored session is reported, never replaced", async () => {
  setEnv(PRODUCTION_STRIPE);
  const cases = [
    [{ status: "expired", payment_status: "unpaid", url: null }, "session_expired", /expired/],
    [{ status: "complete", payment_status: "paid", url: null }, "already_paid", /already been paid/],
    [{ status: "complete", payment_status: "unpaid", url: null }, "payment_processing", /processing/],
  ];
  for (const [session, reason, message] of cases) {
    const state = installBackend({
      stored: { session_id: "cs_test_old", checkout_url: "https://checkout.stripe.com/c/pay/cs_test_old" },
      stripeSessions: { cs_test_old: { id: "cs_test_old", ...session } },
    });
    const res = await readJson(await payCard({ mode: "stripe_checkout", locale: "en" }));
    assert.equal(res.status, 409, res.text);
    assert.equal(res.body.reason, reason);
    assert.match(res.body.error, message);
    assert.equal(createCalls(state).length, 0, `${reason}: no new session`);
  }
});

test("MODE A: a cancel-locked order never gets a session", async () => {
  setEnv(PRODUCTION_STRIPE);
  const state = installBackend({ cancelLocked: true });
  const res = await readJson(await payCard({ mode: "stripe_checkout", locale: "en" }));
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.reason, "cancel_locked");
  assert.deepEqual(stripeCalls(state), []);
});

test("MODE A: losing the binding race expires our session and returns the winner's", async () => {
  setEnv(PRODUCTION_STRIPE);
  const winner = { session_id: "cs_test_winner", checkout_url: "https://checkout.stripe.com/c/pay/cs_test_winner" };
  const state = installBackend({
    raceWinner: winner,
    stripeSessions: { cs_test_winner: { id: "cs_test_winner", status: "open", url: winner.checkout_url } },
  });
  const res = await readJson(await payCard({ mode: "stripe_checkout", locale: "en" }));
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.session_id, "cs_test_winner");
  assert.equal(state.stripeSessions.cs_test_1.status, "expired", "the losing session is expired at Stripe");
});

test("MODE A: a hold that went away during creation expires the new session (409)", async () => {
  setEnv(PRODUCTION_STRIPE);
  const state = installBackend({ bindStatus: 409 });
  const res = await readJson(await payCard({ mode: "stripe_checkout", locale: "en" }));
  assert.equal(res.status, 409, res.text);
  assert.equal(state.stripeSessions.cs_test_1.status, "expired");
});

test("MODE A: a transient binding failure keeps the session for the idempotent retry", async () => {
  setEnv(PRODUCTION_STRIPE);
  const state = installBackend({ bindStatus: 503 });
  const res = await readJson(await payCard({ mode: "stripe_checkout", locale: "en" }));
  assert.equal(res.status, 503, res.text);
  assert.equal(state.stripeSessions.cs_test_1.status, "open", "not expired: the retry must get it back");
});

test("MODE A: a too-short or unreadable hold never reaches Stripe", async () => {
  setEnv(PRODUCTION_STRIPE);
  const short = installBackend({ order: cardOrder({ expires_at: new Date((nowSec() + 31 * 60) * 1000).toISOString() }) });
  const res = await readJson(await payCard({ mode: "stripe_checkout", locale: "zh-HK" }));
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.reason, "too_short");
  assert.match(res.body.error, /取消此留貨/);
  assert.equal(createCalls(short).length, 0);

  const broken = installBackend({ order: cardOrder({ expires_at: undefined }) });
  const res2 = await readJson(await payCard({ mode: "stripe_checkout", locale: "en" }));
  assert.equal(res2.status, 503, res2.text);
  assert.equal(createCalls(broken).length, 0);

  // A persisted body whose own expires_at is now too close is not resent.
  const staleBody = new URLSearchParams({ mode: "payment", expires_at: String(nowSec() + 10 * 60) }).toString();
  const stale = installBackend({ formBody: staleBody });
  const res3 = await readJson(await payCard({ mode: "stripe_checkout", locale: "en" }));
  assert.equal(res3.status, 409, res3.text);
  assert.equal(res3.body.reason, "too_short");
  assert.equal(createCalls(stale).length, 0);
});

test("MODE A (production): no session without signing secret, public https URL or a secret Rust shares", async () => {
  const variants = [
    [{ ...PRODUCTION_STRIPE, STRIPE_WEBHOOK_SECRET: "" }, {}],
    [{ ...PRODUCTION_STRIPE, STRIPE_WEBHOOK_SECRET: DEV_FALLBACK_STRIPE_WEBHOOK_SECRET }, {}],
    [PRODUCTION_STRIPE, { settings: { "site.url": "http://shop.storefront.hk" } }],
    [PRODUCTION_STRIPE, { settings: { "site.url": "https://shop.example.com" } }],
    [PRODUCTION_STRIPE, { settings: { "site.url": "https://localhost:3002" } }],
    [PRODUCTION_STRIPE, { settings: { "site.url": "https://192.168.1.1" } }],
    [PRODUCTION_STRIPE, { settings: {} }],
    [PRODUCTION_STRIPE, { settings: { "site.url": "https://shop.test" } }],
    [PRODUCTION_STRIPE, { rustSecret: null }],
    [PRODUCTION_STRIPE, { rustSecret: "whsec_rust_tier_holds_another_secret" }],
    [PRODUCTION_STRIPE, { readinessDown: true }],
  ];
  for (const [env, backend] of variants) {
    resetEnv(env);
    const state = installBackend(backend);
    const res = await readJson(await payCard({ mode: "stripe_checkout", locale: "en" }, { host: "evil.example" }));
    assert.equal(res.status, 503, `${JSON.stringify(backend)} -> ${res.text}`);
    assert.equal(res.body.error, "Card payment gateway is not configured. Please select HK FPS.");
    assert.deepEqual(stripeCalls(state), [], "Stripe is never contacted");
    assert.equal(state.formBody, "", "nothing is persisted");
  }
});

test("MODE A: a Stripe API error is logged server-side and localized for the buyer", async () => {
  setEnv(PRODUCTION_STRIPE);
  installBackend({ createError: true });
  const res = await readJson(await payCard({ mode: "stripe_checkout", locale: "zh-HK" }));
  assert.equal(res.status, 502);
  assert.equal(res.body.error, "未能建立 Stripe 結帳頁面，請稍後再試或聯絡我們。");
  assert.doesNotMatch(res.text, /raw Stripe English/);
  assert.ok(consoleErrors.some((line) => line.includes("raw Stripe English")), "the raw error is logged");
});

// ---------------------------------------------------------------------------
// pay-card route — card-only, MODE B (verify_session) and MODE C (simulated)
// ---------------------------------------------------------------------------

test("every pay-card mode refuses an FPS order with 409 and touches neither Stripe nor the webhook", async () => {
  setEnv(PRODUCTION_STRIPE);
  for (const body of [
    { mode: "stripe_checkout", locale: "en" },
    { mode: "verify_session", sessionId: "cs_test_1", locale: "en" },
    { mode: "direct", locale: "zh-HK", cardholderName: "A", cardNumber: "4242424242424242", expiry: "12/29", cvc: "123" },
  ]) {
    const state = installBackend({ order: cardOrder({ payment_method: "fps" }) });
    const res = await readJson(await payCard(body));
    assert.equal(res.status, 409, `${body.mode}: ${res.text}`);
    assert.equal(
      res.body.error,
      body.locale === "zh-HK"
        ? "此訂單選用香港轉數快 (FPS) 付款，無法使用信用卡結帳。"
        : "This reservation uses HK FPS and cannot be paid by card.",
    );
    assert.deepEqual(stripeCalls(state), []);
    assert.deepEqual(webhookCalls(state), []);
  }
});

test("MODE B: verify_session settles with a valid signature and strips buyer PII", async () => {
  setEnv(PRODUCTION_STRIPE);
  const order = cardOrder();
  const state = installBackend({
    order,
    stripeSessions: {
      cs_test_paid: {
        id: "cs_test_paid",
        status: "complete",
        payment_status: "paid",
        amount_total: order.total_cents,
        currency: "hkd",
        metadata: { order_code: CODE },
        customer_details: { email: BUYER_EMAIL },
      },
    },
  });
  const res = await readJson(await payCard({ mode: "verify_session", sessionId: "cs_test_paid", locale: "en" }));
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body, { ok: true, webhook: { ok: true, idempotent: false, status: "paid" } });
  assert.doesNotMatch(res.text, new RegExp(`${BUYER_EMAIL}|${BUYER_NAME}`));

  const [webhook] = webhookCalls(state);
  const [, t, v1] = webhook.headers["stripe-signature"].match(/^t=(\d+),v1=([0-9a-f]{64})$/);
  assert.ok(Math.abs(Number(t) - nowSec()) <= 5, "signed with the live clock");
  const expected = crypto.createHmac("sha256", STRONG_SECRET).update(`${t}.${webhook.body}`).digest("hex");
  assert.equal(v1, expected, "signed with the configured secret, never the dev key");
  const event = JSON.parse(webhook.body);
  assert.ok(event.id && event.type && event.data.object, "a real Stripe Event envelope");
  assert.equal(event.data.object.payment_status, "paid");
  assert.equal(event.data.object.amount_total, order.total_cents);
});

test("MODE B (production): no usable signing secret fails closed before Stripe", async () => {
  setEnv({ ...PRODUCTION_STRIPE, STRIPE_WEBHOOK_SECRET: DEV_FALLBACK_STRIPE_WEBHOOK_SECRET });
  const state = installBackend();
  const res = await readJson(await payCard({ mode: "verify_session", sessionId: "cs_test_x", locale: "en" }));
  assert.equal(res.status, 503, res.text);
  assert.equal(res.body.error, "Stripe webhook verification is not configured");
  assert.deepEqual(stripeCalls(state), []);
  assert.deepEqual(webhookCalls(state), []);
});

test("MODE C (production without a Stripe key): no simulated card, localized 503", async () => {
  setEnv({ NODE_ENV: "production", STRIPE_WEBHOOK_SECRET: STRONG_SECRET });
  for (const [locale, message] of [
    ["en", "Card payment gateway is not configured. Please select HK FPS."],
    ["zh-HK", "信用卡付款閘道尚未設定，請改用轉數快 (FPS) 付款。"],
  ]) {
    const state = installBackend();
    const res = await readJson(
      await payCard({ mode: "direct", locale, cardholderName: "A", cardNumber: "4242424242424242", expiry: "12/29", cvc: "123" }),
    );
    assert.equal(res.status, 503, res.text);
    assert.equal(res.body.error, message);
    assert.deepEqual(webhookCalls(state), [], "nothing is settled");
  }
});

test("MODE C (local dev): the test card still settles, signed with the dev key, PII stripped", async () => {
  const state = installBackend();
  const res = await readJson(
    await payCard({ mode: "direct", locale: "en", cardholderName: "A", cardNumber: "4242 4242 4242 4242", expiry: "12/29", cvc: "123" }),
  );
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body.webhook, { ok: true, idempotent: false, status: "paid" });
  assert.ok(res.body.order, "the refreshed order is returned");
  assert.doesNotMatch(res.text, new RegExp(`${BUYER_EMAIL}|${BUYER_NAME}`));
  const [webhook] = webhookCalls(state);
  const [, t, v1] = webhook.headers["stripe-signature"].match(/^t=(\d+),v1=([0-9a-f]{64})$/);
  assert.equal(
    v1,
    crypto.createHmac("sha256", DEV_FALLBACK_STRIPE_WEBHOOK_SECRET).update(`${t}.${webhook.body}`).digest("hex"),
  );
  assert.ok(JSON.parse(webhook.body).data.object, "a real Stripe Event envelope, never the flat fixture");

  const declined = installBackend();
  const res2 = await readJson(
    await payCard({ mode: "direct", locale: "en", cardholderName: "A", cardNumber: "4000000000000002", expiry: "12/29", cvc: "123" }),
  );
  assert.equal(res2.status, 402);
  assert.deepEqual(webhookCalls(declined), []);
});

test("MODE C: a refused settlement never echoes the Rust reply's PII", async () => {
  installBackend({
    webhookStatus: 400,
    webhookReply: { error: "payment amount or currency mismatch", customer_email: BUYER_EMAIL },
  });
  const res = await readJson(
    await payCard({ mode: "direct", locale: "en", cardholderName: "A", cardNumber: "4242424242424242", expiry: "12/29", cvc: "123" }),
  );
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { error: "payment amount or currency mismatch" });
});

// ---------------------------------------------------------------------------
// cancel route — lock, confirm the Stripe session is closed, only then release
// ---------------------------------------------------------------------------

const NOW_ISO = () => new Date().toISOString();

test("confirmOrderStripeSessionsClosed bounds the search by the ORDER's creation, never a rolling window", async () => {
  const run = (orderCreatedAtIso) =>
    confirmOrderStripeSessionsClosed({ secretKey: "sk_x", orderCode: CODE, boundSessionId: "", orderCreatedAtIso });
  // A 26-hour-old paid legacy session on a hold created just before it.
  const orderCreated = nowSec() - 26 * 3600 - 30;
  const state = installBackend({
    stripeSessions: {
      cs_old_paid: {
        id: "cs_old_paid",
        status: "complete",
        payment_status: "paid",
        client_reference_id: CODE,
        created: nowSec() - 26 * 3600,
      },
    },
  });
  assert.equal(await run(new Date(orderCreated * 1000).toISOString()), "paid", "never aged out");
  const gtes = listCalls(state).map((c) => Number(new URL(c.url).searchParams.get("created[gte]")));
  assert.ok(gtes.length > 0 && gtes.every((g) => g === orderCreated - 60), "created[gte] = order.created_at - 60 s");

  // Missing or unparsable created_at: fail closed, Stripe is not even listed.
  for (const bad of [undefined, null, "", "not-a-date"]) {
    const none = installBackend({ stripeSessions: {} });
    assert.equal(await run(bad), "unconfirmed", JSON.stringify(bad));
    assert.deepEqual(listCalls(none), []);
  }
  // An epoch-adjacent created_at never produces a negative bound.
  const epoch = installBackend({ stripeSessions: {} });
  assert.equal(await run(new Date(10_000).toISOString()), "expired");
  assert.ok(listCalls(epoch).every((c) => new URL(c.url).searchParams.get("created[gte]") === "0"));
});

const BOUND_ORDER = { session_id: "cs_test_live", checkout_url: "https://checkout.stripe.com/c/pay/cs_test_live" };
const legacy = (overrides = {}) => ({
  cs_legacy_v2: {
    id: "cs_legacy_v2",
    status: "open",
    payment_status: "unpaid",
    client_reference_id: CODE,
    url: "https://checkout.stripe.com/c/pay/cs_legacy_v2",
    ...overrides,
  },
});
const unrelated = {
  cs_other_order: { id: "cs_other_order", status: "open", payment_status: "unpaid", client_reference_id: "ORD-OTHER-1", url: "https://checkout.stripe.com/x" },
};

test("confirmOrderStripeSessionsClosed finds and expires unrecorded sessions by order code (paginated)", async () => {
  const many = {};
  for (let i = 0; i < 5; i += 1) {
    many[`cs_noise_${i}`] = { id: `cs_noise_${i}`, status: "open", client_reference_id: `ORD-N-${i}` };
  }
  const state = installBackend({
    stripeSessions: {
      ...many,
      ...legacy(),
      cs_meta: { id: "cs_meta", status: "open", payment_status: "unpaid", metadata: { order_code: CODE } },
      ...unrelated,
    },
    listPageSize: 2,
  });
  const outcome = await confirmOrderStripeSessionsClosed({ secretKey: "sk_x", orderCode: CODE, boundSessionId: "", orderCreatedAtIso: NOW_ISO() });
  assert.equal(outcome, "expired");
  assert.equal(state.stripeSessions.cs_legacy_v2.status, "expired", "matched by client_reference_id");
  assert.equal(state.stripeSessions.cs_meta.status, "expired", "matched by metadata.order_code");
  assert.equal(state.stripeSessions.cs_other_order.status, "open", "another order's session is untouched");
  assert.ok(listCalls(state).some((c) => new URL(c.url).searchParams.get("starting_after")), "paginated");

  // Fail closed whenever the list cannot be read completely.
  for (const listFails of ["500", "network", "json"]) {
    installBackend({ stripeSessions: legacy(), listFails });
    assert.equal(
      await confirmOrderStripeSessionsClosed({ secretKey: "sk_x", orderCode: CODE, boundSessionId: "", orderCreatedAtIso: NOW_ISO() }),
      "unconfirmed",
      listFails,
    );
  }
  // A legacy session that cannot be expired, or one already paid.
  installBackend({ stripeSessions: legacy(), expireFails: "500", readFails: "500" });
  assert.equal(await confirmOrderStripeSessionsClosed({ secretKey: "sk_x", orderCode: CODE, boundSessionId: "", orderCreatedAtIso: NOW_ISO() }), "unconfirmed");
  installBackend({ stripeSessions: legacy({ status: "complete", payment_status: "paid", url: null }) });
  assert.equal(await confirmOrderStripeSessionsClosed({ secretKey: "sk_x", orderCode: CODE, boundSessionId: "", orderCreatedAtIso: NOW_ISO() }), "paid");
  installBackend({ stripeSessions: legacy({ status: "complete", payment_status: "unpaid", url: null }) });
  assert.equal(
    await confirmOrderStripeSessionsClosed({ secretKey: "sk_x", orderCode: CODE, boundSessionId: "", orderCreatedAtIso: NOW_ISO() }),
    "unconfirmed",
    "a completed session still processing is not closed",
  );
  // No session at all: nothing payable.
  installBackend({ stripeSessions: unrelated });
  assert.equal(await confirmOrderStripeSessionsClosed({ secretKey: "sk_x", orderCode: CODE, boundSessionId: "", orderCreatedAtIso: NOW_ISO() }), "expired");
});

function cancel(locale = "en") {
  return cancelRoute.POST(
    new Request(`http://localhost:3002/api/orders/${CODE}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locale }),
    }),
    { params: Promise.resolve({ code: CODE }) },
  );
}

const openBound = () => ({ cs_test_live: { id: "cs_test_live", status: "open", payment_status: "unpaid", url: BOUND_ORDER.checkout_url } });

test("cancel: lock -> expire the bound session -> mark-closed -> release, in that order", async () => {
  setEnv({ STRIPE_SECRET_KEY: "sk_test_fake_key" });
  const state = installBackend({ stored: BOUND_ORDER, stripeSessions: openBound() });
  const res = await cancel();
  assert.equal(res.status, 200);
  assert.equal(state.order.status, "cancelled");
  assert.equal(state.stripeSessions.cs_test_live.status, "expired");
  const lock = callIndex(state, (c) => c.url.endsWith("/stripe-session/lock-cancel"));
  const expire = callIndex(state, (c) => c.url === `${STRIPE_SESSIONS}/cs_test_live/expire`);
  const marked = callIndex(state, (c) => c.url.endsWith("/stripe-session/mark-closed"));
  const release = callIndex(state, (c) => c.url.endsWith(`/api/orders/${CODE}/cancel`));
  assert.ok(lock === 0 && lock < expire && expire < marked && marked < release, "lock -> expire -> mark-closed -> cancel");
  assert.deepEqual(globalThis.__revalidatePathCalls, [["/", "layout"]]);
});

test("cancel with an EMPTY binding finds the legacy open session at Stripe, expires it, then releases", async () => {
  setEnv({ NODE_ENV: "production", STRIPE_SECRET_KEY: "sk_test_fake_key" });
  const state = installBackend({ stripeSessions: { ...legacy(), ...unrelated } });
  const res = await cancel();
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(state.stripeSessions.cs_legacy_v2.status, "expired");
  assert.equal(state.stripeSessions.cs_other_order.status, "open");
  const list = callIndex(state, (c) => c.url.startsWith(`${STRIPE_SESSIONS}?`) && new URL(c.url).searchParams.get("status") === "open");
  const expire = callIndex(state, (c) => c.url === `${STRIPE_SESSIONS}/cs_legacy_v2/expire`);
  const marked = callIndex(state, (c) => c.url.endsWith("/stripe-session/mark-closed"));
  const release = callIndex(state, (c) => c.url.endsWith(`/api/orders/${CODE}/cancel`));
  assert.ok(list > 0 && list < expire && expire < marked && marked < release, "list -> expire -> mark-closed -> cancel");
  assert.equal(state.order.status, "cancelled");
});

test("cancel with an EMPTY binding refuses when the legacy session is paid or cannot be expired", async () => {
  setEnv({ NODE_ENV: "production", STRIPE_SECRET_KEY: "sk_test_fake_key" });
  const paid = installBackend({ stripeSessions: legacy({ status: "complete", payment_status: "paid", url: null }) });
  const res = await readJson(await cancel());
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, "already_paid");
  assert.deepEqual(cancelCalls(paid), []);
  assert.equal(paid.gatewayClosed, false);

  for (const opts of [{ expireFails: "500", readFails: "500" }, { listFails: "500" }, { listFails: "network" }]) {
    const stuck = installBackend({ stripeSessions: legacy(), ...opts });
    const res2 = await readJson(await cancel());
    assert.equal(res2.status, 502, `${JSON.stringify(opts)}: ${res2.text}`);
    assert.equal(res2.body.code, "stripe_unconfirmed");
    assert.deepEqual(cancelCalls(stuck), [], "Rust /cancel is NOT called");
    assert.equal(stuck.order.status, "reserved", "stock is NOT released");
    assert.equal(stuck.gatewayClosed, false);
  }
});

test("cancel never releases stock when Stripe cannot confirm the bound session is closed", async () => {
  setEnv({ STRIPE_SECRET_KEY: "sk_test_fake_key" });
  for (const [expireFails, readFails] of [["500", "500"], ["network", "network"], ["500", undefined]]) {
    const state = installBackend({ stored: BOUND_ORDER, stripeSessions: openBound(), expireFails, readFails });
    const res = await readJson(await cancel());
    assert.equal(res.status, 502, `${expireFails}/${readFails}: ${res.text}`);
    assert.equal(res.body.code, "stripe_unconfirmed");
    assert.deepEqual(cancelCalls(state), [], "Rust /cancel is NOT called");
    assert.equal(state.order.status, "reserved", "stock is NOT released");
    assert.equal(state.cancelLocked, true, "the lock stays: no new session can appear before the retry");
  }
});

test("cancel refuses to release a hold Stripe reports as paid (409 already_paid)", async () => {
  setEnv({ STRIPE_SECRET_KEY: "sk_test_fake_key" });
  const state = installBackend({
    stored: BOUND_ORDER,
    stripeSessions: { cs_test_live: { id: "cs_test_live", status: "complete", payment_status: "paid" } },
  });
  const res = await readJson(await cancel("zh-HK"));
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, "already_paid");
  assert.match(res.body.error, /已於 Stripe 完成付款/);
  assert.deepEqual(cancelCalls(state), []);
  assert.equal(state.order.status, "reserved");
});

test("cancel fails closed when the lock, the gateway key or mark-closed is unavailable", async () => {
  setEnv({ STRIPE_SECRET_KEY: "sk_test_fake_key" });
  for (const opts of [{ lockStatus: 500 }, { lockThrows: true }]) {
    const state = installBackend({ stored: BOUND_ORDER, stripeSessions: openBound(), ...opts });
    const res = await readJson(await cancel());
    assert.equal(res.status, 503, res.text);
    assert.deepEqual(cancelCalls(state), []);
    assert.deepEqual(stripeCalls(state), []);
  }
  const gone = installBackend({ order: cardOrder({ status: "paid" }) });
  const res = await readJson(await cancel());
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, "not_reserved");
  assert.deepEqual(cancelCalls(gone), []);

  const unmarked = installBackend({ stored: BOUND_ORDER, stripeSessions: openBound(), markClosedStatus: 500 });
  const res2 = await readJson(await cancel());
  assert.equal(res2.status, 503, res2.text);
  assert.equal(res2.body.code, "mark_closed_failed");
  assert.deepEqual(cancelCalls(unmarked), []);

  // No STRIPE_SECRET_KEY: a bound session (anywhere) or ANY card hold in
  // production cannot be confirmed closed, so stock stays held.
  delete process.env.STRIPE_SECRET_KEY;
  const keyless = installBackend({ stored: BOUND_ORDER, stripeSessions: openBound() });
  assert.equal((await readJson(await cancel())).status, 503);
  assert.deepEqual(cancelCalls(keyless), []);
  setEnv({ NODE_ENV: "production" });
  const prodKeyless = installBackend();
  const res3 = await readJson(await cancel());
  assert.equal(res3.status, 503, res3.text);
  assert.equal(res3.body.code, "gateway_unavailable");
  assert.deepEqual(cancelCalls(prodKeyless), []);
});

test("cancel: local dev without Stripe keys (no binding) and FPS holds still cancel", async () => {
  const dev = installBackend();
  assert.equal((await cancel()).status, 200);
  assert.deepEqual(stripeCalls(dev), []);
  assert.equal(dev.gatewayClosed, true, "mark-closed recorded for the Rust gate");
  assert.equal(dev.order.status, "cancelled");

  setEnv({ NODE_ENV: "production", STRIPE_SECRET_KEY: "sk_test_fake_key" });
  const fps = installBackend({ order: cardOrder({ payment_method: "fps" }) });
  assert.equal((await cancel()).status, 200);
  assert.deepEqual(stripeCalls(fps), [], "FPS never touches Stripe");
  assert.equal(fps.order.status, "cancelled");
});

test("cancel and admin release detect a 26-hour-old PAID legacy session (409 already_paid, never expired)", async () => {
  setEnv({ NODE_ENV: "production", STRIPE_SECRET_KEY: "sk_test_fake_key" });
  const oldPaid = () => ({
    order: cardOrder({ created_at: new Date((nowSec() - 26 * 3600 - 30) * 1000).toISOString() }),
    stripeSessions: {
      cs_old_paid: {
        id: "cs_old_paid",
        status: "complete",
        payment_status: "paid",
        client_reference_id: CODE,
        created: nowSec() - 26 * 3600,
      },
    },
  });
  const viaCancel = installBackend(oldPaid());
  const res = await readJson(await cancel());
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, "already_paid");
  assert.deepEqual(cancelCalls(viaCancel), []);
  assert.equal(viaCancel.gatewayClosed, false);
  assert.equal(viaCancel.order.status, "reserved");

  const viaAdmin = installBackend(oldPaid());
  const adminRes = await adminRelease();
  assert.match(decodeURIComponent(adminRes.headers.get("location")), /reports this order as paid/);
  assert.equal(viaAdmin.order.status, "reserved");
  assert.equal(viaAdmin.gatewayClosed, false);
});

test("cancel fails closed (502) when lock-cancel reports no usable created_at for an unbound card hold", async () => {
  setEnv({ NODE_ENV: "production", STRIPE_SECRET_KEY: "sk_test_fake_key" });
  for (const lockCreatedAt of [undefined, "not-a-date", ""]) {
    const state = installBackend({ lockCreatedAt });
    const res = await readJson(await cancel());
    assert.equal(res.status, 502, `${JSON.stringify(lockCreatedAt)}: ${res.text}`);
    assert.equal(res.body.code, "stripe_unconfirmed");
    assert.deepEqual(cancelCalls(state), []);
    assert.deepEqual(listCalls(state), [], "no rolling-window fallback scan");
    assert.equal(state.order.status, "reserved");
  }
});

// ---------------------------------------------------------------------------
// admin release route — the same protocol before the Rust release
// ---------------------------------------------------------------------------

function adminRelease() {
  globalThis.__adminCookie = "operator-session-token";
  const form = new FormData();
  form.set("action", "release");
  return adminOrderRoute.POST(new Request("http://localhost:3002/admin/api/orders/7", { method: "POST", body: form }), {
    params: Promise.resolve({ id: "7" }),
  });
}

const releaseCalls = (state) => state.calls.filter((c) => c.release);

test("admin release of a card hold: lock -> expire at Stripe -> mark-closed -> Rust release", async () => {
  setEnv({ NODE_ENV: "production", STRIPE_SECRET_KEY: "sk_test_fake_key" });
  const state = installBackend({ stored: BOUND_ORDER, stripeSessions: openBound() });
  const res = await adminRelease();
  assert.equal(res.status, 303);
  assert.doesNotMatch(res.headers.get("location"), /error=/);
  assert.equal(state.stripeSessions.cs_test_live.status, "expired");
  const lock = callIndex(state, (c) => c.url.endsWith("/stripe-session/lock-cancel"));
  const marked = callIndex(state, (c) => c.url.endsWith("/stripe-session/mark-closed"));
  const release = callIndex(state, (c) => c.release === true);
  assert.ok(lock > 0 && lock < marked && marked < release, "lock -> mark-closed -> release");
  assert.equal(state.order.status, "cancelled");
});

test("admin release refuses (and keeps stock) when Stripe is unconfirmed, paid or unconfigured", async () => {
  setEnv({ NODE_ENV: "production", STRIPE_SECRET_KEY: "sk_test_fake_key" });
  const cases = [
    [{ stored: BOUND_ORDER, stripeSessions: openBound(), expireFails: "500", readFails: "500" }, /could not confirm/],
    [{ stored: BOUND_ORDER, stripeSessions: { cs_test_live: { id: "cs_test_live", status: "complete", payment_status: "paid" } } }, /reports this order as paid/],
    [{ stripeSessions: legacy({ status: "complete", payment_status: "paid", url: null }) }, /reports this order as paid/],
    [{ stripeSessions: legacy(), listFails: "500" }, /could not confirm/],
    [{ adminListStatus: 500 }, /Could not load the order/],
  ];
  for (const [opts, message] of cases) {
    const state = installBackend(opts);
    const res = await adminRelease();
    assert.equal(res.status, 303);
    const location = decodeURIComponent(res.headers.get("location"));
    assert.match(location, /^\/admin\/orders\?error=/);
    assert.match(location, message);
    assert.deepEqual(releaseCalls(state), [], `${JSON.stringify(opts)}: the Rust release is NOT called`);
    assert.equal(state.order.status, "reserved");
  }
  delete process.env.STRIPE_SECRET_KEY;
  const keyless = installBackend();
  const res = await adminRelease();
  assert.match(decodeURIComponent(res.headers.get("location")), /gateway key is not configured/);
  assert.deepEqual(releaseCalls(keyless), []);
});

test("admin release of an FPS hold goes straight to the Rust release", async () => {
  setEnv({ NODE_ENV: "production", STRIPE_SECRET_KEY: "sk_test_fake_key" });
  const state = installBackend({ order: cardOrder({ payment_method: "fps" }) });
  const res = await adminRelease();
  assert.doesNotMatch(res.headers.get("location"), /error=/);
  assert.deepEqual(stripeCalls(state), []);
  assert.ok(!state.calls.some((c) => c.url.includes("/stripe-session/")), "no lock or mark-closed for FPS");
  assert.equal(releaseCalls(state).length, 1);
});

test("closeCardHoldBeforeRelease reports every failure with the right status", async () => {
  setEnv({ STRIPE_SECRET_KEY: "sk_test_fake_key" });
  const run = () => closeCardHoldBeforeRelease({ apiBase: API, orderCode: CODE, env: process.env });
  installBackend({ lockStatus: 404 });
  assert.deepEqual(await run(), { ok: false, code: "not_found", status: 404 });
  installBackend({ lockStatus: 409 });
  assert.deepEqual(await run(), { ok: false, code: "not_reserved", status: 409 });
  installBackend({ lockStatus: 503 });
  assert.deepEqual(await run(), { ok: false, code: "lock_failed", status: 503 });
  installBackend({ stored: BOUND_ORDER, stripeSessions: openBound() });
  assert.deepEqual(await run(), { ok: true, paymentMethod: "card" });
});

// ---------------------------------------------------------------------------
// webhook proxy route
// ---------------------------------------------------------------------------

function stripeWebhook() {
  return webhookRoute.POST(
    new Request("http://localhost:3002/api/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=00" },
      body: '{"id":"evt_1"}',
    }),
  );
}

test("webhook proxy: an ignored event changes nothing (no revalidation, no receipt work)", async () => {
  const ignored = { ok: true, idempotent: false, ignored: true, status: "ignored", order_code: "", customer_name: "", customer_email: "", locale: "", paid_email_sent: false };
  const state = installBackend({ webhookReply: ignored });
  const res = await readJson(await stripeWebhook());
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, ignored);
  assert.deepEqual(globalThis.__revalidatePathCalls, []);
  assert.equal(state.calls.length, 1, "only the forward to the Rust API");
});

test("webhook proxy: a settlement revalidates and attempts the paid receipt", async () => {
  const state = installBackend();
  const res = await readJson(await stripeWebhook());
  assert.equal(res.status, 200);
  assert.deepEqual(globalThis.__revalidatePathCalls, [["/", "layout"]]);
  assert.ok(state.calls.some((c) => c.url.endsWith("/email-delivery")), "the receipt claim is attempted");
});

test("webhook proxy (production): no usable signing secret fails closed before forwarding", async () => {
  for (const secret of ["", "weak", DEV_FALLBACK_STRIPE_WEBHOOK_SECRET]) {
    resetEnv({ NODE_ENV: "production", STRIPE_WEBHOOK_SECRET: secret });
    const state = installBackend();
    const res = await readJson(await stripeWebhook());
    assert.equal(res.status, 503, res.text);
    assert.deepEqual(state.calls, [], "nothing is forwarded");
  }
  resetEnv({ NODE_ENV: "production", STRIPE_WEBHOOK_SECRET: STRONG_SECRET });
  const state = installBackend();
  assert.equal((await stripeWebhook()).status, 200);
  assert.equal(webhookCalls(state).length, 1);
});

// ---------------------------------------------------------------------------
// Wiring the route harness cannot reach (TSX server/client components) and
// deploy configuration.
// ---------------------------------------------------------------------------

test("checkout page gates both card surfaces on the production readiness helpers", () => {
  const page = fs.readFileSync(path.join(webRoot, "app/[lang]/checkout/[code]/page.tsx"), "utf8");
  assert.match(page, /await isHostedStripeCheckoutReadyLive\(\s*process\.env,\s*config\.siteUrl,\s*getApiBaseUrl\(\),?\s*\)/);
  assert.match(page, /allowSimulatedCard=\{allowSimulatedCardCheckout\(process\.env\)\}/);
  const client = fs.readFileSync(path.join(webRoot, "components/checkout-settlement-client.tsx"), "utf8");
  const unavailable = client.indexOf(") : !allowSimulatedCard ? (");
  const form = client.indexOf("<form onSubmit={handleCardPayment}");
  assert.ok(unavailable > 0 && unavailable < form, "the no-gateway alert precedes the test-card form");
  assert.match(client.slice(unavailable, form), /role="alert"/);
  assert.doesNotMatch(client, /use the card form below|請使用下方信用卡表格/);
});

test("deploy hook: stop api+web BEFORE migration 0014 snapshots legacy holds, then start the new stack", () => {
  const vps = fs.readFileSync(path.join(repoRoot, "scripts/vps.mjs"), "utf8");
  const start = vps.indexOf("function buildDeploySteps()");
  const end = vps.indexOf("function buildHookScript()");
  assert.ok(start > 0 && end > start);
  // Only the executed command strings (comments stripped), in order.
  const steps = vps
    .slice(start, end)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith('"') || line.startsWith("`"));
  const at = (needle) => {
    const i = steps.findIndex((line) => line.includes(needle));
    assert.ok(i >= 0, `deploy step missing: ${needle}`);
    return i;
  };
  const db = at("docker compose up -d db");
  const ready = at("pg_isready");
  const build = at("docker compose build api web");
  const stop = at("docker compose stop web api");
  const first = at("0008_payment_email_session_hardening.sql");
  const legacy = at("0014_stripe_checkout_session.sql");
  const uploads = at("docker cp storefront-v2-web-1");
  const up = steps.findIndex((line) => /^"docker compose up -d"/.test(line));
  const caddy = at("docker compose restart caddy");
  assert.ok(db < ready && ready < build, "database ready, then images pre-built");
  assert.ok(build < stop, "images are built while the old stack still serves");
  assert.ok(stop < first && stop < legacy, "no writer can create a hold while 0008..0014 run");
  assert.ok(legacy < uploads && uploads < up && up < caddy, "migrate -> uploads -> start -> caddy");
  assert.equal(steps.filter((line) => line.includes("--build")).length, 0, "no rebuild after the snapshot");
});

test("deploy config: 35-minute hold, migration 0014 everywhere, test webhooks only in CI", () => {
  const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");
  const compose = read("docker-compose.yml");
  assert.match(compose, /CARD_RESERVATION_TTL_MINS: \$\{CARD_RESERVATION_TTL_MINS:-35\}/);
  assert.doesNotMatch(compose, /ALLOW_TEST_STRIPE_WEBHOOK/, "never enabled in the deployable stack");
  assert.match(read(".env.example"), /^CARD_RESERVATION_TTL_MINS=35$/m);
  const vps = read("scripts/vps.mjs");
  assert.equal((vps.match(/0014_stripe_checkout_session\.sql/g) ?? []).length, 2, "deploy + reset-db");
  const ci = read(".github/workflows/ci.yml");
  assert.match(ci, /for f in api\/migrations\/\*\.sql; do/);
  assert.match(ci, /ALLOW_TEST_STRIPE_WEBHOOK: "true"/);
  const migration = read("api/migrations/0014_stripe_checkout_session.sql");
  for (const column of ["stripe_checkout_session_id", "stripe_checkout_url", "stripe_checkout_form_body", "stripe_checkout_cancel_locked"]) {
    assert.match(migration, new RegExp(`ADD COLUMN IF NOT EXISTS ${column} `));
  }
});
