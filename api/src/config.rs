//! Runtime configuration knobs (ENV-01): every deployable scalar comes from
//! the environment with a safe default, never an inline literal. An invalid or
//! unparseable value logs a warning and falls back to the default rather than
//! failing boot.
//!
//! The parsing/clamping rules live in pure functions so they are unit-testable
//! without touching process environment (which would race across parallel
//! tests).

use std::sync::Once;

use axum::http::HeaderValue;
use tracing::warn;

/// Default allowed browser origin: the local web app during development.
pub const DEFAULT_CORS_ORIGIN: &str = "http://localhost:3000";

/// Default Postgres pool size.
pub const DEFAULT_POOL_SIZE: u32 = 5;

/// Minimum accepted `SESSION_SECRET` length in bytes. HMAC-SHA256 accepts any
/// key length, but the cookie signature is the only thing standing between a
/// forger and the admin console, so a brute-forceable short secret disables
/// sessions entirely instead of half-protecting them.
pub const MIN_SESSION_SECRET_BYTES: usize = 32;

/// Default for the admin session cookie's `Secure` flag: ON. The cookie is a
/// bearer credential; over plain HTTP any on-path observer can steal it.
pub const DEFAULT_SESSION_COOKIE_SECURE: bool = true;

// Compile-time pin (assertions on constants belong in const context): the
// session cookie's `Secure` flag defaults ON. Flipping that default OFF must
// be a deliberate, visible edit — the cookie is a bearer credential.
const _: () = assert!(DEFAULT_SESSION_COOKIE_SECURE);

/// Pool size bounds: a pool of 0 stalls every request; an unbounded pool
/// exhausts Postgres connections under load.
pub const MIN_POOL_SIZE: u32 = 1;
pub const MAX_POOL_SIZE: u32 = 64;

/// Default locale set (LOCALE-01, LOCALE-02): the supported pair. The API-side
/// mirror of the web tier's `NEXT_PUBLIC_LOCALES`, used to validate admin
/// content writes (`product_content`/`site_content`).
pub const DEFAULT_LOCALES: &[&str] = &["en", "zh-HK"];

// Warn-once guards. These knobs are read from REQUEST paths (admin write
// validation, the per-mutation webhook, the money path below), unlike the
// boot-only knobs above: warn-and-fallback on every call would print a line
// per admin write for one boot-time misconfiguration. The first call (boot,
// see `main`) warns; later calls fall back silently — the fallback itself
// never changes.
static LOCALES_WARN: Once = Once::new();
static REVALIDATE_URL_WARN: Once = Once::new();
static REVALIDATE_SECRET_WARN: Once = Once::new();
static CARD_TTL_WARN: Once = Once::new();
static FPS_TTL_WARN: Once = Once::new();
static WEBHOOK_SECRET_WARN: Once = Once::new();
static CURRENCY_WARN: Once = Once::new();
static STRIPE_FEE_WARN: Once = Once::new();
static CARD_ENABLED_WARN: Once = Once::new();

/// Resolves `CORS_ORIGIN`, the single allowed browser origin for the API.
/// Invalid values warn and fall back to [`DEFAULT_CORS_ORIGIN`].
pub fn cors_origin() -> HeaderValue {
    match std::env::var("CORS_ORIGIN") {
        Ok(raw) => match parse_cors_origin(&raw) {
            Some(origin) => origin,
            None => {
                warn!(value = %raw, "CORS_ORIGIN is not a valid origin; using default");
                default_cors_origin()
            }
        },
        Err(_) => default_cors_origin(),
    }
}

/// Resolves `MAX_POOL_CONNECTIONS`, the Postgres pool size (default
/// [`DEFAULT_POOL_SIZE`], clamped to [`MIN_POOL_SIZE`]..=[`MAX_POOL_SIZE`]).
pub fn max_pool_connections() -> u32 {
    match std::env::var("MAX_POOL_CONNECTIONS") {
        Ok(raw) => match raw.trim().parse::<u32>() {
            Ok(requested) => {
                let size = clamp_pool_size(requested);
                if size != requested {
                    warn!(
                        requested,
                        size, "MAX_POOL_CONNECTIONS out of range; clamped"
                    );
                }
                size
            }
            Err(_) => {
                warn!(value = %raw, "MAX_POOL_CONNECTIONS is not an integer; using default");
                DEFAULT_POOL_SIZE
            }
        },
        Err(_) => DEFAULT_POOL_SIZE,
    }
}

fn default_cors_origin() -> HeaderValue {
    HeaderValue::from_static(DEFAULT_CORS_ORIGIN)
}

/// Resolves `SESSION_SECRET`, the HMAC key for admin session cookies
/// (ADMIN-01). Trimmed value must be at least [`MIN_SESSION_SECRET_BYTES`]
/// bytes; missing or weak values return `None` and warn (admin login then
/// reports 503) rather than signing cookies under a guessable key. The secret
/// value itself is never logged — only its length.
pub fn session_secret() -> Option<Vec<u8>> {
    match std::env::var("SESSION_SECRET") {
        Ok(raw) => match parse_session_secret(&raw) {
            Some(secret) => Some(secret),
            None => {
                warn!(
                    len = raw.trim().len(),
                    "SESSION_SECRET is under 32 bytes; admin sessions disabled"
                );
                None
            }
        },
        Err(_) => {
            warn!("SESSION_SECRET not set; admin sessions disabled");
            None
        }
    }
}

/// Resolves `SESSION_COOKIE_SECURE`: whether the admin session cookie carries
/// the `Secure` flag. Defaults to [`DEFAULT_SESSION_COOKIE_SECURE`] (ON);
/// `SESSION_COOKIE_SECURE=false` exists for plain-HTTP local dev. An
/// unparseable value warns and falls back to the default.
pub fn session_cookie_secure() -> bool {
    match std::env::var("SESSION_COOKIE_SECURE") {
        Ok(raw) => match parse_bool(&raw) {
            Some(value) => value,
            None => {
                warn!(value = %raw, "SESSION_COOKIE_SECURE is not a boolean; using default");
                DEFAULT_SESSION_COOKIE_SECURE
            }
        },
        Err(_) => DEFAULT_SESSION_COOKIE_SECURE,
    }
}

/// Pure parse for [`session_secret`]: trimmed, at least
/// [`MIN_SESSION_SECRET_BYTES`] bytes, returned as raw key bytes.
fn parse_session_secret(raw: &str) -> Option<Vec<u8>> {
    let raw = raw.trim();
    (raw.len() >= MIN_SESSION_SECRET_BYTES).then(|| raw.as_bytes().to_vec())
}

