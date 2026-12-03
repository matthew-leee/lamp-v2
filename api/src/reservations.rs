//! The zero-stock product reservation flow (RSV-01): a sold-through SKU is
//! still reservable — the customer leaves an inquiry the operator works by
//! hand, so no stock is ever oversold and no reservation holds live units.
//!
//! Contract every handler follows, in this order (and WHY):
//! 1. **Validate FIRST, before any DB work** (same contract as `orders` and
//!    `admin_crud`): a bad request is a 400 with a specific
//!    `{"error": "..."}` body and must never open a connection. All field
//!    rules live in one pure function ([`validate_reservation_inquiry`]); the
//!    notification/admin handlers validate their inputs before touching the
//!    pool.
//! 2. **The honeypot is checked before validation and before the rate
//!    limiter.** `website` is invisible to humans: a filled honeypot means a
//!    bot, which gets a fake `201` (`id: 0`, code `RSV-000000`) WITHOUT a DB
//!    write and WITHOUT consuming the caller's rate-limit quota — the quota
//!    itself is abuse surface a bot must not be able to burn for a whole
//!    network. Validation stays ahead of the limiter too, so a flood of
//!    INVALID requests from one IP never exhausts a legitimate caller's
//!    window.
//! 3. **Money is never taken from the client.** There is no price field
//!    here at all: the inquiry records the snapshot title only
//!    (`product_title` from `products.model` / `product_content`), and the
//!    console's enriched view re-joins the live price. Quoting is an
//!    operator decision, never a number the customer typed.
//!
//! Rate limiting ([`IpRateLimiter`]) is a sliding window per client IP (5
//! per 10 minutes by default), keyed on `cf-connecting-ip` / `x-forwarded-for`
//! / `x-real-ip` the same way the platform proxy presents them. A saturated
//! window answers `429` before any product lookup.
//!
//! Query failures are logged and mapped to the generic 503 body (never the
//! raw driver error) via [`state::database_unavailable`].
//!
//! JSON field names are snake_case, exactly like the rest of the API.

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use axum::{
    extract::{rejection::JsonRejection, Extension, Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;

use crate::admin::CurrentUser;
use crate::admin_crud::insert_audit;
use crate::orders::is_valid_email;
use crate::state::{self, ApiError, AppState, ErrorBody};

// ---------------------------------------------------------------------------
// Rate limiter (sliding window per IP key)
// ---------------------------------------------------------------------------

/// Maximum tracked IP keys before stale buckets are evicted (bounds the map
/// against an attacker fanning out fresh identities).
const MAX_TRACKED_IPS: usize = 1024;

/// Shared key every fresh identity past [`MAX_TRACKED_IPS`] collapses onto,
/// so the map NEVER exceeds `MAX_TRACKED_IPS + 1` entries.
const OVERFLOW_KEY: &str = "__overflow__";

/// Sliding-window limiter: at most `max_requests` per `window` per IP key.
/// Memory is hard-capped: stale buckets are evicted at most once per second
/// and only once the map is at [`MAX_TRACKED_IPS`], and any fresh identity
/// past the cap collapses onto the single shared [`OVERFLOW_KEY`] bucket
/// (which shares the same per-window quota), so a flood of fresh keys inside
/// one window can never grow the map unboundedly nor force an O(n) `retain`
/// on every request.
#[derive(Debug)]
pub struct IpRateLimiter {
    max_requests: usize,
    window: Duration,
    hits: HashMap<String, VecDeque<Instant>>,
    last_evict: Option<Instant>,
}

impl IpRateLimiter {
    /// The default window for `POST /api/reservations`: 5 requests per
    /// 10 minutes.
    pub fn new() -> IpRateLimiter {
        IpRateLimiter::with_limits(5, Duration::from_secs(600))
    }

    /// Test- and configuration-grade constructor: explicit window and cap.
    pub fn with_limits(max_requests: usize, window: Duration) -> IpRateLimiter {
        IpRateLimiter {
            max_requests,
            window,
            hits: HashMap::new(),
            last_evict: None,
        }
    }

    /// Records a hit for `ip` and answers whether it is allowed (`true`) or
    /// the window is already saturated (`false`). Pure over the injected
    /// `now` so tests pin the window edges deterministically.
    pub fn check_and_record_at(&mut self, ip: &str, now: Instant) -> bool {
        if self.hits.len() >= MAX_TRACKED_IPS
            && self
                .last_evict
                .is_none_or(|t| now.saturating_duration_since(t) >= Duration::from_secs(1))
        {
            self.evict_stale(now);
            self.last_evict = Some(now);
        }
        let key: &str = if self.hits.len() >= MAX_TRACKED_IPS && !self.hits.contains_key(ip) {
            OVERFLOW_KEY
        } else {
            ip
        };
        let bucket = self.hits.entry(key.to_string()).or_default();
        // Prune entries at or outside the window edge (strictly newer than
        // `now - window` survive).
        while bucket
            .front()
            .is_some_and(|&at| now.duration_since(at) >= self.window)
        {
            bucket.pop_front();
        }
        if bucket.len() >= self.max_requests {
            return false;
        }
        bucket.push_back(now);
        true
    }

    /// Drops every bucket with no live entry (the flood-from-fresh-keys
    /// bound). Entries still inside the window are preserved.
    fn evict_stale(&mut self, now: Instant) {
        self.hits.retain(|_, bucket| {
            while bucket
                .front()
                .is_some_and(|&at| now.duration_since(at) >= self.window)
            {
                bucket.pop_front();
            }
            !bucket.is_empty()
        });
    }
}

impl Default for IpRateLimiter {
    fn default() -> IpRateLimiter {
        IpRateLimiter::new()
    }
}

/// The client identity for rate limiting: the platform proxy's
/// `cf-connecting-ip`, else the first (left-most, client-side) entry of
/// `x-forwarded-for`, else `x-real-ip`, else `"unknown"`. Trimmed and
/// truncated to 128 characters so a junk header cannot mint a megabyte key.
pub fn extract_client_ip(headers: &HeaderMap) -> String {
    if let Some(ip) = headers
        .get("cf-connecting-ip")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|ip| !ip.is_empty())
    {
        return truncate_ip(ip);
    }
    if let Some(ip) = headers
        .get("x-forwarded-for")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(',').next().unwrap_or_default().trim())
        .filter(|ip| !ip.is_empty())
    {
        return truncate_ip(ip);
    }
    if let Some(ip) = headers
        .get("x-real-ip")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|ip| !ip.is_empty())
    {
        return truncate_ip(ip);
    }
    "unknown".to_string()
}

