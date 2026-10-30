-- 0013_product_additional_images.sql — Multi-photo PDP gallery (`MEDIA-02`,
-- founder decision 2026-10-30):
--
-- Adds `additional_images TEXT[] NOT NULL DEFAULT '{}'::TEXT[]` to `products`
-- so operators can upload or link an ordered list of extra gallery photographs
-- per SKU in `/admin/products/[id]` alongside the primary Daylight (`image_day_url`)
-- and Nocturne (`image_lit_url`) slots.
--
-- On the storefront Product Details Page (`/[lang]/products/[slug]`), the
-- gallery presents `[image_day_url, image_lit_url, ...additional_images]`
-- (deduplicated, blanks filtered) as a frameless Mohd-style scrollable
-- editorial river on desktop (Hero plate + 2-up Bento rows) and a full-bleed
-- touch-swipeable snap carousel with a 2px progress bar on mobile.
--
-- Idempotent (`ADD COLUMN IF NOT EXISTS`): safe to replay on every deployment
-- and reset-db invocation.

ALTER TABLE products
    ADD COLUMN IF NOT EXISTS additional_images TEXT[] NOT NULL DEFAULT '{}'::TEXT[];