/// Pure parse for [`session_cookie_secure`] and future boolean knobs.
fn parse_bool(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" | "on" => Some(true),
        "false" | "0" | "no" | "off" => Some(false),
        _ => None,
    }
}

/// Pure parse for [`cors_origin`]: after trimming, the value must be non-empty,
/// contain no whitespace and look like an absolute origin
/// (`scheme://host[:port]`), and be a legal HTTP header value.
fn parse_cors_origin(raw: &str) -> Option<HeaderValue> {
    let raw = raw.trim();
    if raw.is_empty() || raw.contains(char::is_whitespace) {
        return None;
    }
    // Origin only: `scheme://host[:port]`. A value carrying a path, query or
    // fragment (e.g. `https://shop.example.com/api`) is not an origin and
    // must not be silently used as one.
    let (scheme, authority) = raw.split_once("://")?;
    let valid_scheme = !scheme.is_empty()
        && scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'));
    let valid_authority = !authority.is_empty() && !authority.contains(['/', '?', '#']);
    if !valid_scheme || !valid_authority {
        return None;
    }
    HeaderValue::try_from(raw).ok()
}

/// Pure clamp for [`max_pool_connections`].
fn clamp_pool_size(n: u32) -> u32 {
    n.clamp(MIN_POOL_SIZE, MAX_POOL_SIZE)
}

/// Resolves `LOCALES`, the configured locale pair (LOCALE-01/02): the
/// API-side mirror of the web tier's `NEXT_PUBLIC_LOCALES`. Exactly TWO
/// distinct BCP-47-style tags (see [`valid_locale_tag`], mirroring web
/// `parseLocales`), comma-separated, either order. Anything else — one tag,
/// three tags, duplicates, malformed tags — poisons the whole value
/// (warn-once) and falls back to [`DEFAULT_LOCALES`]: a locale set the web
/// tier never serves would strand content rows no route renders.
pub fn locales() -> Vec<String> {
    match std::env::var("LOCALES") {
        Ok(raw) => match parse_locales(&raw) {
            Some(locales) => locales,
            None => {
                LOCALES_WARN.call_once(|| {
                    warn!(
                        "LOCALES must be exactly two distinct locale tags (e.g. en,zh-HK); using default"
                    );
                });
                default_locales()
            }
        },
        Err(_) => default_locales(),
    }
}

fn default_locales() -> Vec<String> {
    DEFAULT_LOCALES.iter().map(|s| (*s).to_string()).collect()
}

/// Pure parse for [`locales`]: the pair mirror of web `parseLocales` —
/// exactly two distinct BCP-47-style tags. One bad entry rejects the value.
fn parse_locales(raw: &str) -> Option<Vec<String>> {
    let parts: Vec<String> = raw
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(str::to_string)
        .collect();
    if parts.len() != 2 {
        return None;
    }
    if !parts.iter().all(|p| valid_locale_tag(p)) {
        return None;
    }
    if parts[0] == parts[1] {
        return None;
    }
    Some(parts)
}

/// One BCP-47-style locale tag, mirroring the web tier's `LOCALE_PATTERN`
/// (`[a-z]{2,3}(-[A-Za-z0-9]{2,8})*`): 2-3 lowercase letters, then
/// `-`-separated alphanumeric subtags of 2-8 chars each (e.g. `en`,
/// `zh-HK`, `zh-Hant-HK`).
fn valid_locale_tag(tag: &str) -> bool {
    let mut parts = tag.split('-');
    let primary = match parts.next() {
        Some(primary) => primary,
        None => return false,
    };
    let primary_len = primary.chars().count();
    if !(2..=3).contains(&primary_len) || !primary.chars().all(|c| c.is_ascii_lowercase()) {
        return false;
    }
    for subtag in parts {
        let len = subtag.chars().count();
        if !(2..=8).contains(&len) || !subtag.chars().all(|c| c.is_ascii_alphanumeric()) {
            return false;
        }
    }
    true
}

/// Resolves `REVALIDATE_URL`, the on-demand revalidation webhook target
/// (commitment 5b). Unset = webhook off (a silent, supported state). Set but
/// not an absolute `http://` URL (this includes `https://`) = warn-once and
/// webhook off: the webhook client is a bare hyper HTTP/1 client with no TLS
/// stack, and the web tier runs next to the API over plain HTTP.
pub fn revalidate_url() -> Option<String> {
    match std::env::var("REVALIDATE_URL") {
        Ok(raw) => match parse_revalidate_url(&raw) {
            Some(url) => Some(url),
            None => {
                REVALIDATE_URL_WARN.call_once(|| {
                    warn!(
                        "REVALIDATE_URL must be an absolute http:// URL (the webhook client has no TLS); revalidation webhook disabled"
                    );
                });
                None
            }
        },
        Err(_) => None,
    }
}

/// Default reservation window for a card payment: the gateway confirms (or
/// does not) within minutes, so a reservation held much longer would hide
/// units from buyers on the strength of a payment nobody completed. The 35
/// minutes deliberately outlive the hosted Stripe Checkout Session (which the
/// web tier expires at ~31 minutes, Stripe's minimum being 30), so a buyer who
/// pays on the last second of the session still lands on a live hold instead
/// of a `late_payment_review`.
pub const DEFAULT_CARD_RESERVATION_TTL_MINS: i64 = 35;

/// Reservation-window bounds for [`card_reservation_ttl_mins`]: 0 (or less)
/// would expire the reservation before the checkout even completes; past a
/// day the reservation stops being a reservation and becomes hidden stock.
pub const MIN_CARD_RESERVATION_TTL_MINS: i64 = 1;
pub const MAX_CARD_RESERVATION_TTL_MINS: i64 = 1440;

/// Default reservation window for an FPS transfer: a human-initiated bank
/// payment needs a day to arrive.
pub const DEFAULT_FPS_RESERVATION_TTL_HOURS: i64 = 24;

/// Reservation-window bounds for [`fps_reservation_ttl_hours`] (1 hour .. 1
/// week) — same reasoning as the card bounds, scaled to manual transfers.
pub const MIN_FPS_RESERVATION_TTL_HOURS: i64 = 1;
pub const MAX_FPS_RESERVATION_TTL_HOURS: i64 = 168;

