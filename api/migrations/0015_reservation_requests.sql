-- 0015_reservation_requests.sql — Zero-Stock Product Reservation Flow.
--
-- A zero-stock SKU (or any SKU whose drop has sold through) can still be
-- reserved: the customer leaves an inquiry the operator works by hand, so no
-- stock is ever oversold and no reservation holds live units. The API
-- (`POST /api/reservations`) validates, rate-limits, snapshots the product
-- title and records one row here; the operator notifies the customer
-- out-of-band and reports the delivery outcome back
-- (`POST /api/reservations/{code}/notification`); the console triages the
-- queue behind `require_admin` (`GET /api/admin/reservations`,
-- `PATCH /api/admin/reservations/{id}`).
--
-- `request_code` is `'RSV-' || lpad(nextval(...))` (6 digits) drawn from
-- `reservation_request_code_seq`, mirroring how the money path mints codes
-- server-side — the customer never picks it.
--
-- `product_slug` / `product_title` are snapshots taken at inquiry time (an
-- admin slug rename cascades onto `product_slug` in the same transaction as
-- the rename — see `admin_crud::cascade_product_slug` — but the title stays
-- the title the customer asked about).
--
-- `status` moves `new -> contacted -> quoted -> converted | closed` under the
-- console; `operator_notified_at` is first-writer-wins (`COALESCE`), so a
-- retried notification never rewrites when the operator was first told, and
-- `operator_notify_error` keeps the last failure reason for the console.
--
-- Idempotent (`CREATE ... IF NOT EXISTS`): safe to replay on every deployment
-- and reset-db invocation.

CREATE SEQUENCE IF NOT EXISTS reservation_request_code_seq START 1;

CREATE TABLE IF NOT EXISTS reservation_requests (
    id BIGSERIAL PRIMARY KEY,
    request_code TEXT NOT NULL UNIQUE,
    product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    product_slug TEXT NOT NULL,
    product_title TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity >= 1 AND quantity <= 20),
    locale TEXT NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'zh-HK')),
    customer_name TEXT NOT NULL CHECK (length(trim(customer_name)) > 0),
    customer_email TEXT NOT NULL DEFAULT '',
    customer_phone TEXT NOT NULL DEFAULT '',
    preferred_contact TEXT NOT NULL DEFAULT ''
        CHECK (preferred_contact IN ('', 'whatsapp', 'email', 'phone')),
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new'
        CHECK (status IN ('new', 'contacted', 'quoted', 'converted', 'closed')),
    admin_notes TEXT NOT NULL DEFAULT '',
    operator_notified_at TIMESTAMPTZ,
    operator_notify_error TEXT NOT NULL DEFAULT '',
    client_emailed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT reservation_requests_contact_required
        CHECK (length(trim(customer_email)) > 0 OR length(trim(customer_phone)) > 0)
);

-- Console triage: newest inquiries first within a status bucket.
CREATE INDEX IF NOT EXISTS idx_reservation_requests_status_created
    ON reservation_requests (status, created_at DESC);

-- Product lookups (per-SKU inbox views).
CREATE INDEX IF NOT EXISTS idx_reservation_requests_product_id
    ON reservation_requests (product_id);
