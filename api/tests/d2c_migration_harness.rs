//! D2c step 2 — migration replay + seed idempotence against the scratch
//! Postgres harness (`common::ScratchDb`).
//!
//! What these tests pin down:
//!
//! * `scratch_target_validation`: the scratch-harness endpoint allowlist is
//!   pure (parse-only, no network), so it is pinned here with NO env gate and
//!   runs on EVERY `cargo test` — accepts the loopback spellings of :55433,
//!   refuses the verify DB (:55432), the native :5432, a remote host, a
//!   socket-path URL (incl. a socket override riding a sanctioned host:port)
//!   and an unparseable string. The ambient policy tests pin
//!   `assert_ambient_pg_env_clean` the same ungated way (mock env).
//! * `migrations_apply_in_order_on_fresh_db`: migrations 0001..0010 applied in
//!   order produce the exact verified opening-drop state (12 tables, seeded
//!   counts, the TRUST-02 missing reference price, single-language 404 titles
//!   per LANG-01, copy that never mentions parallel import nor quotes a
//!   showroom comparison price — 0009's cleanup, and the 18 configurable UI
//!   copy keys in both locales — 0010's seed).
//! * `seed_replay_twice_is_idempotent`: re-running 0003 (the seed) and 0010
//!   (the configurable UI copy seed) is a no-op on an already seeded database
//!   — the ON CONFLICT ... DO NOTHING contract.
//! * `seed_never_overwrites_admin_edits`: the same DO NOTHING contract means an
//!   existing row is never overwritten, so admin edits always win over the
//!   seed.
//! * `parallel_import_cleanup_is_idempotent_and_never_clobbers_admin_copy`:
//!   replaying 0009 is a no-op (its `replace()` guards match the verbatim
//!   seeded phrases only) and an admin-rewritten paragraph survives it.
//!
//! The DB-backed tests skip (loudly, via the shared helper) when
//! `STOREFRONT_TEST_DATABASE_URL` is unset, so plain `cargo test` stays green
//! without a scratch server; `scratch_target_validation` never skips. Tests
//! are plain `#[test]` fns driving the harness runtime through
//! `ScratchDb::block_on` — see `common` for why (`Drop` cannot block a
//! `#[tokio::test]` executor).

mod common;

use common::{assert_ambient_pg_env_clean, validate_scratch_target, ScratchDb};

/// The verified public schema after 0001..0010 (sorted, `information_schema`
/// order). A new table is a deliberate migration-contract change: update this
/// list consciously, never by making the test fuzzy.
const EXPECTED_TABLES: &[&str] = &[
    "admin_users",
    "audit_log",
    "order_items",
    "orders",
    "payment_events",
    "pieces",
    "product_content",
    "products",
    "reference_prices",
    "reservation_requests",
    "revoked_admin_sessions",
    "settings",
    "site_content",
];

/// The product deliberately left without a verified reference price
/// (TRUST-02): the storefront shows "verification pending" instead of an
/// invented comparison price.
const NO_REFERENCE_PRICE_SLUG: &str = "ph-1-1-piano-table-limited";

/// Marker proving an admin edit survived a seed replay in
/// `seed_never_overwrites_admin_edits`.
const EDIT_MARKER: &str = "ADMIN-EDIT-MARKER-9c2f";

/// Row counts of the opening drop (the 0003 + 0005 seed contract), covering
/// ALL 13 tables so a fresh apply AND every seed replay check the complete
/// state. The seven always-empty tables are counted alongside the seeded ones
/// — a non-zero count there is a regression even though they are "not part of
/// the seed": `settings` is CONFIG-01 (overrides table, never seeded),
/// `audit_log` is written only by the D2 admin console, `admin_users` holds
/// no seeded secrets (the server upserts the first admin from env at boot),
/// `orders`/`payment_events` are runtime money-path rows (0006: created only
/// by real reservations and verified gateway events),
/// `revoked_admin_sessions` is written only by admin logout (0008), and
/// `reservation_requests` is written only by real zero-stock inquiries
/// (0015).
/// `site_content` is 36 rows after 0003 plus the 6 atmosphere rows
/// (dayLabel / nightLabel / caption x 2 locales) that 0005 adds = 42, plus
/// the 18 configurable storefront/checkout UI copy keys x 2 locales that 0010
/// adds = 78, plus the 5 Stripe commission pass-through keys x 2 locales that
/// 0011 adds = 88. 0009 only REWRITES existing values (copy cleanup), so it
/// never moved a count.
struct SeedCounts {
    products: i64,
    pieces: i64,
    product_content: i64,
    reference_prices: i64,
    site_content: i64,
    settings: i64,
    audit_log: i64,
    admin_users: i64,
    orders: i64,
    order_items: i64,
    payment_events: i64,
    revoked_admin_sessions: i64,
    reservation_requests: i64,
}

impl SeedCounts {
    /// Reads the counts from a scratch database.
    fn read(db: &ScratchDb) -> SeedCounts {
        SeedCounts {
            products: count(db, "products"),
            pieces: count(db, "pieces"),
            product_content: count(db, "product_content"),
            reference_prices: count(db, "reference_prices"),
            site_content: count(db, "site_content"),
            settings: count(db, "settings"),
            audit_log: count(db, "audit_log"),
            admin_users: count(db, "admin_users"),
            orders: count(db, "orders"),
            order_items: count(db, "order_items"),
            payment_events: count(db, "payment_events"),
            revoked_admin_sessions: count(db, "revoked_admin_sessions"),
            reservation_requests: count(db, "reservation_requests"),
        }
    }

