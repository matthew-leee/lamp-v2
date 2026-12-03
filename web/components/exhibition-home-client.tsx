"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type TransitionEvent as ReactTransitionEvent,
} from "react";
import Link from "next/link";
import { useStorefront } from "./storefront-context";
import LampStage from "./lamp-stage";
import type { CatalogueProduct } from "@/lib/api";
import {
  conciseHeroSlogan,
  formatDesignYear,
  formatMoney,
  formatProductTitle,
  heroSloganClauses,
  sanitizeFramingCopy,
} from "@/lib/format";
import {
  buildHeroFilmstripSlots,
  heroSlideA11yProps,
  isHeroSlotAccessible,
  orderHeroSlides,
  resolveHeroTrackIndex,
} from "@/lib/hero-order";
import {
  partitionHomepageGalleries,
  resolveActiveCardProduct,
  selectHeroProducts,
  type GalleryCardGroup,
} from "@/lib/catalogue-grouping";
import {
  htmlLang,
  resolveBilingualSiteCopy,
  resolveLocaleSiteCopy,
  t,
  ui,
  type BilingualText,
  type Locale,
} from "@/lib/i18n";

interface ExhibitionHomeClientProps {
  lang: Locale;
  products: CatalogueProduct[];
  currency: string;
  brandName: string;
  brandNameNative: string | null;
  brandLogoUrl?: string | null;
  copy: {
    heroLead: string;
    dropFraming: string;
  };
}

/**
 * Resolves the locale-appropriate wordmark with the presentational fallback
 * applied — used as the `alt` of an operator-supplied Hero logo and never
 * persisted back into settings.
 *
 * NAME-01 / ENV-01: `brand.name` / `brand.name_native` are strictly
 * env/settings-supplied, so a fresh install can hand us two empty strings. The
 * hero no longer prints the boxed `LIGHTING EXHIBITION` card (the header
 * directly above already carries the brand slot), but an operator-configured
 * `brand.logo_url` still needs a localized `alt`, so the exhibition label is
 * reused here as presentational text only. It comes straight from
 * `ui.defaultExhibitionTitle` — the single source of truth shared with the
 * header, the metadata and the checkout eyebrow — instead of a duplicated
 * constant that could silently drift out of sync.
 */
function resolveBrandWordmark(
  brandName: string,
  brandNameNative: string | null,
  lang: Locale,
): string {
  const primary = (brandName ?? "").trim();
  const native = (brandNameNative ?? "").trim();

  if (primary === "" && native === "") return t(ui.defaultExhibitionTitle, lang);

  return lang === "zh-HK" ? native || primary : primary || native;
}

/**
 * One Hero filmstrip slot. `hero-filmstrip-slide` owns the intrinsic slide
 * width (`flex: 0 0 var(--hero-slide-span)`, see `app/globals.css`), and every
 * slide renders as a frameless 3:2 landscape stage (`ratio-3x2` in Mohd) across
 * mobile and desktop viewports alike.
 */
const HERO_SLIDE_ASPECT = "aspect-[3/2]";

/** A pointer gesture must clear this fraction of the stage to count as a swipe. */
const SWIPE_SPAN_FRACTION = 0.08;
/** …and never less than this many CSS pixels, so a short rail stays usable. */
const SWIPE_MIN_DISTANCE = 24;

function IntrinsicBilingualSpan({
  text,
  lang,
  suffix = "",
}: {
  text: BilingualText;
  lang: Locale;
  suffix?: string;
}) {
  const otherLocale: Locale = lang === "en" ? "zh-HK" : "en";
  return (
    <span className="intrinsic-stack">
      <span>
        {t(text, lang)}
        {suffix}
      </span>
      <span aria-hidden="true" className="intrinsic-ghost">
        {t(text, otherLocale)}
        {suffix}
      </span>
    </span>
  );
}

