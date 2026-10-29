-- 0010_seed_configurable_ui_copy.sql — Seed the configurable storefront and
-- checkout UI copy that the Site Copy Studio exposes for operator editing.
--
-- Contracts this migration carries:
-- * 18 copy keys x 2 locales (en + zh-HK) = 36 new `site_content` rows. The
--   rows only define the opening values: after this migration the operator
--   studio owns them.
-- * Idempotent: every row is an `INSERT ... ON CONFLICT (key, locale) DO
--   NOTHING`, so re-running the file on a converged database adds zero rows
--   and never clobbers an operator/admin edit (the existing value wins).
-- * No brand name is seeded here (NAME-01): the copy is presentational
--   chrome labels for the header, hero, galleries, PDP sections, delivery
--   note and checkout panel, and stays locale-pure (LANG-01).

INSERT INTO site_content (key, locale, value) VALUES
    ('header.atmosphere.day', 'en', 'Daylight 5500K'),
    ('header.atmosphere.day', 'zh-HK', '日光 5500K'),
    ('header.atmosphere.night', 'en', 'Nocturne 2700K'),
    ('header.atmosphere.night', 'zh-HK', '夜覽 2700K'),
    ('hero.cta', 'en', 'Explore Collection ↓'),
    ('hero.cta', 'zh-HK', '瀏覽典藏系列 ↓'),
    ('gallery.ph.heading', 'en', 'GALLERY I · POUL HENNINGSEN FLAGSHIP TABLE SERIES'),
    ('gallery.ph.heading', 'zh-HK', '第一展區 · Poul Henningsen 經典檯燈系列'),
    ('gallery.panthella.heading', 'en', 'GALLERY II · VERNER PANTON PANTHELLA 160 V3 PORTABLE SERIES'),
    ('gallery.panthella.heading', 'zh-HK', '第二展區 · Verner Panton Panthella 160 V3 便攜檯燈全色系長廊'),
    ('nav.backToCollection', 'en', 'Back to Exhibition'),
    ('nav.backToCollection', 'zh-HK', '返回首發典藏'),
    ('product.seriesModelsHeading', 'en', 'Other Models in This Series'),
    ('product.seriesModelsHeading', 'zh-HK', '同系列其他燈飾型號'),
    ('product.colourwaysHeading', 'en', 'Finish & Colourway'),
    ('product.colourwaysHeading', 'zh-HK', '色調及表面處理'),
    ('product.heritageHeading', 'en', 'Architectural Heritage'),
    ('product.heritageHeading', 'zh-HK', '建築與光學傳承'),
    ('delivery.note', 'en', 'Complimentary Hong Kong courier or personal hand-delivery arranged upon settlement.'),
    ('delivery.note', 'zh-HK', '完成付款後，由專人安排香港免費速遞或親自送遞交收。'),
    ('checkout.method.card', 'en', 'Credit Card via Stripe (Instant Settlement · 30m Hold)'),
    ('checkout.method.card', 'zh-HK', '信用卡即時付款（Stripe · 30 分鐘留貨保障）'),
    ('checkout.method.fps', 'en', 'Hong Kong FPS Faster Payment (24h Hold · Zero Fee)'),
    ('checkout.method.fps', 'zh-HK', '香港轉數快 FPS（24 小時留貨 · 免手續費）'),
    ('checkout.field.name', 'en', 'Collector Full Name *'),
    ('checkout.field.name', 'zh-HK', '藏家姓名 *'),
    ('checkout.field.email', 'en', 'Email Address (for Order Pass & Receipt) *'),
    ('checkout.field.email', 'zh-HK', '電郵地址（接收訂單確認書及收據）*'),
    ('checkout.field.phone', 'en', 'WhatsApp / Mobile Number *'),
    ('checkout.field.phone', 'zh-HK', 'WhatsApp / 聯絡電話 *'),
    ('checkout.field.address', 'en', 'Hong Kong Delivery Address (Optional)'),
    ('checkout.field.address', 'zh-HK', '香港送遞地址（選填）'),
    ('checkout.hold.title', 'en', 'Vault Stock Atomically Locked for Your Order'),
    ('checkout.hold.title', 'zh-HK', '存倉已為閣下原子鎖定（防止超賣）'),
    ('checkout.hold.subtitle', 'en', 'Complete settlement before the hold timer expires to secure your pieces.'),
    ('checkout.hold.subtitle', 'zh-HK', '請於倒數結束前完成付款，逾時配額將自動釋放予其他藏家。')
ON CONFLICT (key, locale) DO NOTHING;