    /// Fail-loud against the verified fresh-apply counts; `phase` names the
    /// point in the test so a failure says WHERE the drift happened.
    fn assert_opening_drop(&self, phase: &str) {
        assert_eq!(self.products, 8, "products after {phase}");
        assert_eq!(self.pieces, 16, "pieces after {phase}");
        assert_eq!(self.product_content, 56, "product_content after {phase}");
        assert_eq!(self.reference_prices, 7, "reference_prices after {phase}");
        assert_eq!(self.site_content, 88, "site_content after {phase}");
        assert_eq!(
            self.settings, 0,
            "settings must stay empty after {phase} (CONFIG-01: overrides \
             table, never seeded)"
        );
        assert_eq!(
            self.audit_log, 0,
            "audit_log must stay empty after {phase} (written only by the D2 \
             admin console)"
        );
        assert_eq!(
            self.admin_users, 0,
            "admin_users must stay empty after {phase} (no seeded secrets; \
             the server upserts the first admin from env at boot)"
        );
        assert_eq!(
            self.orders, 0,
            "orders must stay empty after {phase} (runtime money-path rows: \
             created only by real reservations, never by the seed)"
        );
        assert_eq!(
            self.order_items, 0,
            "order_items must stay empty after {phase} (runtime money-path rows: \
             created only by real reservations, never by the seed)"
        );
        assert_eq!(
            self.payment_events, 0,
            "payment_events must stay empty after {phase} (PAY-01 ledger: \
             written only by verified gateway events)"
        );
        assert_eq!(
            self.revoked_admin_sessions, 0,
            "revoked_admin_sessions must stay empty after {phase} (session \
             revocation ledger: written only by admin logout)"
        );
        assert_eq!(
            self.reservation_requests, 0,
            "reservation_requests must stay empty after {phase} (runtime \
             zero-stock inquiries: created only by real POST /api/reservations, \
             never by the seed)"
        );
    }
}

/// `SELECT COUNT(*)` against a known table name (constants only — identifiers
/// cannot be bound as parameters).
fn count(db: &ScratchDb, table: &str) -> i64 {
    db.block_on(async {
        sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
            .fetch_one(db.pool())
            .await
            .unwrap_or_else(|e| panic!("COUNT(*) failed for table {table}: {e}"))
    })
}

/// Base-table names in the `public` schema, sorted (information_schema order).
fn public_tables(db: &ScratchDb) -> Vec<String> {
    db.block_on(async {
        sqlx::query_scalar(
            "SELECT table_name FROM information_schema.tables \
             WHERE table_schema = 'public' AND table_type = 'BASE TABLE' \
             ORDER BY table_name",
        )
        .fetch_all(db.pool())
        .await
        .expect("information_schema.tables query failed")
    })
}

/// One `site_content` value by (key, locale), or `None` when the row is absent.
fn site_content_value(db: &ScratchDb, key: &str, locale: &str) -> Option<String> {
    db.block_on(async {
        sqlx::query_scalar::<_, String>(
            "SELECT value FROM site_content WHERE key = $1 AND locale = $2",
        )
        .bind(key)
        .bind(locale)
        .fetch_optional(db.pool())
        .await
        .unwrap_or_else(|e| panic!("site_content lookup failed for ({key}, {locale}): {e}"))
    })
}

/// One `product_content` value by (product slug, locale, field), or `None`
/// when the row is absent.
fn product_content_value(db: &ScratchDb, slug: &str, locale: &str, field: &str) -> Option<String> {
    db.block_on(async {
        sqlx::query_scalar::<_, String>(
            "SELECT pc.value FROM product_content pc \
             JOIN products p ON p.id = pc.product_id \
             WHERE p.slug = $1 AND pc.locale = $2 AND pc.field = $3",
        )
        .bind(slug)
        .bind(locale)
        .bind(field)
        .fetch_optional(db.pool())
        .await
        .unwrap_or_else(|e| {
            panic!("product_content lookup failed for ({slug}, {locale}, {field}): {e}")
        })
    })
}

/// Every seeded copy row still mentioning parallel import, as
/// `(table, row id, locale)` triples — EMPTY is the 0009 contract. Case-
/// insensitive on the ASCII phrases; `平行進口` has no case.
fn parallel_import_mentions(db: &ScratchDb) -> Vec<(String, String, String)> {
    db.block_on(async {
        sqlx::query_as::<_, (String, String, String)>(
            "SELECT 'site_content' AS source, key AS row_id, locale FROM site_content \
             WHERE lower(value) LIKE '%parallel-import%' \
                OR lower(value) LIKE '%parallel import%' \
                OR value LIKE '%平行進口%' \
             UNION ALL \
             SELECT 'product_content', p.slug || '.' || pc.field, pc.locale \
             FROM product_content pc JOIN products p ON p.id = pc.product_id \
             WHERE lower(pc.value) LIKE '%parallel-import%' \
                OR lower(pc.value) LIKE '%parallel import%' \
                OR pc.value LIKE '%平行進口%' \
             ORDER BY 1, 2, 3",
        )
        .fetch_all(db.pool())
        .await
        .expect("parallel-import copy sweep failed")
    })
}

/// The five values 0009 rewrites, in a fixed order — compared before and after
/// a migration replay to prove the replay is a no-op.
fn cleaned_copy_snapshot(db: &ScratchDb) -> Vec<Option<String>> {
    vec![
        product_content_value(db, "ph-2-1-table-chrome", "zh-HK", "electrical"),
        site_content_value(db, "drop.framing", "en"),
        site_content_value(db, "drop.framing", "zh-HK"),
        site_content_value(db, "trust.disclosure", "en"),
        site_content_value(db, "trust.disclosure", "zh-HK"),
    ]
}

