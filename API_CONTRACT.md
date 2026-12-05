# Rust Backend API Contract (`lamp-api`)

This document specifies the HTTP/JSON interface exposed by the Rust (`axum` + `sqlx` + PostgreSQL) backend in `api/src/`. Any frontend or client must integrate strictly through these endpoints and environment variables.

## 1. Public Storefront & Availability Endpoints

### `GET /health`
- **Response `200 OK`**: `{"status": "ok", "stripe_webhook_configured": true | false}` — `stripe_webhook_configured` (a non-secret boolean) says whether this API holds a usable `STRIPE_WEBHOOK_SECRET` (>= 16 bytes, and not the published dev key unless `ALLOW_TEST_STRIPE_WEBHOOK=true`). It is informational: the web tier's production gate is the cryptographic `POST /api/orders/stripe-readiness` check below.

### `GET /api/catalogue`
Returns all active products (`WHERE active = TRUE`) with their locale-keyed copy, verified reference prices, numbered drop pieces, and total drop piece count (`COUNT(*) FROM pieces`). Contains **zero** stock fields.
- **`additional_images` (string[], migration `0013_product_additional_images.sql`):** an ordered list of extra gallery photograph URLs per SKU, appended after `image_day_url` and `image_lit_url` on the PDP multi-photo gallery (`MEDIA-02`). Always present as an array (`[]` when the operator has not added extra photos); blank entries are filtered and duplicates removed on save.
- **Response `200 OK`**:
  ```json
  {
    "total_pieces": 16,
    "products": [
      {
        "slug": "panthella-160-v3-beige",
        "brand": "Louis Poulsen",
        "model": "Panthella 160 V3 Portable",
        "price_cents": 161500,
        "family": "panthella-160-portable",
        "active": true,
        "art_variant": "dome",
        "art_hue": 35,
        "image_day_url": "/demo-assets/panthella-160-v3-beige.png",
        "image_lit_url": "/demo-assets/panthella-160-v3-beige.png",
        "additional_images": [],
        "designer": "Verner Panton",
        "design_year": "1971",
        "dimensions": "Ø 160 × H 238 mm",
        "light_source": "2700K Integrated LED · 2.5W · Stepless / 3-Step Dimmer",
        "content": {
          "en": {
            "colourway": "Beige",
            "heritage": "...",
            "electrical": "..."
          },
          "zh-HK": {
            "model_alt": "Panthella 160 V3 便攜檯燈",
            "colourway": "米色",
            "heritage": "...",
            "electrical": "..."
          }
        },
        "reference_price": {
          "min_price_cents": 190000,
          "max_price_cents": 280000,
          "source_name": "MyConcept Hong Kong",
          "source_url": "https://...",
          "checked_on": "2026-10-12"
        },
        "pieces": [1, 2],
        "units_in_drop": 2
      }
    ]
  }
  ```
  - Note: Newly created products may have `pieces: []` (`units_in_drop: 0`), `reference_price: null`, and empty/partial `content: {}`. The frontend must render those gracefully without throwing.
  - `art_variant` is one of `"dome" | "shades" | "shades-tall" | "piano" | "none"`.

### `GET /api/products`
Live stock channel (`Cache-Control: no-store`). Automatically sweeps expired reservations before reading.
- **Response `200 OK`**:
  ```json
  [
    {
      "id": 1,
      "slug": "panthella-160-v3-beige",
      "brand": "Louis Poulsen",
      "model": "Panthella 160 V3 Portable",
      "price_cents": 161500,
      "stock_total": 2,
      "stock_reserved": 0,
      "stock_quarantined": 0,
      "created_at": "2026-10-15T00:40:36.044132Z"
    }
  ]
  ```
  - Saleable availability for a SKU is `stock_total - stock_reserved - stock_quarantined`.

### `GET /api/site-content`
Locale-keyed company and editorial copy (`site_content` table).
- **Response `200 OK`**:
  ```json
  {
    "content": {
      "hero.eyebrow": { "en": "...", "zh-HK": "..." },
      "hero.lead": { "en": "...", "zh-HK": "..." }
    }
  }
  ```
  - Template placeholders `{brand}`, `{pieces}`, and `{subject}` are interpolated by the caller.

### `GET /api/settings`
Public runtime overrides (`settings` table), restricted to the 23 whitelisted company keys (`PUBLIC_SETTING_KEYS` in `api/src/content.rs`; anything else is skipped and logged):
`brand.name`, `brand.name_native`, `brand.logo_url`, `brand.logo_dark_url`, `brand.footer_logo_url`, `brand.footer_logo_dark_url`, `brand.favicon_url`, `site.url`, `contact.whatsapp`, `contact.email`, `contact.facebook`, `contact.instagram`, `contact.carousell`, `analytics.ga_measurement_id`, `analytics.gsc_verification`, `currency`, `payment.fps_id`, `payment.fps_account_name`, `payment.fps_qr_url`, `payment.card_enabled`, `payment.stripe_fee_percent`, `payment.stripe_fee_fixed`, `stage.lit_chrome_enabled`.
- **Response `200 OK`**: Flat JSON map `{"brand.name": "...", "currency": "HKD", "payment.fps_id": "...", "payment.card_enabled": "true", "payment.stripe_fee_percent": "3.4", "payment.stripe_fee_fixed": "2.35", "stage.lit_chrome_enabled": "false"}`.
- Resolution order (`CONFIG-01`): `settings` override (where empty string `""` on an optional key means explicitly OFF) -> `NEXT_PUBLIC_*` environment variable -> code default (`currency` defaults to `"HKD"`).
- **Dark-mode warm glow & Kelvin overlay toggle (`stage.lit_chrome_enabled`, boolean, default `false`):**
  - Controls whether `LampStage` renders the 2700K radial halo (`.halo-2700k`), warm gradient wash (`.warm-photo-cast`), and top-right Kelvin indicator on Hero and thumbnail images in dark mode. Real Daylight ↔ Nocturne photo cross-fade stays active regardless of this setting.
  - Resolution order (`CONFIG-01`): `settings` override (`"true"` / `"false"` / `""` = explicit OFF) -> `NEXT_PUBLIC_LIT_CHROME_ENABLED` -> code default `false`. Save-time validation accepts only `true`/`false`/blank.
