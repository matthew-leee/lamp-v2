//! RSV-01 — the zero-stock product reservation flow against the scratch
//! Postgres harness (`common::ScratchDb`): the `0015_reservation_requests`
//! table, `POST /api/reservations` (validation / honeypot / rate limit /
//! localized title snapshot), `POST /api/reservations/{code}/notification`
//! (the operator/client delivery ledger), the console triage surface
//! (`GET /api/admin/reservations`, `PATCH /api/admin/reservations/{id}`),
//! the `contact.email` settings rule and the slug-rename cascade. The pure
//! rules (field validation, the sliding-window limiter, IP extraction) are
//! unit-pinned in `lamp_api::reservations`; this suite pins what lands in
//! Postgres and the exact HTTP contract.
//!
//! The surface under test is `common::admin_router` (the same paths the
//! binary's `fn app()` mounts, incl. the 0015 routes). Tests are plain
//! `#[test]` fns driving the harness runtime through `ScratchDb::block_on`
//! (see `common` for why `Drop` cannot block a `#[tokio::test]` executor).

mod common;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use axum::Router;
use serde_json::{json, Value};

use common::{
    admin_request, admin_router, audit_rows, boot_admin, minted_session_cookie, product_row, send,
    ScratchDb, PRODUCT_NOT_FOUND_404,
};

// Exact bodies the handlers guarantee (asserted byte-for-byte).
const CONTACT_REQUIRED_400: &str =
    r#"{"error":"please provide an email address or phone/WhatsApp number"}"#;
const RATE_LIMIT_429: &str =
    r#"{"error":"too many reservation requests; please try again shortly"}"#;
const RESERVATION_NOT_FOUND_404: &str = r#"{"error":"reservation request not found"}"#;
const CONTACT_EMAIL_400: &str = r#"{"error":"contact.email must be a valid email address"}"#;

// Probes (seeded SKUs from 0003).
/// `Panthella 160 V3 Portable` (2 units @ 161500, en colourway `Beige`).
const RESERVE_SLUG: &str = "panthella-160-v3-beige";
/// `Panthella 160 V3 Portable` (5 units @ 161500, en colourway `White Opal`).
const SECOND_SLUG: &str = "panthella-160-v3-white-opal";

const CUSTOMER_NAME: &str = "Ada Buyer";
const CUSTOMER_EMAIL: &str = "ada@example.com";

// ---------------------------------------------------------------------------
// Boot / request helpers
// ---------------------------------------------------------------------------

/// Boot + router + admin cookie for one suite test.
fn boot_reservations(db: &ScratchDb) -> (Router, String) {
    let state = boot_admin(db);
    let cookie = minted_session_cookie(&state);
    (admin_router(state), cookie)
}

fn json_request(method: Method, uri: &str, body: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .expect("test request must build")
}

/// One request through the router on the harness runtime: (status, headers, body).
fn call(
    db: &ScratchDb,
    router: &Router,
    req: Request<Body>,
) -> (StatusCode, axum::http::HeaderMap, String) {
    db.block_on(send(router, req))
}

fn call_body(db: &ScratchDb, router: &Router, req: Request<Body>) -> (StatusCode, String) {
    let (status, _, body) = call(db, router, req);
    (status, body)
}

fn admin_call(
    db: &ScratchDb,
    router: &Router,
    cookie: &str,
    method: Method,
    uri: &str,
    body: &str,
) -> (StatusCode, String) {
    call_body(db, router, admin_request(method, uri, Some(cookie), body))
}

/// `POST /api/reservations` body: the full contract shape.
fn inquiry_body(slug: &str, locale: &str) -> String {
    json!({
        "product_slug": slug,
        "quantity": 1,
        "locale": locale,
        "customer_name": CUSTOMER_NAME,
        "customer_email": CUSTOMER_EMAIL,
        "preferred_contact": "",
        "notes": "",
    })
    .to_string()
}

/// Creates one inquiry and asserts its `201`, returning the parsed body.
fn create_inquiry(db: &ScratchDb, router: &Router, slug: &str, locale: &str) -> Value {
    let (status, _, body) = call(
        db,
        router,
        json_request(
            Method::POST,
            "/api/reservations",
            &inquiry_body(slug, locale),
        ),
    );
    assert_eq!(
        status,
        StatusCode::CREATED,
        "valid inquiry must create: {body}"
    );
    serde_json::from_str(&body).expect("create response must be JSON")
}

