"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useStorefront } from "./storefront-context";
import LampStage from "./lamp-stage";
import type { CatalogueProduct } from "@/lib/api";
import {
  formatDesignYear,
  formatMoney,
  formatProductTitle,
  sanitizeFramingCopy,
} from "@/lib/format";
import { orderHeroSlides } from "@/lib/hero-order";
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

const HERO_SLOGAN_FALLBACK: BilingualText = {
  en: "Sculptural Danish light, in Hong Kong.",
  "zh-HK": "丹麥建築光影 · 香港現貨典藏",
};

/**
 * NAME-01 / ENV-01 presentational fallback (identical rule to the header).
 *
 * `brand.name` / `brand.name_native` are strictly env/settings-supplied, so a
 * fresh install can hand us two empty strings — which would leave the hero
 * brand emblem frame blank. This is presentation-only and never overrides a
 * configured brand; the strings are the exhibition label, not an identity.
 * Mirrors `ui.defaultExhibitionTitle`.
 */
const FALLBACK_BRAND_WORDMARK: BilingualText = {
  en: "LIGHTING EXHIBITION",
  "zh-HK": "建築燈飾典藏展",
};

/**
 * Resolves the locale-appropriate wordmark (plus the ghost label that reserves
 * the other locale's intrinsic width) with the presentational fallback applied.
 */
function resolveBrandWordmarks(
  brandName: string,
  brandNameNative: string | null,
  lang: Locale,
): { displayBrand: string; alternateBrand: string } {
  const primary = (brandName ?? "").trim();
  const native = (brandNameNative ?? "").trim();

  if (primary === "" && native === "") {
    return {
      displayBrand: FALLBACK_BRAND_WORDMARK[lang],
      // Reserve the other locale's intrinsic width too, so the `.intrinsic-stack`
      // cell keeps a stable width across `/en` <-> `/zh-HK` for the fallback.
      alternateBrand:
        FALLBACK_BRAND_WORDMARK[lang === "en" ? "zh-HK" : "en"],
    };
  }

  const displayBrand = lang === "zh-HK" ? native || primary : primary || native;
  const candidateAlternate = lang === "zh-HK" ? primary : native;
  return {
    displayBrand,
    alternateBrand:
      candidateAlternate === displayBrand ? "" : candidateAlternate,
  };
}