/// Minimum accepted `STRIPE_WEBHOOK_SECRET` length in bytes. The webhook is
/// the payment authority (PAY-01): a brute-forceable signing key would let
/// anyone mint "payment received" events, so a short secret disables the
/// endpoint (503) instead of half-authenticating it.
pub const MIN_STRIPE_WEBHOOK_SECRET_BYTES: usize = 16;

/// The PUBLISHED local/CI signing key the web tier falls back to outside
/// production (`web/lib/stripe-checkout.ts`). It is in the repository, so it
/// authenticates nothing: unless test webhooks are explicitly allowed
/// ([`allow_test_stripe_webhook`], OFF by default) a webhook secret equal to
/// it is refused like a missing one.
pub const DEV_STRIPE_WEBHOOK_SECRET: &str = "whsec_test_secret_0123456789abcdef";

/// Default currency when neither the `settings` override nor the env knob
/// names one (HKD: the storefront's founding market).
pub const DEFAULT_CURRENCY: &str = "HKD";

/// Default Stripe card commission, in basis points (3.40%). The commission is
/// passed through to the buyer on card orders (Option A true gross-up): the
/// storefront absorbs 0% of the gateway fee and the order total carries it.
/// Expressing the rate in basis points keeps the whole computation in integer
/// cents (0001 rule: money is never a float).
pub const DEFAULT_STRIPE_FEE_BPS: i64 = 340;

/// Default Stripe per-charge fixed component, in integer cents (HK$2.35): the
/// gateway charges a fixed amount per authorization on top of the percentage.
pub const DEFAULT_STRIPE_FEE_FIXED_CENTS: i64 = 235;

/// Upper bound for the admin-set commission rate, in basis points (50.00%). A
/// fee at or above 100% makes the gross-up unsolvable, and anything past half
/// the order value is a configuration mistake the operator must not be able to
/// save (it would price the goods out of the storefront).
pub const MAX_STRIPE_FEE_BPS: i64 = 5_000;

/// Upper bound for the admin-set per-charge fixed fee, in integer cents
/// (HK$10,000.00) — same reasoning as [`MAX_STRIPE_FEE_BPS`].
pub const MAX_STRIPE_FEE_FIXED_CENTS: i64 = 1_000_000;

/// Resolves `CARD_RESERVATION_TTL_MINS`: how long a card reservation is held
/// before it lapses (default [`DEFAULT_CARD_RESERVATION_TTL_MINS`], clamped
/// to [`MIN_CARD_RESERVATION_TTL_MINS`]..=[`MAX_CARD_RESERVATION_TTL_MINS`]).
pub fn card_reservation_ttl_mins() -> i64 {
    match std::env::var("CARD_RESERVATION_TTL_MINS") {
        Ok(raw) => match raw.trim().parse::<i64>() {
            Ok(requested) => {
                let mins = clamp_card_reservation_ttl_mins(requested);
                if mins != requested {
                    CARD_TTL_WARN.call_once(|| {
                        warn!(
                            requested,
                            mins, "CARD_RESERVATION_TTL_MINS out of range; clamped"
                        )
                    });
                }
                mins
            }
            Err(_) => {
                CARD_TTL_WARN.call_once(|| {
                    warn!("CARD_RESERVATION_TTL_MINS is not an integer; using default")
                });
                DEFAULT_CARD_RESERVATION_TTL_MINS
            }
        },
        Err(_) => DEFAULT_CARD_RESERVATION_TTL_MINS,
    }
}

/// Resolves `FPS_RESERVATION_TTL_HOURS`: how long an FPS reservation is held
/// before it lapses (default [`DEFAULT_FPS_RESERVATION_TTL_HOURS`], clamped
/// to [`MIN_FPS_RESERVATION_TTL_HOURS`]..=[`MAX_FPS_RESERVATION_TTL_HOURS`]).
pub fn fps_reservation_ttl_hours() -> i64 {
    match std::env::var("FPS_RESERVATION_TTL_HOURS") {
        Ok(raw) => match raw.trim().parse::<i64>() {
            Ok(requested) => {
                let hours = clamp_fps_reservation_ttl_hours(requested);
                if hours != requested {
                    FPS_TTL_WARN.call_once(|| {
                        warn!(
                            requested,
                            hours, "FPS_RESERVATION_TTL_HOURS out of range; clamped"
                        )
                    });
                }
                hours
            }
            Err(_) => {
                FPS_TTL_WARN.call_once(|| {
                    warn!("FPS_RESERVATION_TTL_HOURS is not an integer; using default")
                });
                DEFAULT_FPS_RESERVATION_TTL_HOURS
            }
        },
        Err(_) => DEFAULT_FPS_RESERVATION_TTL_HOURS,
    }
}

/// Resolves `STRIPE_WEBHOOK_SECRET`, the HMAC key for `Stripe-Signature`
/// verification (PAY-01). Trimmed value must be at least
/// [`MIN_STRIPE_WEBHOOK_SECRET_BYTES`] bytes; missing or weak values return
/// `None` (the webhook then reports 503) rather than accepting events under a
/// guessable key. Unless [`allow_test_stripe_webhook`] is explicitly ON, the
/// published [`DEV_STRIPE_WEBHOOK_SECRET`] is refused as well. The secret
/// value itself is never logged — only its length.
pub fn stripe_webhook_secret() -> Option<Vec<u8>> {
    match std::env::var("STRIPE_WEBHOOK_SECRET") {
        Ok(raw) => {
            let require_non_dev_secret = !allow_test_stripe_webhook();
            match parse_stripe_webhook_secret_for_mode(&raw, require_non_dev_secret) {
                Some(secret) => Some(secret),
                None if parse_webhook_secret(&raw).is_some() => {
                    WEBHOOK_SECRET_WARN.call_once(|| {
                        warn!(
                            "STRIPE_WEBHOOK_SECRET is the published development key and \
                             ALLOW_TEST_STRIPE_WEBHOOK is not \"true\"; stripe webhook disabled"
                        )
                    });
                    None
                }
                None => {
                    WEBHOOK_SECRET_WARN.call_once(|| {
                        warn!(
                            len = raw.trim().len(),
                            "STRIPE_WEBHOOK_SECRET is under 16 bytes; stripe webhook disabled"
                        )
                    });
                    None
                }
            }
        }
        Err(_) => {
            WEBHOOK_SECRET_WARN
                .call_once(|| warn!("STRIPE_WEBHOOK_SECRET not set; stripe webhook disabled"));
            None
        }
    }
}