/// A representative slice of the 0010 configurable UI copy plus the 0011
/// commission copy, in a fixed order:
/// `(key, locale, seeded value)`. Used to pin the fresh-apply copy and to
/// prove a replay neither changes nor clobbers it.
const UI_COPY_SAMPLES: &[(&str, &str, &str)] = &[
    ("header.atmosphere.day", "en", "Daylight 5500K"),
    ("header.atmosphere.day", "zh-HK", "日光 5500K"),
    ("hero.cta", "en", "Explore Collection ↓"),
    ("hero.cta", "zh-HK", "瀏覽典藏系列 ↓"),
    (
        "gallery.ph.heading",
        "en",
        "GALLERY I · POUL HENNINGSEN FLAGSHIP TABLE SERIES",
    ),
    (
        "gallery.ph.heading",
        "zh-HK",
        "第一展區 · Poul Henningsen 經典檯燈系列",
    ),
    (
        "delivery.note",
        "en",
        "Complimentary Hong Kong courier or personal hand-delivery arranged upon settlement.",
    ),
    (
        "delivery.note",
        "zh-HK",
        "完成付款後，由專人安排香港免費速遞或親自送遞交收。",
    ),
    (
        "checkout.hold.title",
        "en",
        "Vault Stock Atomically Locked for Your Order",
    ),
    (
        "checkout.hold.title",
        "zh-HK",
        "存倉已為閣下原子鎖定（防止超賣）",
    ),
    // 0011 — the Stripe commission pass-through copy (Option A gross-up).
    (
        "checkout.summary.subtotal",
        "en",
        "Subtotal (Excl. Stripe Fee)",
    ),
    (
        "checkout.summary.subtotal",
        "zh-HK",
        "作品小計（未含手續費）",
    ),
    (
        "checkout.summary.stripeFee",
        "en",
        "Stripe Card Processing Fee",
    ),
    ("checkout.summary.stripeFee", "zh-HK", "Stripe 信用卡手續費"),
    (
        "checkout.summary.stripeFeeWaived",
        "en",
        "Waived (HK$0 via FPS)",
    ),
    (
        "checkout.summary.stripeFeeWaived",
        "zh-HK",
        "免手續費（轉數快 HK$0）",
    ),
    ("checkout.summary.total", "en", "Total Payable"),
    ("checkout.summary.total", "zh-HK", "應付總額"),
    (
        "checkout.fee.notice",
        "en",
        "Paying by Stripe Credit Card transfers the gateway commission to the \
         order total (rounded up to the nearest dollar). Choose HK FPS for \
         zero fee.",
    ),
    (
        "checkout.fee.notice",
        "zh-HK",
        "選擇 Stripe 信用卡付款將由買家承擔平台手續費（進位至整數港元）；\
         選擇香港轉數快 (FPS) 則免收手續費。",
    ),
];

/// The current values of [`UI_COPY_SAMPLES`], in the same order.
fn ui_copy_snapshot(db: &ScratchDb) -> Vec<Option<String>> {
    UI_COPY_SAMPLES
        .iter()
        .map(|(key, locale, _)| site_content_value(db, key, locale))
        .collect()
}

/// NETWORK-FREE endpoint-allowlist test: `validate_scratch_target` is pure
/// (it parses and inspects the URL, never connects), so this runs on every
/// `cargo test` with no env gate and pins both the accepted spellings and the
/// refused shapes without a scratch server.
#[test]
fn scratch_target_validation() {
    // The sanctioned endpoint: loopback TCP on the pinned scratch port, in
    // every spelling `get_host()` can yield (name, IPv4 literal, bracketed
    // IPv6 literal).
    for url in [
        "postgres://u:p@localhost:55433/x",
        "postgres://u:p@127.0.0.1:55433/x",
        "postgres://u:p@[::1]:55433/x",
    ] {
        validate_scratch_target(url)
            .unwrap_or_else(|e| panic!("scratch endpoint {url:?} must be accepted: {e}"));
    }

    // Refusals. Each entry names WHY the shape is refused.
    for (url, why) in [
        (
            "postgres://u:p@localhost:55432/x",
            "the shared verify DB port",
        ),
        (
            "postgres://u:p@localhost:5432/x",
            "the cluster's native port",
        ),
        (
            "postgres://u:p@db.example.com:55433/x",
            "a remote host on the scratch port",
        ),
        (
            "postgres://%2Fvar%2Frun%2Fpostgresql/x",
            "a Unix socket-path URL",
        ),
        (
            "postgres://u:p@localhost:55433/x?host=/var/run/postgresql",
            "a socket override riding a sanctioned TCP host:port — isolates \
             the get_socket() guard (without it this shape passes the \
             loopback host and port checks)",
        ),
        ("not a url", "an unparseable string"),
    ] {
        assert!(
            validate_scratch_target(url).is_err(),
            "validate_scratch_target must refuse {url:?} ({why})"
        );
    }

    // The verify-DB refusal must carry the full story in its message: WHICH
    // database is being protected and WHAT the sanctioned recipe is instead.
    let verify_err = validate_scratch_target("postgres://u:p@localhost:55432/x")
        .expect_err("55432 must be refused");
    assert!(
        verify_err.contains("verify"),
        "55432 refusal must name the shared verify DB: {verify_err}"
    );
    assert!(
        verify_err.contains("storefront_scratch") && verify_err.contains("55433"),
        "55432 refusal must name the scratch recipe: {verify_err}"
    );
}

/// NETWORK-FREE ambient-env policy regression: `assert_ambient_pg_env_clean`
/// is pure over its lookup, so the tests drive a MOCK environment — mutating
/// the process env from a test would race the parallel test threads, and
/// libtest captures each test's panic, so `should_panic` on a mock is the
/// honest way to pin the refusal. These two cover the POLICY; the live
/// wiring (one std::env closure in `ScratchDb::new`) is exercised by the
/// architect's live gate, not by these.
#[test]
#[should_panic(expected = "PGOPTIONS")]
fn ambient_pgoptions_set_refuses_the_run() {
    assert_ambient_pg_env_clean(|name| {
        (name == "PGOPTIONS").then(|| "-c search_path=pg_catalog".to_string())
    });
}

#[test]
fn ambient_pg_env_clean_passes() {
    assert_ambient_pg_env_clean(|_| None);
}