fn truncate_ip(ip: &str) -> String {
    ip.chars().take(128).collect()
}

// ---------------------------------------------------------------------------
// Request / response shapes
// ---------------------------------------------------------------------------

/// `POST /api/reservations` body. `quantity`, `locale` and the optional
/// contact fields default so a minimal inquiry (`product_slug` +
/// `customer_name` + one contact method) deserializes.
#[derive(Debug, Deserialize)]
pub struct CreateReservationInquiryRequest {
    pub product_slug: String,
    #[serde(default = "default_quantity")]
    pub quantity: i32,
    #[serde(default = "default_locale")]
    pub locale: String,
    pub customer_name: String,
    #[serde(default)]
    pub customer_email: String,
    #[serde(default)]
    pub customer_phone: String,
    #[serde(default)]
    pub preferred_contact: String,
    #[serde(default)]
    pub notes: String,
    /// Honeypot: invisible to humans; a filled value means a bot.
    #[serde(default)]
    pub website: String,
}

fn default_quantity() -> i32 {
    1
}

fn default_locale() -> String {
    "en".to_string()
}

/// One `reservation_requests` row as the customer-facing create response
/// sees it (`honeypot: true` only for the never-persisted fake answer).
#[derive(Debug, Serialize)]
pub struct ReservationRequestResponse {
    pub id: i64,
    pub request_code: String,
    pub product_id: i64,
    pub product_slug: String,
    pub product_title: String,
    pub quantity: i32,
    pub locale: String,
    pub customer_name: String,
    pub customer_email: String,
    pub customer_phone: String,
    pub preferred_contact: String,
    pub notes: String,
    pub status: String,
    pub admin_notes: String,
    pub operator_notified_at: Option<DateTime<Utc>>,
    pub operator_notify_error: String,
    pub client_emailed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub honeypot: bool,
}

/// `POST /api/reservations/{code}/notification` body: the web-tier delivery
/// ledger for operator/client notification. Every field is optional — a
/// report touches only what it carries (and always bumps `updated_at`).
#[derive(Debug, Deserialize)]
pub struct ReservationNotificationRequest {
    #[serde(default)]
    pub operator_notified: Option<bool>,
    #[serde(default)]
    pub operator_notify_error: Option<String>,
    #[serde(default)]
    pub client_emailed: Option<bool>,
}

/// `POST /api/reservations/{code}/notification` response — the post-update
/// ledger state.
#[derive(Debug, Serialize)]
pub struct ReservationNotificationResponse {
    pub ok: bool,
    pub request_code: String,
    pub operator_notified_at: Option<DateTime<Utc>>,
    pub operator_notify_error: String,
    pub client_emailed_at: Option<DateTime<Utc>>,
}

/// `GET /api/admin/reservations` query: an optional status filter (`"all"` or
/// blank means every status).
#[derive(Debug, Deserialize)]
pub struct ListReservationsQuery {
    pub status: Option<String>,
}

/// Per-status inquiry counts (the console triage buckets).
#[derive(Debug, Serialize)]
pub struct ReservationCounts {
    pub all: i64,
    pub new: i64,
    pub contacted: i64,
    pub quoted: i64,
    pub converted: i64,
    pub closed: i64,
}

/// `GET /api/admin/reservations` response: the triage counts plus the newest
/// inquiries (optionally filtered to one status).
#[derive(Debug, Serialize)]
pub struct ListReservationsResponse {
    pub new_count: i64,
    pub counts: ReservationCounts,
    pub reservations: Vec<AdminReservation>,
}