/// Resolves `default_currency()`, the fallback currency for new orders when
/// the `settings` table carries no `currency` override: `CURRENCY` first,
/// then the web tier's `NEXT_PUBLIC_CURRENCY`, then [`DEFAULT_CURRENCY`].
/// Only a valid ISO 4217 alpha-3 code is accepted (see [`parse_currency`]);
/// a malformed value warns (once) and falls through to the next layer.
pub fn default_currency() -> String {
    for knob in ["CURRENCY", "NEXT_PUBLIC_CURRENCY"] {
        if let Ok(raw) = std::env::var(knob) {
            match parse_currency(&raw) {
                Some(code) => return code,
                None => CURRENCY_WARN.call_once(|| {
                    warn!(
                        knob,
                        value = %raw,
                        "currency env knob is not a 3-letter ISO 4217 code; using the next layer"
                    )
                }),
            }
        }
    }
    DEFAULT_CURRENCY.to_string()
}

/// Resolves the fallback Stripe commission rate in basis points: the
/// `STRIPE_FEE_PERCENT` env knob first, then the web tier's
/// `NEXT_PUBLIC_STRIPE_FEE_PERCENT`, then [`DEFAULT_STRIPE_FEE_BPS`]. This is
/// only the DEFAULT layer of CONFIG-01 — a `payment.stripe_fee_percent` row in
/// `settings` (admin-editable, and an empty value = explicit OFF) always wins.
/// A malformed or out-of-range value warns once and falls through to the next
/// layer, so a typo in an env file can never price orders at a nonsense rate.
pub fn default_stripe_fee_bps() -> i64 {
    for knob in ["STRIPE_FEE_PERCENT", "NEXT_PUBLIC_STRIPE_FEE_PERCENT"] {
        if let Ok(raw) = std::env::var(knob) {
            match parse_stripe_fee_bps(&raw) {
                Some(bps) => return bps,
                None => STRIPE_FEE_WARN.call_once(|| {
                    warn!(
                        knob,
                        value = %raw,
                        "stripe fee percentage env knob is not a 0-50 rate; using the next layer"
                    )
                }),
            }
        }
    }
    DEFAULT_STRIPE_FEE_BPS
}

/// Resolves the fallback Stripe per-charge fixed fee in integer cents: the
/// `STRIPE_FEE_FIXED` env knob first, then `NEXT_PUBLIC_STRIPE_FEE_FIXED`, then
/// [`DEFAULT_STRIPE_FEE_FIXED_CENTS`]. Same layering rule as
/// [`default_stripe_fee_bps`]: the `settings` override wins, a malformed env
/// value warns once and is skipped.
pub fn default_stripe_fee_fixed_cents() -> i64 {
    for knob in ["STRIPE_FEE_FIXED", "NEXT_PUBLIC_STRIPE_FEE_FIXED"] {
        if let Ok(raw) = std::env::var(knob) {
            match parse_stripe_fee_fixed_cents(&raw) {
                Some(cents) => return cents,
                None => STRIPE_FEE_WARN.call_once(|| {
                    warn!(
                        knob,
                        value = %raw,
                        "stripe fixed fee env knob is not a 0-10000.00 amount; using the next layer"
                    )
                }),
            }
        }
    }
    DEFAULT_STRIPE_FEE_FIXED_CENTS
}

/// Shipped default for the card (Stripe) checkout master switch: ON. A
/// whitelabel storefront starts able to take card payments, and the operator
/// turns the gateway OFF (an empty or `false` `payment.card_enabled` override)
/// when the Stripe account is not ready — never the other way round, which
/// would silently ship a storefront that cannot take cards.
pub const DEFAULT_CARD_CHECKOUT_ENABLED: bool = true;

/// Resolves the fallback card-checkout toggle: the `CARD_CHECKOUT_ENABLED` env
/// knob first, then the web tier's `NEXT_PUBLIC_CARD_CHECKOUT_ENABLED`, then
/// [`DEFAULT_CARD_CHECKOUT_ENABLED`]. This is only the DEFAULT layer of
/// CONFIG-01 — a `payment.card_enabled` row in `settings` (admin-editable, and
/// an empty value = explicit OFF) always wins. Blank/whitespace-only env
/// values are treated as UNSET (they carry no decision, and cannot be parsed);
/// a malformed value warns once and falls through to the next layer, so a typo
/// in an env file can never silently change whether the storefront takes card
/// payments.
pub fn default_card_checkout_enabled() -> bool {
    for knob in ["CARD_CHECKOUT_ENABLED", "NEXT_PUBLIC_CARD_CHECKOUT_ENABLED"] {
        if let Ok(raw) = std::env::var(knob) {
            if raw.trim().is_empty() {
                continue;
            }
            match parse_card_checkout_enabled(&raw) {
                Some(enabled) => return enabled,
                None => CARD_ENABLED_WARN.call_once(|| {
                    warn!(
                        knob,
                        value = %raw,
                        "card checkout env knob is not a boolean; using the next layer"
                    )
                }),
            }
        }
    }
    DEFAULT_CARD_CHECKOUT_ENABLED
}

/// Pure parse for [`default_card_checkout_enabled`] and the admin
/// `payment.card_enabled` setting: the same boolean spellings every other
/// switch accepts (case-insensitive `true`/`1`/`yes`/`on` and
/// `false`/`0`/`no`/`off`). Anything else — including an EMPTY value — is
/// `None`, because "no value" is the caller's OFF/absent decision, never a
/// guessed boolean.
pub fn parse_card_checkout_enabled(raw: &str) -> Option<bool> {
    parse_bool(raw)
}

/// Pure parse for [`default_stripe_fee_bps`] and the admin
/// `payment.stripe_fee_percent` setting: a plain decimal percentage
/// (`^\d+(\.\d{1,2})?$`) converted to integer basis points WITHOUT floating
/// point (`"3.4"` and `"3.40"` are both 340; `"3.45"` is 345). An empty or
/// blank value is `None` — "no value" is the caller's OFF decision, never a
/// silent 0. Values above [`MAX_STRIPE_FEE_BPS`] are refused so a gross-up can
/// never be asked to solve an unsolvable equation.
pub fn parse_stripe_fee_bps(raw: &str) -> Option<i64> {
    let (whole, frac) = split_decimal(raw)?;
    let bps = whole
        .checked_mul(100)?
        .checked_add(i64::from(frac_cents(frac)?))?;
    (0..=MAX_STRIPE_FEE_BPS).contains(&bps).then_some(bps)
}