#[test]
fn migrations_apply_in_order_on_fresh_db() {
    let Some(url) = common::scratch_db_url() else {
        // Skip: the helper has already printed the loud banner.
        return;
    };
    let db = ScratchDb::new(&url, "migration_order");
    db.apply_migrations();

    let tables = public_tables(&db);
    let expected: Vec<String> = EXPECTED_TABLES.iter().map(|t| t.to_string()).collect();
    assert_eq!(tables, expected, "public base tables after 0001..0011");

    // SeedCounts::assert_opening_drop covers ALL 12 tables: the seeded five at
    // their verified counts plus settings/audit_log/admin_users/orders/
    // payment_events/revoked_admin_sessions at 0. 0009 only REWRITES values,
    // so it left the 0001..0008 counts untouched; 0010 adds 36 site_content
    // rows (18 keys x 2 locales), moving that count from 42 to 78; 0011 adds
    // 10 more (5 keys x 2 locales), moving it to 88.
    SeedCounts::read(&db).assert_opening_drop("0001..0011");

    // DROP-01 numbering: pieces 1-16, spread over exactly the 8 seeded SKUs.
    let (min_piece, max_piece, distinct_products) = db.block_on(async {
        sqlx::query_as::<_, (i32, i32, i64)>(
            "SELECT MIN(piece_no), MAX(piece_no), COUNT(DISTINCT product_id) \
             FROM pieces",
        )
        .fetch_one(db.pool())
        .await
        .expect("pieces numbering query failed")
    });
    assert_eq!(min_piece, 1, "lowest piece number after 0001..0010");
    assert_eq!(max_piece, 16, "highest piece number after 0001..0010");
    assert_eq!(
        distinct_products, 8,
        "piece numbers must cover all 8 seeded products"
    );

    // TRUST-02: the PH 1/1 Piano Table intentionally gets no reference price,
    // so the UI can say "verification pending" instead of inventing one. The
    // check must not pass vacuously: first prove the product row EXISTS (a
    // joined count that silently matches nothing when the product is missing
    // would fake this green), THEN count reference_prices by ITS id.
    let product_id: i64 = db
        .block_on(async {
            sqlx::query_scalar::<_, i64>("SELECT id FROM products WHERE slug = $1")
                .bind(NO_REFERENCE_PRICE_SLUG)
                .fetch_optional(db.pool())
                .await
                .expect("products lookup failed")
        })
        .unwrap_or_else(|| {
            panic!(
                "seeded product {NO_REFERENCE_PRICE_SLUG} must exist after \
                 0001..0010 (TRUST-02)"
            )
        });
    let unpriced_references: i64 = db.block_on(async {
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM reference_prices WHERE product_id = $1")
            .bind(product_id)
            .fetch_one(db.pool())
            .await
            .expect("reference_prices lookup failed")
    });
    assert_eq!(
        unpriced_references, 0,
        "{NO_REFERENCE_PRICE_SLUG} (id {product_id}) must have no reference \
         price row (TRUST-02)"
    );

    // LANG-01 (single language per page): the 404 title AND description are
    // one string per locale, no bilingual pair — pinned verbatim as seeded in
    // 0003_seed_opening_drop.sql.
    for (key, locale, want) in [
        ("notFound.title", "en", "{brand} | Page not found"),
        ("notFound.title", "zh-HK", "{brand} | 找不到頁面"),
        (
            "notFound.description",
            "en",
            "Page not found. {brand}, curated designer homeware, Hong Kong.",
        ),
        (
            "notFound.description",
            "zh-HK",
            "找不到頁面。{brand}，香港精選設計家居。",
        ),
    ] {
        assert_eq!(
            site_content_value(&db, key, locale).as_deref(),
            Some(want),
            "site_content ({key}, {locale}) after 0001..0010"
        );
    }

    // 0009 copy cleanup: NO seeded row in either copy table may mention
    // parallel import / 平行進口 (the founder-facing provenance rewrite).
    assert_eq!(
        parallel_import_mentions(&db),
        Vec::new(),
        "no seeded copy may mention parallel import after 0001..0010"
    );

    // 0009 (product copy): the PH electrical spec describes authentic goods,
    // never the sourcing channel.
    let electrical = product_content_value(&db, "ph-2-1-table-chrome", "zh-HK", "electrical")
        .unwrap_or_else(|| {
            panic!("ph-2-1-table-chrome (zh-HK) electrical copy must exist after 0001..0010")
        });
    assert!(
        electrical.contains("原裝歐洲規格正貨並於香港開箱驗收"),
        "the PH electrical copy must say 正貨 after 0009: {electrical}"
    );

    // 0012 (founder decision 2026-10-30): the seeded Hero copy becomes the short,
    // two-line Mohd-aesthetic default. Assert the EXACT value for all four rows —
    // "no counter tokens" alone would let any clean-but-wrong copy pass.
    for (key, locale, want) in HERO_COPY_DEFAULTS {
        assert_eq!(
            site_content_value(&db, key, locale).as_deref(),
            Some(*want),
            "site_content ({key}, {locale}) after 0001..0012"
        );
        assert!(
            !want.contains("{pieces}") && !want.contains("numbered"),
            "the shipped {key} ({locale}) default carries no piece counter (DROP-01)"
        );
    }

    // …and the paragraph still quotes no competitor/showroom price (0009).
    for locale in ["en", "zh-HK"] {
        let framing = site_content_value(&db, "drop.framing", locale)
            .unwrap_or_else(|| panic!("drop.framing ({locale}) must exist after 0001..0012"));
        for token in ["15%", "showroom", "Showroom", "陳列室", "under retail"] {
            assert!(
                !framing.contains(token),
                "drop.framing ({locale}) must not quote {token:?}: {framing}"
            );
        }
    }

    // 0009 (site copy): the provenance disclosure loses only the
    // "parallel-import" label — the factual independent-seller disclosure stays.
    for (locale, independent_seller) in [
        ("en", "not an authorised Louis Poulsen dealer"),
        ("zh-HK", "並非 Louis Poulsen 授權經銷商"),
    ] {
        let disclosure = site_content_value(&db, "trust.disclosure", locale)
            .unwrap_or_else(|| panic!("trust.disclosure ({locale}) must exist after 0001..0010"));
        assert!(
            disclosure.contains("{brand}"),
            "trust.disclosure ({locale}) must keep its {{brand}} placeholder: {disclosure}"
        );
        assert!(
            disclosure.contains(independent_seller),
            "trust.disclosure ({locale}) must keep the independent-seller fact: {disclosure}"
        );
    }

    // 0010 (configurable UI copy): the Site Copy Studio keys land in BOTH
    // locales with their founder-approved opening copy, so the operator has
    // something real to edit from the first boot.
    for (key, locale, want) in UI_COPY_SAMPLES {
        assert_eq!(
            site_content_value(&db, key, locale).as_deref(),
            Some(*want),
            "site_content ({key}, {locale}) after 0001..0010"
        );
    }

    // 0013 (additional gallery photos): every seeded product starts with an
    // empty `additional_images` TEXT[] column, and replaying 0013 is a no-op.
    let additional_lists: Vec<Vec<String>> = db.block_on(async {
        sqlx::query_scalar("SELECT additional_images FROM products ORDER BY id")
            .fetch_all(db.pool())
            .await
            .expect("additional_images query failed")
    });
    assert_eq!(additional_lists.len(), 8);
    assert!(
        additional_lists.iter().all(Vec::is_empty),
        "all seeded products must start with empty additional_images"
    );
    db.apply_migration_file("0013_product_additional_images.sql");

    // 0014 (Stripe Checkout Session binding): every column exists, is NOT
    // NULL with an empty / FALSE default, and replaying 0014 is a no-op.
    let session_columns: Vec<(String, String, String, String)> = db.block_on(async {
        sqlx::query_as(
            "SELECT column_name::TEXT, data_type::TEXT, is_nullable::TEXT, \
                 COALESCE(column_default, '')::TEXT \
             FROM information_schema.columns \
             WHERE table_name = 'orders' \
               AND column_name IN ('stripe_checkout_session_id', 'stripe_checkout_url', \
                                   'stripe_checkout_form_body', 'stripe_checkout_cancel_locked', \
                                   'stripe_checkout_gateway_closed', \
                                   'stripe_checkout_legacy_untracked') \
             ORDER BY column_name",
        )
        .fetch_all(db.pool())
        .await
        .expect("orders column query failed")
    });
    assert_eq!(session_columns.len(), 6, "0014 must add all six columns");
    for (name, data_type, nullable, default) in &session_columns {
        assert_eq!(nullable, "NO", "{name} must be NOT NULL");
        if name == "stripe_checkout_cancel_locked"
            || name == "stripe_checkout_gateway_closed"
            || name == "stripe_checkout_legacy_untracked"
        {
            assert_eq!(data_type, "boolean");
            assert_eq!(default, "false", "{name} must default to FALSE");
        } else {
            assert_eq!(data_type, "text");
            assert!(
                default.starts_with("''"),
                "{name} must default to '' (got {default})"
            );
        }
    }
    db.apply_migration_file("0014_stripe_checkout_session.sql");
    db.apply_migration_file("0014_stripe_checkout_session.sql");
}