- **Card (Stripe) checkout master switch (`payment.card_enabled`, boolean):**
  - The stored value is the string `"true"` or `"false"`; an **empty string `""` is the explicit OFF state** (presence-wins — it is never reinterpreted as "fall back to the env default", so an operator's grey-out survives a restart/redeploy).
  - Resolution order (`CONFIG-01`): `settings` override -> `CARD_CHECKOUT_ENABLED`, then `NEXT_PUBLIC_CARD_CHECKOUT_ENABLED` -> code default `true` (enabled).
  - An unset/blank env var yields the code default; a non-boolean override value is warned about once and falls back to the env/code default.
  - The storefront reads this to render the Card option as a **greyed-out, disabled** control and force FPS-only mode; the API enforces it authoritatively on reservation (see `POST /api/orders/reserve`).
- **Stripe commission keys (`PAY-FEE-01`, presence wins):**
  - `payment.stripe_fee_percent` — card commission rate as a decimal percentage string (`"3.4"` = `340` bps, `"3.45"` = `345` bps), capped at `50` (`5000` bps); default `3.4`. API env default: `STRIPE_FEE_PERCENT`, then `NEXT_PUBLIC_STRIPE_FEE_PERCENT`.
  - `payment.stripe_fee_fixed` — fixed per-charge commission in the store currency as a decimal amount string (`"2.35"` = `235` cents), capped at `10000.00`; default `2.35`. API env default: `STRIPE_FEE_FIXED`, then `NEXT_PUBLIC_STRIPE_FEE_FIXED`.
  - **Presence-wins OFF (`CONFIG-01`):** a `settings` row that is present with `""` (or `"0"` / `"0.00"`) is the explicit OFF state — the fee is waived (`HK$0`, the buyer pays exactly the subtotal) and the storefront hides the fee notice. An ABSENT row follows the env/default layers; a malformed or out-of-range value falls back to the default with a one-time warning instead of pricing orders at a nonsense rate.

---

## 2. Public Checkout, Order & Payment Webhook Endpoints

### `POST /api/orders/reserve`
Atomically reserves stock (`35 minutes` for `"card"`, `24 hours` for `"fps"`) using the authoritative database price (`products.price_cents`) across 1 to N distinct SKUs (`CART-01`, `order_items` table).
- **Why the card hold defaults to 35 minutes (`CARD_RESERVATION_TTL_MINS`)**: Stripe refuses a Checkout Session `expires_at` less than 30 minutes after creation. The web tier sets the session's `expires_at` to `order.expires_at - 60 s` and refuses to open a session unless that is still at least 30 min 30 s away, so the hosted Stripe page always dies strictly BEFORE the stock hold. 35 = the 30-minute Stripe minimum + a 5-minute buffer for the buyer to click through (a buyer who waits longer than ~3.5 minutes is asked to cancel and reserve again, or pay by FPS).
- **Idempotency (one order per pay tap)**: an optional `idempotency_key` (body field, <= 128 chars after trimming, NUL-free) or `Idempotency-Key` HTTP header (fallback when the body carries none) identifies ONE pay attempt. Replaying a known key returns the FIRST order unchanged — same `order_code`, no second stock hold — even across concurrent retries (the `orders.idempotency_key` UNIQUE constraint picks one winner), including the race where the retry arrives while the first attempt is still taking the LAST unit in stock: the insufficient-stock refusal is re-checked against the key before it is returned. Blank/absent keys mean no idempotency (legacy clients).
- **Request JSON**:
  ```json
  {
    "items": [
      { "slug": "panthella-160-v3-beige", "quantity": 1 },
      { "slug": "ph-2-1-table-chrome", "quantity": 1 }
    ],
    "payment_method": "card",
    "customer_name": "Chan Tai Man",
    "customer_email": "chan@example.com",
    "customer_phone": "85291234567",
    "delivery_address": "Central, Hong Kong",
    "locale": "en",
    "idempotency_key": "pay-attempt-0001",
    "expected_total_cents": 906600
  }
  ```
  *(Single-SKU `slug` + `quantity` fields are also accepted for backward compatibility. `locale` is `"en"` | `"zh-HK"` (LANG-01) and defaults to `"en"`; `idempotency_key` is optional.)*
- **Commission pass-through (`PAY-FEE-01`)**: the gross-up is `gross = ceil((subtotal + fixed) * 10000 / (10000 - bps))`, `fee = roundUpToWholeDollar(gross - subtotal)`. Worked example at the default `3.4%` + `HK$2.35`: subtotal `161500` -> gross `167428` -> raw fee `5928` -> **fee `6000` (`+HK$60`)** -> **total `167500` (`HK$1,675`)**; `payment_method: "fps"` -> fee `0`, total `161500`. All arithmetic is integer/BigInt — never floating point. The server computes the card commission and persists the split — `subtotal_cents` (goods, accumulated from the locked `products.price_cents`), `payment_fee_cents` (Option A **true gross-up**, rounded **up to the nearest whole dollar**) and `total_cents = subtotal_cents + payment_fee_cents` (enforced by the `orders_total_equals_subtotal_plus_fee` CHECK from migration `0011`). `payment_method: "fps"` always yields `payment_fee_cents = 0`. The rate/fixed component come from the `payment.stripe_fee_percent` / `payment.stripe_fee_fixed` settings (see `GET /api/settings`), so an operator change applies to the next reservation with no deploy.
- **Price-change detection (`CART-01` + `PAY-FEE-01`)**: the optional `expected_total_cents` field is the payable total the customer last SAW (subtotal **plus** the disclosed card fee, i.e. the number the cart drawer / PDP express checkout displayed). It is compared against the AUTHORITATIVE `total_cents`; a mismatch answers `409` with the current total instead of silently charging a different amount.
- **Response `200 OK`**:
  ```json
  {
    "id": 1,
    "order_code": "ORD-1760500000000-1",
    "product_id": 1,
    "product_slug": "panthella-160-v3-beige",
    "quantity": 2,
    "unit_price_cents": 161500,
    "subtotal_cents": 875500,
    "payment_fee_cents": 31100,
    "total_cents": 906600,
    "currency": "HKD",
    "payment_method": "card",
    "locale": "en",
    "status": "reserved",
    "customer_name": "Chan Tai Man",
    "customer_email": "chan@example.com",
    "expires_at": "2026-10-15T06:30:00Z",
    "created_at": "2026-10-15T06:00:00Z",
    "items": [
      {
        "product_id": 1,
        "product_slug": "panthella-160-v3-beige",
        "quantity": 1,
        "unit_price_cents": 161500,
        "line_total_cents": 161500
      },
      {
        "product_id": 6,
        "product_slug": "ph-2-1-table-chrome",
        "quantity": 1,
        "unit_price_cents": 714000,
        "line_total_cents": 714000
      }
    ],
    "idempotent_replay": false
  }
  ```
  *(`idempotent_replay` is `false` on a fresh insert and `true` when this answer REPLAYS an earlier attempt loaded by `idempotency_key` — the web tier must not dispatch a second reservation email for a replay.)*
- **Card checkout disabled (`payment.card_enabled`, CARD-TOGGLE-01)**: when the resolved `payment.card_enabled` value is `false`/`""` and the request's `payment_method` is `"card"`, the reservation is refused with `409 Conflict` and body `{"error":"card checkout is currently disabled — please select FPS"}`. The check runs **inside the reservation transaction, before any product row is locked or stock is held** — a refused card attempt consumes no stock and FPS reservations are unaffected. `idempotency_key` replays of an existing order still return that order unchanged (the switch only gates NEW card reservations).
- **Error Responses**: `400` validation error, `404` product not found/inactive, `409` `{"error": "insufficient stock available"}`, `409` `{"error":"card checkout is currently disabled — please select FPS"}`.

### `GET /api/orders/{order_code}`
Sweeps expired holds and returns public order status (`Cache-Control: no-store`, no PII) including all line items (`items`).
- **Response `200 OK`**:
  ```json
  {
    "order_code": "ORD-1760500000000-1",
    "product_slug": "panthella-160-v3-beige",
    "quantity": 2,
    "unit_price_cents": 161500,
    "subtotal_cents": 875500,
    "payment_fee_cents": 31100,
    "total_cents": 906600,
    "currency": "HKD",
    "payment_method": "card",
    "locale": "en",
    "status": "reserved",
    "fps_reference": "",
    "expires_at": "2026-10-15T06:30:00Z",
    "created_at": "2026-10-15T06:00:00Z",
    "items": [
      {
        "product_id": 1,
        "product_slug": "panthella-160-v3-beige",
        "quantity": 1,
        "unit_price_cents": 161500,
        "line_total_cents": 161500
      },
      {
        "product_id": 6,
        "product_slug": "ph-2-1-table-chrome",
        "quantity": 1,
        "unit_price_cents": 714000,
        "line_total_cents": 714000
      }
    ]
  }
  ```

### `POST /api/orders/{order_code}/submit-fps`
Allows a customer with an FPS reservation to submit their bank transfer reference (`{"fps_reference": "..."}`). Returns `200 OK` `PublicOrderStatus`.

### `POST /api/orders/{order_code}/cancel`
Allows a customer with an unpaid `reserved` order to self-cancel the hold (freeing `stock_reserved` immediately so they can switch payment methods or release the piece). Returns `200 OK` `PublicOrderStatus`.

### `POST /api/orders/{order_code}/email-delivery`
Paid-email delivery ledger: the web tier reports every paid-confirmation email outcome here so sends are deduplicated and failures stay visible. The ledger separates RECOVERABLE claim state (`paid_email_claimed_at`, "a send is in flight") from CONFIRMED delivery (`paid_email_sent_at`, "the customer WAS told") — a claim is a 2-minute lease on the one send, never proof of delivery. Optional body field `kind` names which email the outcome belongs to: `"reservation"` (the hold confirmation) vs `"paid"` (the paid receipt, the default). Four call shapes share this endpoint (response is always `{"ok": true, "paid_email_sent": <post-update paid_email_sent_at IS NOT NULL>, "claimed": <did THIS call win the claim>}`):
- **Atomic claim** — Body `{"claim": true, "sent": false}`: atomically wins THE one paid-email send, only for a `paid`/`fulfilled` order whose `paid_email_sent_at IS NULL` and whose claim is free (never taken, or the 2-minute lease expired). Exactly one caller ever gets `{"claimed": true, "paid_email_sent": false}` — a won claim reports `paid_email_sent: false` because claiming is not delivery; every other caller (lease held, already sent, or an unpaid order) gets `{"claimed": false, "paid_email_sent": <current state>}`. Automatic send paths claim BEFORE dispatching (and release the claim on ANY post-claim failure) so concurrent settlements can never double-send and a crashed dispatcher cannot block the receipt past the lease.
- **Reservation outcome** — Body `{"sent": true, "kind": "reservation"}`: the hold-confirmation email was delivered — clears `email_last_error` ONLY. It never touches `paid_email_sent_at` or the paid claim, even on a later-settled order.
- **Paid success stamp** — Body `{"sent": true}` (or `"kind": "paid"`): stamps `paid_email_sent_at` (COALESCE'd — a repeat can never move the FIRST delivery moment), releases the claim and clears `email_last_error`. Stamped ONLY when the order is `paid`/`fulfilled`: an outcome reported for a `reserved` order never marks the PAID email as sent.
- **Failure release** — Body `{"sent": false, "error": "..."}` (no claim): an attempt failed after claiming (or a manual re-send failed later) — RELEASES the claim (`paid_email_claimed_at = NULL`) and stores `email_last_error`, so a retry or the admin "re-send receipt" can still reach the customer. An already-confirmed `paid_email_sent_at` is NEVER wiped by a later failed re-send.

`404` for an unknown order code; `400` for a NUL byte or > 2000-char error note.

`404` for an unknown order code; `400` for a NUL byte or > 2000-char error note.

### Fee split on every order surface (`PAY-FEE-01`)
`POST /api/orders/reserve`, `GET /api/orders/{order_code}` and the admin order rows all carry `subtotal_cents` and `payment_fee_cents` alongside `total_cents`, and `total_cents = subtotal_cents + payment_fee_cents` always holds. The web tier re-derives `subtotal_cents = total_cents - payment_fee_cents` for orders created before migration `0011` (legacy rows have `payment_fee_cents = 0`), so the cart drawer, PDP express checkout, checkout waiting/settled panels, receipt emails and the operator ledger render one identical breakdown: `Subtotal` / `Stripe Card Processing Fee` (or `Waived (HK$0 via FPS)` / `免手續費（轉數快 HK$0）`) / `Total Payable`.

### `/api/orders/{order_code}/stripe-session` family (server-side only)
The at-most-one hosted Stripe Checkout Session of a card order (migration `0014`: `orders.stripe_checkout_session_id` / `stripe_checkout_url` (`''` until bound), `stripe_checkout_form_body` (`''` until prepared), `stripe_checkout_cancel_locked`, `stripe_checkout_gateway_closed` and `stripe_checkout_legacy_untracked` (all `FALSE`; the last is set ONCE, by the migration's first run, on card holds already `reserved` before the rollout — replays never flag new orders)). Called only by the web tier over the private network (Caddy never routes it); none of these columns appears on the public `GET /api/orders/{order_code}`.
- `GET /stripe-session` -> `200 OK` `{"order_code": "ORD-…", "session_id": "" | "cs_…", "checkout_url": "" | "https://…", "bound": false, "cancel_locked": false | true}`; unknown order `404`.
- `POST /stripe-session/prepare` body `{"form_body": "<application/x-www-form-urlencoded>"}` (non-empty printable ASCII, <= 64 KiB, else `400`) persists the EXACT Checkout Session creation body BEFORE Stripe is called. First writer wins (`… WHERE status = 'reserved' AND payment_method = 'card' AND expires_at > now() AND NOT stripe_checkout_cancel_locked AND stripe_checkout_form_body = '' AND stripe_checkout_session_id = ''`) -> `{"order_code", "form_body", "prepared": true, "session_id": "", "checkout_url": ""}`; every later call returns the ALREADY-PERSISTED `form_body` with `"prepared": false` (plus any bound `session_id` / `checkout_url`). Cancel-locked -> `409` `{"error":"stripe checkout is locked for cancellation"}`; not a live reserved card hold -> `409` `{"error":"order is not a reserved card order"}`.
- `POST /stripe-session` body `{"session_id": "cs_…", "checkout_url": "https://…"}` (`cs_` + `[A-Za-z0-9_]`, <= 255 bytes; `https://` URL <= 2048 bytes, else `400`) binds the created session. First writer wins (`… AND stripe_checkout_session_id = '' AND expires_at > now() AND NOT stripe_checkout_cancel_locked`) -> `"bound": true`; any later or concurrent writer gets the ALREADY-STORED session back with `"bound": false` (the web tier then expires its own redundant session at Stripe). Cancel-locked -> `409` (lock message above); not a live reserved card hold without a session -> `409` `{"error":"order is not a reserved card order"}`.
- `POST /stripe-session/lock-cancel` (step 1 of a customer cancellation): under `FOR UPDATE` after the stale-reservation sweep, a `reserved` card order gets `stripe_checkout_cancel_locked = TRUE` (permanently: no session can be prepared or bound for it again) -> `{"ok": true, "order_code", "payment_method": "card", "status": "reserved", "session_id": "" | "cs_…", "created_at": "<RFC 3339>"}`; an FPS order is reported with `"session_id": ""` and nothing locked. `created_at` is the order's own creation instant — the lower bound of the web tier's Stripe search for an unbound hold. Not reserved -> `409` `{"error":"order is not reserved"}`; unknown -> `404`. Idempotent, so a cancellation can simply be retried.
- `POST /stripe-session/mark-closed` (step 2 of a card-hold release): under `FOR UPDATE`, a `reserved` CARD order that is already cancel-locked gets `stripe_checkout_gateway_closed = TRUE` -> `200 OK` `{"ok": true}`; anything else -> `409` `{"error":"order is not a cancel-locked reserved card order"}`; unknown -> `404`. The web tier calls it only after Stripe confirmed every session of the order closed.
- **Stock-release gate (enforced in Rust):** customer `POST /api/orders/{code}/cancel` and admin `POST /api/admin/orders/{id}/release` of ANY card hold answer `409` `{"error":"card hold must be locked and confirmed closed at stripe before releasing stock"}` (stock and status untouched, nothing audited) until BOTH `stripe_checkout_cancel_locked` and `stripe_checkout_gateway_closed` are `TRUE` — independent of whether a webhook secret is configured. The only bypass is explicit test mode (`ALLOW_TEST_STRIPE_WEBHOOK=true`) for a hold with no bound session, no prepared body and no legacy flag. FPS holds are never gated.
- **Legacy pre-rollout card holds:** a `stripe_checkout_legacy_untracked` hold is NOT auto-expired by the stale-reservation sweep once its deadline passes — it stays `reserved` (units held) until its gateway closure is confirmed (`lock-cancel` + `mark-closed`, both allowed on such a lapsed hold), after which the next sweep, the customer cancel or the admin release frees its units.
- **Web-tier session creation** (`pay-card`, `mode: "stripe_checkout"`): reuse the bound session if any (open -> same hosted URL; paid -> `409` "already paid"; expired -> `409` "cancel this hold and reserve again"; cancel-locked -> `409`). Otherwise build the body from the order (its locale, `expires_at = order.expires_at - 60 s`, item snapshot, fee line, canonical return URL), persist it via `prepare`, and send the PERSISTED body verbatim under `Idempotency-Key: checkout_session_v2_<order_code>` — the same key the pre-hardening release used, so a pre-rollout session is replayed (or refused on parameter mismatch) rather than duplicated, and a retry after a dropped Stripe response is byte-identical even after a catalogue, fee-label or `site.url` edit. The persisted body's own `expires_at` must still be 30 min 30 s – 24 h - 60 s away, otherwise `409` (cancel and reserve again). Only a BOUND session's URL is ever handed to a buyer.
- **Web-tier release protocol** (shared by the customer `POST /api/orders/{code}/cancel` web route and the admin "Release hold" action): `lock-cancel` first (failure -> nothing else happens, `503`; not reserved -> `409`). For a CARD hold, every Stripe session of the order must then be confirmed closed: the bound one (`POST /v1/checkout/sessions/{id}/expire`, re-read on any doubt), or — with no binding — every OPEN session found by listing Stripe (`GET /v1/checkout/sessions?status=open&limit=100&created[gte]=<order.created_at - 60 s>`, paginated via `starting_after`) whose `client_reference_id` or `metadata.order_code` is the order, plus the same scan of COMPLETE sessions (paid -> refused). The search is bounded by the ORDER's creation (from `lock-cancel`), never a rolling window, so a paid session can never age out of reconciliation; a missing or unparsable `created_at` fails closed (`502`). Outcomes: paid/complete -> `409` `code: "already_paid"`; any list/expire failure -> `502` `code: "stripe_unconfirmed"`; no `STRIPE_SECRET_KEY` in production (or with a bound session) -> `503` `code: "gateway_unavailable"` (local dev without keys and without a binding skips the Stripe check). Then `mark-closed` (failure -> `503`), and only then the Rust `/cancel` / admin `/release`. A failed attempt leaves the hold reserved and locked; retrying is safe.

### `POST /api/orders/stripe-readiness` (server-side only)
Cryptographic cross-tier webhook-secret check. The web tier signs the probe body `{"probe":"stripe_readiness"}` with ITS `STRIPE_WEBHOOK_SECRET` (`Stripe-Signature: t=<now>,v1=<hmac>`); this endpoint verifies it with the exact settlement-path verifier (same secret resolution, 300 s replay window).
- `200 OK` `{"ok": true, "stripe_webhook_configured": true}` only when both tiers hold the SAME usable secret (non-dev unless `ALLOW_TEST_STRIPE_WEBHOOK=true`); `503` `{"error":"stripe webhook not configured"}` when this API has no usable secret; `401` `{"error":"invalid stripe signature"}` for a missing, stale or mismatched signature; `400` `{"error":"invalid readiness probe"}` for any other body.
- In production the web tier opens a hosted Stripe Checkout Session — and renders the Stripe button — only after this answers `200` (2 s timeout; any failure = not ready).

### `POST /api/webhooks/stripe`
Payment settlement authority (`PAY-01`). Requires header `Stripe-Signature: t=<unix_ts>,v1=<hex_hmac_sha256>` signed with `STRIPE_WEBHOOK_SECRET` over `<unix_ts>.<raw_body>`.
- Accepts either a standard Stripe Event envelope (`id`, `type`, `data.object` with `metadata.order_code` (or `client_reference_id`) and `currency`) Only real Stripe Event envelopes are accepted in production. The flat local/CI fixture (`event_id`, `event_type`, `order_code`, `amount_cents`, `currency`, settling on `amount_cents`) and the published dev secret `whsec_test_secret_0123456789abcdef` are accepted ONLY when `ALLOW_TEST_STRIPE_WEBHOOK=true` (default OFF, independent of every other setting, never set in `docker-compose.yml`); otherwise a flat body is `400` `{"error":"invalid stripe payload"}` and the dev secret leaves the webhook unconfigured (`503`). The web tier's own `/api/webhooks/stripe` proxy likewise answers `503` in production when it has no usable signing secret.
- **Event-specific payment proof (envelopes)** — only money actually TAKEN settles, on the taken amount only:
  - `checkout.session.completed` / `checkout.session.async_payment_succeeded`: `payment_status` must be a string; `"paid"` settles on `amount_total`; any other status (`"unpaid"`, `"no_payment_required"`) is ignored (delayed methods complete unpaid and settle later via `checkout.session.async_payment_succeeded`).
  - `payment_intent.succeeded`: `status` must be a string; `"succeeded"` settles on `amount_received` (never the intended `amount`); anything else is ignored.
  - `charge.succeeded`: `paid` and `captured` must be booleans; only `paid && captured` settles (an authorization is not a capture), on `amount_captured` (never `amount`).
  - A missing / malformed proof field, order code, amount or currency on a settlement type is `400` `{"error":"invalid stripe payload"}`.
- **Card orders only:** a verified settlement for an order whose `payment_method` is not `"card"` is `400` `{"error":"order does not use card payment"}` — refused before `payment_events` or stock are touched (FPS settles only through the operator's bank-transfer confirmation).
- **Replay window:** the signed `t=` must be an integer within `300` seconds of the server clock (past or future); a stale or future-dated signature is `401` `{"error":"invalid stripe signature"}` and never reaches the database.
- **Response `200 OK`**: `{"ok": true, "idempotent": false, "status": "paid", "order_code": "ORD-…", "customer_name": "…", "customer_email": "…", "locale": "en", "paid_email_sent": false}` — the metadata tells the web tier whom to email, in which language, and whether the paid-confirmation email is already recorded as delivered (`paid_email_sent`).
- **Verified non-settlement events** (e.g. `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.created`, `checkout.session.expired`, or `checkout.session.completed` with `payment_status` other than `"paid"`) are acknowledged `200 OK` with `{"ok": true, "idempotent": false, "ignored": true, "status": "ignored", "order_code": "", "customer_name": "", "customer_email": "", "locale": "", "paid_email_sent": false}` so Stripe stops retrying them; they never open a transaction and never touch `orders`, `products` or `payment_events`. The `ignored` field is omitted from settlement responses. Every other verified event type is ignored the same way.

---

## 3. Admin Authentication & CRUD Endpoints (`/api/admin/*`)

All non-`GET` requests under `/api/admin/*` require header `X-Requested-With: XMLHttpRequest` (or any non-empty value). All routes except `/api/admin/login` require cookie `admin_session=<signed_token>`.

- `POST /api/admin/login` — Body: `{"username": "...", "password": "..."}` -> `200 OK` `{"ok": true}` + `Set-Cookie: admin_session=...; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`
- `POST /api/admin/logout` -> `200 OK` `{"ok": true}` + `Set-Cookie: admin_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` (clears the cookie). SERVER-SIDE revocation: the token's SHA-256 is recorded in `revoked_admin_sessions` (never the token itself) and `require_admin` refuses the token from that moment on — a stolen cookie dies at logout, not at `exp`. The revocation check FAILS CLOSED: any database error (including a missing `revoked_admin_sessions` table) answers `503` instead of letting a possibly-revoked session through.
- Session token claims: `{"sub": <username>, "exp": <unix seconds>, "jti": <timestamp-micros hex + counter>}` — the `jti` makes every login token unique even within the same second (two logins never share one token or one revocation-ledger row); tokens minted before `jti` remain valid until their own `exp`.
- `GET /api/admin/whoami` -> `200 OK` `{"username": "..."}`
- `GET /api/admin/products` -> `200 OK` `AdminProduct[]` (all products, active & inactive)
- `POST /api/admin/products` -> Create product (`slug`, `brand`, `model`, `price_cents`, `family`, `art_variant`, `art_hue`, `active`)
- `GET /api/admin/products/{id}` -> `200 OK` `AdminProductFull` (complete product aggregate including `stock_total`, `stock_reserved`, `stock_quarantined`, `image_day_url`, `image_lit_url`, `additional_images`, `designer`, `design_year`, `dimensions`, `light_source`, `content`, `reference_price`, `pieces`, `version_hash` — works for both active and inactive products)
  - `additional_images: string[]` (migration `0013`) is the ordered extra-photo list (`[]` when unset). It participates in `version_hash`, so a stale-tab save that changes it is rejected with `409` like any other field, and `POST /api/admin/products/{id}/clone` copies it.
- `PUT /api/admin/products/{id}` -> Partial product update (accepts `additional_images` alongside the product scalars; NUL bytes are rejected, blank URLs dropped and duplicates collapsed, preserving the operator's order)
- `PUT /api/admin/products/{id}/full` -> Atomic full-product save (product fields + `additional_images` + optional `stock_total`/`stock_quarantined` + `content` map + `reference_price` upsert/null-delete in one transaction)
- `POST /api/admin/products/{id}/clone` -> 1-click duplicate of product `#id` (copies specs, media URLs including `additional_images`, reference price, and bilingual copy into a new inactive SKU) -> `200 OK` `AdminProductFull`
- `POST /api/admin/products/{id}/inspect-quarantine` -> Body `{"action": "restock" | "write_off", "quantity": 1}` -> resolves quarantined units after physical inspection -> `200 OK` `AdminProductFull`
- `PUT /api/admin/product-content` -> Upsert `(product_id, locale, field, value)`
- `PUT / DELETE /api/admin/reference-prices/{product_id}` -> Upsert or delete reference price
- `POST /api/admin/pieces`, `PATCH / DELETE /api/admin/pieces/{piece_no}` -> Create, reassign (`{"product_id": N}`), or delete a numbered piece
- `PUT /api/admin/site-content`, `DELETE /api/admin/site-content/{key}/{locale}` -> Upsert or delete site copy
- `PUT / DELETE /api/admin/settings/{key}` -> Upsert (`{"value": "..."}`) or delete runtime setting override
- `GET /api/admin/orders` -> Last 200 orders newest-first
- `POST /api/admin/orders/{id}/confirm-fps` -> Body `{"fps_reference": "..."}` (marks `reserved` FPS order `paid` or `expired` FPS order `late_payment_review`)
- `POST /api/admin/orders/{id}/fulfil` -> Marks a `paid` order `fulfilled`
- `POST /api/admin/orders/{id}/release` -> Releases an unpaid `reserved` order (`cancelled`, returns `stock_reserved`)
- `POST /api/admin/orders/{id}/quarantine-return` -> Marks a `paid`/`fulfilled` order `returned_quarantined` and increments both `stock_total` and `stock_quarantined`
- `GET /api/admin/audit-log` -> Last 200 audit log entries newest-first

---

## 4. Zero-Stock Product Reservation Endpoints (`RSV-01`)

A sold-through SKU remains reservable as an inquiry: the customer leaves contact details and the operator works the request by hand, so no stock is ever oversold and no reservation holds live units. Money is never taken from the client — there is no price field on this flow; the inquiry snapshots the product title only, and the console re-joins the live price. Rows live in `reservation_requests` (migration `0015_reservation_requests.sql`): `CREATE TABLE IF NOT EXISTS` (idempotent replay) with `request_code TEXT NOT NULL UNIQUE` minted server-side as `'RSV-' || lpad(nextval('reservation_request_code_seq')::text, 6, '0')` (the customer never picks the code), `product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE RESTRICT`, `quantity INTEGER CHECK (quantity >= 1 AND quantity <= 20)`, `locale CHECK (locale IN ('en', 'zh-HK')) DEFAULT 'en'`, `preferred_contact CHECK (preferred_contact IN ('', 'whatsapp', 'email', 'phone'))`, `status CHECK (status IN ('new', 'contacted', 'quoted', 'converted', 'closed')) DEFAULT 'new'` (`new -> contacted -> quoted -> converted | closed`), a `reservation_requests_contact_required` CHECK requiring a non-blank `customer_email` or a non-blank `customer_phone`, the delivery ledger columns (`operator_notified_at` TIMESTAMPTZ, `operator_notify_error`, `client_emailed_at`), `created_at` / `updated_at`, plus `idx_reservation_requests_status_created` on `(status, created_at DESC)` and `idx_reservation_requests_product_id` on `(product_id)`. `product_slug` / `product_title` are snapshots taken at inquiry time (an admin slug rename cascades onto `product_slug`, but the title stays the title the customer asked about). `operator_notified_at` is first-writer-wins (`COALESCE`), so a retried notification never rewrites when the operator was first told, and `operator_notify_error` keeps the last failure reason for the console.

### `POST /api/reservations`

Records a zero-stock reservation inquiry. Check order: honeypot -> validation -> rate limit -> pool -> product lookup -> localized title snapshot -> insert.
- **Request JSON**: `{"product_slug": "...", "quantity": 1, "locale": "en", "customer_name": "...", "customer_email": "...", "customer_phone": "...", "preferred_contact": "", "notes": "", "website": ""}`. `quantity` defaults to `1`, `locale` to `"en"` (`"en" | "zh-HK"`), and the optional contact fields default to `""` so a minimal inquiry (`product_slug` + `customer_name` + one contact method) deserializes.
- **Validation (pure, before any DB work, `400` `{"error": "..."}`)**: `product_slug` required, NUL-free, <= 128 chars; `quantity` 1..=20; `locale` `"en" | "zh-HK"`; `customer_name` required (non-blank after trim), NUL-free, <= 200 chars (free text — CJK, punctuation and spaces are all legal); `customer_email` NUL-free, <= 254 chars, and — when actually typed — must be a valid address (the shared `is_valid_email` rule, see `contact.email` below); `customer_phone` NUL-free, <= 64 chars, and — when actually typed — phone-shaped (>= 6 ASCII digits, only `+`, `-`, space, `(`, `)`, `.` besides digits, deliberately looser than the HK money-path rule). The contact pair is required: both blank answers `400` `{"error":"please provide an email address or phone/WhatsApp number"}` (the migration's `reservation_requests_contact_required` CHECK is the second line of defence). `preferred_contact` must be `"" | "whatsapp" | "email" | "phone"`; `notes` NUL-free, <= 2000 chars. Malformed JSON answers `400` `{"error":"invalid JSON body"}`.
- **Honeypot (bot trap, checked BEFORE validation and BEFORE the rate limiter)**: `website` is invisible to humans; a filled value gets a fake `201` (`id: 0`, `request_code: "RSV-000000"`, `honeypot: true`) **without** a DB write and **without** consuming the caller's rate-limit quota (the quota itself is abuse surface a bot must not be able to burn for a whole network).
- **Rate limit (sliding window per client IP, 5 per 10 minutes by default)**: identity comes from `cf-connecting-ip`, else the first `x-forwarded-for` entry, else `x-real-ip`, else `"unknown"` (trimmed and truncated to 128 chars so a junk header cannot mint a megabyte key). A saturated window answers `429` `{"error":"too many reservation requests; please try again shortly"}` before any product lookup. The limiter's map is hard-capped (`MAX_TRACKED_IPS = 1024`): stale buckets are evicted at most once per second and only once the map is at the cap, and fresh identities past the cap collapse onto the single shared `"__overflow__"` bucket (which shares the same 5-per-window quota), so `hits.len()` NEVER exceeds `MAX_TRACKED_IPS + 1` even under a flood of fresh keys inside one window.
- **Product lookup**: the slug must name an `active = TRUE` product, else `404` `{"error":"product not found"}`. The `product_title` snapshot is `model_alt` (non-Latin locales) when present, else `products.model`, with a non-empty `colourway` appended as ` — {colourway}`.
- **Response `201 Created`** (`Cache-Control: no-store`): `{"id": 1, "request_code": "RSV-000001", "product_id": 1, "product_slug": "...", "product_title": "...", "quantity": 1, "locale": "en", "customer_name": "...", "customer_email": "...", "customer_phone": "...", "preferred_contact": "", "notes": "", "status": "new", "admin_notes": "", "operator_notified_at": null, "operator_notify_error": "", "client_emailed_at": null, "created_at": "2026-10-15T00:40:36.044132Z", "updated_at": "2026-10-15T00:40:36.044132Z", "honeypot": false}`. Query failures are logged and mapped to the generic `503` body (never the raw driver error).

### `POST /api/reservations/{code}/notification`

The web tier reports the delivery outcome of operator/client notifications for one inquiry. Every field is optional — a report touches only what it carries (and always bumps `updated_at`).
- **Request JSON**: `{"operator_notified": true, "operator_notify_error": "", "client_emailed": true}`. `operator_notified: true` stamps the first-writer-wins timestamp (`COALESCE(operator_notified_at, now())`) and clears any earlier failure; `operator_notified: false` keeps the timestamp and records the failure reason in `operator_notify_error`; `client_emailed: true` stamps `client_emailed_at` the same way.
- **Validation (before any DB work)**: a blank `{code}` answers `400` `{"error":"request_code is required"}`; an `operator_notify_error` carrying a NUL byte or > 2000 chars answers `400`.
- **Response `200 OK`**: `{"ok": true, "request_code": "RSV-000001", "operator_notified_at": null, "operator_notify_error": "", "client_emailed_at": null}` (post-update ledger state). Unknown code: `404` `{"error":"reservation request not found"}`. Database failures: `503`.

### `GET /api/admin/reservations` (requires `require_admin`)

The console triage queue: per-status counts plus the newest inquiries (`ORDER BY created_at DESC, id DESC LIMIT 200`, live data, `Cache-Control: no-store`).
- **Query**: `?status=` is optional — `"all"` or blank means every status; anything else must name a real status (`new | contacted | quoted | converted | closed`), else `400` `{"error":"status must be one of new, contacted, quoted, converted, closed"}` (validated before any DB work).
- **Response `200 OK`**: `{"new_count": 1, "counts": {"all": 1, "new": 1, "contacted": 0, "quoted": 0, "converted": 0, "closed": 0}, "reservations": [{"id": 1, "request_code": "RSV-000001", "product_id": 1, "product_slug": "...", "product_title": "...", "product_brand": "...", "product_model": "...", "product_price_cents": 161500, "product_image_day_url": "...", "product_image_lit_url": "...", "quantity": 1, "locale": "en", "customer_name": "...", "customer_email": "...", "customer_phone": "...", "preferred_contact": "", "notes": "", "status": "new", "admin_notes": "", "operator_notified_at": null, "operator_notify_error": "", "client_emailed_at": null, "created_at": "2026-10-15T00:40:36.044132Z", "updated_at": "2026-10-15T00:40:36.044132Z"}]}`. Each row is the full inquiry plus the live product enrichment (`LEFT JOIN products`: `product_brand`, `product_model`, `product_price_cents`, `product_image_day_url`, `product_image_lit_url`, `NULL`-tolerant) so the console renders without a second round trip. Database failures: `503`.

### `PATCH /api/admin/reservations/{id}` (requires `require_admin`, `401` when unauthenticated)

Triages one inquiry. The status move and/or the operator note are written together with the `audit_log` row in ONE transaction (accountability is part of the mutation, not a follow-up); the row is locked first (`FOR UPDATE`) so a concurrent triage cannot interleave.
- **Request JSON**: `{"status": "contacted", "admin_notes": "..."}`. At least one field must be present — an empty patch answers `400` `{"error":"no fields to update"}` instead of fabricating an audit row for a mutation that changed nothing.
- **Validation (before any DB work)**: `id < 1` answers `400` `{"error":"invalid reservation id"}`; `status`, when present, must be one of `new, contacted, quoted, converted, closed`; `admin_notes`, when present, must be NUL-free and <= 4000 chars. `COALESCE` on the bound optionals: `null` leaves the column untouched while `""` really clears the note.
- **Response `200 OK`**: the enriched `AdminReservation` row (same shape as the `reservations[]` entries in `GET /api/admin/reservations`), re-read inside the same transaction after the `audit_log` insert (`detail`: `{"request_code", "before_status", "after_status", "admin_notes_changed"}`). Unknown id: `404` `{"error":"reservation request not found"}`. Database failures: `503`.

### `contact.email` validation (operator notification address)

`contact.email` is the operator notification address for reservation requests (a `PUBLIC_SETTING_KEYS` entry, editable in `/admin/settings`; the web tier resolves the destination as `contact.email` Admin Setting -> `OPERATOR_NOTIFY_EMAIL` -> `SMTP_USER` — `OPERATOR_NOTIFY_EMAIL` is wired into the `web` service in `docker-compose.yml` and documented in `.env.example` / `web/.env.example`, and an empty value for all three means no operator notification is sent). Save-time validation (`PUT /api/admin/settings/contact.email`, before any write): an empty/blank value is the explicit OFF state (no operator notifications) and is accepted; a non-empty value must satisfy the shared `is_valid_email` rule or it answers `400` `{"error":"contact.email must be a valid email address"}` so an operator can never be notified at a dead mailbox. The rule: the trimmed value is non-empty, NUL-free and whitespace-free, contains exactly one `@`, the local part is non-empty and neither starts/ends with `.` nor contains `..`, the domain is dotted (`a@com` is refused), no domain label is empty or hyphen-edged, and the final TLD label is at least 2 ASCII alphabetic characters (`a@b.c` and `a@b.c0m` are refused while `a@b.co` passes). The same `is_valid_email` rule validates `customer_email` on `POST /api/reservations`.