/// Pure parse for [`default_stripe_fee_fixed_cents`] and the admin
/// `payment.stripe_fee_fixed` setting: a plain decimal amount
/// (`^\d+(\.\d{1,2})?$`) converted to integer cents WITHOUT floating point
/// (`"2.35"` is 235, `"10"` is 1000). Empty/blank is `None` (OFF is the
/// caller's decision); values above [`MAX_STRIPE_FEE_FIXED_CENTS`] are refused.
pub fn parse_stripe_fee_fixed_cents(raw: &str) -> Option<i64> {
    let (whole, frac) = split_decimal(raw)?;
    let cents = whole
        .checked_mul(100)?
        .checked_add(i64::from(frac_cents(frac)?))?;
    (0..=MAX_STRIPE_FEE_FIXED_CENTS)
        .contains(&cents)
        .then_some(cents)
}

/// Splits a trimmed `^\d+(\.\d{1,2})?$` decimal into its whole part and the
/// optional fractional digits (at most two, so the value has cent precision).
/// Returns `None` for an empty string, a sign, whitespace inside, more than two
/// decimals, or any non-digit — never a partially-parsed number.
fn split_decimal(raw: &str) -> Option<(i64, Option<&str>)> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let (whole, frac) = match raw.split_once('.') {
        Some((whole, frac)) => (whole, Some(frac)),
        None => (raw, None),
    };
    if whole.is_empty() || !whole.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if let Some(frac) = frac {
        if frac.is_empty() || frac.len() > 2 || !frac.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
    }
    Some((whole.parse::<i64>().ok()?, frac))
}

/// Turns the fractional digits of a [`split_decimal`] result into an integer
/// cent remainder (`None` -> 0, `"4"` -> 40, `"45"` -> 45): a single decimal
/// digit means tenths, so it must be scaled to hundredths.
fn frac_cents(frac: Option<&str>) -> Option<i32> {
    match frac {
        None => Some(0),
        Some(digits) if digits.len() == 1 => Some(digits.parse::<i32>().ok()? * 10),
        Some(digits) if digits.len() == 2 => digits.parse::<i32>().ok(),
        Some(_) => None,
    }
}

/// Pure parse for [`stripe_webhook_secret`]: trimmed, at least
/// [`MIN_STRIPE_WEBHOOK_SECRET_BYTES`] bytes, returned as raw key bytes.
fn parse_webhook_secret(raw: &str) -> Option<Vec<u8>> {
    let raw = raw.trim();
    (raw.len() >= MIN_STRIPE_WEBHOOK_SECRET_BYTES).then(|| raw.as_bytes().to_vec())
}

/// `ALLOW_TEST_STRIPE_WEBHOOK`: the explicit, default-OFF switch for the
/// local/CI test webhook surface — the published [`DEV_STRIPE_WEBHOOK_SECRET`]
/// and the flat `{event_id, event_type, order_code, amount_cents, currency}`
/// test payload. Deliberately independent of every other knob (notably
/// `SESSION_COOKIE_SECURE`): production never needs it, so only the exact
/// value `true` (case-insensitive, trimmed) turns it on.
pub fn allow_test_stripe_webhook() -> bool {
    parse_allow_test_stripe_webhook(std::env::var("ALLOW_TEST_STRIPE_WEBHOOK").ok().as_deref())
}

/// Pure parse for [`allow_test_stripe_webhook`]: only `"true"` enables.
pub fn parse_allow_test_stripe_webhook(raw: Option<&str>) -> bool {
    raw.is_some_and(|value| value.trim().eq_ignore_ascii_case("true"))
}

/// Pure parse for [`stripe_webhook_secret`] in a given mode: the
/// [`parse_webhook_secret`] length rule, plus — when
/// `require_non_dev_secret` (secure / production mode) — refusal of the
/// published [`DEV_STRIPE_WEBHOOK_SECRET`]. [`stripe_webhook_secret`] passes
/// `!allow_test_stripe_webhook()`.
pub fn parse_stripe_webhook_secret_for_mode(
    raw: &str,
    require_non_dev_secret: bool,
) -> Option<Vec<u8>> {
    let secret = parse_webhook_secret(raw)?;
    if require_non_dev_secret && secret == DEV_STRIPE_WEBHOOK_SECRET.as_bytes() {
        return None;
    }
    Some(secret)
}

/// Pure parse for [`default_currency`]: exactly three ASCII uppercase letters
/// — the ISO 4217 alpha-3 shape (same rule as
/// `admin_crud::validate_currency` and the web tier's money formatter).
pub fn parse_currency(raw: &str) -> Option<String> {
    let raw = raw.trim();
    (raw.len() == 3 && raw.chars().all(|c| c.is_ascii_uppercase())).then(|| raw.to_string())
}

/// Pure clamp for [`card_reservation_ttl_mins`].
fn clamp_card_reservation_ttl_mins(mins: i64) -> i64 {
    mins.clamp(MIN_CARD_RESERVATION_TTL_MINS, MAX_CARD_RESERVATION_TTL_MINS)
}

/// Pure clamp for [`fps_reservation_ttl_hours`].
fn clamp_fps_reservation_ttl_hours(hours: i64) -> i64 {
    hours.clamp(MIN_FPS_RESERVATION_TTL_HOURS, MAX_FPS_RESERVATION_TTL_HOURS)
}

/// Resolves `REVALIDATE_SECRET`, the shared secret the web tier's revalidate
/// route checks (commitment 5b). Missing/blank with `REVALIDATE_URL` set =
/// warn-once and webhook off (an unauthenticated purge endpoint would be an
/// open cache-purge door). The secret value itself is never logged.
pub fn revalidate_secret() -> Option<String> {
    match std::env::var("REVALIDATE_SECRET") {
        Ok(raw) if !raw.trim().is_empty() => Some(raw.trim().to_string()),
        _ => {
            if std::env::var("REVALIDATE_URL").is_ok() {
                REVALIDATE_SECRET_WARN.call_once(|| {
                    warn!("REVALIDATE_URL is set but REVALIDATE_SECRET is missing; revalidation webhook disabled");
                });
            }
            None
        }
    }
}