/// The 0012 opening values for the two operator-editable Hero keys.
const HERO_COPY_DEFAULTS: &[(&str, &str, &str)] = &[
    ("hero.lead", "en", "Sculptural Danish light, in Hong Kong."),
    ("hero.lead", "zh-HK", "丹麥建築光影 · 香港現貨典藏"),
    (
        "drop.framing",
        "en",
        "Authentic European lighting icons, curated in Hong Kong for direct local delivery.",
    ),
    (
        "drop.framing",
        "zh-HK",
        "精選歐洲經典建築燈飾，香港現貨典藏，專人預約直送府上。",
    ),
];

/// 0009 replay safety: the cleanup rewrites the VERBATIM seeded phrases only,
/// so replaying it is a no-op AND an admin-rewritten paragraph survives it
/// (the product studio is the copy owner after launch, never a migration).
#[test]
fn parallel_import_cleanup_is_idempotent_and_never_clobbers_admin_copy() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "copy_cleanup");
    db.apply_migrations();
    assert_eq!(parallel_import_mentions(&db), Vec::new());

    // The replay is a no-op on every value 0009 touches, and it never adds or
    // removes rows.
    let before = cleaned_copy_snapshot(&db);
    db.apply_migration_file("0009_clean_parallel_import_copy.sql");
    assert_eq!(
        cleaned_copy_snapshot(&db),
        before,
        "replaying 0009 must leave the cleaned values untouched"
    );
    SeedCounts::read(&db).assert_opening_drop("0009 replay");

    // An admin rewrite is never clobbered: the guarded `replace()` no longer
    // matches once the seeded sentence is gone.
    const ADMIN_MARKER: &str = "ADMIN-REWRITTEN-FRAMING-7a1c — {pieces} pieces.";
    db.block_on(async {
        sqlx::query(
            "UPDATE site_content SET value = $1 \
             WHERE key = 'drop.framing' AND locale = 'en'",
        )
        .bind(ADMIN_MARKER)
        .execute(db.pool())
        .await
        .expect("admin copy rewrite failed");
    });
    db.apply_migration_file("0009_clean_parallel_import_copy.sql");
    assert_eq!(
        site_content_value(&db, "drop.framing", "en").as_deref(),
        Some(ADMIN_MARKER),
        "0009 must never overwrite admin-rewritten storefront copy"
    );
}