/// One reservation inquiry, ADMIN view: the full row plus the live product
/// enrichment (`LEFT JOIN products`) so the console renders the title, price
/// and photos without a second round trip.
#[derive(Debug, Serialize, FromRow)]
pub struct AdminReservation {
    pub id: i64,
    pub request_code: String,
    pub product_id: i64,
    pub product_slug: String,
    pub product_title: String,
    pub product_brand: String,
    pub product_model: String,
    pub product_price_cents: i64,
    pub product_image_day_url: String,
    pub product_image_lit_url: String,
    pub quantity: i32,
    pub locale: String,
    pub customer_name: String,
    pub customer_email: String,
    pub customer_phone: String,
    pub preferred_contact: String,
    pub notes: String,
    pub status: String,
    pub admin_notes: String,
    pub operator_notified_at: Option<DateTime<Utc>>,
    pub operator_notify_error: String,
    pub client_emailed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// `PATCH /api/admin/reservations/{id}` body: triage the inquiry. At least
/// one field must be present — an empty patch would fabricate an audit row
/// for a mutation that changed nothing.
#[derive(Debug, Deserialize)]
pub struct UpdateReservationRequest {
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub admin_notes: Option<String>,
}

// ---------------------------------------------------------------------------
// Error bodies (the exact shapes the rest of the API uses)
// ---------------------------------------------------------------------------

fn error_body(status: StatusCode, error: &str) -> ApiError {
    (
        status,
        Json(ErrorBody {
            error: error.to_string(),
        }),
    )
}

fn bad_request(msg: &str) -> ApiError {
    error_body(StatusCode::BAD_REQUEST, msg)
}

fn not_found(msg: &str) -> ApiError {
    error_body(StatusCode::NOT_FOUND, msg)
}

/// The acting admin, read from request extensions (the `require_admin`
/// middleware always inserts it): a missing user is a 401, never a value
/// taken from the request body.
fn actor(user: Option<Extension<CurrentUser>>) -> Result<String, ApiError> {
    user.map(|Extension(user)| user.username)
        .ok_or_else(|| error_body(StatusCode::UNAUTHORIZED, "not authenticated"))
}

/// Unwraps the `Json` extractor rejection (malformed JSON, bad field types)
/// into the standard 400 body.
fn json_body<T>(body: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    body.map(|Json(value)| value)
        .map_err(|_| bad_request("invalid JSON body"))
}

fn reject_nul(field: &str, value: &str) -> Result<(), String> {
    if value.contains('\0') {
        Err(format!("{field} contains a NUL byte"))
    } else {
        Ok(())
    }
}

/// The triage statuses (`reservation_requests.status` CHECK + migration).
const VALID_STATUSES: &[&str] = &["new", "contacted", "quoted", "converted", "closed"];

// ---------------------------------------------------------------------------
// Validation (pure: no clock, no env, no DB)
// ---------------------------------------------------------------------------

/// Field rules for [`CreateReservationInquiryRequest`]. Every text field is
/// NUL-free (Postgres TEXT cannot hold a NUL), the required ones are
/// non-empty, and at least one contact method must be usable: an email that
/// passes [`is_valid_email`] or a phone that is phone-shaped (>= 6 ASCII
/// digits, only phone-safe characters). `customer_name` is free text — no
/// character-type restriction (names carry CJK, punctuation and spaces).
pub fn validate_reservation_inquiry(req: &CreateReservationInquiryRequest) -> Result<(), String> {
    let slug = req.product_slug.trim();
    if slug.is_empty() {
        return Err("product_slug is required".to_string());
    }
    reject_nul("product_slug", &req.product_slug)?;
    if req.product_slug.chars().count() > 128 {
        return Err("product_slug must be at most 128 characters".to_string());
    }
    if !(1..=20).contains(&req.quantity) {
        return Err("quantity must be between 1 and 20".to_string());
    }
    if !matches!(req.locale.as_str(), "en" | "zh-HK") {
        return Err("locale must be \"en\" or \"zh-HK\"".to_string());
    }
    if req.customer_name.trim().is_empty() {
        return Err("customer_name is required".to_string());
    }
    reject_nul("customer_name", &req.customer_name)?;
    if req.customer_name.chars().count() > 200 {
        return Err("customer_name must be at most 200 characters".to_string());
    }
    // Optional on their own, but the pair is required: a contactless inquiry
    // could never be answered. NUL first so the NUL contract keeps its own
    // message; then the shape check (only when the value was actually typed).
    reject_nul("customer_email", &req.customer_email)?;
    if req.customer_email.chars().count() > 254 {
        return Err("customer_email must be at most 254 characters".to_string());
    }
    if !req.customer_email.trim().is_empty() && !is_valid_email(&req.customer_email) {
        return Err("customer_email must be a valid email address".to_string());
    }
    reject_nul("customer_phone", &req.customer_phone)?;
    if req.customer_phone.chars().count() > 64 {
        return Err("customer_phone must be at most 64 characters".to_string());
    }
    if !req.customer_phone.trim().is_empty() && !is_valid_phone(&req.customer_phone) {
        return Err("customer_phone must be a valid phone number".to_string());
    }
    if req.customer_email.trim().is_empty() && req.customer_phone.trim().is_empty() {
        return Err("please provide an email address or phone/WhatsApp number".to_string());
    }
    match req.preferred_contact.trim().to_ascii_lowercase().as_str() {
        "" | "whatsapp" | "email" | "phone" => {}
        _ => return Err("preferred_contact must be one of whatsapp, email, phone".to_string()),
    }
    reject_nul("notes", &req.notes)?;
    if req.notes.chars().count() > 2000 {
        return Err("notes must be at most 2000 characters".to_string());
    }
    Ok(())
}

/// Phone SHAPE check for inquiry contact numbers (deliberately looser than
/// the money path's HK rule — an inquiry may arrive from anywhere): trim,
/// then require >= 6 ASCII digits and only phone-safe characters
/// (`+`, `-`, space, `(`, `)`, `.` besides digits).
fn is_valid_phone(raw: &str) -> bool {
    let phone = raw.trim();
    if phone.is_empty() {
        return false;
    }
    let digits = phone.chars().filter(char::is_ascii_digit).count();
    digits >= 6
        && phone
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, '+' | '-' | ' ' | '(' | ')' | '.'))
}

