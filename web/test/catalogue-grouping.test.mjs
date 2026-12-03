/**
 * Option 1A — zero-DB-migration colour-variant grouping.
 *
 * Homepage galleries and the PDP colourway switcher derive their groups
 * purely from product data (`family`, normalised `model`,
 * `units_in_drop`): no DB column, no hardcoded brand, no hardcoded slug.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  normalizeModelKey,
  partitionHomepageGalleries,
  resolveActiveCardProduct,
  resolveProductSiblings,
  selectHeroProducts,
} from "../lib/catalogue-grouping.ts";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function product(overrides) {
  return {
    slug: "sku-generic",
    brand: "",
    model: "Model Generic",
    price_cents: 10000,
    family: "ph-table",
    active: true,
    art_variant: "shades",
    art_hue: 40,
    image_day_url: "",
    image_lit_url: "",
    additional_images: [],
    designer: "",
    design_year: "",
    dimensions: "",
    light_source: "",
    content: {},
    reference_price: null,
    pieces: [],
    units_in_drop: 0,
    ...overrides,
  };
}

const dual = (slug) => ({
  image_day_url: `/assets/${slug}-day.webp`,
  image_lit_url: `/assets/${slug}-lit.webp`,
});

// ---------------------------------------------------------------------------
// normalizeModelKey
// ---------------------------------------------------------------------------
test("normalizeModelKey: trims, lowercases and collapses whitespace", () => {
  assert.equal(normalizeModelKey("  Alpha   Table  "), "alpha table");
  assert.equal(normalizeModelKey("ALPHA\tTable"), "alpha table");
  assert.equal(normalizeModelKey("alpha table"), "alpha table");
  assert.equal(normalizeModelKey(""), "");
});

// ---------------------------------------------------------------------------
// selectHeroProducts
// ---------------------------------------------------------------------------
test("selectHeroProducts: returns only in-stock products when any exist", () => {
  const products = [
    product({ slug: "sku-a", model: "Model A", units_in_drop: 0 }),
    product({ slug: "sku-b", model: "Model B", units_in_drop: 2 }),
    product({ slug: "sku-c", model: "Model C", units_in_drop: 0 }),
    product({ slug: "sku-d", model: "Model D", units_in_drop: 1 }),
  ];
  assert.deepEqual(
    selectHeroProducts(products).map((p) => p.slug),
    ["sku-b", "sku-d"],
  );
});

test("selectHeroProducts: keeps every in-stock colourway, never groups them", () => {
  const products = [
    product({ slug: "sku-a1", model: "Model A", units_in_drop: 1 }),
    product({ slug: "sku-a2", model: "Model A", units_in_drop: 1 }),
    product({ slug: "sku-b", model: "Model B", units_in_drop: 0 }),
  ];
  assert.deepEqual(
    selectHeroProducts(products).map((p) => p.slug),
    ["sku-a1", "sku-a2"],
  );
});

test("selectHeroProducts: falls back to grouped representatives capped at maxFallback", () => {
  const products = [];
  for (let i = 0; i < 12; i += 1) {
    products.push(
      product({ slug: `sku-m${i}-a`, model: `Model ${i}`, units_in_drop: 0 }),
      product({ slug: `sku-m${i}-b`, model: `Model ${i}`, units_in_drop: 0 }),
    );
  }
  const hero = selectHeroProducts(products);
  assert.equal(hero.length, 8);
  assert.deepEqual(
    hero.map((p) => p.slug),
    [
      "sku-m0-a",
      "sku-m1-a",
      "sku-m2-a",
      "sku-m3-a",
      "sku-m4-a",
      "sku-m5-a",
      "sku-m6-a",
      "sku-m7-a",
    ],
  );
  // Custom cap and empty catalogue.
  assert.equal(selectHeroProducts(products, 3).length, 3);
  assert.deepEqual(selectHeroProducts([]), []);
});

test("selectHeroProducts: does not mutate its input", () => {
  const products = [
    product({ slug: "sku-a", model: "Model A", units_in_drop: 0 }),
    product({ slug: "sku-b", model: "Model B", units_in_drop: 1 }),
  ];
  const snapshot = JSON.stringify(products);
  selectHeroProducts(products);
  assert.equal(JSON.stringify(products), snapshot);
});

// ---------------------------------------------------------------------------
// partitionHomepageGalleries
// ---------------------------------------------------------------------------
test("partitionHomepageGalleries: in-stock ph-table stays standalone and folds zero-stock colourways", () => {
  const flagship = product({
    slug: "sku-alpha-chrome",
    model: "Table Model Alpha",
    price_cents: 10000,
    units_in_drop: 1,
  });
  const folded = product({
    slug: "sku-alpha-other",
    model: "  table   model ALPHA ",
    price_cents: 13000,
    units_in_drop: 0,
  });
  const secondFlagship = product({
    slug: "sku-beta",
    model: "Table Model Beta",
    price_cents: 20000,
    units_in_drop: 1,
  });
  const parts = partitionHomepageGalleries([
    flagship,
    folded,
    secondFlagship,
  ]);
  assert.equal(parts.phFlagshipCards.length, 2);
  const [first, second] = parts.phFlagshipCards;
  assert.equal(first.representative.slug, "sku-alpha-chrome");
  assert.equal(first.isFlagshipStandalone, true);
  assert.deepEqual(
    first.variants.map((v) => v.slug),
    ["sku-alpha-chrome", "sku-alpha-other"],
  );
  assert.equal(first.minPriceCents, 10000);
  assert.equal(first.maxPriceCents, 13000);
  assert.equal(first.hasDistinctPrices, true);
  assert.equal(second.isFlagshipStandalone, true);
  assert.equal(second.variants.length, 1);
  assert.equal(second.hasDistinctPrices, false);
  assert.deepEqual(parts.phExtendedTableCards, []);
});

test("partitionHomepageGalleries: extended ph-table models group one card per model", () => {
  const flagship = product({
    slug: "sku-alpha",
    model: "Table Model Alpha",
    units_in_drop: 1,
  });
  const gammaA = product({
    slug: "sku-gamma-a",
    model: "Table Model Gamma",
    price_cents: 9000,
    units_in_drop: 0,
  });
  const gammaB = product({
    slug: "sku-gamma-b",
    model: "Table Model Gamma",
    price_cents: 11000,
    units_in_drop: 0,
  });
  const delta = product({
    slug: "sku-delta",
    model: "Table Model Delta",
    price_cents: 5000,
    units_in_drop: 0,
  });
  const parts = partitionHomepageGalleries([
    flagship,
    gammaA,
    gammaB,
    delta,
  ]);
  assert.equal(parts.phFlagshipCards.length, 1);
  assert.equal(parts.phExtendedTableCards.length, 2);
  const [gamma, deltaCard] = parts.phExtendedTableCards;
  assert.equal(gamma.isFlagshipStandalone, false);
  assert.deepEqual(
    gamma.variants.map((v) => v.slug),
    ["sku-gamma-a", "sku-gamma-b"],
  );
  assert.equal(gamma.minPriceCents, 9000);
  assert.equal(gamma.maxPriceCents, 11000);
  assert.equal(gamma.hasDistinctPrices, true);
  assert.equal(deltaCard.variants.length, 1);
  assert.equal(deltaCard.hasDistinctPrices, false);
});

test("partitionHomepageGalleries: panthella products stay completely ungrouped", () => {
  const products = [
    product({
      slug: "sku-port-a",
      model: "Portable Model",
      family: "panthella-160-portable",
      units_in_drop: 1,
    }),
    product({
      slug: "sku-port-b",
      model: "Portable Model",
      family: "panthella-160-portable",
      units_in_drop: 1,
    }),
    product({
      slug: "sku-port-c",
      model: "Portable Model",
      family: "panthella-160-portable",
      units_in_drop: 0,
    }),
  ];
  const parts = partitionHomepageGalleries(products);
  assert.deepEqual(
    parts.panthellaProducts.map((p) => p.slug),
    ["sku-port-a", "sku-port-b", "sku-port-c"],
  );
  assert.deepEqual(parts.phFlagshipCards, []);
  assert.deepEqual(parts.otherFamilyGalleries, []);
});

test("partitionHomepageGalleries: other families group by model with in-stock / dual-photo representative", () => {
  const zeroFirst = product({
    slug: "sku-pend-zero",
    model: "Pendant Model",
    family: "ph-pendant",
    price_cents: 8000,
    units_in_drop: 0,
  });
  const inStockSecond = product({
    slug: "sku-pend-stock",
    model: "Pendant Model",
    family: "ph-pendant",
    price_cents: 9500,
    units_in_drop: 2,
  });
  const dualOnly = product({
    slug: "sku-floor-dual",
    model: "Floor Model",
    family: "ph-floor",
    price_cents: 7000,
    units_in_drop: 0,
    ...dual("sku-floor-dual"),
  });
  const singleOnly = product({
    slug: "sku-floor-single",
    model: "Floor Model",
    family: "ph-floor",
    price_cents: 6000,
    units_in_drop: 0,
    image_day_url: "/assets/sku-floor-single.webp",
    image_lit_url: "/assets/sku-floor-single.webp",
  });
  const parts = partitionHomepageGalleries([
    zeroFirst,
    inStockSecond,
    singleOnly,
    dualOnly,
  ]);
  // First-seen family order is preserved (pendant before floor even though
  // the floor single-photo row arrived before the dual-photo row).
  assert.deepEqual(
    parts.otherFamilyGalleries.map((g) => g.family),
    ["ph-pendant", "ph-floor"],
  );
  const pendant = parts.otherFamilyGalleries[0].cards;
  assert.equal(pendant.length, 1);
  assert.equal(pendant[0].representative.slug, "sku-pend-stock");
  assert.equal(pendant[0].isFlagshipStandalone, false);
  assert.equal(pendant[0].minPriceCents, 8000);
  assert.equal(pendant[0].maxPriceCents, 9500);
  assert.equal(pendant[0].hasDistinctPrices, true);
  const floor = parts.otherFamilyGalleries[1].cards;
  assert.equal(floor.length, 1);
  assert.equal(floor[0].representative.slug, "sku-floor-dual");
  assert.deepEqual(
    floor[0].variants.map((v) => v.slug),
    ["sku-floor-dual", "sku-floor-single"],
  );
});

test("partitionHomepageGalleries: ph-table fallback when nothing is in stock", () => {
  // Small catalogue (<= 3): keep every row so Gallery I never empties.
  const small = [
    product({ slug: "sku-s1", model: "Table Model Alpha", units_in_drop: 0 }),
    product({ slug: "sku-s2", model: "Table Model Alpha", units_in_drop: 0 }),
  ];
  const smallParts = partitionHomepageGalleries(small);
  assert.equal(smallParts.phFlagshipCards.length, 2);
  assert.ok(
    smallParts.phFlagshipCards.every((c) => c.isFlagshipStandalone),
  );

  // Larger sold-out catalogue: group by model in Gallery I.
  const large = [
    product({ slug: "sku-l1", model: "Table Model Alpha", price_cents: 10000, units_in_drop: 0 }),
    product({ slug: "sku-l2", model: "Table Model Alpha", price_cents: 12000, units_in_drop: 0 }),
    product({ slug: "sku-l3", model: "Table Model Beta", units_in_drop: 0 }),
    product({ slug: "sku-l4", model: "Table Model Gamma", units_in_drop: 0 }),
    product({ slug: "sku-l5", model: "Table Model Delta", units_in_drop: 0 }),
  ];
  const largeParts = partitionHomepageGalleries(large);
  assert.equal(largeParts.phFlagshipCards.length, 4);
  const alpha = largeParts.phFlagshipCards[0];
  assert.equal(alpha.variants.length, 2);
  assert.equal(alpha.isFlagshipStandalone, false);
  assert.equal(alpha.minPriceCents, 10000);
  assert.equal(alpha.maxPriceCents, 12000);
  assert.equal(alpha.hasDistinctPrices, true);
});

test("partitionHomepageGalleries: empty catalogue yields empty galleries and never mutates input", () => {
  assert.deepEqual(partitionHomepageGalleries([]), {
    phFlagshipCards: [],
    phExtendedTableCards: [],
    panthellaProducts: [],
    otherFamilyGalleries: [],
  });
  const products = [
    product({ slug: "sku-a", model: "Table Model Alpha", units_in_drop: 1 }),
    product({ slug: "sku-b", model: "Table Model Alpha", units_in_drop: 0 }),
  ];
  const snapshot = JSON.stringify(products);
  partitionHomepageGalleries(products);
  assert.equal(JSON.stringify(products), snapshot);
});

// ---------------------------------------------------------------------------
// resolveProductSiblings
// ---------------------------------------------------------------------------
test("resolveProductSiblings: multi-colour model returns every colourway, in-stock first", () => {
  const zero = product({
    slug: "sku-col-zero",
    model: "Table Model Alpha",
    family: "ph-table",
    units_in_drop: 0,
  });
  const stockA = product({
    slug: "sku-col-stock-a",
    model: "table model alpha",
    family: "ph-table",
    units_in_drop: 1,
  });
  const stockB = product({
    slug: "sku-col-stock-b",
    model: "Table Model Alpha",
    family: "ph-table",
    units_in_drop: 3,
  });
  const other = product({
    slug: "sku-other-model",
    model: "Table Model Beta",
    family: "ph-table",
    units_in_drop: 1,
  });
  const siblings = resolveProductSiblings(zero, [zero, stockA, other, stockB]);
  assert.deepEqual(
    siblings.map((p) => p.slug),
    ["sku-col-stock-a", "sku-col-stock-b", "sku-col-zero"],
  );
});

test("resolveProductSiblings: single-colour model falls back to capped deduplicated series", () => {
  const solo = product({
    slug: "sku-solo",
    model: "Table Model Solo",
    family: "ph-table",
    units_in_drop: 1,
  });
  const products = [solo];
  // Ten other models, each with a zero-stock row before an in-stock row.
  for (let i = 0; i < 10; i += 1) {
    products.push(
      product({
        slug: `sku-series-${i}-zero`,
        model: `Table Series Model ${i}`,
        family: "ph-table",
        units_in_drop: 0,
      }),
      product({
        slug: `sku-series-${i}-stock`,
        model: `Table Series Model ${i}`,
        family: "ph-table",
        units_in_drop: 1,
      }),
    );
  }
  const siblings = resolveProductSiblings(solo, products);
  assert.equal(siblings.length, 8);
  assert.ok(siblings.includes(solo), "the product itself must be included");
  // One representative per model: the in-stock row wins for other models.
  for (const sibling of siblings) {
    if (sibling.slug.startsWith("sku-series-")) {
      assert.ok(sibling.slug.endsWith("-stock"));
    }
  }
  assert.equal(
    new Set(siblings.map((p) => normalizeModelKey(p.model))).size,
    siblings.length,
    "series fallback must deduplicate to one row per model",
  );
});

test("resolveProductSiblings: preserves cross-model series links for a single model", () => {
  const piano = product({
    slug: "sku-piano",
    model: "Table Model Piano",
    family: "ph-table",
    units_in_drop: 1,
  });
  const alpha = product({
    slug: "sku-alpha",
    model: "Table Model Alpha",
    family: "ph-table",
    units_in_drop: 1,
  });
  const beta = product({
    slug: "sku-beta",
    model: "Table Model Beta",
    family: "ph-table",
    units_in_drop: 1,
  });
  const siblings = resolveProductSiblings(piano, [piano, alpha, beta]);
  assert.deepEqual(
    siblings.map((p) => p.slug),
    ["sku-piano", "sku-alpha", "sku-beta"],
  );
});

test("resolveProductSiblings: empty family returns only the product when no same-model row exists", () => {
  const lone = product({
    slug: "sku-lone",
    model: "Orphan Model",
    family: "",
    units_in_drop: 1,
  });
  const other = product({
    slug: "sku-other",
    model: "Other Model",
    family: "some-family",
    units_in_drop: 1,
  });
  assert.deepEqual(resolveProductSiblings(lone, [lone, other]), [lone]);
});

// ---------------------------------------------------------------------------
// resolveActiveCardProduct
// ---------------------------------------------------------------------------
function cardGroup({ representative, variants, isFlagshipStandalone }) {
  return {
    representative,
    variants,
    minPriceCents: 0,
    maxPriceCents: 0,
    hasDistinctPrices: false,
    isFlagshipStandalone,
  };
}

test("resolveActiveCardProduct: mixed-stock picks first live in-stock variant", () => {
  const soldOutRepresentative = product({
    slug: "sku-mixed-a",
    model: "Mixed Model",
    units_in_drop: 0,
  });
  const liveFirst = product({
    slug: "sku-mixed-b",
    model: "Mixed Model",
    units_in_drop: 2,
  });
  const liveSecond = product({
    slug: "sku-mixed-c",
    model: "Mixed Model",
    units_in_drop: 1,
  });
  const card = cardGroup({
    representative: soldOutRepresentative,
    variants: [soldOutRepresentative, liveFirst, liveSecond],
    isFlagshipStandalone: false,
  });
  const isSoldOut = (p) => p.units_in_drop <= 0;
  assert.equal(
    resolveActiveCardProduct(card, isSoldOut).slug,
    "sku-mixed-b",
    "must skip the sold-out representative and pick the first live variant",
  );
});

test("resolveActiveCardProduct: all-sold-out falls back to representative", () => {
  const representative = product({
    slug: "sku-gone-a",
    model: "Gone Model",
    units_in_drop: 0,
  });
  const other = product({
    slug: "sku-gone-b",
    model: "Gone Model",
    units_in_drop: 0,
  });
  const card = cardGroup({
    representative,
    variants: [representative, other],
    isFlagshipStandalone: false,
  });
  const isSoldOut = (p) => p.units_in_drop <= 0;
  assert.equal(
    resolveActiveCardProduct(card, isSoldOut),
    representative,
    "must fall back to the representative when every variant is sold out",
  );
});

test("resolveActiveCardProduct: flagship standalone always uses representative", () => {
  const representative = product({
    slug: "sku-flag-a",
    model: "Flagship Model",
    units_in_drop: 0,
  });
  const liveVariant = product({
    slug: "sku-flag-b",
    model: "Flagship Model",
    units_in_drop: 3,
  });
  const card = cardGroup({
    representative,
    variants: [representative, liveVariant],
    isFlagshipStandalone: true,
  });
  const isSoldOut = (p) => p.units_in_drop <= 0;
  assert.equal(
    resolveActiveCardProduct(card, isSoldOut),
    representative,
    "must not swap to a live variant on a flagship standalone card",
  );
});

test("resolveActiveCardProduct: single-variant non-flagship uses representative", () => {
  const representative = product({
    slug: "sku-solo-a",
    model: "Solo Model",
    units_in_drop: 0,
  });
  const card = cardGroup({
    representative,
    variants: [representative],
    isFlagshipStandalone: false,
  });
  const isSoldOut = (p) => p.units_in_drop <= 0;
  assert.equal(resolveActiveCardProduct(card, isSoldOut), representative);
});

// ---------------------------------------------------------------------------
// NAME-01: no hardcoded brand names in the new files
// ---------------------------------------------------------------------------
test("NAME-01: new grouping files hardcode no brand name", () => {
  // Tokens are assembled from fragments so this file never embeds the
  // strings it scans for (same self-scan-safe pattern as the main scan).
  const tokens = [
    ["H", "V", "I", "L", "E"].join(""),
    ["H", "A", "V", "N"].join(""),
    ["L", "Y", "S", "I", "E"].join(""),
    ["L", "A", "Z", "Y", "L", "A", "M", "P"].join(""),
    ["A", "T", "E", "L", "I", "E", "R"].join(""),
  ];
  const pattern = new RegExp(
    tokens.map((token) => `\\b${token}\\b`).join("|"),
    "i",
  );
  const stripComments = (source) =>
    source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
  for (const file of [
    "lib/catalogue-grouping.ts",
    "components/exhibition-home-client.tsx",
    "app/[lang]/products/[slug]/page.tsx",
    "test/catalogue-grouping.test.mjs",
  ]) {
    const code = stripComments(
      fs.readFileSync(path.join(webRoot, file), "utf8"),
    );
    assert.doesNotMatch(code, pattern, `${file} must not hardcode brand names`);
  }
});