#[test]
fn seed_replay_twice_is_idempotent() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "seed_replay");
    db.apply_migrations();
    SeedCounts::read(&db).assert_opening_drop("0001..0010");

    // Replay 0003 twice more: each replay must apply without error (the whole
    // file runs through sqlx; a conflict would surface as a panic) and leave
    // every seeded count untouched.
    for replay in 1..=2 {
        db.apply_migration_file("0003_seed_opening_drop.sql");
        SeedCounts::read(&db).assert_opening_drop(&format!("seed replay #{replay}"));
    }

    // 0010 is an `INSERT ... ON CONFLICT (key, locale) DO NOTHING`: replaying
    // it twice adds zero rows AND leaves an operator-edited value untouched.
    const UI_COPY_EDIT: &str = "ADMIN-EDITED-HOLD-TITLE-4b8e";
    let before = ui_copy_snapshot(&db);
    let edited_index = UI_COPY_SAMPLES
        .iter()
        .position(|(key, locale, _)| *key == "checkout.hold.title" && *locale == "en")
        .expect("checkout.hold.title (en) must be one of the UI copy samples");
    db.block_on(async {
        let edited = sqlx::query(
            "UPDATE site_content SET value = $1 \
             WHERE key = 'checkout.hold.title' AND locale = 'en'",
        )
        .bind(UI_COPY_EDIT)
        .execute(db.pool())
        .await
        .expect("configurable UI copy edit failed");
        assert_eq!(
            edited.rows_affected(),
            1,
            "UI copy edit must touch exactly one site_content row"
        );
    });
    for replay in 1..=2 {
        db.apply_migration_file("0010_seed_configurable_ui_copy.sql");
        SeedCounts::read(&db).assert_opening_drop(&format!("0010 replay #{replay}"));
    }
    assert_eq!(
        site_content_value(&db, "checkout.hold.title", "en").as_deref(),
        Some(UI_COPY_EDIT),
        "0010 replay must never overwrite an operator-edited UI copy value"
    );
    let after = ui_copy_snapshot(&db);
    for (i, (before_value, after_value)) in before.iter().zip(after.iter()).enumerate() {
        if i == edited_index {
            continue;
        }
        assert_eq!(
            after_value, before_value,
            "0010 replay must not change seeded UI copy sample #{i}"
        );
    }
}

/// 0011 replay safety + the storage invariant: the Stripe commission
/// pass-through split (`total = subtotal + payment_fee`) is enforced by a CHECK
/// constraint, the back-fill only ever touches pre-0011 rows (a real split is
/// never rewritten), and replaying the file twice is a no-op for both the
/// schema and the 10 seeded copy rows.
/// Inserts one order row (valid against the 0011 money CHECK).
fn insert_order(db: &ScratchDb, code: &str, payment_method: &str, status: &str) {
    db.block_on(async {
        let product_id: i64 = sqlx::query_scalar("SELECT id FROM products ORDER BY id LIMIT 1")
            .fetch_one(db.pool())
            .await
            .expect("seeded product lookup failed");
        sqlx::query(
            "INSERT INTO orders (order_code, product_id, product_slug, quantity, \
                 unit_price_cents, subtotal_cents, payment_fee_cents, total_cents, \
                 currency, payment_method, status, customer_name, customer_email, \
                 expires_at) \
             VALUES ($1, $2, 'legacy', 1, 100000, 100000, 0, 100000, \
                 'HKD', $3, $4, 'Test', 'test@example.com', now() + interval '1 hour')",
        )
        .bind(code)
        .bind(product_id)
        .bind(payment_method)
        .bind(status)
        .execute(db.pool())
        .await
        .expect("order insert failed");
    });
}

fn legacy_flag(db: &ScratchDb, code: &str) -> bool {
    db.block_on(async {
        sqlx::query_scalar(
            "SELECT stripe_checkout_legacy_untracked FROM orders WHERE order_code = $1",
        )
        .bind(code)
        .fetch_one(db.pool())
        .await
        .expect("legacy flag lookup failed")
    })
}

#[test]
fn stripe_checkout_0014_flags_only_pre_rollout_reserved_card_holds_once() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "stripe_legacy_0014");
    for file_name in [
        "0001_init.sql",
        "0002_catalogue_content.sql",
        "0003_seed_opening_drop.sql",
        "0004_admin.sql",
        "0005_flagship_media_specs.sql",
        "0006_orders_reservations.sql",
        "0007_multi_sku_fps_media.sql",
        "0008_payment_email_session_hardening.sql",
        "0009_clean_parallel_import_copy.sql",
        "0010_seed_configurable_ui_copy.sql",
        "0011_stripe_fee_passthrough.sql",
        "0012_hero_copy_mohd_aesthetic.sql",
        "0013_product_additional_images.sql",
    ] {
        db.apply_migration_file(file_name);
    }
    // Orders that exist BEFORE the rollout.
    insert_order(&db, "PRE-CARD-RESERVED", "card", "reserved");
    insert_order(&db, "PRE-FPS-RESERVED", "fps", "reserved");
    insert_order(&db, "PRE-CARD-PAID", "card", "paid");

    db.apply_migration_file("0014_stripe_checkout_session.sql");
    assert!(
        legacy_flag(&db, "PRE-CARD-RESERVED"),
        "a live pre-rollout card hold may have an unrecorded session"
    );
    assert!(
        !legacy_flag(&db, "PRE-FPS-RESERVED"),
        "FPS never had a Stripe session"
    );
    assert!(
        !legacy_flag(&db, "PRE-CARD-PAID"),
        "a settled order is not a hold"
    );

    // Post-rollout orders are never flagged by a replay.
    insert_order(&db, "POST-CARD-RESERVED", "card", "reserved");
    db.apply_migration_file("0014_stripe_checkout_session.sql");
    db.apply_migration_file("0014_stripe_checkout_session.sql");
    assert!(
        !legacy_flag(&db, "POST-CARD-RESERVED"),
        "replays must not flag new holds"
    );
    assert!(
        legacy_flag(&db, "PRE-CARD-RESERVED"),
        "replays keep the original flag"
    );
}