/// `SELECT COUNT(*) FROM reservation_requests` (direct SQL witness).
fn reservation_count(db: &ScratchDb) -> i64 {
    db.block_on(async {
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM reservation_requests")
            .fetch_one(db.pool())
            .await
            .expect("reservation_requests count failed")
    })
}

// ---------------------------------------------------------------------------
// POST /api/reservations — create
// ---------------------------------------------------------------------------

#[test]
fn create_persists_and_snapshots_the_localized_title() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_create");
    db.apply_migrations();
    let (router, _) = boot_reservations(&db);

    let (status, headers, body) = call(
        &db,
        &router,
        json_request(
            Method::POST,
            "/api/reservations",
            &inquiry_body(RESERVE_SLUG, "en"),
        ),
    );
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(
        headers
            .get(axum::http::header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-store"),
        "inquiries are live data: never cacheable"
    );
    let response: Value = serde_json::from_str(&body).expect("create response must be JSON");
    assert_eq!(response["honeypot"], false);
    assert_eq!(response["status"], "new");
    assert_eq!(response["product_slug"], RESERVE_SLUG);
    // `products.model` (Latin) + the en colourway appended as ` — {colourway}`.
    assert_eq!(
        response["product_title"], "Panthella 160 V3 Portable — Beige",
        "en title snapshot"
    );
    let code = response["request_code"]
        .as_str()
        .expect("request_code must be a string")
        .to_string();
    assert!(
        code.starts_with("RSV-") && code.len() == 10,
        "server-minted RSV code: {code}"
    );
    assert!(response["id"].as_i64().is_some_and(|id| id >= 1));

    // The row is the DB witness (not just the response): name, title and
    // contact made it in, defaults are the triage queue's `new`.
    assert_eq!(reservation_count(&db), 1, "one row must be persisted");
    let (contact, title, status_col): (String, String, String) = db.block_on(async {
        sqlx::query_as::<_, (String, String, String)>(
            "SELECT customer_email || '|' || customer_phone, product_title, status \
             FROM reservation_requests WHERE request_code = $1",
        )
        .bind(&code)
        .fetch_one(db.pool())
        .await
        .expect("reservation_requests lookup failed")
    });
    assert_eq!(contact, format!("{CUSTOMER_EMAIL}|"));
    assert_eq!(title, "Panthella 160 V3 Portable — Beige");
    assert_eq!(status_col, "new");
}

#[test]
fn create_uses_the_zh_hk_model_alt_and_colourway() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_zh");
    db.apply_migrations();
    let (router, _) = boot_reservations(&db);

    let response = create_inquiry(&db, &router, RESERVE_SLUG, "zh-HK");
    // Non-Latin locales read `model_alt` first (seeded only for zh-HK), then
    // the zh-HK colourway.
    assert_eq!(
        response["product_title"], "Panthella 160 V3 便攜檯燈 — 米色",
        "zh-HK title snapshot"
    );
    assert_eq!(response["locale"], "zh-HK");
}

#[test]
fn create_accepts_a_phone_only_inquiry_and_normalizes_preferred_contact() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_phone");
    db.apply_migrations();
    let (router, _) = boot_reservations(&db);

    let body = json!({
        "product_slug": SECOND_SLUG,
        "customer_name": CUSTOMER_NAME,
        "customer_phone": "+852 9123 4567",
        "preferred_contact": "WhatsApp",
    })
    .to_string();
    let (status, _, raw) = call(
        &db,
        &router,
        json_request(Method::POST, "/api/reservations", &body),
    );
    assert_eq!(status, StatusCode::CREATED, "{raw}");
    let response: Value = serde_json::from_str(&raw).expect("create response must be JSON");
    assert_eq!(response["preferred_contact"], "whatsapp", "case-normalized");
    assert_eq!(
        response["quantity"], 1,
        "quantity defaults to 1 when omitted"
    );
    assert_eq!(
        response["locale"], "en",
        "locale defaults to en when omitted"
    );
}