function conciseHeroSlogan(raw: string, locale: Locale): string {
  const trimmed = raw.trim();
  if (trimmed === "") return HERO_SLOGAN_FALLBACK[locale];
  if (locale === "zh-HK") {
    return trimmed.length > 14 ? HERO_SLOGAN_FALLBACK[locale] : trimmed;
  }
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  return wordCount > 6 ? HERO_SLOGAN_FALLBACK[locale] : trimmed;
}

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
  const [heroVisible, setHeroVisible] = useState(true);
  const [carouselPaused, setCarouselPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  // G-06: the Hero rotates in a presentation order derived from the product
  // data — dual-photo (real daylight + lit photography) architectural pieces
  // lead, so the Daylight 5500K stage opens on a lamp photographed in a bright
  // room rather than on a dark studio cut-out. The galleries below keep the
  // operator's database order untouched.
  const heroSlides = useMemo(() => orderHeroSlides(products), [products]);
  const heroCount = heroSlides.length;
  const heroIndexRef = useRef(0);
  const heroFadeTimer = useRef<number | null>(null);

  // Smooth slide change: fade the active product out for a beat before
  // swapping it, so the 2.2s rotation reads as a dissolve, not a jump.
  const goToHeroIndex = useCallback(
    (nextRaw: number) => {
      if (heroCount <= 1) return;
      const next = ((nextRaw % heroCount) + heroCount) % heroCount;
      if (next === heroIndexRef.current) return;
      if (reducedMotion) {
        heroIndexRef.current = next;
        setHeroIndex(next);
        return;
      }
      setHeroVisible(false);
      if (heroFadeTimer.current !== null) {
        window.clearTimeout(heroFadeTimer.current);
      }
      heroFadeTimer.current = window.setTimeout(() => {
        heroIndexRef.current = next;
        setHeroIndex(next);
        setHeroVisible(true);
        heroFadeTimer.current = null;
      }, 180);
    },
    [heroCount, reducedMotion],
  );

  // DROP-01: the dissolve rotation pauses while the visitor hovers or focuses
  // the carousel (the whole stage is one product link now, so keyboard focus
  // pauses it too) and never starts under `prefers-reduced-motion: reduce`.
  useEffect(() => {
    if (carouselPaused || reducedMotion || heroCount <= 1) return;
    const timer = window.setInterval(() => {
      goToHeroIndex(heroIndexRef.current + 1);
    }, 2200);
    return () => window.clearInterval(timer);
  }, [carouselPaused, reducedMotion, heroCount, goToHeroIndex]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(
    () => () => {
      if (heroFadeTimer.current !== null) {
        window.clearTimeout(heroFadeTimer.current);
      }
    },
    [],
  );

  const phProducts = products.filter((p) => p.family.trim() === "ph-table");
  const panthellaProducts = products.filter(
    (p) => p.family.trim() === "panthella-160-portable",
  );
  // DROP-01: any 3rd family an operator creates must still surface on the
  // homepage — rendered as its own GALLERY III lineup row below the two
  // curated lineups.
  const otherProducts = products.filter((p) => {
    const family = p.family.trim();
    return family !== "ph-table" && family !== "panthella-160-portable";
  });
  const otherFamilies = Array.from(
    new Set(otherProducts.map((p) => p.family.trim())),
  );

  const { displayBrand, alternateBrand } = resolveBrandWordmarks(
    brandName,
    brandNameNative,
    lang,
  );
  const logoUrl =
    typeof brandLogoUrl === "string" ? brandLogoUrl.trim() : "";
  const slogan = conciseHeroSlogan(copy.heroLead, lang);
  const activeHeroProduct = heroSlides[heroIndex] ?? heroSlides[0];
  const activeHeroTitle = activeHeroProduct
    ? formatProductTitle(
        activeHeroProduct.model,
        activeHeroProduct.content[lang]?.model_alt,
        activeHeroProduct.content[lang]?.colourway,
        lang,
      )
    : "";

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
                : "bg-[var(--color-error)]"
          }`}
        />
        <span>
          {avail === null
            ? t(ui.stockLoading, lang)
            : avail > 0
              ? t(ui.stockAvailable(avail), lang)
              : t(ui.stockSoldOut, lang)}
        </span>
      </span>
    );
  };

  const isProductSoldOut = (product: CatalogueProduct): boolean => {
    const stockInfo = stockMap?.[product.slug];
    return stockInfo !== undefined && stockInfo.available <= 0;
  };

  // GALLERY I & III: full architectural plinth card.
  // Uses CSS subgrid (`row-span-5 grid grid-rows-subgrid`) so every internal
  // row (stage, meta, title, stock, price+CTAs) aligns horizontally across
  // sibling cards without magic `min-h-[...]` heights. The span must equal the
  // card's DIRECT children count — five here.
  const renderPlinthCard = (product: CatalogueProduct) => {
    const pCopy = product.content[lang] ?? {};
    const title = formatProductTitle(
      product.model,
      pCopy.model_alt,
      pCopy.colourway,
      lang,
    );
    const soldOut = isProductSoldOut(product);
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

        <div className="self-end">{stockLine(product)}</div>

        {/* Aligned bottom bar: price + actions */}
        <div className="@container self-end border-t border-[var(--border-hairline)] pt-4">
          <p className="tabular-nums font-sans text-2xl font-semibold text-[var(--text-primary)]">
            {formatMoney(product.price_cents, currency)}
          </p>

          <div className="mt-3 grid grid-cols-1 gap-2 @[15rem]:grid-cols-2">
            <button
              type="button"
              disabled={soldOut}
              onClick={() => addToBag(product.slug, 1, true)}
              className="inline-flex min-h-11 items-center justify-center whitespace-nowrap border border-[var(--border-strong)] bg-[var(--text-primary)] px-2.5 py-2.5 text-xs font-medium tracking-[0.12em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
            >
              {soldOut ? t(ui.stockSoldOut, lang) : t(ui.addToBag, lang)}
            </button>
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
            <button
              type="button"
              disabled={soldOut}
              onClick={() => addToBag(product.slug, 1, true)}
              className="inline-flex min-h-11 items-center justify-center whitespace-nowrap border border-[var(--border-strong)] bg-[var(--text-primary)] px-2 py-2 text-[11px] font-medium tracking-[0.04em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
            >
              {soldOut ? t(ui.stockSoldOut, lang) : t(ui.addToBag, lang)}
            </button>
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
      {/* First-Fold Viewport-Bounded Stage (Asymmetric Hero):
          Fits 100% within calc(100dvh - var(--header-height)) on 16:9 (1440×740)
          and 16:10 (1440×900) laptops without scrolling, with the carousel visual
          stage using `flex-1 min-h-0` to absorb viewport height differences.
          The founder-approved layout carries no telemetry bar, no counts and no
          control chrome — just the brand emblem, one line of framing and one CTA
          beside the clickable rotating stage. */}
      <div className="lg:flex lg:min-h-[calc(100dvh-var(--header-height))] lg:max-h-[calc(100dvh-var(--header-height))] lg:flex-col">
        {/* DROP-01: Asymmetric Hero */}
        <section className="grid flex-1 min-h-0 items-stretch gap-6 py-4 lg:grid-cols-12 lg:gap-10 lg:py-5">
          {/* Left: brand emblem + short slogan + one line of framing + CTA */}
          <div className="flex min-h-0 flex-col justify-between py-1 lg:col-span-6">
            <div>
              <div className="inline-flex flex-wrap items-center gap-3">
                <div className="relative inline-flex items-center justify-center border border-[var(--border-hairline)] bg-[var(--surface-card)] px-5 py-2.5 sm:px-7 sm:py-3">
                  {/* Subtle architectural framing lines */}
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -left-px -top-px size-3.5 border-l border-t border-[var(--color-glow)]"
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -right-px -top-px size-3.5 border-r border-t border-[var(--color-glow)]"
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -bottom-px -left-px size-3.5 border-b border-l border-[var(--color-glow)]"
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -bottom-px -right-px size-3.5 border-b border-r border-[var(--color-glow)]"
                  />
                  {logoUrl !== "" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={logoUrl}
                      alt={displayBrand}
                      className="h-9 w-auto max-w-full object-contain sm:h-10"
                    />
                  ) : (
                    <span className="intrinsic-stack font-display text-xl tracking-[0.24em] uppercase text-[var(--text-primary)] sm:text-2xl">
                      <span>{displayBrand}</span>
                      {alternateBrand !== displayBrand && (
                        <span aria-hidden="true" className="intrinsic-ghost">
                          {alternateBrand}
                        </span>
                      )}
                    </span>
                  )}
                </div>
              </div>

              <h1
                lang={htmlLang[lang]}
                className="mt-5 font-display text-[clamp(1.65rem,2.4vw+0.85rem,2.65rem)] leading-[1.16] tracking-tight text-[var(--text-primary)]"
              >
                {slogan}
              </h1>

              <p
                lang={htmlLang[lang]}
                className="mt-3 max-w-xl text-sm leading-relaxed text-[var(--text-secondary)]"
              >
                {sanitizeFramingCopy(copy.dropFraming, lang)}
              </p>
            </div>

            <div className="mt-5">
              <a
                href="#collection"
                className="inline-flex min-h-11 items-center justify-center bg-[var(--text-primary)] px-6 py-3 text-xs font-medium tracking-[0.18em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90"
              >
                <IntrinsicBilingualSpan
                  text={resolveBilingualSiteCopy(siteContent, "hero.cta", ui.heroCta)}
                  lang={lang}
                />
              </a>
            </div>
          </div>

          {/* Right: the rotating stage IS the product link — no control strip,
              no price bar. Rotation pauses on hover/focus and never starts
              under `prefers-reduced-motion: reduce`. */}
          {activeHeroProduct && (
            <div className="flex min-h-0 flex-col lg:col-span-6">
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
                className="card-exhibition flex flex-1 min-h-0 flex-col p-3.5 sm:p-4"
              >
                {/* The entire rotating stage is one link to the active
                    product's PDP: a tap anywhere on the carousel opens it. */}
                <Link
                  href={`/${lang}/products/${activeHeroProduct.slug}`}
                  aria-label={`${t(ui.viewDetails, lang)}: ${activeHeroTitle}`}
                  className={`flex flex-1 min-h-0 flex-col transition-opacity duration-300 motion-reduce:transition-none ${
                    heroVisible ? "opacity-100" : "opacity-0"
                  }`}
                >
                  <LampStage
                    hue={activeHeroProduct.art_hue}
                    variant={activeHeroProduct.art_variant}
                    lit={lit}
                    imageDayUrl={activeHeroProduct.image_day_url}
                    imageLitUrl={activeHeroProduct.image_lit_url}
                    aspectClass="aspect-[16/10] lg:aspect-auto lg:flex-1 lg:min-h-0"
                    fit="contain"
                    altText={activeHeroTitle}
                    priority
                  />
                </Link>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* DROP-01: two categorized product lineup galleries (no duplicate
          catalogue grid, no edition matrix, no competitor price comparisons). */}
      <section id="collection" className="mt-10 space-y-12">
        {/* GALLERY I — Flagship PH Table Series (3-column subgrid plinths) */}
        {phProducts.length > 0 && (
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
              {phProducts.map(renderPlinthCard)}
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

        {/* GALLERY III — any additional operator-created family stays visible */}
        {otherFamilies.map((family) => {
          const familyProducts = otherProducts.filter(
            (p) => p.family.trim() === family,
          );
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
              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                {familyProducts.map(renderPlinthCard)}
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