/// Validates a triage status filter before any DB work (`"all"`/blank = no
/// filter; anything else must name a real status).
fn validate_status_filter(status: Option<&str>) -> Result<Option<String>, ApiError> {
    let Some(raw) = status else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "all" {
        return Ok(None);
    }
    if VALID_STATUSES.contains(&trimmed) {
        Ok(Some(trimmed.to_string()))
    } else {
        Err(bad_request(
            "status must be one of new, contacted, quoted, converted, closed",
        ))
    }
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

/// `POST /api/reservations` — record a zero-stock reservation inquiry.
/// Check order (conventions): honeypot -> validation -> rate limit -> pool
/// -> product lookup -> localized title -> insert.
pub async fn create_reservation_request(
    State(app): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<CreateReservationInquiryRequest>, JsonRejection>,
) -> Result<
    (
        StatusCode,
        [(header::HeaderName, &'static str); 1],
        Json<ReservationRequestResponse>,
    ),
    ApiError,
> {
    let input = json_body(body)?;
    // Honeypot: a filled invisible field is a bot. It gets a fake `201`
    // identical in shape to a real one (id 0, placeholder code) — and, just
    // as importantly, no DB write and no rate-limit quota burned.
    if !input.website.trim().is_empty() {
        return Ok((
            StatusCode::CREATED,
            [(header::CACHE_CONTROL, "no-store")],
            Json(ReservationRequestResponse {
                id: 0,
                request_code: "RSV-000000".to_string(),
                product_id: 0,
                product_slug: input.product_slug.clone(),
                product_title: String::new(),
                quantity: input.quantity,
                locale: input.locale.clone(),
                customer_name: input.customer_name.clone(),
                customer_email: input.customer_email.clone(),
                customer_phone: input.customer_phone.clone(),
                preferred_contact: String::new(),
                notes: input.notes.clone(),
                status: "new".to_string(),
                admin_notes: String::new(),
                operator_notified_at: None,
                operator_notify_error: String::new(),
                client_emailed_at: None,
                created_at: Utc::now(),
                updated_at: Utc::now(),
                honeypot: true,
            }),
        ));
    }
    // Validation before ANY database work (see the module docs) — and
    // before the rate limiter, so invalid-request floods cannot exhaust a
    // legitimate caller's window.
    if let Err(msg) = validate_reservation_inquiry(&input) {
        return Err(bad_request(&msg));
    }
    let ip = extract_client_ip(&headers);
    let allowed = {
        let mut limiter = app
            .reservation_rate_limiter
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        limiter.check_and_record_at(&ip, Instant::now())
    };
    if !allowed {
        return Err(error_body(
            StatusCode::TOO_MANY_REQUESTS,
            "too many reservation requests; please try again shortly",
        ));
    }
    let pool = state::require_pool(&app)?;
    let slug = input.product_slug.trim();
    let product: Option<(i64, String, String, String)> = sqlx::query_as(
        "SELECT id, slug, brand, model FROM products \
         WHERE slug = $1 AND active = TRUE",
    )
    .bind(slug)
    .fetch_optional(pool)
    .await
    .map_err(|e| state::database_unavailable("failed to load reservation product", &e))?;
    let Some((product_id, product_slug, _brand, model)) = product else {
        return Err(not_found("product not found"));
    };
    // Localized title snapshot: `model_alt` wins when it exists (non-Latin
    // locales), else the Latin `products.model`; a non-empty `colourway`
    // appends as ` — {colourway}`.
    let content_rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT field, value FROM product_content \
         WHERE product_id = $1 AND locale = $2 AND field IN ('model_alt', 'colourway')",
    )
    .bind(product_id)
    .bind(&input.locale)
    .fetch_all(pool)
    .await
    .map_err(|e| state::database_unavailable("failed to load product title", &e))?;
    let content = |field: &str| -> String {
        content_rows
            .iter()
            .find(|(name, _)| name == field)
            .map(|(_, value)| value.clone())
            .unwrap_or_default()
    };
    let model_alt = content("model_alt");
    let colourway = content("colourway");
    let base = if model_alt.trim().is_empty() {
        model.clone()
    } else {
        model_alt
    };
    let product_title = if colourway.trim().is_empty() {
        base
    } else {
        format!("{base} — {colourway}")
    };
    let preferred_contact = input.preferred_contact.trim().to_ascii_lowercase();
    let row: ReservationRequestRow = sqlx::query_as(
        "INSERT INTO reservation_requests (request_code, product_id, product_slug, \
             product_title, quantity, locale, customer_name, customer_email, \
             customer_phone, preferred_contact, notes) \
         VALUES ('RSV-' || lpad(nextval('reservation_request_code_seq')::text, 6, '0'), \
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) \
         RETURNING id, request_code, product_id, product_slug, product_title, \
             quantity, locale, customer_name, customer_email, customer_phone, \
             preferred_contact, notes, status, admin_notes, operator_notified_at, \
             operator_notify_error, client_emailed_at, created_at, updated_at",
    )
    .bind(product_id)
    .bind(&product_slug)
    .bind(&product_title)
    .bind(input.quantity)
    .bind(&input.locale)
    .bind(&input.customer_name)
    .bind(&input.customer_email)
    .bind(&input.customer_phone)
    .bind(&preferred_contact)
    .bind(&input.notes)
    .fetch_one(pool)
    .await
    .map_err(|e| state::database_unavailable("failed to create reservation request", &e))?;
    Ok((
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(row.into_response()),
    ))
}

/// One inserted row (the same columns the response carries, minus the
/// honeypot flag and the `admin_notes` the public shape still needs).
#[derive(Debug, FromRow)]
struct ReservationRequestRow {
    id: i64,
    request_code: String,
    product_id: i64,
    product_slug: String,
    product_title: String,
    quantity: i32,
    locale: String,
    customer_name: String,
    customer_email: String,
    customer_phone: String,
    preferred_contact: String,
    notes: String,
    status: String,
    admin_notes: String,
    operator_notified_at: Option<DateTime<Utc>>,
    operator_notify_error: String,
    client_emailed_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

/// The `RETURNING` shape of the notification ledger update.
#[derive(Debug, FromRow)]
struct ReservationNotificationRow {
    request_code: String,
    operator_notified_at: Option<DateTime<Utc>>,
    operator_notify_error: String,
    client_emailed_at: Option<DateTime<Utc>>,
}

impl ReservationRequestRow {
    fn into_response(self) -> ReservationRequestResponse {
        ReservationRequestResponse {
            id: self.id,
            request_code: self.request_code,
            product_id: self.product_id,
            product_slug: self.product_slug,
            product_title: self.product_title,
            quantity: self.quantity,
            locale: self.locale,
            customer_name: self.customer_name,
            customer_email: self.customer_email,
            customer_phone: self.customer_phone,
            preferred_contact: self.preferred_contact,
            notes: self.notes,
            status: self.status,
            admin_notes: self.admin_notes,
            operator_notified_at: self.operator_notified_at,
            operator_notify_error: self.operator_notify_error,
            client_emailed_at: self.client_emailed_at,
            created_at: self.created_at,
            updated_at: self.updated_at,
            honeypot: false,
        }
    }
}

/// `POST /api/reservations/{code}/notification` — the web tier reports the
/// delivery outcome of operator/client notifications for one inquiry. The
/// report only carries what it touches: `operator_notified: true` stamps the
/// first-writer-wins timestamp and clears any earlier failure; `false` keeps
/// the timestamp and records the failure reason; `client_emailed: true`
/// stamps the client-email timestamp the same way. `updated_at` always bumps.
pub async fn record_reservation_notification(
    State(app): State<AppState>,
    Path(code): Path<String>,
    body: Result<Json<ReservationNotificationRequest>, JsonRejection>,
) -> Result<Json<ReservationNotificationResponse>, ApiError> {
    let body = json_body(body)?;
    // Validate BEFORE any DB work (see the module docs).
    if code.trim().is_empty() {
        return Err(bad_request("request_code is required"));
    }
    if let Some(error_note) = body.operator_notify_error.as_deref() {
        if let Err(msg) = reject_nul("operator_notify_error", error_note) {
            return Err(bad_request(&msg));
        }
        if error_note.chars().count() > 2000 {
            return Err(bad_request(
                "operator_notify_error must be at most 2000 characters",
            ));
        }
    }
    let pool = state::require_pool(&app)?;
    let error_note = body.operator_notify_error.unwrap_or_default();
    let notified_true = body.operator_notified == Some(true);
    let notified_false = body.operator_notified == Some(false);
    let client_emailed_true = body.client_emailed == Some(true);
    let updated: Option<ReservationNotificationRow> = sqlx::query_as(
        "UPDATE reservation_requests SET \
         operator_notified_at = CASE WHEN $2 THEN COALESCE(operator_notified_at, now()) \
             ELSE operator_notified_at END, \
         operator_notify_error = CASE WHEN $2 THEN '' WHEN $3 THEN $4 \
             ELSE operator_notify_error END, \
         client_emailed_at = CASE WHEN $5 THEN COALESCE(client_emailed_at, now()) \
             ELSE client_emailed_at END, \
         updated_at = now() \
     WHERE request_code = $1 \
     RETURNING request_code, operator_notified_at, operator_notify_error, client_emailed_at",
    )
    .bind(code.trim())
    .bind(notified_true)
    .bind(notified_false)
    .bind(&error_note)
    .bind(client_emailed_true)
    .fetch_optional(pool)
    .await
    .map_err(|e| state::database_unavailable("failed to record reservation notification", &e))?;
    let Some(updated) = updated else {
        return Err(not_found("reservation request not found"));
    };
    Ok(Json(ReservationNotificationResponse {
        ok: true,
        request_code: updated.request_code,
        operator_notified_at: updated.operator_notified_at,
        operator_notify_error: updated.operator_notify_error,
        client_emailed_at: updated.client_emailed_at,
    }))
}

/// `GET /api/admin/reservations` — the console triage queue: per-status
/// counts plus the newest inquiries (filtered to one status when asked).
/// Live data: never cacheable.
pub async fn list_admin_reservations(
    State(app): State<AppState>,
    Query(query): Query<ListReservationsQuery>,
) -> Result<
    (
        [(header::HeaderName, &'static str); 1],
        Json<ListReservationsResponse>,
    ),
    ApiError,
> {
    // Validation BEFORE any DB work (see the module docs).
    let status_filter = validate_status_filter(query.status.as_deref())?;
    let pool = state::require_pool(&app)?;
    let status_rows: Vec<(String, i64)> =
        sqlx::query_as("SELECT status, COUNT(*)::BIGINT FROM reservation_requests GROUP BY status")
            .fetch_all(pool)
            .await
            .map_err(|e| state::database_unavailable("failed to count reservation requests", &e))?;
    let mut counts = ReservationCounts {
        all: 0,
        new: 0,
        contacted: 0,
        quoted: 0,
        converted: 0,
        closed: 0,
    };
    for (status, count) in &status_rows {
        counts.all += count;
        match status.as_str() {
            "new" => counts.new = *count,
            "contacted" => counts.contacted = *count,
            "quoted" => counts.quoted = *count,
            "converted" => counts.converted = *count,
            "closed" => counts.closed = *count,
            _ => {}
        }
    }
    let reservations: Vec<AdminReservation> = match &status_filter {
        Some(status) => {
            sqlx::query_as::<_, AdminReservation>(
                "SELECT r.id, r.request_code, r.product_id, r.product_slug, \
                     r.product_title, p.brand AS product_brand, \
                     p.model AS product_model, p.price_cents AS product_price_cents, \
                     p.image_day_url AS product_image_day_url, \
                     p.image_lit_url AS product_image_lit_url, \
                     r.quantity, r.locale, r.customer_name, r.customer_email, \
                     r.customer_phone, r.preferred_contact, r.notes, r.status, \
                     r.admin_notes, r.operator_notified_at, r.operator_notify_error, \
                     r.client_emailed_at, r.created_at, r.updated_at \
                 FROM reservation_requests r \
                 LEFT JOIN products p ON p.id = r.product_id \
                 WHERE r.status = $1 \
                 ORDER BY r.created_at DESC, r.id DESC LIMIT 200",
            )
            .bind(status)
            .fetch_all(pool)
            .await
        }
        None => {
            sqlx::query_as::<_, AdminReservation>(
                "SELECT r.id, r.request_code, r.product_id, r.product_slug, \
                     r.product_title, p.brand AS product_brand, \
                     p.model AS product_model, p.price_cents AS product_price_cents, \
                     p.image_day_url AS product_image_day_url, \
                     p.image_lit_url AS product_image_lit_url, \
                     r.quantity, r.locale, r.customer_name, r.customer_email, \
                     r.customer_phone, r.preferred_contact, r.notes, r.status, \
                     r.admin_notes, r.operator_notified_at, r.operator_notify_error, \
                     r.client_emailed_at, r.created_at, r.updated_at \
                 FROM reservation_requests r \
                 LEFT JOIN products p ON p.id = r.product_id \
                 ORDER BY r.created_at DESC, r.id DESC LIMIT 200",
            )
            .fetch_all(pool)
            .await
        }
    }
    .map_err(|e| state::database_unavailable("failed to load reservation requests", &e))?;
    let new_count = counts.new;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(ListReservationsResponse {
            new_count,
            counts,
            reservations,
        }),
    ))
}

/// `PATCH /api/admin/reservations/{id}` — triage one inquiry. The status
/// move and/or the operator note are written together with the `audit_log`
/// row in ONE transaction (accountability is part of the mutation, not a
/// follow-up); the row is locked first so a concurrent triage cannot
/// interleave.
pub async fn update_admin_reservation(
    State(app): State<AppState>,
    user: Option<Extension<CurrentUser>>,
    Path(id): Path<i64>,
    body: Result<Json<UpdateReservationRequest>, JsonRejection>,
) -> Result<Json<AdminReservation>, ApiError> {
    let actor = actor(user)?;
    if id < 1 {
        return Err(bad_request("invalid reservation id"));
    }
    let patch = json_body(body)?;
    // Validate at least one field plus each field's shape BEFORE any DB work
    // (see the module docs): an invalid patch must never open a connection.
    if patch.status.is_none() && patch.admin_notes.is_none() {
        return Err(bad_request("no fields to update"));
    }
    if let Some(status) = patch.status.as_deref() {
        if !VALID_STATUSES.contains(&status) {
            return Err(bad_request(
                "status must be one of new, contacted, quoted, converted, closed",
            ));
        }
    }
    if let Some(notes) = patch.admin_notes.as_deref() {
        if let Err(msg) = reject_nul("admin_notes", notes) {
            return Err(bad_request(&msg));
        }
        if notes.chars().count() > 4000 {
            return Err(bad_request("admin_notes must be at most 4000 characters"));
        }
    }
    let pool = state::require_pool(&app)?;
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| state::database_unavailable("failed to open reservation transaction", &e))?;
    let existing: Option<(i64, String, String, String)> = sqlx::query_as(
        "SELECT id, request_code, status, admin_notes \
         FROM reservation_requests WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| state::database_unavailable("failed to load reservation request", &e))?;
    let Some((_, request_code, before_status, _)) = existing else {
        return Err(not_found("reservation request not found"));
    };
    // `COALESCE` on the bound optionals: `None` leaves the column untouched
    // while `Some("")` really clears the note (an explicit OFF value).
    sqlx::query(
        "UPDATE reservation_requests SET \
             status = COALESCE($1, status), \
             admin_notes = COALESCE($2, admin_notes), \
             updated_at = now() \
         WHERE id = $3",
    )
    .bind(patch.status.as_deref())
    .bind(patch.admin_notes.as_deref())
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(|e| state::database_unavailable("failed to update reservation request", &e))?;
    let after_status = patch
        .status
        .clone()
        .unwrap_or_else(|| before_status.clone());
    let mut detail = serde_json::Map::new();
    detail.insert("request_code".into(), request_code.as_str().into());
    detail.insert("before_status".into(), before_status.as_str().into());
    detail.insert("after_status".into(), after_status.as_str().into());
    detail.insert(
        "admin_notes_changed".into(),
        patch.admin_notes.is_some().into(),
    );
    insert_audit(
        &mut tx,
        &actor,
        "update",
        "reservation_requests",
        Some(&id.to_string()),
        serde_json::Value::Object(detail),
    )
    .await
    .map_err(|e| state::database_unavailable("failed to audit reservation update", &e))?;
    // Enriched read-after-write inside the same transaction.
    let row: AdminReservation = sqlx::query_as(
        "SELECT r.id, r.request_code, r.product_id, r.product_slug, \
             r.product_title, p.brand AS product_brand, \
             p.model AS product_model, p.price_cents AS product_price_cents, \
             p.image_day_url AS product_image_day_url, \
             p.image_lit_url AS product_image_lit_url, \
             r.quantity, r.locale, r.customer_name, r.customer_email, \
             r.customer_phone, r.preferred_contact, r.notes, r.status, \
             r.admin_notes, r.operator_notified_at, r.operator_notify_error, \
             r.client_emailed_at, r.created_at, r.updated_at \
         FROM reservation_requests r \
         LEFT JOIN products p ON p.id = r.product_id \
         WHERE r.id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| state::database_unavailable("failed to reload reservation request", &e))?;
    tx.commit()
        .await
        .map_err(|e| state::database_unavailable("failed to commit reservation update", &e))?;
    Ok(Json(row))
}

// ---------------------------------------------------------------------------
// Unit tests (pure: no clock, no env, no DB)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn inquiry() -> CreateReservationInquiryRequest {
        CreateReservationInquiryRequest {
            product_slug: "panthella-160-v3-beige".to_string(),
            quantity: 1,
            locale: "en".to_string(),
            customer_name: "Ada Buyer".to_string(),
            customer_email: "ada@example.com".to_string(),
            customer_phone: String::new(),
            preferred_contact: String::new(),
            notes: String::new(),
            website: String::new(),
        }
    }

    #[test]
    fn validate_reservation_inquiry_accepts_minimal_and_phone_only() {
        assert_eq!(validate_reservation_inquiry(&inquiry()), Ok(()));

        let mut phone_only = inquiry();
        phone_only.customer_email = String::new();
        // International formatting stays legal; names stay free-text (CJK +
        // punctuation + spaces) with no character-type restriction.
        phone_only.customer_phone = "+852 9123 4567".to_string();
        phone_only.customer_name = " 陳大文 (Ada) ".to_string();
        assert_eq!(validate_reservation_inquiry(&phone_only), Ok(()));
    }

    #[test]
    fn validate_reservation_inquiry_rejects_every_bad_field() {
        let mut cases: Vec<(CreateReservationInquiryRequest, &str)> = Vec::new();

        let mut missing_slug = inquiry();
        missing_slug.product_slug = "   ".to_string();
        cases.push((missing_slug, "product_slug is required"));

        let mut bad_quantity = inquiry();
        bad_quantity.quantity = 0;
        cases.push((bad_quantity, "quantity must be between 1 and 20"));

        let mut over_quantity = inquiry();
        over_quantity.quantity = 21;
        cases.push((over_quantity, "quantity must be between 1 and 20"));

        let mut bad_locale = inquiry();
        bad_locale.locale = "fr".to_string();
        cases.push((bad_locale, "locale must be \"en\" or \"zh-HK\""));

        let mut blank_name = inquiry();
        blank_name.customer_name = "  ".to_string();
        cases.push((blank_name, "customer_name is required"));

        let mut bad_email = inquiry();
        bad_email.customer_email = "a@com".to_string();
        cases.push((bad_email, "customer_email must be a valid email address"));

        let mut bad_phone = inquiry();
        bad_phone.customer_email = String::new();
        bad_phone.customer_phone = "123".to_string();
        cases.push((bad_phone, "customer_phone must be a valid phone number"));

        let mut bad_contact = inquiry();
        bad_contact.customer_email = String::new();
        bad_contact.customer_phone = String::new();
        cases.push((
            bad_contact,
            "please provide an email address or phone/WhatsApp number",
        ));

        let mut bad_preferred = inquiry();
        bad_preferred.preferred_contact = "sms".to_string();
        cases.push((
            bad_preferred,
            "preferred_contact must be one of whatsapp, email, phone",
        ));

        let mut nul_notes = inquiry();
        nul_notes.notes = "hi\0there".to_string();
        cases.push((nul_notes, "notes contains a NUL byte"));

        for (req, expected) in cases {
            assert_eq!(
                validate_reservation_inquiry(&req).unwrap_err(),
                expected,
                "{req:?}"
            );
        }
    }

    #[test]
    fn validate_reservation_inquiry_bounds_lengths() {
        let mut long_slug = inquiry();
        long_slug.product_slug = "a".repeat(129);
        assert_eq!(
            validate_reservation_inquiry(&long_slug).unwrap_err(),
            "product_slug must be at most 128 characters"
        );

        let mut long_name = inquiry();
        long_name.customer_name = "a".repeat(201);
        assert_eq!(
            validate_reservation_inquiry(&long_name).unwrap_err(),
            "customer_name must be at most 200 characters"
        );

        let mut long_notes = inquiry();
        long_notes.notes = "a".repeat(2001);
        assert_eq!(
            validate_reservation_inquiry(&long_notes).unwrap_err(),
            "notes must be at most 2000 characters"
        );

        let mut long_email = inquiry();
        long_email.customer_email = "a".repeat(255);
        assert_eq!(
            validate_reservation_inquiry(&long_email).unwrap_err(),
            "customer_email must be at most 254 characters"
        );

        let mut long_phone = inquiry();
        long_phone.customer_phone = "1".repeat(65);
        assert_eq!(
            validate_reservation_inquiry(&long_phone).unwrap_err(),
            "customer_phone must be at most 64 characters"
        );
    }

    #[test]
    fn ip_rate_limiter_enforces_the_sliding_window() {
        let window = Duration::from_secs(600);
        let mut limiter = IpRateLimiter::with_limits(5, window);
        let start = Instant::now();

        // Five rapid hits across 9 minutes: allowed.
        for secs in [0, 60, 300, 540, 560] {
            assert!(limiter.check_and_record_at("203.0.113.7", start + Duration::from_secs(secs)));
        }
        // The 6th hit inside the window: refused, and a refused hit is NOT
        // recorded (a retry after the window slides is allowed again).
        assert!(!limiter.check_and_record_at("203.0.113.7", start + Duration::from_secs(580)));
        // A different IP has its own window.
        assert!(limiter.check_and_record_at("198.51.100.9", start + Duration::from_secs(580)));
        // After the oldest hit ages out (past 600s): allowed again.
        assert!(limiter.check_and_record_at("203.0.113.7", start + Duration::from_secs(601)));
    }

    #[test]
    fn ip_rate_limiter_default_window_is_five_per_ten_minutes() {
        let mut limiter = IpRateLimiter::new();
        let start = Instant::now();
        for _ in 0..5 {
            assert!(limiter.check_and_record_at("203.0.113.8", start));
        }
        assert!(!limiter.check_and_record_at("203.0.113.8", start));
        assert!(limiter.check_and_record_at("203.0.113.8", start + Duration::from_secs(601)));
    }

    #[test]
    fn ip_rate_limiter_hard_caps_distinct_ips_in_one_window() {
        let mut limiter = IpRateLimiter::new();
        let start = Instant::now();

        // Fill the map to the cap with distinct fresh IPs in one window.
        for i in 0..MAX_TRACKED_IPS {
            assert!(limiter.check_and_record_at(&format!("198.51.100.{i}"), start));
            assert!(limiter.hits.len() <= MAX_TRACKED_IPS + 1);
        }
        assert_eq!(limiter.hits.len(), MAX_TRACKED_IPS);

        // 50 more distinct fresh IPs collapse onto the shared overflow bucket.
        let mut allowed = 0;
        for i in 0..50 {
            if limiter.check_and_record_at(&format!("203.0.113.{i}"), start) {
                allowed += 1;
            }
            assert!(limiter.hits.len() <= MAX_TRACKED_IPS + 1);
        }
        assert!(limiter.hits.len() <= MAX_TRACKED_IPS + 1);
        assert!(limiter.hits.contains_key(OVERFLOW_KEY));
        // The overflow bucket shares the 5-per-window quota and is then refused.
        assert_eq!(allowed, 5);
        assert!(!limiter.check_and_record_at("203.0.113.250", start));
        assert!(limiter.hits.len() <= MAX_TRACKED_IPS + 1);
        // Already-tracked IPs keep their own bucket and are still allowed.
        assert!(limiter.check_and_record_at("198.51.100.0", start));
    }

    #[test]
    fn extract_client_ip_prefers_proxy_headers() {
        let mut headers = HeaderMap::new();
        headers.insert("cf-connecting-ip", HeaderValue::from_static("203.0.113.1"));
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.1, 10.0.0.1"),
        );
        assert_eq!(extract_client_ip(&headers), "203.0.113.1");

        // X-Forwarded-For only: the left-most (client-side) entry wins.
        headers.remove("cf-connecting-ip");
        assert_eq!(extract_client_ip(&headers), "198.51.100.1");

        // X-Real-IP only.
        headers.remove("x-forwarded-for");
        headers.insert("x-real-ip", HeaderValue::from_static("192.0.2.9"));
        assert_eq!(extract_client_ip(&headers), "192.0.2.9");

        // No headers at all: the literal identity, never an empty string.
        assert_eq!(extract_client_ip(&HeaderMap::new()), "unknown");
    }
}