#[test]
fn stripe_fee_passthrough_migration_is_idempotent_and_guards_the_total() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "stripe_fee_0011");
    db.apply_migrations();

    // (a) The two money columns exist, are NOT NULL and default to 0, so a
    // writer that only knows `total_cents` still lands a consistent row.
    let columns: Vec<(String, String, Option<String>)> = db.block_on(async {
        sqlx::query_as(
            "SELECT column_name, is_nullable, column_default \
             FROM information_schema.columns \
             WHERE table_name = 'orders' \
               AND column_name IN ('subtotal_cents', 'payment_fee_cents') \
             ORDER BY column_name",
        )
        .fetch_all(db.pool())
        .await
        .expect("orders column introspection failed")
    });
    assert_eq!(
        columns
            .iter()
            .map(|(name, nullable, default)| (name.as_str(), nullable.as_str(), default.is_some()))
            .collect::<Vec<_>>(),
        vec![
            ("payment_fee_cents", "NO", true),
            ("subtotal_cents", "NO", true),
        ],
        "0011 must add both money columns NOT NULL with a default"
    );

    // (b) The reconciliation CHECK is installed under its documented name.
    let constraint: Option<String> = db.block_on(async {
        sqlx::query_scalar(
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint \
             WHERE conname = 'orders_total_equals_subtotal_plus_fee'",
        )
        .fetch_optional(db.pool())
        .await
        .expect("constraint lookup failed")
    });
    let constraint = constraint.expect("0011 must install orders_total_equals_subtotal_plus_fee");
    assert!(
        constraint.contains("total_cents = (subtotal_cents + payment_fee_cents)"),
        "the CHECK must pin total = subtotal + fee: {constraint}"
    );

    // (c) A drifting row is refused by Postgres, not just by the API: the
    // amount the gateway must match can never be unexplainable.
    let product_id: i64 = db.block_on(async {
        sqlx::query_scalar("SELECT id FROM products ORDER BY id LIMIT 1")
            .fetch_one(db.pool())
            .await
            .expect("seeded product lookup failed")
    });
    let drifting: Result<i64, sqlx::Error> = db.block_on(async {
        sqlx::query_scalar(
            "INSERT INTO orders (order_code, product_id, product_slug, quantity, \
                 unit_price_cents, subtotal_cents, payment_fee_cents, total_cents, \
                 currency, payment_method, status, customer_name, customer_email, \
                 expires_at) \
             VALUES ('0011-DRIFT', $1, 'drift', 1, 100_000, 100_000, 6_000, 100_000, \
                 'HKD', 'card', 'reserved', 'Test', 'test@example.com', \
                 now() + interval '1 day') \
             RETURNING id",
        )
        .bind(product_id)
        .fetch_one(db.pool())
        .await
    });
    assert!(
        drifting.is_err(),
        "a total that omits the fee must be refused by the CHECK constraint"
    );

    // (d) A consistent split is accepted, and a legacy-shaped row (subtotal 0,
    // fee 0, non-zero total) can never exist — the migration back-filled it.
    let order_id: i64 = db.block_on(async {
        sqlx::query_scalar(
            "INSERT INTO orders (order_code, product_id, product_slug, quantity, \
                 unit_price_cents, subtotal_cents, payment_fee_cents, total_cents, \
                 currency, payment_method, status, customer_name, customer_email, \
                 expires_at) \
             VALUES ('0011-OK', $1, 'split', 1, 100_000, 100_000, 6_000, 106_000, \
                 'HKD', 'card', 'reserved', 'Test', 'test@example.com', \
                 now() + interval '1 day') \
             RETURNING id",
        )
        .bind(product_id)
        .fetch_one(db.pool())
        .await
        .expect("a consistent subtotal + fee + total split must be accepted")
    });
    let legacy_shaped: i64 = db.block_on(async {
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM orders WHERE total_cents > 0 AND subtotal_cents = 0",
        )
        .fetch_one(db.pool())
        .await
        .expect("legacy-shape count failed")
    });
    assert_eq!(
        legacy_shaped, 0,
        "no order may carry a non-zero total with a zero subtotal after 0011"
    );

    // (e) Replaying 0011 twice is a no-op: the same 88 copy rows, the real
    // split untouched (the back-fill is guarded by `subtotal_cents = 0`), and
    // an operator-edited fee notice preserved.
    // (`SeedCounts::assert_opening_drop` cannot be used from here on: this test
    // legitimately created an order, and the seed counts pin `orders` at 0, so
    // the copy count is asserted directly instead.)
    for replay in 1..=2 {
        db.apply_migration_file("0011_stripe_fee_passthrough.sql");
        assert_eq!(
            count(&db, "site_content"),
            88,
            "site_content after 0011 replay #{replay}"
        );
        assert_eq!(
            count(&db, "orders"),
            1,
            "a 0011 replay must not insert or delete orders (replay #{replay})"
        );
    }
    let split: (i64, i64, i64) = db.block_on(async {
        sqlx::query_as(
            "SELECT subtotal_cents, payment_fee_cents, total_cents FROM orders WHERE id = $1",
        )
        .bind(order_id)
        .fetch_one(db.pool())
        .await
        .expect("order split read failed")
    });
    assert_eq!(
        split,
        (100_000, 6_000, 106_000),
        "a 0011 replay must never rewrite an already-split order"
    );

    const FEE_NOTICE_EDIT: &str = "ADMIN-EDITED-FEE-NOTICE-77c1";
    db.block_on(async {
        sqlx::query(
            "UPDATE site_content SET value = $1 \
             WHERE key = 'checkout.fee.notice' AND locale = 'en'",
        )
        .bind(FEE_NOTICE_EDIT)
        .execute(db.pool())
        .await
        .expect("fee notice edit failed");
    });
    db.apply_migration_file("0011_stripe_fee_passthrough.sql");
    assert_eq!(
        site_content_value(&db, "checkout.fee.notice", "en").as_deref(),
        Some(FEE_NOTICE_EDIT),
        "a 0011 replay must never overwrite an operator-edited fee notice"
    );
    assert_eq!(
        count(&db, "site_content"),
        88,
        "the fee-notice edit must not be re-seeded into a new row either"
    );
}

