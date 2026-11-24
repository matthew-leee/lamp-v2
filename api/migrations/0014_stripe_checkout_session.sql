-- 0014_stripe_checkout_session.sql — one hosted Stripe Checkout Session per
-- card order (STRIPE-01 / PAY-01 production hardening).
--
-- The web tier creates AT MOST ONE payable Stripe Checkout Session per card
-- reservation and binds it here (`POST /api/orders/{code}/stripe-session`,
-- first writer wins under `stripe_checkout_session_id = ''`). A second click,
-- a second tab or a retry reuses the stored session instead of minting
-- another payable link, and a customer cancellation can expire the stored
-- session at Stripe so the cancelled order's link cannot be paid afterwards.
--
-- `stripe_checkout_form_body` is the exact `application/x-www-form-urlencoded`
-- Checkout Session creation body, persisted BEFORE Stripe is called (first
-- writer wins). Every retry sends it byte-for-byte under the same
-- `Idempotency-Key`, so a dropped Stripe response can never turn into a
-- parameter-mismatch 400 (or a second session) after a catalogue/copy edit.
--
-- `stripe_checkout_cancel_locked` is set by
-- `POST /api/orders/{code}/stripe-session/lock-cancel` BEFORE a customer
-- cancellation expires the session at Stripe and releases stock: once set,
-- no session can be prepared or bound for the order again.
--
-- `stripe_checkout_gateway_closed` is set by
-- `POST /api/orders/{code}/stripe-session/mark-closed` once the web tier has
-- confirmed at Stripe that no session of the (already cancel-locked) order
-- can still be paid. Customer cancel and admin release of a card hold that
-- may have a Stripe session refuse to release stock (409) until BOTH flags
-- are TRUE — the invariant lives at the stock-mutation boundary.
--
-- `stripe_checkout_legacy_untracked` marks card holds that were already
-- `reserved` when this migration first ran: they may carry a Stripe session
-- this schema never recorded. The one-time `DO` block below adds the column
-- and flags exactly those rows, ONCE — on every replay the column already
-- exists and nothing is touched, so post-rollout orders are never flagged.
-- A flagged hold is NOT auto-expired by the stale-reservation sweep until
-- its gateway closure has been confirmed (`mark-closed`).
--
-- None of these columns is ever exposed on the public `GET /api/orders/{code}`
-- payload: the hosted URL is a bearer link to a payment page.
--
-- Idempotent (`ADD COLUMN IF NOT EXISTS`): safe to replay on every deployment
-- and reset-db invocation. `''` = no session bound yet.

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS stripe_checkout_session_id TEXT NOT NULL DEFAULT '';

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS stripe_checkout_url TEXT NOT NULL DEFAULT '';

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS stripe_checkout_form_body TEXT NOT NULL DEFAULT '';

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS stripe_checkout_cancel_locked BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS stripe_checkout_gateway_closed BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'orders'
          AND column_name = 'stripe_checkout_legacy_untracked'
    ) THEN
        ALTER TABLE orders
            ADD COLUMN stripe_checkout_legacy_untracked BOOLEAN NOT NULL DEFAULT FALSE;
        UPDATE orders SET stripe_checkout_legacy_untracked = TRUE
        WHERE payment_method = 'card' AND status = 'reserved';
    END IF;
END
$$;
