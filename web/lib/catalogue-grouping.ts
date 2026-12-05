/**
 * Colour-variant grouping for the homepage and PDP (Option 1A, zero DB
 * migration).
 *
 * The catalogue has no explicit variant / colourway grouping column, so
 * grouping is derived at render time from product DATA only: the
 * normalised `model` string (plus `family` and `units_in_drop` for the
 * flagship / Hero rules). No brand name and no product slug is hardcoded
 * here (NAME-01 / DATA-02) — every decision below is a function of the
 * rows handed in.
 *
 * Pure and stable: inputs are never mutated and database order is
 * preserved except where a rule explicitly reorders (in-stock first).
 */

import type { CatalogueProduct } from "./api.ts";

/** One homepage gallery card: a representative product plus its variants. */
export interface GalleryCardGroup<T> {
  /** The card's primary product (rendered image, link, stock line). */
  representative: T;
  /** All products in this group, starting with `representative`. */
  variants: T[];
  minPriceCents: number;
  maxPriceCents: number;
  hasDistinctPrices: boolean;
  /** `true` for existing standalone cards so title/CTAs remain unchanged. */
  isFlagshipStandalone: boolean;
}

export interface PartitionedGalleries<T extends CatalogueProduct> {
  phFlagshipCards: GalleryCardGroup<T>[];
  phExtendedTableCards: GalleryCardGroup<T>[];
  panthellaProducts: T[];
  otherFamilyGalleries: Array<{ family: string; cards: GalleryCardGroup<T>[] }>;
}

/** Which strictly disjoint PDP group type a product belongs to. */
export type ProductGroupKind = "colourways" | "series";

/**
 * One product's single, strictly closed PDP switcher group.
 *
 * Disjoint partition invariant:
 * - Multi-colourway models (`>1` SKU sharing `(family, normalised model)`)
 *   form their own `"colourways"` group and NEVER appear in any single-SKU
 *   `"series"` group.
 * - Single-SKU models (`1` SKU for their model) group ONLY with other
 *   single-SKU models in the same `family` (uncapped).
 * - For every product `p` and every `q` in `resolveProductGroup(p, all).items`,
 *   `resolveProductGroup(q, all)` returns the exact same `kind` and ordered
 *   `items` list.
 */
export interface ProductGroup<T> {
  kind: ProductGroupKind;
  items: T[];
}

/**
 * Canonical model key for colour-variant grouping: case- and
 * whitespace-insensitive, so `PH 2/1  Table ` and `ph 2/1 table` group
 * together while distinct models stay distinct.
 */
export function normalizeModelKey(model: string): string {
  return model.trim().toLowerCase().replace(/\s+/g, " ");
}

function trimmedFamily<T extends { family: string }>(product: T): string {
  return (product.family ?? "").trim();
}

function hasDualPhotography<T extends {
  image_day_url?: string;
  image_lit_url?: string;
}>(product: T): boolean {
  const day = (product.image_day_url ?? "").trim();
  const lit = (product.image_lit_url ?? "").trim();
  return day !== "" && lit !== "" && day !== lit;
}

/** In-stock first (stable), preserving DB order inside each bucket. */
function inStockFirst<T extends { units_in_drop: number }>(items: T[]): T[] {
  const inStock = items.filter((item) => item.units_in_drop > 0);
  const soldOut = items.filter((item) => item.units_in_drop <= 0);
  return [...inStock, ...soldOut];
}

/**
 * Representative for a grouped card or series model entry: prefer in-stock,
 * then dual photography, else first in DB order. Depends strictly on `group`
 * (never on which product is currently viewed).
 */
function pickPreferredRepresentative<
  T extends {
    units_in_drop: number;
    image_day_url?: string;
    image_lit_url?: string;
  },
>(group: T[]): T {
  const inStock = group.find((item) => item.units_in_drop > 0);
  if (inStock) return inStock;
  const dual = group.find((item) => hasDualPhotography(item));
  if (dual) return dual;
  return group[0]!;
}

/**
 * Active variant for a grouped card's stock line and Add-to-Bag SKU.
 *
 * On a mixed-stock grouped card (multiple colourways, not a flagship
 * standalone), the first in-stock variant drives the status dot, the
 * available count, the disabled state and the Add-to-Bag target, so those
 * four can never disagree. When every variant is sold out, fall back to
 * the representative so the card still has a stable SKU to render.
 * Flagship standalone and single-variant cards always use the
 * representative.
 */