#[test]
fn seed_never_overwrites_admin_edits() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "admin_edits");
    db.apply_migrations();

    // Three admin edits, one per conflict target of the seed: a product row
    // (ON CONFLICT (slug)), a site_content row (ON CONFLICT (key, locale)) and
    // a piece row (ON CONFLICT (piece_no)). Piece 1 is seeded as
    // panthella-160-v3-beige; we move it to a DIFFERENT product.
    db.block_on(async {
        let edited = sqlx::query(
            "UPDATE products SET price_cents = 999900 \
             WHERE slug = 'panthella-160-v3-beige'",
        )
        .execute(db.pool())
        .await
        .expect("price edit failed");
        assert_eq!(
            edited.rows_affected(),
            1,
            "price edit must touch exactly one product row"
        );

        let edited = sqlx::query(
            "UPDATE site_content SET value = $1 \
             WHERE key = 'hero.eyebrow' AND locale = 'en'",
        )
        .bind(EDIT_MARKER)
        .execute(db.pool())
        .await
        .expect("site copy edit failed");
        assert_eq!(
            edited.rows_affected(),
            1,
            "site copy edit must touch exactly one site_content row"
        );

        let edited = sqlx::query(
            "UPDATE pieces SET product_id = \
             (SELECT id FROM products WHERE slug = 'ph-3-2-table-chrome') \
             WHERE piece_no = 1",
        )
        .execute(db.pool())
        .await
        .expect("piece re-assignment edit failed");
        assert_eq!(
            edited.rows_affected(),
            1,
            "piece edit must touch exactly one pieces row"
        );
    });

    db.apply_migration_file("0003_seed_opening_drop.sql");

    // The seed's documented contract (0003 header): an existing row is never
    // overwritten, so all three admin edits must survive the replay untouched.
    db.block_on(async {
        let price_cents: i64 = sqlx::query_scalar(
            "SELECT price_cents FROM products WHERE slug = 'panthella-160-v3-beige'",
        )
        .fetch_one(db.pool())
        .await
        .expect("product lookup failed");
        assert_eq!(
            price_cents, 999900,
            "seed replay must not overwrite the admin price edit"
        );

        let eyebrow = sqlx::query_scalar::<_, String>(
            "SELECT value FROM site_content WHERE key = 'hero.eyebrow' AND locale = 'en'",
        )
        .fetch_one(db.pool())
        .await
        .expect("site_content lookup failed");
        assert_eq!(
            eyebrow, EDIT_MARKER,
            "seed replay must not overwrite the admin site copy edit"
        );

        let piece_owner = sqlx::query_scalar::<_, String>(
            "SELECT p.slug FROM pieces JOIN products p ON p.id = pieces.product_id \
             WHERE pieces.piece_no = 1",
        )
        .fetch_one(db.pool())
        .await
        .expect("piece lookup failed");
        assert_eq!(
            piece_owner, "ph-3-2-table-chrome",
            "seed replay must not overwrite the admin piece re-assignment"
        );
    });
}

/// 0012 replay + operator-preservation safety.
///
/// The deploy hook re-applies 0012 on EVERY deployment (scripts/vps.mjs), so a
/// substring `LIKE '%{pieces}%'` guard would rewrite an operator's headline that
/// merely CONTAINS `{pieces}` (e.g. "我的 {pieces} 件典藏"). The migration matches
/// the complete legacy value by EQUALITY instead.
#[test]
fn hero_copy_refresh_is_idempotent_and_never_clobbers_operator_copy() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "hero_copy");
    db.apply_migrations();

    // The shipped defaults are in place after migration.
    for (key, locale, want) in HERO_COPY_DEFAULTS {
        assert_eq!(
            site_content_value(&db, key, locale).as_deref(),
            Some(*want),
            "after 0001..0012 ({key}, {locale})"
        );
    }
    let rows_before = SeedCounts::read(&db);

    // Replay is a no-op on every converged row and changes no row count.
    let snapshot = cleaned_copy_snapshot(&db);
    db.apply_migration_file("0012_hero_copy_mohd_aesthetic.sql");
    assert_eq!(
        cleaned_copy_snapshot(&db),
        snapshot,
        "replaying 0012 must leave converged values untouched"
    );
    SeedCounts::read(&db).assert_opening_drop("0012 replay");

    // An operator edit that CONTAINS the legacy `{pieces}` token is preserved:
    // equality (not substring LIKE) is what protects it.
    const OPERATOR: &str = "我的 {pieces} 件典藏 · 香港現貨";
    db.block_on(async {
        sqlx::query(
            "UPDATE site_content SET value = $1 WHERE key = 'hero.lead' AND locale = 'zh-HK'",
        )
        .bind(OPERATOR)
        .execute(db.pool())
        .await
        .expect("operator copy rewrite failed");
    });
    db.apply_migration_file("0012_hero_copy_mohd_aesthetic.sql");
    assert_eq!(
        site_content_value(&db, "hero.lead", "zh-HK").as_deref(),
        Some(OPERATOR),
        "0012 must never overwrite an operator headline that contains {{pieces}}"
    );

    // A legacy sentence with an operator WORD ADDED is also preserved.
    let augmented = format!(
        "{} (our own framing)",
        "An opening release of {pieces} individually numbered Louis Poulsen pieces. \
         Sourced directly from European design houses and inspected in Hong Kong before dispatch."
    );
    db.block_on(async {
        sqlx::query(
            "UPDATE site_content SET value = $1 WHERE key = 'drop.framing' AND locale = 'en'",
        )
        .bind(&augmented)
        .execute(db.pool())
        .await
        .expect("operator framing rewrite failed");
    });
    db.apply_migration_file("0012_hero_copy_mohd_aesthetic.sql");
    assert_eq!(
        site_content_value(&db, "drop.framing", "en").as_deref(),
        Some(augmented.as_str()),
        "0012 must only rewrite the complete verbatim legacy sentence"
    );

    // …and the untouched rows still verify against the pre-run row counts.
    rows_before.assert_opening_drop("0012 operator-preservation");
}

/// 0015 replay safety: the deploy hook re-applies `0015_reservation_requests`
/// on EVERY deployment (scripts/vps.mjs), so replaying it must be a no-op —
/// the sequence, table, CHECK constraints and both indexes are all
/// `IF NOT EXISTS`, and no row is ever written by the migration itself.
#[test]
fn reservation_requests_migration_is_idempotent() {
    let Some(url) = common::scratch_db_url() else {
        return;
    };
    let db = ScratchDb::new(&url, "reservation_requests");
    db.apply_migrations();

    assert_eq!(
        count(&db, "reservation_requests"),
        0,
        "0015 must never seed a reservation request"
    );

    for replay in 1..=2 {
        db.apply_migration_file("0015_reservation_requests.sql");
        SeedCounts::read(&db).assert_opening_drop(&format!("0015 replay #{replay}"));
        assert_eq!(
            count(&db, "reservation_requests"),
            0,
            "replaying 0015 must write no rows (replay #{replay})"
        );
    }
}
