/**
 * G-06 — Hero carousel presentation order.
 *
 * The Hero stage is the flagship's first impression. Seeded media is mixed
 * (MEDIA-01): some SKUs carry two real photographs (daylight + 2700K lit), the
 * rest carry a single studio cut-out on a dark sweep. Rotating in database order
 * opened the Daylight 5500K stage on a dark cut-out, so the order is now derived
 * from the product data instead of from a hardcoded slug list (DATA-02).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { orderHeroSlides } from "../lib/hero-order.ts";

const dual = (slug, variant) => ({
  slug,
  art_variant: variant,
  image_day_url: `/demo-assets/${slug}-day.webp`,
  image_lit_url: `/demo-assets/${slug}-lit.webp`,
});
const single = (slug, variant) => ({
  slug,
  art_variant: variant,
  image_day_url: `/demo-assets/${slug}.webp`,
  image_lit_url: `/demo-assets/${slug}.webp`,
});

/** The real seeded opening drop, in database (`ORDER BY id`) order. */
const SEEDED = [
  single("panthella-160-v3-beige", "dome"),
  single("panthella-160-v3-white-opal", "dome"),
  single("panthella-160-v3-opal-beige-chrome", "dome"),
  dual("panthella-160-v3-opal-pale-blue", "dome"),
  dual("panthella-160-v3-opal-pale-rose", "dome"),
  single("ph-2-1-table-chrome", "shades"),
  dual("ph-3-2-table-chrome", "shades-tall"),
  dual("ph-1-1-piano-table-limited", "piano"),
];

test("orderHeroSlides: dual-photo architectural pieces lead the rotation", () => {
  const order = orderHeroSlides(SEEDED).map((p) => p.slug);
  assert.equal(order[0], "ph-3-2-table-chrome");
  assert.equal(order[1], "ph-1-1-piano-table-limited");
  // Every dual-photo SKU precedes every single-photo SKU.
  const firstSingle = order.findIndex((slug) => {
    const row = SEEDED.find((p) => p.slug === slug);
    return row.image_day_url === row.image_lit_url;
  });
  assert.ok(firstSingle >= 4, `rotation opened on a cut-out: ${order.join(", ")}`);
  // The dark-backdrop beige cut-out no longer opens the Hero.
  assert.notEqual(order[0], "panthella-160-v3-beige");
});

test("orderHeroSlides: never drops, duplicates or mutates a product", () => {
  const input = SEEDED.map((p) => ({ ...p }));
  const snapshot = JSON.stringify(input);
  const order = orderHeroSlides(input);
  assert.equal(order.length, SEEDED.length);
  assert.deepEqual(
    [...order.map((p) => p.slug)].sort(),
    [...SEEDED.map((p) => p.slug)].sort(),
  );
  assert.equal(JSON.stringify(input), snapshot, "input array was mutated");
});

test("orderHeroSlides: database order is preserved inside each group", () => {
  const order = orderHeroSlides(SEEDED).map((p) => p.slug);
  assert.deepEqual(order, [
    "ph-3-2-table-chrome",
    "ph-1-1-piano-table-limited",
    "panthella-160-v3-opal-pale-blue",
    "panthella-160-v3-opal-pale-rose",
    "ph-2-1-table-chrome",
    "panthella-160-v3-beige",
    "panthella-160-v3-white-opal",
    "panthella-160-v3-opal-beige-chrome",
  ]);
});

test("orderHeroSlides: an all-daylight catalogue keeps its operator order", () => {
  const allDual = SEEDED.map((p) => ({
    ...p,
    image_lit_url: `/demo-assets/${p.slug}-lit.webp`,
  }));
  const order = orderHeroSlides(allDual).map((p) => p.slug);
  // With no dual/single distinction left, only the sculptural-shade ranking
  // applies and the operator's database order survives inside each rank.
  assert.equal(order.length, allDual.length);
  assert.equal(order[0], "ph-2-1-table-chrome");
  assert.equal(order[1], "ph-3-2-table-chrome");
  assert.equal(order[2], "ph-1-1-piano-table-limited");
});

test("orderHeroSlides: blank lit URLs count as single-photo (never a phantom dual)", () => {
  const blankLit = SEEDED.map((p) => ({ ...p, image_lit_url: "   " }));
  const order = orderHeroSlides(blankLit).map((p) => p.slug);
  assert.equal(order[0], "ph-2-1-table-chrome", "shades lead the single-photo group");
});

test("orderHeroSlides: empty and single-product catalogues are safe", () => {
  assert.deepEqual(orderHeroSlides([]), []);
  const one = [single("only-sku", "dome")];
  assert.deepEqual(orderHeroSlides(one).map((p) => p.slug), ["only-sku"]);
});