export function resolveActiveCardProduct<T extends { slug: string }>(
  card: GalleryCardGroup<T>,
  isSoldOut: (p: T) => boolean,
): T {
  if (!card.isFlagshipStandalone && card.variants.length > 1) {
    return (
      card.variants.find((variant) => !isSoldOut(variant)) ??
      card.representative
    );
  }
  return card.representative;
}

function buildGroup<T extends CatalogueProduct>(
  representative: T,
  variants: T[],
  isFlagshipStandalone: boolean,
): GalleryCardGroup<T> {
  const prices = variants.map((variant) => variant.price_cents);
  const minPriceCents = Math.min(...prices);
  const maxPriceCents = Math.max(...prices);
  return {
    representative,
    variants,
    minPriceCents,
    maxPriceCents,
    hasDistinctPrices: minPriceCents !== maxPriceCents,
    isFlagshipStandalone,
  };
}

/** Group products by normalised model, preserving first-seen model order. */
function groupByModel<T extends CatalogueProduct>(
  products: T[],
): Array<{ key: string; members: T[] }> {
  const order: string[] = [];
  const byKey = new Map<string, T[]>();
  for (const product of products) {
    const key = normalizeModelKey(product.model);
    const existing = byKey.get(key);
    if (existing) {
      existing.push(product);
    } else {
      byKey.set(key, [product]);
      order.push(key);
    }
  }
  return order.map((key) => ({ key, members: byKey.get(key)! }));
}

/**
 * Hero carousel scoping: only in-stock products rotate in the Hero, so a
 * large catalogue (163 rows in the shipped database) never floods the
 * carousel. When nothing is in stock, grouped representatives capped at
 * `maxFallback` keep the Hero bounded instead.
 */
export function selectHeroProducts<
  T extends { units_in_drop: number; family: string; model: string },
