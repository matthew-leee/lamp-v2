-- 0011_stripe_fee_passthrough.sql — Stripe commission pass-through (Option A:
-- true gross-up rounded UP to the nearest whole dollar).
--
-- Contracts this migration carries:
-- * PAY-01 / money: an order's money is now split into three integer-cent
--   columns that must always reconcile:
--       total_cents = subtotal_cents + payment_fee_cents
--   `subtotal_cents` is what the goods cost (the cart total the customer saw
--   before the gateway commission), `payment_fee_cents` is the Stripe card
--   processing commission the buyer absorbs on a card order (always 0 on an
--   FPS order — FPS is settled peer-to-peer with no gateway fee), and
--   `total_cents` stays the single AUTHORITATIVE amount the gateway event must
--   match (Stripe charges `total_cents`, never the subtotal).
--   The CHECK constraint makes a drifting row impossible at the storage layer,
--   so no handler can persist a total the ledger cannot explain.
-- * Idempotent: every statement is re-runnable. `ADD COLUMN IF NOT EXISTS`
--   skips the whole column clause on a converged database, the back-fill
--   UPDATE only touches legacy rows that were never split (a pre-0011 row has
--   `subtotal_cents = 0` and a non-zero total), the CHECK is dropped-and-added
--   rather than added twice, and the seed is `ON CONFLICT (key, locale) DO
--   NOTHING` so an operator-edited value always wins over the seed.
-- * Back-fill: an order created before this migration has no recorded fee, so
--   the honest split is fee = 0 and subtotal = the amount actually charged —
--   never invent a fee the customer was not charged.
-- * 5 new bilingual copy keys x 2 locales = 10 `site_content` rows, so the
--   Site Copy Studio exposes the whole fee story (subtotal line, fee line,
--   waived line, total line and the checkout fee notice) for operator editing
--   instead of hardcoding it in a component. No brand name is seeded here
--   (NAME-01) and every value is single-locale (LANG-01).
--
-- Money is integer cents (0001 rule, never floats); timestamps TIMESTAMPTZ.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_cents BIGINT NOT NULL DEFAULT 0
    CHECK (subtotal_cents >= 0);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_fee_cents BIGINT NOT NULL DEFAULT 0
    CHECK (payment_fee_cents >= 0);

-- Legacy rows: nothing was ever charged as a fee, so the pre-0011 total IS the
-- subtotal. Guarded by `subtotal_cents = 0` so a replay never rewrites a real
-- split, and by `total_cents > 0` so a zero-value row stays untouched.
UPDATE orders
   SET subtotal_cents = total_cents - payment_fee_cents
 WHERE subtotal_cents = 0
   AND total_cents > 0;

-- The reconciliation invariant: the amount the gateway must match is exactly
-- goods + commission. Dropped first so a replay is a no-op instead of an
-- "constraint already exists" error.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_total_equals_subtotal_plus_fee;
ALTER TABLE orders
    ADD CONSTRAINT orders_total_equals_subtotal_plus_fee
    CHECK (total_cents = subtotal_cents + payment_fee_cents);

INSERT INTO site_content (key, locale, value) VALUES
    ('checkout.summary.subtotal', 'en', 'Subtotal (Excl. Stripe Fee)'),
    ('checkout.summary.subtotal', 'zh-HK', '作品小計（未含手續費）'),
    ('checkout.summary.stripeFee', 'en', 'Stripe Card Processing Fee'),
    ('checkout.summary.stripeFee', 'zh-HK', 'Stripe 信用卡手續費'),
    ('checkout.summary.stripeFeeWaived', 'en', 'Waived (HK$0 via FPS)'),
    ('checkout.summary.stripeFeeWaived', 'zh-HK', '免手續費（轉數快 HK$0）'),
    ('checkout.summary.total', 'en', 'Total Payable'),
    ('checkout.summary.total', 'zh-HK', '應付總額'),
    ('checkout.fee.notice', 'en', 'Paying by Stripe Credit Card transfers the gateway commission to the order total (rounded up to the nearest dollar). Choose HK FPS for zero fee.'),
    ('checkout.fee.notice', 'zh-HK', '選擇 Stripe 信用卡付款將由買家承擔平台手續費（進位至整數港元）；選擇香港轉數快 (FPS) 則免收手續費。')
ON CONFLICT (key, locale) DO NOTHING;