/// Pure parse for [`revalidate_url`]: trimmed, absolute `http://` URL with a
/// non-empty `host[:port]` authority (no userinfo, no whitespace). Paths and
/// queries are allowed (`http://web:3000/api/revalidate` is the expected
/// shape). `https://` is deliberately rejected — keep in sync with
/// `admin_crud::webhook_target`, which splits the accepted shape for the
/// client.
fn parse_revalidate_url(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let rest = raw.strip_prefix("http://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains(char::is_whitespace) || authority.contains('@') {
        return None;
    }
    // host[:port]: host non-empty; port, when present, a valid u16.
    match authority.split_once(':') {
        Some((host, port)) => {
            if host.is_empty() || port.parse::<u16>().is_err() {
                return None;
            }
        }
        None if authority.is_empty() => return None,
        None => {}
    }
    Some(raw.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_cors_origin_accepts_valid_origins() {
        let v = parse_cors_origin("http://localhost:3000").expect("valid origin");
        assert_eq!(v, "http://localhost:3000");
        assert!(parse_cors_origin("https://shop.example.com").is_some());
        assert!(parse_cors_origin("  http://localhost:3000  ").is_some()); // trimmed
    }

    #[test]
    fn parse_cors_origin_rejects_invalid_values() {
        assert!(parse_cors_origin("").is_none());
        assert!(parse_cors_origin("   ").is_none());
        assert!(parse_cors_origin("localhost:3000").is_none()); // no scheme
        assert!(parse_cors_origin("http://bad origin").is_none()); // whitespace
                                                                   // Origin only: paths, queries and fragments are not origins.
        assert!(parse_cors_origin("https://shop.example.com/api").is_none());
        assert!(parse_cors_origin("https://shop.example.com?q=1").is_none());
        assert!(parse_cors_origin("https://shop.example.com/#frag").is_none());
        assert!(parse_cors_origin("://example.com").is_none()); // empty scheme
        assert!(parse_cors_origin("https://").is_none()); // empty authority
    }

    #[test]
    fn pool_size_is_clamped_to_1_through_64() {
        assert_eq!(clamp_pool_size(0), 1);
        assert_eq!(clamp_pool_size(1), 1);
        assert_eq!(clamp_pool_size(DEFAULT_POOL_SIZE), 5);
        assert_eq!(clamp_pool_size(MAX_POOL_SIZE), 64);
        assert_eq!(clamp_pool_size(65), 64);
        assert_eq!(clamp_pool_size(u32::MAX), 64);
    }

    #[test]
    fn session_secret_requires_at_least_32_bytes() {
        let secret = parse_session_secret("0123456789abcdef0123456789abcdef").expect("32 bytes");
        assert_eq!(secret, b"0123456789abcdef0123456789abcdef");
        assert!(parse_session_secret("0123456789abcdef0123456789abcdef!").is_some()); // longer is fine
        assert!(parse_session_secret("0123456789abcdef0123456789abcde").is_none()); // 31 bytes
        assert!(parse_session_secret("").is_none());
        assert!(parse_session_secret("   ").is_none());
    }

    #[test]
    fn session_secret_is_trimmed() {
        // A trailing newline from an env file must not count toward the
        // minimum, and must not silently become part of the key.
        let secret =
            parse_session_secret("  0123456789abcdef0123456789abcdef\n").expect("32 bytes");
        assert_eq!(secret, b"0123456789abcdef0123456789abcdef");
        assert!(parse_session_secret("0123456789abcdef0123456789abcde ").is_none());
        // 31 after trim
    }

    fn locales_vec(entries: &[&str]) -> Vec<String> {
        entries.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn parse_locales_accepts_exactly_the_distinct_pair() {
        assert_eq!(
            parse_locales("en,zh-HK"),
            Some(locales_vec(&["en", "zh-HK"]))
        );
        // Either order, trimmed, generic script-region tags.
        assert_eq!(
            parse_locales(" zh-HK , en "),
            Some(locales_vec(&["zh-HK", "en"]))
        );
        assert_eq!(
            parse_locales("en,zh-Hant-HK"),
            Some(locales_vec(&["en", "zh-Hant-HK"]))
        );
        // Multiple subtags are within the grammar (mirrors the web regex).
        assert_eq!(
            parse_locales("zh-Hant-419,en"),
            Some(locales_vec(&["zh-Hant-419", "en"]))
        );
    }

    #[test]
    fn parse_locales_rejects_not_a_pair_or_malformed() {
        // LOCALE-02 (pair restriction, mirrored from web parseLocales):
        assert_eq!(parse_locales(""), None); // empty value
        assert_eq!(parse_locales("   "), None);
        assert_eq!(parse_locales("en"), None); // ONE tag
        assert_eq!(parse_locales("en,zh-HK,fr"), None); // three tags
        assert_eq!(parse_locales("en,en"), None); // duplicate
        assert_eq!(parse_locales("en,"), None); // empty entry
        assert_eq!(parse_locales("en, zh HK"), None); // whitespace in a tag
        assert_eq!(parse_locales("en,zh_HK"), None); // underscore
        assert_eq!(parse_locales("en,zh.hk"), None); // dot
        assert_eq!(parse_locales("EN,zh-hk"), None); // uppercase primary
        assert_eq!(parse_locales("en,中文"), None); // non-ASCII
        assert_eq!(parse_locales("e,zh-HK"), None); // 1-letter primary
        assert_eq!(parse_locales("en,zh-H"), None); // 1-char subtag
        assert_eq!(parse_locales("zh-,en"), None); // empty subtag
        assert_eq!(parse_locales("en,zh-Hant-Kongkongx"), None); // 10-char subtag
    }

    #[test]
    fn parse_revalidate_url_accepts_absolute_http_urls() {
        assert_eq!(
            parse_revalidate_url("http://localhost:3000/api/revalidate"),
            Some("http://localhost:3000/api/revalidate".to_string())
        );
        assert!(parse_revalidate_url("  http://web:3000/api/revalidate  ").is_some()); // trimmed
        assert!(parse_revalidate_url("http://web:3000").is_some()); // no path
        assert!(parse_revalidate_url("http://127.0.0.1:8080/x?q=1").is_some()); // query
    }

    #[test]
    fn parse_revalidate_url_rejects_everything_else() {
        assert_eq!(parse_revalidate_url(""), None);
        assert_eq!(
            parse_revalidate_url("https://web:3000/api/revalidate"),
            None
        ); // no TLS client
        assert_eq!(parse_revalidate_url("web:3000/api/revalidate"), None); // no scheme
        assert_eq!(parse_revalidate_url("http://"), None); // no authority
        assert_eq!(parse_revalidate_url("http:// /x"), None); // whitespace host
        assert_eq!(parse_revalidate_url("http://user:pass@web/x"), None); // no credentials
        assert_eq!(parse_revalidate_url("http://web:notaport/x"), None); // bad port
        assert_eq!(parse_revalidate_url("http://web:99999/x"), None); // port out of range
    }

    #[test]
    fn parse_bool_accepts_common_spellings() {
        for raw in ["true", "TRUE", "1", "yes", "on", " true "] {
            assert_eq!(parse_bool(raw), Some(true), "{raw}");
        }
        for raw in ["false", "False", "0", "no", "off"] {
            assert_eq!(parse_bool(raw), Some(false), "{raw}");
        }
        assert_eq!(parse_bool(""), None);
        assert_eq!(parse_bool("maybe"), None);
        assert_eq!(parse_bool("2"), None);
    }

    #[test]
    fn parse_card_checkout_enabled_accepts_the_boolean_spellings() {
        // ON spellings (case-insensitive, trimmed) — the same set both the
        // admin setting and the env default layer accept.
        for raw in [
            "true", "TRUE", "True", "1", "yes", "YES", "on", "ON", " on ",
        ] {
            assert_eq!(parse_card_checkout_enabled(raw), Some(true), "{raw:?}");
        }
        // OFF spellings.
        for raw in [
            "false", "FALSE", "False", "0", "no", "NO", "off", "OFF", " 0 ",
        ] {
            assert_eq!(parse_card_checkout_enabled(raw), Some(false), "{raw:?}");
        }
        // Anything else is NO decision — including the empty override, which is
        // the caller's explicit-OFF state rather than a parsed boolean.
        for raw in ["", "   ", "maybe", "2", "-1", "enabled", "disabled", "card"] {
            assert_eq!(parse_card_checkout_enabled(raw), None, "{raw:?}");
        }
    }

    #[test]
    fn default_card_checkout_enabled_is_on_when_nothing_is_configured() {
        // The shipped default is ON: a whitelabel storefront starts able to
        // take card payments, and only an explicit OFF turns it off.
        const { assert!(DEFAULT_CARD_CHECKOUT_ENABLED) };
    }

    #[test]
    fn default_card_checkout_enabled_resolves_the_ambient_layers() {
        // Read-only on the ambient environment (mutating it here would race the
        // parallel test threads): when a well-formed knob IS set, the resolver
        // must return exactly that value; when none is (or only malformed /
        // blank ones are), it must fall back to the shipped default. The pure
        // parser above pins the value spellings themselves.
        let parsed = ["CARD_CHECKOUT_ENABLED", "NEXT_PUBLIC_CARD_CHECKOUT_ENABLED"]
            .iter()
            .filter_map(|knob| std::env::var(knob).ok())
            .find_map(|raw| parse_card_checkout_enabled(&raw));
        match parsed {
            Some(expected) => assert_eq!(default_card_checkout_enabled(), expected),
            None => assert_eq!(
                default_card_checkout_enabled(),
                DEFAULT_CARD_CHECKOUT_ENABLED
            ),
        }
    }

    #[test]
    fn reservation_ttls_are_clamped_to_their_bounds() {
        assert_eq!(clamp_card_reservation_ttl_mins(0), 1);
        assert_eq!(clamp_card_reservation_ttl_mins(1), 1);
        assert_eq!(
            clamp_card_reservation_ttl_mins(DEFAULT_CARD_RESERVATION_TTL_MINS),
            35
        );
        assert_eq!(clamp_card_reservation_ttl_mins(1440), 1440);
        assert_eq!(clamp_card_reservation_ttl_mins(1441), 1440);
        assert_eq!(clamp_card_reservation_ttl_mins(i64::MAX), 1440);
        assert_eq!(clamp_card_reservation_ttl_mins(i64::MIN), 1);

        assert_eq!(clamp_fps_reservation_ttl_hours(0), 1);
        assert_eq!(clamp_fps_reservation_ttl_hours(1), 1);
        assert_eq!(
            clamp_fps_reservation_ttl_hours(DEFAULT_FPS_RESERVATION_TTL_HOURS),
            24
        );
        assert_eq!(clamp_fps_reservation_ttl_hours(168), 168);
        assert_eq!(clamp_fps_reservation_ttl_hours(169), 168);
        assert_eq!(clamp_fps_reservation_ttl_hours(i64::MAX), 168);
        assert_eq!(clamp_fps_reservation_ttl_hours(i64::MIN), 1);
    }

    #[test]
    fn stripe_webhook_secret_requires_at_least_16_bytes() {
        let secret = parse_webhook_secret("0123456789abcdef").expect("16 bytes");
        assert_eq!(secret, b"0123456789abcdef");
        assert!(parse_webhook_secret("0123456789abcdef!").is_some()); // longer is fine
        assert!(parse_webhook_secret("0123456789abcde").is_none()); // 15 bytes
        assert!(parse_webhook_secret("").is_none());
        assert!(parse_webhook_secret("   ").is_none());
    }

    #[test]
    fn allow_test_stripe_webhook_is_off_unless_exactly_true() {
        assert!(!parse_allow_test_stripe_webhook(None), "OFF by default");
        for off in ["", " ", "false", "0", "1", "yes", "on", "truthy", "t"] {
            assert!(
                !parse_allow_test_stripe_webhook(Some(off)),
                "{off:?} must stay OFF"
            );
        }
        for on in ["true", "TRUE", " True \n"] {
            assert!(parse_allow_test_stripe_webhook(Some(on)), "{on:?} enables");
        }
    }

    #[test]
    fn published_dev_webhook_secret_is_refused_unless_test_webhooks_are_allowed() {
        // Default (ALLOW_TEST_STRIPE_WEBHOOK unset => require_non_dev_secret):
        // the repository's dev key authenticates nothing.
        assert_eq!(
            parse_stripe_webhook_secret_for_mode(DEV_STRIPE_WEBHOOK_SECRET, true),
            None
        );
        assert_eq!(
            parse_stripe_webhook_secret_for_mode(&format!(" {DEV_STRIPE_WEBHOOK_SECRET}\n"), true),
            None,
            "whitespace must not smuggle the dev key past the check"
        );
        // ... while a real secret works in either mode.
        let real = "whsec_live_9f8e7d6c5b4a3210";
        assert_eq!(
            parse_stripe_webhook_secret_for_mode(real, true),
            Some(real.as_bytes().to_vec())
        );
        assert_eq!(
            parse_stripe_webhook_secret_for_mode(real, false),
            Some(real.as_bytes().to_vec())
        );
        // Local dev / CI with ALLOW_TEST_STRIPE_WEBHOOK=true keeps the dev key.
        assert_eq!(
            parse_stripe_webhook_secret_for_mode(DEV_STRIPE_WEBHOOK_SECRET, false),
            Some(DEV_STRIPE_WEBHOOK_SECRET.as_bytes().to_vec())
        );
        // The length floor applies in both modes.
        assert_eq!(parse_stripe_webhook_secret_for_mode("short", false), None);
        assert_eq!(parse_stripe_webhook_secret_for_mode("short", true), None);
    }

    #[test]
    fn stripe_webhook_secret_is_trimmed() {
        // A trailing newline from an env file must not count toward the
        // minimum, and must not silently become part of the key.
        let secret = parse_webhook_secret("  0123456789abcdef\n").expect("16 bytes");
        assert_eq!(secret, b"0123456789abcdef");
        assert!(parse_webhook_secret(" 0123456789abcde ").is_none()); // 15 after trim
    }

    #[test]
    fn parse_stripe_fee_bps_converts_decimal_percent_to_basis_points() {
        // Decimal percentages become integer basis points, never a float.
        assert_eq!(parse_stripe_fee_bps("3.4"), Some(340));
        assert_eq!(parse_stripe_fee_bps("3.40"), Some(340));
        assert_eq!(parse_stripe_fee_bps("3.45"), Some(345));
        assert_eq!(parse_stripe_fee_bps("0"), Some(0));
        assert_eq!(parse_stripe_fee_bps("0.00"), Some(0));
        assert_eq!(parse_stripe_fee_bps("0.7"), Some(70));
        assert_eq!(parse_stripe_fee_bps("0.07"), Some(7));
        assert_eq!(parse_stripe_fee_bps(" 3.4 "), Some(340)); // trimmed
        assert_eq!(
            parse_stripe_fee_bps(DEFAULT_STRIPE_FEE_BPS.to_string().as_str()),
            None,
            "the constant is in basis points, not percent — 340% is out of range"
        );
        assert_eq!(parse_stripe_fee_bps("50"), Some(MAX_STRIPE_FEE_BPS));
        assert_eq!(parse_stripe_fee_bps("50.00"), Some(MAX_STRIPE_FEE_BPS));
        assert_eq!(parse_stripe_fee_bps("50.01"), None); // above the cap
        assert_eq!(parse_stripe_fee_bps("340"), None); // above the cap
        assert_eq!(parse_stripe_fee_bps("99999999999999999999"), None); // overflow
    }

    #[test]
    fn parse_stripe_fee_bps_rejects_malformed_and_blank_values() {
        for bad in [
            "", "   ", "-1", "-0.5", "+3.4", "3.", ".5", "3.456", "3,4", "3.4%", "abc", "3 4",
            "1e2", "１", "3.4.5",
        ] {
            assert_eq!(parse_stripe_fee_bps(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn parse_stripe_fee_fixed_cents_converts_decimal_amount_to_cents() {
        assert_eq!(parse_stripe_fee_fixed_cents("2.35"), Some(235));
        assert_eq!(parse_stripe_fee_fixed_cents("2.3"), Some(230));
        assert_eq!(parse_stripe_fee_fixed_cents("0"), Some(0));
        assert_eq!(parse_stripe_fee_fixed_cents("10"), Some(1_000));
        assert_eq!(parse_stripe_fee_fixed_cents(" 2.35 "), Some(235)); // trimmed
        assert_eq!(
            parse_stripe_fee_fixed_cents("20000"),
            None,
            "HK$20,000.00 is above the per-charge cap"
        );
        assert_eq!(
            parse_stripe_fee_fixed_cents(&DEFAULT_STRIPE_FEE_FIXED_CENTS.to_string()),
            Some(23_500),
            "the constant is already in cents: parsed as a currency amount it is HK$235.00"
        );
        assert_eq!(
            parse_stripe_fee_fixed_cents("10000"),
            Some(MAX_STRIPE_FEE_FIXED_CENTS)
        );
        assert_eq!(parse_stripe_fee_fixed_cents("10000.01"), None); // above the cap
        for bad in [
            "", "   ", "-2.35", "2.355", "2.", ".35", "2,35", "abc", "HK$2.35",
        ] {
            assert_eq!(parse_stripe_fee_fixed_cents(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn stripe_fee_defaults_sit_inside_their_accepted_range() {
        // The code defaults must be values the admin setting would accept, so a
        // fresh deploy can never start from a rate the API refuses to store.
        assert_eq!(
            parse_stripe_fee_bps(&format!(
                "{}.{:02}",
                DEFAULT_STRIPE_FEE_BPS / 100,
                DEFAULT_STRIPE_FEE_BPS % 100
            )),
            Some(DEFAULT_STRIPE_FEE_BPS)
        );
        assert_eq!(
            parse_stripe_fee_fixed_cents(&format!(
                "{}.{:02}",
                DEFAULT_STRIPE_FEE_FIXED_CENTS / 100,
                DEFAULT_STRIPE_FEE_FIXED_CENTS % 100
            )),
            Some(DEFAULT_STRIPE_FEE_FIXED_CENTS)
        );
        // Compile-time guards: widening a default past its cap would make the
        // settings layer refuse the value the money path starts from.
        const {
            assert!(DEFAULT_STRIPE_FEE_BPS <= MAX_STRIPE_FEE_BPS);
            assert!(DEFAULT_STRIPE_FEE_FIXED_CENTS <= MAX_STRIPE_FEE_FIXED_CENTS);
        }
    }

    #[test]
    fn parse_currency_accepts_only_the_iso_alpha3_shape() {
        assert_eq!(parse_currency("HKD"), Some("HKD".to_string()));
        assert_eq!(parse_currency("USD"), Some("USD".to_string()));
        assert_eq!(parse_currency(" USD "), Some("USD".to_string())); // trimmed
        for bad in [
            "", "   ", "HK", "HKDD", "hkd", "Hk1", "HK$", "HK-", "中文", "HK\nD",
        ] {
            assert_eq!(parse_currency(bad), None, "{bad:?}");
        }
    }
}