#[test]
fn create_rejects_bad_inputs_with_400_before_any_db_write() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_reject");
    db.apply_migrations();
    let (router, _) = boot_reservations(&db);

    // Contactless inquiry: the exact 400.
    let contactless = json!({
        "product_slug": RESERVE_SLUG,
        "customer_name": CUSTOMER_NAME,
    })
    .to_string();
    let (status, body) = call_body(
        &db,
        &router,
        json_request(Method::POST, "/api/reservations", &contactless),
    );
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body, CONTACT_REQUIRED_400);

    // Malformed JSON.
    let (status, body) = call_body(
        &db,
        &router,
        json_request(Method::POST, "/api/reservations", "not json"),
    );
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body, r#"{"error":"invalid JSON body"}"#);

    // Every other field-level rule is a 400 too (one case per rule).
    let bad_cases: &[(&str, &str)] = &[
        (
            r#"{"product_slug":"  ","customer_name":"Ada","customer_email":"ada@example.com"}"#,
            "product_slug is required",
        ),
        (
            r#"{"product_slug":"ph-5","quantity":21,"customer_name":"Ada","customer_email":"ada@example.com"}"#,
            "quantity must be between 1 and 20",
        ),
        (
            r#"{"product_slug":"ph-5","locale":"fr","customer_name":"Ada","customer_email":"ada@example.com"}"#,
            "locale must be \"en\" or \"zh-HK\"",
        ),
        (
            r#"{"product_slug":"ph-5","customer_name":" ","customer_email":"ada@example.com"}"#,
            "customer_name is required",
        ),
        (
            r#"{"product_slug":"ph-5","customer_name":"Ada","customer_email":"a@com"}"#,
            "customer_email must be a valid email address",
        ),
        (
            r#"{"product_slug":"ph-5","customer_name":"Ada","customer_phone":"123"}"#,
            "customer_phone must be a valid phone number",
        ),
        (
            r#"{"product_slug":"ph-5","customer_name":"Ada","customer_email":"ada@example.com","preferred_contact":"sms"}"#,
            "preferred_contact must be one of whatsapp, email, phone",
        ),
    ];
    for (payload, message) in bad_cases {
        let (status, body) = call_body(
            &db,
            &router,
            json_request(Method::POST, "/api/reservations", payload),
        );
        assert_eq!(status, StatusCode::BAD_REQUEST, "{payload}");
        // `message` may itself contain double quotes (the locale rule names
        // "en" / "zh-HK"): escape them so the expected body is exact JSON.
        let escaped = message.replace('"', "\\\"");
        assert_eq!(body, format!(r#"{{"error":"{escaped}"}}"#), "{payload}");
    }

    assert_eq!(
        reservation_count(&db),
        0,
        "validation failures must never write a row"
    );
}

#[test]
fn create_returns_404_for_unknown_and_inactive_products() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_404");
    db.apply_migrations();
    let (router, _) = boot_reservations(&db);

    let (status, body) = call_body(
        &db,
        &router,
        json_request(
            Method::POST,
            "/api/reservations",
            &inquiry_body("no-such-slug", "en"),
        ),
    );
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body, PRODUCT_NOT_FOUND_404);

    // A deactivated SKU is not reservable either (same 404, never a row).
    db.block_on(async {
        sqlx::query("UPDATE products SET active = FALSE WHERE slug = $1")
            .bind(SECOND_SLUG)
            .execute(db.pool())
            .await
            .expect("deactivating the seeded product failed");
    });
    let (status, body) = call_body(
        &db,
        &router,
        json_request(
            Method::POST,
            "/api/reservations",
            &inquiry_body(SECOND_SLUG, "en"),
        ),
    );
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body, PRODUCT_NOT_FOUND_404);
    assert_eq!(reservation_count(&db), 0);
}

#[test]
fn honeypot_answers_201_without_a_db_write_and_without_burning_quota() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_honeypot");
    db.apply_migrations();
    let (router, _) = boot_reservations(&db);

    // The bot fills the invisible field but is otherwise well-formed: a fake
    // 201 with the placeholder code, and zero rows written.
    let bot = json!({
        "product_slug": RESERVE_SLUG,
        "customer_name": CUSTOMER_NAME,
        "customer_email": CUSTOMER_EMAIL,
        "website": "http://spam.example",
    })
    .to_string();
    let (status, _, body) = call(
        &db,
        &router,
        json_request(Method::POST, "/api/reservations", &bot),
    );
    assert_eq!(status, StatusCode::CREATED, "{body}");
    let response: Value = serde_json::from_str(&body).expect("honeypot response must be JSON");
    assert_eq!(response["honeypot"], true);
    assert_eq!(response["request_code"], "RSV-000000");
    assert_eq!(response["id"], 0);
    assert_eq!(reservation_count(&db), 0, "honeypot must write nothing");

    // The honeypot burned no rate-limit quota: the same caller still gets the
    // full window (5 creates), and only the 6th real inquiry is 429.
    for attempt in 1..=5 {
        let (status, _, body) = call(
            &db,
            &router,
            json_request(
                Method::POST,
                "/api/reservations",
                &inquiry_body(RESERVE_SLUG, "en"),
            ),
        );
        assert_eq!(status, StatusCode::CREATED, "attempt {attempt}: {body}");
    }
    let (status, body) = call_body(
        &db,
        &router,
        json_request(
            Method::POST,
            "/api/reservations",
            &inquiry_body(RESERVE_SLUG, "en"),
        ),
    );
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(body, RATE_LIMIT_429);
    assert_eq!(
        reservation_count(&db),
        5,
        "only the five admitted inquiries are rows"
    );
}

