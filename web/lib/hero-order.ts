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

// ---------------------------------------------------------------------------
// Hero filmstrip slots (G-09 / G-10)
//
// The Hero stage is ONE continuous flex track: the real slides sit side by side
// and the track glides leftward by exactly one slide span per step, so the next
// piece is always peeking on the right edge. To let the last slide wrap back to
// the first WITHOUT rewinding, the first two slides are appended again as
// "tail clones"; landing on a clone then snaps back to its canonical slot with
// `transition: none`, which is an identical pixel state.
//
// Two indices therefore exist and must never be confused:
//
//   - the TRACK SLOT (`0 … slideCount + 1`): the position the track is
//     translated to, clones included — a presentation detail;
//   - the LOGICAL PIECE (`0 … slideCount - 1`): the piece the visitor is
//     actually looking at — what the labels and the PDP link must follow.
//
// Likewise there are two predicates over a slot:
//
//   - ACTIVE: exactly one slot is at full strength (`data-active="true"`);
//   - ACCESSIBLE: the active slot AND the visible peeking slide. Both are
//     pointer-clickable real `<Link>`s, so exposing only the active one would
//     hand mouse users a capability the keyboard and screen readers lack
//     (WCAG 2.1.1 / 4.1.2 parity). The off-screen slides and the tail clones
//     stay `aria-hidden` and out of the tab order.
//
// These helpers are pure so the contracts can be tested without a browser.
// ---------------------------------------------------------------------------

/** How many head slides are re-appended after the tail to make the wrap glide. */
export const HERO_CLONE_TAIL = 2;

/** One rendered slot of the filmstrip track. */
export interface HeroFilmstripSlot<T> {
  /** Track position (`0 … slideCount + 1`, or just `0` for a single piece). */
  slot: number;
  /** The product rendered in this slot (a clone re-renders a head product). */
  product: T;
  /** Logical piece index (`0 … slideCount - 1`) the slot represents. */
  logicalIndex: number;
  /** `true` for one of the appended head clones (always off-screen). */
  isClone: boolean;
  /** Exactly one slot per render is the active one. */
  isActive: boolean;
  /** Active slot + the visible peeking slot; everything else is AT-hidden. */
  isVisible: boolean;
}

/** The `aria-hidden` / `tabIndex` pair a slot's link must carry. */
export interface HeroSlideA11yProps {
  "aria-hidden": true | undefined;
  tabIndex: -1 | undefined;
}

function normalizeSlideCount(slideCount: number): number {
  if (!Number.isFinite(slideCount)) return 0;
  return Math.max(0, Math.trunc(slideCount));
}

/**
 * Number of rendered track slots for a catalogue of `slideCount` pieces: the
 * pieces themselves, plus the cloned head slides when the loop can wrap.
 */
export function heroFilmstripSlotCount(slideCount: number): number {
  const count = normalizeSlideCount(slideCount);
  return count > 1 ? count + HERO_CLONE_TAIL : count;
}

/**
 * Folds any requested track position into the canonical slot range, so an
 * over-eager swipe during a glide can never translate past the end of the
 * track (an empty slot) or before its start. A single-piece drop always sits on
 * slot 0 and therefore never moves at all.
 */
export function resolveHeroTrackIndex(
  nextTrack: number,
  slideCount: number,
): number {
  const count = normalizeSlideCount(slideCount);
  if (count <= 1) return 0;
  const lastSlot = count + HERO_CLONE_TAIL - 1;
  const requested = Number.isFinite(nextTrack) ? Math.trunc(nextTrack) : 0;
  if (requested >= 0 && requested <= lastSlot) return requested;
  return ((requested % count) + count) % count;
}

/**
 * `true` when the slot must be exposed to the keyboard and the accessibility
 * tree: the active slot, plus the visible peeking slide when there is more than
 * one piece to peek at. Every other slot, and every cloned tail slot, is hidden.
 */
export function isHeroSlotAccessible(
  slotIndex: number,
  activeTrackIndex: number,
  slideCount: number,
): boolean {
  const count = normalizeSlideCount(slideCount);
  if (!Number.isInteger(slotIndex)) return false;
  if (slotIndex < 0 || slotIndex >= heroFilmstripSlotCount(count)) return false;
  const active = resolveHeroTrackIndex(activeTrackIndex, count);
  if (slotIndex === active) return true;
  return count > 1 && slotIndex === active + 1;
}

/**
 * Builds every slot the filmstrip track renders — real slides followed by the
 * cloned head slides — annotated with the logical piece it stands for and the
 * active / accessible predicates the component uses for `data-active`,
 * `aria-hidden` and `tabIndex`.
 */
export function buildHeroFilmstripSlots<T>(
  slides: readonly T[],
  activeTrackIndex = 0,
): HeroFilmstripSlot<T>[] {
  const slideCount = normalizeSlideCount(slides.length);
  if (slideCount === 0) return [];
  const active = resolveHeroTrackIndex(activeTrackIndex, slideCount);
  const rendered: T[] = [...slides.slice(0, slideCount)];
  if (slideCount > 1) {
    rendered.push(...slides.slice(0, HERO_CLONE_TAIL));
  }
  return rendered.map((product, slot) => ({
    slot,
    product,
    logicalIndex: slot % slideCount,
    isClone: slot >= slideCount,
    isActive: slot === active,
    isVisible: isHeroSlotAccessible(slot, active, slideCount),
  }));
}

/**
 * The props that give a slot its accessibility contract: the visible slots are
 * ordinary links (no `aria-hidden`, native tab order) and every off-screen slot
 * or clone is hidden from assistive tech AND leaves the tab order, so a keyboard
 * user can never focus a photograph that is not on screen.
 */
export function heroSlideA11yProps(
  slot: Pick<HeroFilmstripSlot<unknown>, "isVisible">,
): HeroSlideA11yProps {
  return slot.isVisible
    ? { "aria-hidden": undefined, tabIndex: undefined }
    : { "aria-hidden": true, tabIndex: -1 };
}
