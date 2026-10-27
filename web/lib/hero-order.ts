/**
 * Hero carousel ordering (G-06).
 *
 * The Hero stage is the first thing a visitor sees, and the seeded opening drop
 * mixes two kinds of photography (MEDIA-01):
 *
 *   - dual-photo pieces (`image_day_url` !== `image_lit_url`): a real daylight
 *     photograph plus a lit 2700K photograph, so the Daylight 5500K stage shows
 *     a lamp in a bright interior;
 *   - single-photo pieces: one studio cut-out shot, whose backdrop is usually a
 *     dark sweep, so in Daylight it reads as a small dark rectangle inside the
 *     light stage card.
 *
 * Rotating from index 0 in database order therefore risked opening the flagship
 * on a dark cut-out. This module derives the rotation order from PRODUCT DATA
 * (never from hardcoded slugs, DATA-02): dual-photo pieces lead, architectural
 * shade silhouettes lead within that group, and everything else follows in
 * database order so an operator's ordering is otherwise preserved.
 *
 * Pure and stable: the input array is never mutated.
 */

/** The subset of a catalogue row this ordering needs. */
export interface HeroSlideProduct {
  slug: string;
  image_day_url: string;
  image_lit_url: string;
  art_variant: string;
}

/** Sculptural shade silhouettes (`shades`, `shades-tall`, `piano`) before domes. */
const DOMELESS_PRIORITY = 0;
const DOME_PRIORITY = 1;

function hasDualPhotography(product: HeroSlideProduct): boolean {
  const day = (product.image_day_url ?? "").trim();
  const lit = (product.image_lit_url ?? "").trim();
  return day !== "" && lit !== "" && day !== lit;
}

function rank(product: HeroSlideProduct): [number, number] {
  return [
    // 0: real daylight + lit photography, 1: single studio photograph.
    hasDualPhotography(product) ? 0 : 1,
    // Within the group, the architectural shade pieces lead the portable domes.
    (product.art_variant ?? "").trim() === "dome" ? DOME_PRIORITY : DOMELESS_PRIORITY,
  ];
}

/**
 * Returns the Hero rotation order: `products` re-sequenced so daylight-ready
 * dual-photo architectural pieces lead. Falls back to the input order when
 * nothing distinguishes the rows (e.g. an operator uploaded daylight photos for
 * every SKU), and never drops or duplicates a product.
 */
export function orderHeroSlides<T extends HeroSlideProduct>(products: T[]): T[] {
  return products
    .map((product, index) => ({ product, index, key: rank(product) }))
    .sort((a, b) => {
      if (a.key[0] !== b.key[0]) return a.key[0] - b.key[0];
      if (a.key[1] !== b.key[1]) return a.key[1] - b.key[1];
      return a.index - b.index;
    })
    .map((entry) => entry.product);
}