// ---------------------------------------------------------------------------
// POST /api/reservations/{code}/notification — the delivery ledger
// ---------------------------------------------------------------------------

#[test]
fn notification_records_first_writer_wins_and_keeps_the_error() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_notify");
    db.apply_migrations();
    let (router, _) = boot_reservations(&db);

    let created = create_inquiry(&db, &router, RESERVE_SLUG, "en");
    let code = created["request_code"]
        .as_str()
        .expect("request_code must be a string")
        .to_string();
    let uri = format!("/api/reservations/{code}/notification");

    // Over-long failure note: 400 before any DB write.
    let too_long = json!({ "operator_notify_error": "x".repeat(2001) }).to_string();
    let (status, body) = call_body(&db, &router, json_request(Method::POST, &uri, &too_long));
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        body,
        r#"{"error":"operator_notify_error must be at most 2000 characters"}"#
    );

    // Operator notified: stamps the first-writer timestamp.
    let (status, body) = call_body(
        &db,
        &router,
        json_request(Method::POST, &uri, r#"{"operator_notified":true}"#),
    );
    assert_eq!(status, StatusCode::OK, "{body}");
    let response: Value = serde_json::from_str(&body).expect("notify response must be JSON");
    assert_eq!(response["ok"], true);
    assert_eq!(response["request_code"], code);
    assert!(response["operator_notified_at"].is_string(), "{body}");
    assert_eq!(response["operator_notify_error"], "");
    let first_notified_at = response["operator_notified_at"].clone();

    // A later failure report keeps the original timestamp and stores the
    // error for the console.
    let (status, body) = call_body(
        &db,
        &router,
        json_request(
            Method::POST,
            &uri,
            r#"{"operator_notified":false,"operator_notify_error":"SMTP down"}"#,
        ),
    );
    assert_eq!(status, StatusCode::OK, "{body}");
    let response: Value = serde_json::from_str(&body).expect("notify response must be JSON");
    assert_eq!(response["operator_notified_at"], first_notified_at);
    assert_eq!(response["operator_notify_error"], "SMTP down");

    // A later success clears the error and must NOT rewrite the original
    // timestamp (first writer wins, `COALESCE`).
    let (status, body) = call_body(
        &db,
        &router,
        json_request(Method::POST, &uri, r#"{"operator_notified":true}"#),
    );
    assert_eq!(status, StatusCode::OK, "{body}");
    let response: Value = serde_json::from_str(&body).expect("notify response must be JSON");
    assert_eq!(response["operator_notified_at"], first_notified_at);
    assert_eq!(response["operator_notify_error"], "");

    // Client email delivered: stamped; the operator state is untouched.
    let (status, body) = call_body(
        &db,
        &router,
        json_request(Method::POST, &uri, r#"{"client_emailed":true}"#),
    );
    assert_eq!(status, StatusCode::OK, "{body}");
    let response: Value = serde_json::from_str(&body).expect("notify response must be JSON");
    assert!(response["client_emailed_at"].is_string(), "{body}");
    assert_eq!(response["operator_notified_at"], first_notified_at);

    // Unknown code: 404.
    let (status, body) = call_body(
        &db,
        &router,
        json_request(
            Method::POST,
            "/api/reservations/RSV-999999/notification",
            r#"{"operator_notified":true}"#,
        ),
    );
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body, RESERVATION_NOT_FOUND_404);
}

// ---------------------------------------------------------------------------
// Console triage: list + PATCH
// ---------------------------------------------------------------------------

#[test]
fn admin_list_counts_filters_and_requires_auth() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_list");
    db.apply_migrations();
    let (router, cookie) = boot_reservations(&db);

    create_inquiry(&db, &router, RESERVE_SLUG, "en");
    let second = create_inquiry(&db, &router, SECOND_SLUG, "en");
    let second_id = second["id"].as_i64().expect("second id");
    // Triage the second inquiry forward to `contacted`.
    let (status, body) = admin_call(
        &db,
        &router,
        &cookie,
        Method::PATCH,
        &format!("/api/admin/reservations/{second_id}"),
        r#"{"status":"contacted"}"#,
    );
    assert_eq!(status, StatusCode::OK, "{body}");

    let (status, _, body) = call(
        &db,
        &router,
        admin_request(Method::GET, "/api/admin/reservations", Some(&cookie), ""),
    );
    assert_eq!(status, StatusCode::OK, "{body}");
    let list: Value = serde_json::from_str(&body).expect("list response must be JSON");
    assert_eq!(list["new_count"], 1);
    assert_eq!(list["counts"]["all"], 2);
    assert_eq!(list["counts"]["new"], 1);
    assert_eq!(list["counts"]["contacted"], 1);
    assert_eq!(list["counts"]["quoted"], 0);
    let reservations = list["reservations"].as_array().expect("reservations list");
    assert_eq!(reservations.len(), 2);
    // Newest first: the second (contacted) inquiry sorts ahead, WITH the
    // live product enrichment.
    assert_eq!(reservations[0]["id"], second_id);
    assert_eq!(reservations[0]["product_brand"], "Louis Poulsen");
    assert_eq!(
        reservations[0]["product_model"],
        "Panthella 160 V3 Portable"
    );
    assert_eq!(reservations[0]["product_price_cents"], 161500);
    assert_eq!(
        reservations[0]["product_title"],
        "Panthella 160 V3 Portable — White Opal"
    );

    // A status filter narrows the list (counts stay overall).
    let (status, _, body) = call(
        &db,
        &router,
        admin_request(
            Method::GET,
            "/api/admin/reservations?status=contacted",
            Some(&cookie),
            "",
        ),
    );
    assert_eq!(status, StatusCode::OK, "{body}");
    let list: Value = serde_json::from_str(&body).expect("filtered list must be JSON");
    assert_eq!(list["reservations"].as_array().expect("array").len(), 1);
    assert_eq!(list["counts"]["all"], 2);

    // An unknown status is 400 before any DB work; `all` is not a filter.
    let (status, body) = admin_call(
        &db,
        &router,
        &cookie,
        Method::GET,
        "/api/admin/reservations?status=bogus",
        "",
    );
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        body,
        r#"{"error":"status must be one of new, contacted, quoted, converted, closed"}"#
    );
    let (status, _, body) = call(
        &db,
        &router,
        admin_request(
            Method::GET,
            "/api/admin/reservations?status=all",
            Some(&cookie),
            "",
        ),
    );
    assert_eq!(status, StatusCode::OK, "{body}");
    let list: Value = serde_json::from_str(&body).expect("all list must be JSON");
    assert_eq!(list["reservations"].as_array().expect("array").len(), 2);

    // No session cookie: 401.
    let (status, _, body) = call(
        &db,
        &router,
        admin_request(Method::GET, "/api/admin/reservations", None, ""),
    );
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body, r#"{"error":"not authenticated"}"#);
}