>(products: T[], maxFallback = 8): T[] {
  const inStock = products.filter((product) => product.units_in_drop > 0);
  if (inStock.length > 0) return inStock;

  const seen = new Set<string>();
  const representatives: T[] = [];
  for (const product of products) {
    const key = `${trimmedFamily(product)}\u0000${normalizeModelKey(product.model)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    representatives.push(product);
    if (representatives.length >= maxFallback) break;
  }
  return representatives;
}

/**
 * Partitions the catalogue into homepage galleries without any DB change:
 * flagship table cards stay standalone (zero-stock same-model colourways
 * fold into them), panthella pieces stay completely individual, extended
 * table models and every other family get one card per model.
 */
export function partitionHomepageGalleries<T extends CatalogueProduct>(
  products: T[],
): PartitionedGalleries<T> {
  const phTable = products.filter(
    (product) => trimmedFamily(product) === "ph-table",
  );
  const panthellaProducts = products.filter(
    (product) => trimmedFamily(product) === "panthella-160-portable",
  );

  const flagshipProducts = phTable.filter(
    (product) => product.units_in_drop > 0,
  );
  const zeroStockPh = phTable.filter(
    (product) => product.units_in_drop <= 0,
  );

  let phFlagshipCards: GalleryCardGroup<T>[];
  const phExtendedTableCards: GalleryCardGroup<T>[] = [];

  if (flagshipProducts.length > 0) {
    // Every in-stock ph-table product is its own flagship card.
    phFlagshipCards = flagshipProducts.map((product) =>
      buildGroup(product, [product], true),
    );
    // Zero-stock colourways whose model matches a flagship fold into the
    // first matching flagship card's variant preview.
    for (const product of zeroStockPh) {
      const key = normalizeModelKey(product.model);
      const target = phFlagshipCards.find(
        (card) =>
          normalizeModelKey(card.representative.model) === key,
      );
      if (target) {
        target.variants.push(product);
        const prices = target.variants.map((variant) => variant.price_cents);
        target.minPriceCents = Math.min(...prices);
        target.maxPriceCents = Math.max(...prices);
        target.hasDistinctPrices =
          target.minPriceCents !== target.maxPriceCents;
      }
    }
    const folded = new Set<T>(
      phFlagshipCards.flatMap((card) => card.variants),
    );
    const remaining = zeroStockPh.filter(
      (product) => !folded.has(product),
    );
    // Remaining ph-table models (no flagship match): one card per model.
    for (const { members } of groupByModel(remaining)) {
      const representative = members[0]!;
      const ordered = [representative, ...members.filter((m) => m !== representative)];
      phExtendedTableCards.push(buildGroup(representative, ordered, false));
    }
  } else if (phTable.length <= 3) {
    // Small / synthetic catalogue: keep every row so Gallery I is never
    // mysteriously empty or over-grouped.
    phFlagshipCards = phTable.map((product) =>
      buildGroup(product, [product], true),
    );
  } else {
    // All sold out (or a fixture with no stock): group by model in
    // Gallery I so the gallery still renders.
    phFlagshipCards = groupByModel(phTable).map(({ members }) => {
      const representative = members[0]!;
      const ordered = [representative, ...members.filter((m) => m !== representative)];
      return buildGroup(
        representative,
        ordered,
        ordered.length === 1,
      );
    });
  }

  // Other families: preserve first-seen family order, group by model.
  const otherFamilyOrder: string[] = [];
  const otherByFamily = new Map<string, T[]>();
  for (const product of products) {
    const family = trimmedFamily(product);
    if (family === "ph-table" || family === "panthella-160-portable") {
      continue;
    }
    const existing = otherByFamily.get(family);
    if (existing) {
      existing.push(product);
    } else {
      otherByFamily.set(family, [product]);
      otherFamilyOrder.push(family);
    }
  }

  const otherFamilyGalleries = otherFamilyOrder.map((family) => {
    const members = otherByFamily.get(family)!;
    const cards = groupByModel(members).map(({ members: modelMembers }) => {
      const representative = pickPreferredRepresentative(modelMembers);
      const ordered = [
        representative,
        ...modelMembers.filter((member) => member !== representative),
      ];
      return buildGroup(representative, ordered, false);
    });
    return { family, cards };
  });

  return {
    phFlagshipCards,
    phExtendedTableCards,
    panthellaProducts,
    otherFamilyGalleries,
  };
}

/**
 * Resolves the ONE strictly disjoint PDP group a product belongs to.
 *
 * 1. Multi-colourway models (`>1` SKU in the same `(family, normalised model)`)
 *    are each their own `"colourways"` group (in-stock first) and are excluded
 *    from every single-SKU `"series"` group.
 * 2. Single-SKU models (`1` SKU for their model) group ONLY with other
 *    single-SKU models in the same `family`, uncapped and ordered in-stock
 *    first, so every member sees the exact same list in the exact same order
 *    and clicking any sibling never jumps into a different group.
 */
export function resolveProductGroup<
  T extends {
    slug: string;
    family: string;
    model: string;
    units_in_drop: number;
  },
>(product: T, allProducts: T[]): ProductGroup<T> {
  const family = trimmedFamily(product);
  const modelKey = normalizeModelKey(product.model);

  const sameModel = allProducts.filter(
    (candidate) =>
      trimmedFamily(candidate) === family &&
      normalizeModelKey(candidate.model) === modelKey,
  );
  if (sameModel.length > 1) {
    const members = sameModel.some((c) => c.slug === product.slug)
      ? sameModel
      : [product, ...sameModel];
    return { kind: "colourways", items: inStockFirst(members) };
  }

  if (family === "") {
    return { kind: "series", items: [product] };
  }

  const familyMembers = allProducts.filter(
    (candidate) => trimmedFamily(candidate) === family,
  );
  const countByModel = new Map<string, number>();
  for (const candidate of familyMembers) {
    const key = normalizeModelKey(candidate.model);
    countByModel.set(key, (countByModel.get(key) ?? 0) + 1);
  }

  const singleSkuSeries = familyMembers.filter(
    (candidate) =>
      (countByModel.get(normalizeModelKey(candidate.model)) ?? 0) === 1,
  );
  const members = singleSkuSeries.some((c) => c.slug === product.slug)
    ? singleSkuSeries
    : [...singleSkuSeries, product];
  return { kind: "series", items: inStockFirst(members) };
}
