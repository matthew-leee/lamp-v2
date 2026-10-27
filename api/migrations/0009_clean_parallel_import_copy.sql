-- 0009_clean_parallel_import_copy.sql — Founder copy cleanup: the seeded
-- storefront copy never speaks of "parallel import" / "平行進口" and never
-- quotes a showroom comparison price (TRUST-01 / TRUST-02).
--
-- Contracts this migration carries:
-- * Product copy: the PH flagship `electrical` spec (zh-HK) said the pieces
--   were "平行進口"; the wording becomes "正貨" (authentic goods) so the
--   electrical specification describes the item, not the sourcing channel.
-- * Site copy: `drop.framing` (en + zh-HK) drops the "approximately 15% under
--   local showroom retail" / "定價較本地陳列室低約 15%" comparison, and
--   `trust.disclosure` (en + zh-HK) describes the house as an independent
--   Hong Kong design house instead of a "parallel-import" one. Competitor and
--   showroom price comparisons never appear on the storefront
--   (zero-competitor-price rule) and the provenance disclosure stays
--   factually intact: independent (non-authorised) seller, authentic goods,
--   house-backed warranty, third-party trademarks acknowledged.
--
-- Idempotence and admin edits: every statement is a `replace()` of the
-- VERBATIM seeded phrase, guarded by a `LIKE` on that same phrase. Re-running
-- the file is a no-op (the phrase is gone after the first pass), and an admin
-- who rewrote the surrounding copy in the product studio is never clobbered —
-- only the exact seeded phrase is rewritten. Row COUNTS are untouched: this
-- migration only rewrites existing values (the seed contract of 0003/0005).

-- ---------------------------------------------------------------------------
-- 1. product_content: PH flagship electrical spec (zh-HK)
-- ---------------------------------------------------------------------------

UPDATE product_content
SET value = replace(
        value,
        '原裝歐洲規格平行進口並於香港開箱驗收',
        '原裝歐洲規格正貨並於香港開箱驗收'
    )
WHERE field = 'electrical'
  AND value LIKE '%原裝歐洲規格平行進口並於香港開箱驗收%';

-- ---------------------------------------------------------------------------
-- 2. site_content: drop.framing — no 15% / showroom comparison (en + zh-HK)
-- ---------------------------------------------------------------------------

UPDATE site_content
SET value = replace(
        value,
        'Sourced directly from European design houses, inspected in Hong Kong, and priced approximately 15% under local showroom retail.',
        'Sourced directly from European design houses and inspected in Hong Kong before dispatch.'
    )
WHERE key = 'drop.framing'
  AND locale = 'en'
  AND value LIKE '%priced approximately 15% under local showroom retail%';

UPDATE site_content
SET value = replace(
        value,
        '由歐洲設計名門平行進口，於香港開箱驗收，定價較本地陳列室低約 15%。',
        '由歐洲設計名門直接供貨，於香港開箱驗收，實物全程存於香港倉庫。'
    )
WHERE key = 'drop.framing'
  AND locale = 'zh-HK'
  AND value LIKE '%平行進口%';

-- ---------------------------------------------------------------------------
-- 3. site_content: trust.disclosure — no "parallel import" (en + zh-HK)
-- ---------------------------------------------------------------------------

UPDATE site_content
SET value = replace(
        value,
        'operates as an independent parallel-import design house in Hong Kong',
        'operates as an independent design house based in Hong Kong'
    )
WHERE key = 'trust.disclosure'
  AND locale = 'en'
  AND value LIKE '%independent parallel-import design house in Hong Kong%';

UPDATE site_content
SET value = replace(
        value,
        '香港獨立平行進口設計選物店',
        '香港獨立設計選物店'
    )
WHERE key = 'trust.disclosure'
  AND locale = 'zh-HK'
  AND value LIKE '%平行進口%';