#[test]
fn admin_patch_updates_status_and_notes_and_writes_the_audit() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_patch");
    db.apply_migrations();
    let (router, cookie) = boot_reservations(&db);

    let created = create_inquiry(&db, &router, RESERVE_SLUG, "en");
    let id = created["id"].as_i64().expect("created id");
    let code = created["request_code"]
        .as_str()
        .expect("request_code")
        .to_string();
    let uri = format!("/api/admin/reservations/{id}");

    // Empty patch + bad status: 400 before any DB write.
    let (status, body) = admin_call(&db, &router, &cookie, Method::PATCH, &uri, "{}");
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body, r#"{"error":"no fields to update"}"#);
    let (status, body) = admin_call(
        &db,
        &router,
        &cookie,
        Method::PATCH,
        &uri,
        r#"{"status":"bogus"}"#,
    );
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        body,
        r#"{"error":"status must be one of new, contacted, quoted, converted, closed"}"#
    );

    // Both fields in one PATCH: applied atomically.
    let (status, body) = admin_call(
        &db,
        &router,
        &cookie,
        Method::PATCH,
        &uri,
        r#"{"status":"quoted","admin_notes":"quoted pallets"}"#,
    );
    assert_eq!(status, StatusCode::OK, "{body}");
    let row: Value = serde_json::from_str(&body).expect("patch response must be JSON");
    assert_eq!(row["status"], "quoted");
    assert_eq!(row["admin_notes"], "quoted pallets");
    assert_eq!(row["request_code"], code);
    assert_eq!(row["product_brand"], "Louis Poulsen");

    // The audit ledger carries the same-transaction before/after detail.
    let rows = audit_rows(&db);
    let audit = rows
        .iter()
        .find(|(_, _, entity, _, _)| entity == "reservation_requests")
        .expect("an audit row must be written with the triage");
    assert_eq!(audit.1, "update");
    assert_eq!(audit.4["request_code"], Value::String(code.clone()));
    assert_eq!(audit.4["before_status"], Value::String("new".to_string()));
    assert_eq!(audit.4["after_status"], Value::String("quoted".to_string()));
    assert_eq!(audit.4["admin_notes_changed"], true);

    // A notes-only PATCH leaves the status alone.
    let (status, body) = admin_call(
        &db,
        &router,
        &cookie,
        Method::PATCH,
        &uri,
        r#"{"admin_notes":"converted to order ORD-1"}"#,
    );
    assert_eq!(status, StatusCode::OK, "{body}");
    let row: Value = serde_json::from_str(&body).expect("patch response must be JSON");
    assert_eq!(row["status"], "quoted");
    assert_eq!(row["admin_notes"], "converted to order ORD-1");

    // Unknown id: 404.
    let (status, body) = admin_call(
        &db,
        &router,
        &cookie,
        Method::PATCH,
        "/api/admin/reservations/999999",
        r#"{"status":"closed"}"#,
    );
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body, RESERVATION_NOT_FOUND_404);
}

