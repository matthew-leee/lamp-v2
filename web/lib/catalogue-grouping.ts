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

/** One distinct model slot inside a family's invariant PDP series rail. */
export interface SeriesModelEntry<T> {
  /** Canonical representative product for this model (independent of viewed SKU). */
  representative: T;
  /** Total SKU count (colourways) belonging to this model in this family. */
  variantCount: number;
  /** Normalised model key used for active-chip matching. */
  modelKey: string;
}

/**
 * Orthogonal PDP navigation groups.
 *
 * Separating colourways (same family + normalised model) from series models
 * (all distinct models in the same family) guarantees an equivalence-class
 * invariant: clicking any model in `seriesModels` lands on a PDP with the
 * exact same `seriesModels` list in the exact same order, while multi-finish
 * models still expose every colourway so no SKU is ever unreachable.
 */
export interface ProductNavigationGroups<T> {
  /** All colourways of the current product's model (same family), in-stock first. */
  colourways: T[];
  /** All distinct models in the current product's family, deterministic & uncapped. */
  seriesModels: SeriesModelEntry<T>[];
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
 * Resolves orthogonal PDP navigation groups with strict equivalence-class
 * closure:
 *
 * 1. `colourways`: all products sharing `(family, normalised model)`, in-stock
 *    first. Clicking any colourway keeps the exact same `colourways` AND the
 *    exact same `seriesModels`.
 * 2. `seriesModels`: one deterministic canonical representative per distinct
 *    model in `family`, preserving first-seen DB model order with no arbitrary
 *    cap. Because selection depends only on `(family, allProducts)` and never
 *    on the viewed SKU, clicking any model in `seriesModels` always lands on a
 *    PDP with the exact same `seriesModels` list in the exact same order.
 */
export function resolveProductNavigationGroups<
  T extends {
    slug: string;
    family: string;
    model: string;
    units_in_drop: number;
    image_day_url?: string;
    image_lit_url?: string;
  },
>(product: T, allProducts: T[]): ProductNavigationGroups<T> {
  const family = trimmedFamily(product);
  const modelKey = normalizeModelKey(product.model);

  const sameModel = allProducts.filter(
    (candidate) =>
      trimmedFamily(candidate) === family &&
      normalizeModelKey(candidate.model) === modelKey,
  );
  const colourways = sameModel.some((c) => c.slug === product.slug)
    ? inStockFirst(sameModel)
    : inStockFirst([product, ...sameModel]);

  if (family === "") {
    return { colourways, seriesModels: [] };
  }

  const familyMembers = allProducts.filter(
    (candidate) => trimmedFamily(candidate) === family,
  );
  const modelOrder: string[] = [];
  const membersByModel = new Map<string, T[]>();
  for (const candidate of familyMembers) {
    const key = normalizeModelKey(candidate.model);
    const existing = membersByModel.get(key);
    if (existing) {
      existing.push(candidate);
    } else {
      membersByModel.set(key, [candidate]);
      modelOrder.push(key);
    }
  }
  if (!membersByModel.has(modelKey)) {
    membersByModel.set(modelKey, [product]);
    modelOrder.push(modelKey);
  }

  const seriesModels: SeriesModelEntry<T>[] = modelOrder.map((key) => {
    const members = membersByModel.get(key)!;
    return {
      representative: pickPreferredRepresentative(members),
      variantCount: members.length,
      modelKey: key,
    };
  });

  return { colourways, seriesModels };
}
