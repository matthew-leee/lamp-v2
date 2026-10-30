-- 0012_hero_copy_mohd_aesthetic.sql — Founder decision 2026-10-30 (Agentation
-- annotations 1793329739086 / 1793329802797): the seeded Hero slogan and drop
-- paragraph were written for a dense text column, not for the Mohd-inspired
-- editorial Hero that replaced it. They are now SHORT, two-line defaults that
-- suit the oversized display headline and the 41.67% supporting column.
--
-- Contracts this migration carries:
-- * `hero.lead` (en + zh-HK) and `drop.framing` (en + zh-HK) keep their
--   `site_content` rows and stay fully operator-editable in the Site Copy
--   Studio; only the SEEDED opening value changes.
-- * Idempotence and admin edits: every statement is an EXACT EQUALITY match on
--   the one complete legacy value (`value = '…'`), never a substring `LIKE`.
--   Equality is what makes replay a no-op AND makes it impossible to clobber an
--   operator's edit: a rewritten row (or the same sentence with a word added,
--   or a zh-HK headline that merely contains `{pieces}`) no longer compares
--   equal, so it is left untouched. This matters because the deploy hook
--   re-applies this file on EVERY deployment (scripts/vps.mjs).
-- * Row COUNTS are untouched: this migration only rewrites existing values.
-- * No piece counter and no provenance claim is seeded (DROP-01 / TRUST-03):
--   the legacy rows still carried `{pieces} numbered …`, which the storefront
--   sanitizer had to strip at render time — which in turn made the studio look
--   like it was showing copy the page never rendered.
-- * No brand name is seeded here (NAME-01).

-- ---------------------------------------------------------------------------
-- 1. hero.lead — the oversized display headline (two editorial clauses)
-- ---------------------------------------------------------------------------

UPDATE site_content
SET value = 'Sculptural Danish light, in Hong Kong.'
WHERE key = 'hero.lead'
  AND locale = 'en'
  AND value = '{pieces} numbered pieces of Danish architectural lighting, held in our Hong Kong vault.';

UPDATE site_content
SET value = '丹麥建築光影 · 香港現貨典藏'
WHERE key = 'hero.lead'
  AND locale = 'zh-HK'
  AND value = '{pieces} 件編號丹麥建築美學燈飾，實物全數存倉香港。';

-- ---------------------------------------------------------------------------
-- 2. drop.framing — the two-line supporting paragraph
--    (the value left behind by 0009, i.e. after the showroom-comparison strip)
-- ---------------------------------------------------------------------------

UPDATE site_content
SET value = 'Authentic European lighting icons, curated in Hong Kong for direct local delivery.'
WHERE key = 'drop.framing'
  AND locale = 'en'
  AND value = 'An opening release of {pieces} individually numbered Louis Poulsen pieces. Sourced directly from European design houses and inspected in Hong Kong before dispatch.';

UPDATE site_content
SET value = '精選歐洲經典建築燈飾，香港現貨典藏，專人預約直送府上。'
WHERE key = 'drop.framing'
  AND locale = 'zh-HK'
  AND value = '首發呈現 {pieces} 件獨立編號 Louis Poulsen 經典燈飾。由歐洲設計名門直接供貨，於香港開箱驗收，實物全程存於香港倉庫。';