export default function ExhibitionHomeClient({
  lang,
  products,
  currency,
  brandName,
  brandNameNative,
  brandLogoUrl,
  copy,
}: ExhibitionHomeClientProps) {
  const { lit, stockMap, addToBag, siteContent } = useStorefront();

  const [heroIndex, setHeroIndex] = useState(0);
  const [carouselPaused, setCarouselPaused] = useState(false);
  const [swipeActive, setSwipeActive] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  // `trackIndex` is the CSS slot the filmstrip is translated to (`0 … heroCount
  // + 1`, the tail being the cloned head slides) and `heroIndex` stays the
  // LOGICAL active piece (`0 … heroCount - 1`), so the single-slide contract,
  // the labels and the PDP anchor never have to know about the clones.
  const [trackIndex, setTrackIndex] = useState(0);
  const [instantTrack, setInstantTrack] = useState(false);

  // G-06: the Hero rotates in a presentation order derived from the product
  // data — dual-photo (real daylight + lit photography) architectural pieces
  // lead, so the Daylight 5500K stage opens on a lamp photographed in a bright
  // room rather than on a dark studio cut-out. The galleries below keep the
  // operator's database order untouched.
  const heroSlides = useMemo(
    () => orderHeroSlides(selectHeroProducts(products)),
    [products],
  );
  const heroCount = heroSlides.length;

  // The filmstrip is ONE flex track: all slides sit side by side and the track
  // glides leftward by exactly one slide span per step. The pure slot builder
  // (`lib/hero-order.ts`) appends the first two slides again so the wrap from
  // the last slide back to slide 0 has somewhere to go — the track keeps gliding
  // leftward over the clones, then snaps back to slot 0 invisibly
  // (`data-instant`, i.e. `transition: none`) once the glide lands. It also owns
  // the active / accessible slot predicates, so the filmstrip maths is testable
  // without a browser.
  const heroSlots = useMemo(
    () => buildHeroFilmstripSlots(heroSlides, trackIndex),
    [heroSlides, trackIndex],
  );

  // Live mirrors of the two slot indices: the interval, the pointer handlers
  // and `onTransitionEnd` must read the slot the browser is animating RIGHT
  // NOW, not the one captured by the render that scheduled them.
  const heroIndexRef = useRef(0);
  const trackIndexRef = useRef(0);
  const snapFrame = useRef<number | null>(null);
  const swipeRef = useRef<{ x: number; y: number; width: number } | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimer = useRef<number | null>(null);

  const setPosition = useCallback(
    (nextTrack: number, nextHero: number, instant = false) => {
      // The track holds the real slides PLUS the cloned head slides, so a valid
      // slot is `0 … heroCount + 1`. An over-eager swipe during a glide must
      // never translate past the end of the track: the pure resolver folds such
      // a slot back into the canonical range instead of showing an empty slot.
      const track = resolveHeroTrackIndex(nextTrack, heroCount);
      trackIndexRef.current = track;
      heroIndexRef.current = nextHero;
      setTrackIndex(track);
      setHeroIndex(nextHero);
      setInstantTrack(instant);
    },
    [heroCount],
  );

  // Run `next` after the browser has painted the current state (double rAF):
  // that is the only safe moment to re-enable the transition after an instant
  // snap, otherwise the snap and the next glide are coalesced into one frame.
  const afterPaint = useCallback((next: () => void) => {
    if (snapFrame.current !== null) window.cancelAnimationFrame(snapFrame.current);
    snapFrame.current = window.requestAnimationFrame(() => {
      snapFrame.current = window.requestAnimationFrame(() => {
        snapFrame.current = null;
        next();
      });
    });
  }, []);

  const goForward = useCallback(() => {
    if (heroCount <= 1) return;
    const nextHero = (heroIndexRef.current + 1) % heroCount;
    if (reducedMotion) {
      // No glide at all: land directly on the canonical slot.
      setPosition(nextHero, nextHero);
      return;
    }
    setPosition(trackIndexRef.current + 1, nextHero);
  }, [heroCount, reducedMotion, setPosition]);

  const goBackward = useCallback(() => {
    if (heroCount <= 1) return;
    const nextHero = (heroIndexRef.current - 1 + heroCount) % heroCount;
    if (reducedMotion) {
      setPosition(nextHero, nextHero);
      return;
    }
    if (trackIndexRef.current === 0) {
      // Slot 0 has nothing to its left, so hop instantly into the tail clone of
      // slide 0 — an identical pixel state — and glide back one slot from there.
      setPosition(heroCount, nextHero, true);
      afterPaint(() => setPosition(heroCount - 1, nextHero));
      return;
    }
    setPosition(trackIndexRef.current - 1, nextHero);
  }, [afterPaint, heroCount, reducedMotion, setPosition]);

  // The glide has landed on a cloned tail slide: snap back to the canonical
  // slot with no transition, so the loop is seamless and never rewinds.
  const handleTrackTransitionEnd = useCallback(
    (event: ReactTransitionEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      if (event.propertyName !== "transform") return;
      if (trackIndexRef.current < heroCount) return;
      setPosition(trackIndexRef.current % heroCount, heroIndexRef.current, true);
      afterPaint(() => setInstantTrack(false));
    },
    [afterPaint, heroCount, setPosition],
  );

  // Touch/pointer swipe: a horizontal drag advances the filmstrip in either
  // direction, alongside the automatic rotation.
  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    swipeRef.current = {
      x: event.clientX,
      y: event.clientY,
      width: event.currentTarget.getBoundingClientRect().width,
    };
    setSwipeActive(true);
  }, []);

  const endSwipe = useCallback(() => {
    swipeRef.current = null;
    setSwipeActive(false);
  }, []);

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const swipe = swipeRef.current;
      endSwipe();
      // Touch devices synthesise a `mouseenter` that never gets its matching
      // `mouseleave`, so the hover pause has to be cleared explicitly here.
      if (event.pointerType !== "mouse") setCarouselPaused(false);
      if (!swipe) return;
      const dx = event.clientX - swipe.x;
      const dy = event.clientY - swipe.y;
      const span = Math.max(SWIPE_MIN_DISTANCE, swipe.width * SWIPE_SPAN_FRACTION);
      // A mostly-vertical drag is a page scroll, not a filmstrip swipe.
      if (Math.abs(dx) < span || Math.abs(dx) <= Math.abs(dy)) return;
      // The browser still fires the slide's click after a drag; swallow it so a
      // swipe never navigates to the PDP.
      suppressClickRef.current = true;
      if (suppressTimer.current !== null) window.clearTimeout(suppressTimer.current);
      suppressTimer.current = window.setTimeout(() => {
        suppressClickRef.current = false;
        suppressTimer.current = null;
      }, 600);
      if (dx < 0) goForward();
      else goBackward();
    },
    [endSwipe, goBackward, goForward],
  );

  const handleSlideClick = useCallback((event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (!suppressClickRef.current) return;
    event.preventDefault();
    suppressClickRef.current = false;
  }, []);

  // DROP-01: the filmstrip rotation pauses while the visitor hovers, focuses or
  // presses on the stage (every slide is a product link, so keyboard focus
  // pauses it too) and never starts under `prefers-reduced-motion: reduce`.
  useEffect(() => {
    if (carouselPaused || swipeActive || reducedMotion || heroCount <= 1) return;
    const timer = window.setInterval(() => goForward(), 2200);
    return () => window.clearInterval(timer);
  }, [carouselPaused, swipeActive, reducedMotion, heroCount, goForward]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  // A live catalogue change (operator editing stock or families) can shrink the
  // slide list under a running rotation: fold back to the canonical slot rather
  // than measuring a track that no longer exists.
  useEffect(() => {
    setPosition(0, 0);
  }, [heroCount, setPosition]);

  useEffect(
    () => () => {
      if (snapFrame.current !== null) window.cancelAnimationFrame(snapFrame.current);
      if (suppressTimer.current !== null) window.clearTimeout(suppressTimer.current);
    },
    [],
  );

  // Option 1A: zero-DB-migration colour-variant grouping — flagship
  // ph-table cards stay standalone, panthella pieces stay individual, and
  // every other family (plus extended ph-table models) renders one card
  // per model with a colour-dot / "From" price preview.
  const {
    phFlagshipCards,
    phExtendedTableCards,
    panthellaProducts,
    otherFamilyGalleries,
  } = partitionHomepageGalleries(products);

  const displayBrand = resolveBrandWordmark(brandName, brandNameNative, lang);
  const logoUrl =
    typeof brandLogoUrl === "string" ? brandLogoUrl.trim() : "";
  // The server (`app/[lang]/page.tsx`) already read the Site Copy Studio rows,
  // interpolated `{brand}` / `{pieces}` and applied the safety gates, so these
  // props are the single source for the Hero copy. Re-reading RAW `siteContent`
  // here would bypass that pipeline: no placeholder interpolation and no
  // TRUST-02 competitor gate (verified defect, reviewer 2026-10-30).
  const slogan = conciseHeroSlogan(copy.heroLead, lang);
  const sloganClauses = heroSloganClauses(slogan);
  const activeHeroProduct = heroSlides[heroIndex] ?? heroSlides[0];
  // One title formatter for every slot in the filmstrip, so the visible label,
  // the accessible name and the PDP metadata can never disagree.
  const heroSlideTitle = (product: CatalogueProduct) =>
    formatProductTitle(
      product.model,
      product.content[lang]?.model_alt,
      product.content[lang]?.colourway,
      lang,
    );

  const stockLine = (product: CatalogueProduct) => {
    const stockInfo = stockMap?.[product.slug];
    const avail = stockInfo ? stockInfo.available : null;
    return (
      <span className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
        <span
          className={`inline-block size-2 shrink-0 rounded-full ${
            avail === null
              ? "animate-pulse bg-[var(--color-glow)]"
              : avail > 0
                ? "bg-[var(--color-glow)]"
                : "border border-[var(--color-glow-ember)] bg-[var(--color-linen)]"
          }`}
        />
        <span>
          {avail === null
            ? t(ui.stockLoading, lang)
            : avail > 0
              ? t(ui.stockAvailable(avail), lang)
              : t(ui.stockReservation, lang)}
        </span>
      </span>
    );
  };

  const isProductSoldOut = (product: CatalogueProduct): boolean => {
    const stockInfo = stockMap?.[product.slug];
    if (stockInfo === undefined) return product.units_in_drop <= 0;
    return stockInfo.available <= 0;
  };

  // GALLERY I & III: full architectural plinth card.
  // Uses CSS subgrid (`row-span-5 grid grid-rows-subgrid`) so every internal
  // row (stage, meta, title, stock, price+CTAs) aligns horizontally across
  // sibling cards without magic `min-h-[...]` heights. The span must equal the
  // card's DIRECT children count — five here.
  const renderPlinthCard = (card: GalleryCardGroup<CatalogueProduct>) => {
    const product = card.representative;
    const pCopy = product.content[lang] ?? {};
    const isGroupedMulti =
      !card.isFlagshipStandalone && card.variants.length > 1;
    const title = isGroupedMulti
      ? formatProductTitle(
          product.model,
          pCopy.model_alt,
          undefined,
          lang,
        )
      : formatProductTitle(
          product.model,
          pCopy.model_alt,
          pCopy.colourway,
          lang,
        );
    const activeProduct = resolveActiveCardProduct(card, isProductSoldOut);
    const soldOut = isGroupedMulti ? card.variants.every((v) => isProductSoldOut(v)) : isProductSoldOut(activeProduct);
    const showFromPrice = isGroupedMulti && card.hasDistinctPrices;
    const priceLabel = showFromPrice
      ? lang === "zh-HK"
        ? `${formatMoney(card.minPriceCents, currency)} 起`
        : `From ${formatMoney(card.minPriceCents, currency)}`
      : formatMoney(product.price_cents, currency);
    const finishesLabel =
      lang === "zh-HK"
        ? `${card.variants.length} 款色調`
        : `${card.variants.length} finishes`;
    return (
      <article
        key={product.slug}
        id={`piece-${product.slug}`}
        className="card-exhibition row-span-5 grid grid-rows-subgrid gap-y-2.5 p-4 sm:p-5"
      >
        <Link
          href={`/${lang}/products/${product.slug}`}
          className="group block"
        >
          <LampStage
            hue={product.art_hue}
            variant={product.art_variant}
            lit={lit}
            imageDayUrl={product.image_day_url}
            imageLitUrl={product.image_lit_url}
            aspectClass="aspect-[4/3]"
            altText={title}
          />
        </Link>

        <div className="pt-1">
          <p className="text-[11px] tracking-[0.16em] uppercase text-[var(--text-secondary)]">
            {[product.brand, product.designer, formatDesignYear(product.design_year, lang)]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>

        <h3
          lang={htmlLang[lang]}
          className="font-display text-xl leading-snug text-[var(--text-primary)]"
        >
          <Link
            href={`/${lang}/products/${product.slug}`}
            className="hover:underline"
          >
            {title}
          </Link>
        </h3>

        <div className="self-end">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {stockLine(activeProduct)}
            {card.variants.length > 1 && (
              <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                <span
                  className="inline-flex items-center gap-1"
                  aria-hidden="true"
                >
                  {card.variants.slice(0, 5).map((variant) => (
                    <span
                      key={variant.slug}
                      className="inline-block size-2.5 rounded-full border border-black/10"
                      style={{
                        backgroundColor: `hsl(${variant.art_hue} 55% 58%)`,
                      }}
                    />
                  ))}
                  {card.variants.length > 5 && (
                    <span>+{card.variants.length - 5}</span>
                  )}
                </span>
                <span>{finishesLabel}</span>
              </span>
            )}
          </div>
        </div>

        {/* Aligned bottom bar: price + actions */}
        <div className="@container self-end border-t border-[var(--border-hairline)] pt-4">
          <p className="tabular-nums font-sans text-2xl font-semibold text-[var(--text-primary)]">
            {priceLabel}
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 @[15rem]:grid-cols-2">
            {soldOut ? (
              <Link
                href={`/${lang}/reserve/${activeProduct.slug}`}
                className="inline-flex min-h-11 items-center justify-center whitespace-nowrap border border-[var(--border-strong)] bg-[var(--text-primary)] px-2.5 py-2.5 text-xs font-medium tracking-[0.12em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90"
              >
                <IntrinsicBilingualSpan text={ui.reserveCta} lang={lang} />
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => addToBag(activeProduct.slug, 1, true)}
                className="inline-flex min-h-11 items-center justify-center whitespace-nowrap border border-[var(--border-strong)] bg-[var(--text-primary)] px-2.5 py-2.5 text-xs font-medium tracking-[0.12em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
              >
                {t(ui.addToBag, lang)}
              </button>
            )}
            <Link
              href={`/${lang}/products/${product.slug}`}
              className="inline-flex min-h-11 items-center justify-center whitespace-nowrap border border-[var(--border-hairline)] px-2.5 py-2.5 text-xs tracking-[0.12em] uppercase text-[var(--text-primary)] transition-colors hover:border-[var(--color-glow)]"
            >
              {t(ui.viewDetails, lang)}
            </Link>
          </div>
        </div>
      </article>
    );
  };

  const renderGroupedPlinthCard = renderPlinthCard;

  // GALLERY II: compact 5-colourway portable card.
  // Uses CSS subgrid (`row-span-4 grid grid-rows-subgrid`) so colourway titles,
  // stock indicators, and price/action bars align across all 5 columns without
  // truncating titles or hardcoding `min-h-[...]`. The span equals the card's
  // DIRECT children count — four here.
  const renderPortableCard = (product: CatalogueProduct) => {
    const pCopy = product.content[lang] ?? {};
    const colour = pCopy.colourway || product.slug;
    const modelName = formatProductTitle(
      product.model,
      pCopy.model_alt,
      undefined,
      lang,
    );
    const soldOut = isProductSoldOut(product);
    return (
      <article
        key={product.slug}
        className="card-exhibition row-span-4 grid grid-rows-subgrid gap-y-2 p-3.5"
      >
        <Link
          href={`/${lang}/products/${product.slug}`}
          className="group block"
        >
          <LampStage
            hue={product.art_hue}
            variant={product.art_variant}
            lit={lit}
            imageDayUrl={product.image_day_url}
            imageLitUrl={product.image_lit_url}
            aspectClass="aspect-square"
            altText={colour}
            compact
          />
        </Link>

        <div className="pt-1">
          <h3 className="font-display text-base font-medium leading-snug text-[var(--text-primary)]">
            <Link
              href={`/${lang}/products/${product.slug}`}
              className="hover:underline"
            >
              {colour}
            </Link>
          </h3>
          {/* G-07: the colourway card is only ~200px wide in the five-column
              shelf, so the model subtitle is set at 11px medium (not 10px
              regular) to stay readable at 1440px without crowding the title. */}
          <p
            lang={htmlLang[lang]}
            className="mt-1 text-[11px] font-medium leading-snug tracking-[0.06em] uppercase text-[var(--text-secondary)]"
          >
            {modelName}
          </p>
        </div>

        <div className="self-end">{stockLine(product)}</div>

        <div className="@container self-end border-t border-[var(--border-hairline)] pt-3">
          <p className="tabular-nums font-sans text-lg font-semibold text-[var(--text-primary)]">
            {formatMoney(product.price_cents, currency)}
          </p>
          {/* G-07: CTAs read at 11px medium on both buttons, and the pair only
              splits into two columns once the `@container` footer is wide
              enough for a full label (`@[15rem]`); narrower cards keep stacked
              full-width buttons instead of squeezing two labels into ~96px.
              The subgrid rows and the container itself are unchanged. */}
          <div className="mt-2.5 grid grid-cols-1 gap-1.5 @[15rem]:grid-cols-2">
            {soldOut ? (
              <Link
                href={`/${lang}/reserve/${product.slug}`}
                className="inline-flex min-h-11 items-center justify-center whitespace-nowrap border border-[var(--border-strong)] bg-[var(--text-primary)] px-2 py-2 text-[11px] font-medium tracking-[0.04em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90"
              >
                <IntrinsicBilingualSpan text={ui.reserveCta} lang={lang} />
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => addToBag(product.slug, 1, true)}
                className="inline-flex min-h-11 items-center justify-center whitespace-nowrap border border-[var(--border-strong)] bg-[var(--text-primary)] px-2 py-2 text-[11px] font-medium tracking-[0.04em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
              >
                {t(ui.addToBag, lang)}
              </button>
            )}
            <Link
              href={`/${lang}/products/${product.slug}`}
              className="inline-flex min-h-11 items-center justify-center whitespace-nowrap border border-[var(--border-hairline)] bg-[var(--surface-card)] px-2 py-2 text-[11px] font-medium tracking-[0.04em] uppercase text-[var(--text-primary)] transition-colors hover:border-[var(--color-glow)]"
            >
              {t(ui.viewDetails, lang)}
            </Link>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="mx-auto max-w-7xl px-5 pb-28 sm:px-10">
      {/* Mohd-inspired Asymmetric Hero (demo/mohd-hero, v2 filmstrip).

          Fits 100% within calc(100dvh - var(--header-height)) on 16:9
          (1440×740) and 16:10 (1440×900) laptops without scrolling, with the
          filmstrip stage using `flex-1 min-h-0` to absorb viewport height
          differences. Still no telemetry bar, no counts, no control chrome.

          MOBILE-FIRST reading order (`320px` -> `< 1024px`), exactly like Mohd:
            order-1 headline -> order-2 filmstrip (next slide peeking on the
            right edge) -> order-3 supporting copy + CTA
          …with the headline stepping onto the filmstrip's top edge through a
          font-relative `-mb-[0.3em]`, never a magic pixel value.

          DESKTOP (`lg:`) stepped overlap — geometry first, contrast second:
            • headline  -> columns 1-7 of row 1, `self-start` (top of the fold)
            • copy+CTA  -> columns 1-4 of row 2, `self-end` (flush with the stage)
            • filmstrip -> columns 5-12 of rows 1-2, with a stepped `pt-` of
                           `clamp(3.5rem, 7.5vh, 5.75rem)` (Mohd steps ~80px) so
                           line 1 stays on the page surface and only line 2 steps
                           across the stage's upper-left corner
          All three are grid-placed and intrinsic, so no `w-[…]`/`h-[…]` magic
          size is involved.

          Contrast over the overlap is never a rectangular scrim or a blur band
          (both were removed): `app/globals.css` paints a soft top-left corner
          vignette on the ACTIVE slide at `lg:` — it fades to fully transparent,
          so no edge can show — and a glyph-local dark halo on the headline in
          Nocturne 2700K, so cream type stays readable over a bright mustard-lit
          exposure without covering the photograph. */}
      {/* First-fold contract (AGENTS.md rule 3): the shipped Hero is shorter
          than `100dvh - --header-height`, so `lg:min-h-[…]` + `justify-center`
          places the whole Hero (headline, 3:2 stage, copy, CTA) inside the
          laptop fold at 1440×740 and 1440×900 with no scrolling.

          ADMIN-01: there is deliberately NO `lg:max-h-[…]` cap. `hero.lead` and
          `drop.framing` are operator-editable, and a cap turned longer saved
          copy into content that overflowed the hero box onto the galleries.
          Without the cap, longer operator copy simply grows the Hero and pushes
          the collection down — normal, scrollable behaviour. */}
      <div className="lg:flex lg:min-h-[calc(100dvh-var(--header-height))] lg:flex-col lg:justify-center">
        <section
          id="home-intro"
          className="grid grid-cols-1 items-start gap-x-0 gap-y-0 pt-12 pb-10 sm:pt-16 sm:pb-12 lg:grid-cols-12 lg:grid-rows-[auto_1fr] lg:gap-x-8 lg:py-5"
        >
          {/* order-1: oversized editorial display headline. `pointer-events-none`
              from `lg:` keeps the whole stage clickable underneath the overlap.

              The display font-size lives on the WRAPPER, not only on the <h1>:
              `em` in the `-mb-[0.32em]` mobile overlap resolves against the
              element's own font-size, so the wrapper owns the headline size.
              On `lg:` it takes `col-span-6` (`50%`) with `-mr-[25%]` (Mohd's
              `width: 50%; margin-right: -25%`) and generous line-height so the
              two lines breathe cleanly without cramping. */}
          <div
            data-hero-region="headline"
            className={`relative z-20 order-1 -mb-[0.32em] ${
              lang === "zh-HK"
                ? "text-[clamp(2.25rem,11vw,3.6rem)] leading-[1.18]"
                : "text-[clamp(1.95rem,10.2vw,3.5rem)] leading-[1.12]"
            } lg:order-none lg:col-span-6 lg:col-start-1 lg:row-start-1 lg:mb-0 lg:-mr-[25%] lg:self-start lg:text-[clamp(3.35rem,5.7vw,5.25rem)] lg:pointer-events-none`}
          >
            <h1
              lang={htmlLang[lang]}
              className="hero-headline relative max-w-[9.2em] text-pretty font-display tracking-[-0.02em] text-[var(--text-primary)]"
            >
              {sloganClauses.length > 1
                ? sloganClauses.map((clause, index) => (
                    <Fragment key={`${clause}-${index}`}>
                      {index > 0 && <br />}
                      {clause}
                    </Fragment>
                  ))
                : slogan}
            </h1>
          </div>

          {/* order-2 (mobile): edge-bleeding frameless 3:2 filmstrip (`-mx-5
              sm:-mx-10`), bleeding to the left viewport edge with the next
              slide peeking in on the right. From `lg:` it becomes the
              right-hand 7-column (`58.33%`, `col-start-6`) stage spanning both
              rows, bleeding to the right viewport edge cleanly via a negative
              margin-inline-end derived from the anchored filmstrip wrapper
              (with zero desktop scrollbar x-axis overflow) and stepped down
              (`pt-[clamp(3.75rem,5.4vw,4.85rem)]`, Mohd's ~78px) so line 1 of
              the headline sits on the background above the photo and only the
              end of line 2 steps over the upper-left corner of the photo. */}
          {activeHeroProduct && (
            <div
              data-hero-region="stage"
              style={{ "--page-inline-width": "100cqi" } as CSSProperties}
              className="order-2 -mx-5 flex min-h-0 flex-col sm:-mx-10 lg:order-none lg:col-span-7 lg:col-start-6 lg:row-span-2 lg:row-start-1 lg:ml-0 lg:mr-[calc(-1*max(2.5rem,(var(--page-inline-width)-80rem)/2+2.5rem))] lg:pt-[clamp(3.75rem,5.4vw,4.85rem)]"
            >
              <div
                role="group"
                aria-roledescription="carousel"
                aria-label={
                  lang === "zh-HK" ? "精選作品輪播" : "Featured piece carousel"
                }
                onMouseEnter={() => setCarouselPaused(true)}
                onMouseLeave={() => setCarouselPaused(false)}
                onFocusCapture={() => setCarouselPaused(true)}
                onBlurCapture={() => setCarouselPaused(false)}
                onPointerDown={handlePointerDown}
                onPointerUp={handlePointerUp}
                onPointerCancel={endSwipe}
                onDragStart={(event) => event.preventDefault()}
                className="hero-filmstrip w-full flex-1 lg:flex-1 lg:min-h-0"
              >
                {/* ONE continuous flex track: the slides sit side by side, and
                    advancing translates the track by exactly one
                    `--hero-slide-span` (see `app/globals.css`), so the peeking
                    slide physically glides into the active slot at any viewport
                    width with no measured pixel anywhere. */}
                <div
                  className="hero-filmstrip-track"
                  data-instant={instantTrack ? "true" : "false"}
                  style={{ "--hero-track-index": trackIndex } as CSSProperties}
                  onTransitionEnd={handleTrackTransitionEnd}
                >
                  {heroSlots.map((heroSlot) => {
                    // Every slot renders the SAME single-slide markup, so the
                    // slide's own PDP link, label and stage never diverge from
                    // the active-piece contract.
                    const activeHeroProduct = heroSlot.product;
                    const slideTitle = heroSlideTitle(activeHeroProduct);
                    // WCAG 2.1.1 / 4.1.2 parity: the peeking slide is POINTER
                    // clickable (it is a real <Link> the visitor can see), so
                    // hiding it from the keyboard and the accessibility tree —
                    // while a mouse can still activate it — gave mouse users a
                    // capability assistive-tech users did not have. The pure
                    // predicate therefore exposes the active slot AND the
                    // visible peek; the off-screen slides (and the cloned tail)
                    // stay `aria-hidden` and out of the tab order.
                    const isVisibleSlot = isHeroSlotAccessible(
                      heroSlot.slot,
                      trackIndex,
                      heroCount,
                    );
                    return (
                      <Link
                        href={`/${lang}/products/${activeHeroProduct.slug}`}
                        key={`${activeHeroProduct.slug}-${heroSlot.slot}`}
                        aria-label={`${t(ui.viewDetails, lang)}: ${slideTitle}`}
                        {...heroSlideA11yProps({ isVisible: isVisibleSlot })}
                        data-active={heroSlot.isActive ? "true" : "false"}
                        onClick={handleSlideClick}
                        // Keyboard parity: focusing the peek slide glides it
                        // into the primary slot (one span, the same motion a
                        // mouse click on it would cause) and makes it the
                        // logical active piece, without rewinding the track.
                        onFocus={() => {
                          if (heroSlot.isActive) return;
                          setPosition(heroSlot.slot, heroSlot.logicalIndex);
                        }}
                        className="hero-filmstrip-slide group"
                      >
                        <LampStage
                          hue={activeHeroProduct.art_hue}
                          variant={activeHeroProduct.art_variant}
                          lit={lit}
                          imageDayUrl={activeHeroProduct.image_day_url}
                          imageLitUrl={activeHeroProduct.image_lit_url}
                          aspectClass={HERO_SLIDE_ASPECT}
                          fit="cover"
                          altText={slideTitle}
                          borderless
                          priority={heroSlot.slot === 0}
                        />
                      </Link>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* order-3 (mobile): supporting copy + CTA — follows the filmstrip in
              both DOM and visual order. From `lg:` it occupies the left
              5 columns (`41.67%`, Mohd's `.text { width: 41.6667% }`), flowing
              naturally below the headline with editorial spacing. */}
          <div
            data-hero-region="copy"
            className="order-3 mt-9 flex min-h-0 flex-col justify-start gap-7 sm:mt-11 lg:order-none lg:col-span-5 lg:col-start-1 lg:row-start-2 lg:mt-10 lg:self-start lg:gap-9 lg:pr-4 xl:mt-12"
          >
            {logoUrl !== "" && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={logoUrl}
                alt={displayBrand}
                className="h-8 w-auto max-w-full object-contain sm:h-9"
              />
            )}

            <p
              lang={htmlLang[lang]}
              className="max-w-md text-[clamp(1rem,1.15vw,1.2rem)] leading-[1.6] text-[var(--text-secondary)]"
            >
              {sanitizeFramingCopy(copy.dropFraming, lang)}
            </p>

            <div>
              {activeHeroProduct && isProductSoldOut(activeHeroProduct) ? (
                <Link
                  href={`/${lang}/reserve/${activeHeroProduct.slug}`}
                  className="inline-flex min-h-12 items-center justify-center bg-[var(--text-primary)] px-8 py-3.5 text-xs font-medium tracking-[0.18em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90 lg:min-h-[3.5rem] lg:px-9"
                >
                  <IntrinsicBilingualSpan text={ui.reserveCta} lang={lang} />
                </Link>
              ) : (
                <a
                  href="#collection"
                  className="inline-flex min-h-12 items-center justify-center bg-[var(--text-primary)] px-8 py-3.5 text-xs font-medium tracking-[0.18em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90 lg:min-h-[3.5rem] lg:px-9"
                >
                  <IntrinsicBilingualSpan
                    text={resolveBilingualSiteCopy(siteContent, "hero.cta", ui.heroCta)}
                    lang={lang}
                  />
                </a>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* DROP-01: two categorized product lineup galleries (no duplicate
          catalogue grid, no edition matrix, no competitor price comparisons). */}
      <section id="collection" className="mt-10 space-y-12">
        {/* GALLERY I — Flagship PH Table Series (3-column subgrid plinths) */}
        {phFlagshipCards.length > 0 && (
          <div>
            <p className="mb-3 text-[11px] font-semibold tracking-[0.2em] uppercase text-[var(--color-glow)]">
              {resolveLocaleSiteCopy(
                siteContent,
                "gallery.ph.heading",
                ui.galleryPhHeading,
                lang,
              )}
            </p>
            <div className="grid gap-x-6 gap-y-2.5 lg:grid-cols-3">
              {phFlagshipCards.map(renderPlinthCard)}
            </div>
          </div>
        )}

        {/* GALLERY II — Panthella 160 V3 Portable Series (5-colourway subgrid shelf) */}
        {panthellaProducts.length > 0 && (
          <div>
            <div className="border-b border-[var(--border-hairline)] pb-4">
              <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[var(--color-glow)]">
                {resolveLocaleSiteCopy(
                  siteContent,
                  "gallery.panthella.heading",
                  ui.galleryPanthellaHeading,
                  lang,
                )}
              </p>
            </div>
            <div className="mt-5 grid grid-cols-1 gap-x-4 gap-y-2 min-[420px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
              {panthellaProducts.map(renderPortableCard)}
            </div>
          </div>
        )}

        {/* Extended PH Table collection — zero-stock ph-table models that
            did not fold into a flagship card (one card per model). */}
        {phExtendedTableCards.length > 0 && (
          <div>
            <p className="mb-3 text-[11px] font-semibold tracking-[0.2em] uppercase text-[var(--color-glow)]">
              {lang === "zh-HK"
                ? "第三展區 · PH 檯燈延伸系列"
                : "GALLERY III · PH TABLE COLLECTION"}
            </p>
            <div className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {phExtendedTableCards.map(renderGroupedPlinthCard)}
            </div>
          </div>
        )}

        {/* GALLERY III — any additional operator-created family stays visible */}
        {otherFamilyGalleries.map(({ family, cards }) => {
          const prettyFamily = family.replace(/[-_]+/g, " ").trim();
          const heading =
            prettyFamily === ""
              ? lang === "zh-HK"
                ? "其他精選作品"
                : "MORE CURATED PIECES"
              : lang === "zh-HK"
                ? `第三展區 · ${prettyFamily}`
                : `GALLERY III · ${prettyFamily.toUpperCase()}`;
          return (
            <div key={family || "__unfiled"}>
              <p className="mb-3 text-[11px] font-semibold tracking-[0.2em] uppercase text-[var(--color-glow)]">
                {heading}
              </p>
              <div className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {cards.map(renderGroupedPlinthCard)}
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