// ---------------------------------------------------------------------------
// Settings rule + slug cascade
// ---------------------------------------------------------------------------

#[test]
fn contact_email_setting_must_be_a_valid_address_unless_off() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_setting");
    db.apply_migrations();
    let (router, cookie) = boot_reservations(&db);

    // Invalid address: 400 with the exact body, nothing stored.
    let (status, body) = admin_call(
        &db,
        &router,
        &cookie,
        Method::PUT,
        "/api/admin/settings/contact.email",
        r#"{"value":"not-an-email"}"#,
    );
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body, CONTACT_EMAIL_400);

    // Valid address: stored (the public read reflects it).
    let (status, body) = admin_call(
        &db,
        &router,
        &cookie,
        Method::PUT,
        "/api/admin/settings/contact.email",
        r#"{"value":"team@example.com"}"#,
    );
    assert_eq!(status, StatusCode::OK, "{body}");
    let stored = db.block_on(async {
        sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = 'contact.email'")
            .fetch_optional(db.pool())
            .await
            .expect("settings lookup failed")
    });
    assert_eq!(stored.as_deref(), Some("team@example.com"));

    // Empty value is the explicit OFF state (legal).
    let (status, body) = admin_call(
        &db,
        &router,
        &cookie,
        Method::PUT,
        "/api/admin/settings/contact.email",
        r#"{"value":""}"#,
    );
    assert_eq!(status, StatusCode::OK, "{body}");
}

#[test]
fn product_slug_rename_cascades_to_reservation_requests() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_cascade");
    db.apply_migrations();
    let (router, cookie) = boot_reservations(&db);

    create_inquiry(&db, &router, RESERVE_SLUG, "en");
    let product_id = product_row(&db, RESERVE_SLUG)
        .map(|row| row.0)
        .expect("the seeded product must exist");

    // The admin slug rename (partial update) must rewrite the inquiry's
    // snapshotted slug in the same transaction as the product rename.
    let renamed = format!("{RESERVE_SLUG}-renamed");
    let (status, body) = admin_call(
        &db,
        &router,
        &cookie,
        Method::PUT,
        &format!("/api/admin/products/{product_id}"),
        &format!(r#"{{"slug":"{renamed}"}}"#),
    );
    assert_eq!(status, StatusCode::OK, "{body}");
    let stored = db.block_on(async {
        sqlx::query_scalar::<_, String>("SELECT product_slug FROM reservation_requests")
            .fetch_one(db.pool())
            .await
            .expect("reservation_requests lookup failed")
    });
    assert_eq!(stored, renamed, "the rename must cascade onto the inquiry");
}
