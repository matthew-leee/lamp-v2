import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { loadStorefrontData, readSiteCopy } from "@/lib/api";
import { sanitizeMetadataCopy } from "@/lib/format";
import { htmlLang, isLocale, t, ui, type Locale } from "@/lib/i18n";
import { resolveLogoSlotMode } from "@/lib/brand-logo-slot";
import { buildSiteIconsMetadata } from "@/lib/site-icons";
import { StorefrontProvider } from "@/components/storefront-context";
import ExhibitionHeader from "@/components/exhibition-header";
import BagDrawer from "@/components/bag-drawer";
import DevAgentation from "@/components/dev-agentation";
import "../globals.css";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ lang: string }>;
}): Promise<Metadata> {
  const { lang } = await params;
  const locale: Locale = isLocale(lang) ? lang : "en";
  const { catalogue, siteContent, config } = await loadStorefrontData();
  const displayBrand =
    config.brandName.trim() !== ""
      ? config.brandName
      : t(ui.defaultExhibitionTitle, locale);
  // `{pieces}` stays available for legacy operator copy, but the RENDERED value
  // passes through `sanitizeMetadataCopy`: a legacy `meta.home.*` row that still
  // says "16 numbered pieces" / "16 件編號作品" (or carries a parallel-import
  // provenance line) never reaches the browser tab, a search result or a social
  // card — the clean localized exhibition copy is used instead (DROP-01 /
  // TRUST-03, founder decision 2026-10-27: zero piece counters and zero
  // provenance framing on client surfaces).
  const vars = { brand: displayBrand, pieces: catalogue.total_pieces };
  const fallbackTitle =
    locale === "zh-HK"
      ? `${displayBrand} | 典藏建築燈飾展`
      : `${displayBrand} | Curated Architectural Lighting`;
  const fallbackDescription =
    locale === "zh-HK"
      ? `${displayBrand} 香港限量典藏設計展。`
      : `${displayBrand} curated design exhibition, Hong Kong.`;

  const title = sanitizeMetadataCopy(
    readSiteCopy(
      siteContent,
      "meta.home.title",
      locale,
      vars,
      fallbackTitle,
    ),
    fallbackTitle,
  );
  const description = sanitizeMetadataCopy(
    readSiteCopy(
      siteContent,
      "meta.home.description",
      locale,
      vars,
      fallbackDescription,
    ),
    fallbackDescription,
  );

  return {
    title,
    description,
    alternates: {
      canonical: `${config.siteUrl}/${locale}`,
      languages: {
        en: `${config.siteUrl}/en`,
        "zh-Hant-HK": `${config.siteUrl}/zh-HK`,
        "x-default": `${config.siteUrl}/en`,
      },
    },
    verification: config.gscVerification
      ? { google: config.gscVerification }
      : undefined,
    // Always set: a configured favicon offers 32×32/192×192/any + shortcut +
    // apple entries; a blank one falls back to the brand-neutral
    // /default-icon.svg + the dynamic /favicon.ico route (never a 404).
    icons: buildSiteIconsMetadata(config.brandFaviconUrl),
  };
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  if (!isLocale(lang)) {
    notFound();
  }
  const locale: Locale = lang;
  const { catalogue, siteContent, config } = await loadStorefrontData();

  const displayBrand =
    config.brandName.trim() !== ""
      ? config.brandName
      : t(ui.defaultExhibitionTitle, locale);
  const vars = { brand: displayBrand, pieces: catalogue.total_pieces };
  const location = readSiteCopy(
    siteContent,
    "footer.location",
    locale,
    vars,
    locale === "zh-HK" ? "香港" : "Hong Kong",
  );

  return (
    <html
      lang={htmlLang[locale]}
      // Root-element ownership contract (React 19 hydration):
      //   - `lang` and `data-scroll-behavior` are rendered by React and never
      //     mutated by script, so React's hydration diff always matches.
      //   - `data-scroll-behavior="smooth"` is Next 15.5's required opt-in for
      //     the `scroll-behavior: smooth` declared on `html` in globals.css:
      //     without it Next logs a console warning on every route transition
      //     because it no longer force-disables smooth scrolling for us. It is
      //     static, so React's hydration diff can never disagree with the DOM.
      //   - `data-atmosphere` and the `--header-height` custom property are
      //     owned by client code (StorefrontProvider restores the visitor's
      //     persisted Daylight/Nocturne choice; ExhibitionHeader measures its
      //     own inner wrapper), so the server-rendered `data-atmosphere` is
      //     corrected by an effect after hydration. `suppressHydrationWarning`
      //     is required for exactly those two script-owned values — React 19
      //     must not try to "patch up" the visitor's lighting choice.
      data-atmosphere="night"
      data-scroll-behavior="smooth"
      suppressHydrationWarning
    >
      <body className="min-h-dvh font-sans antialiased" suppressHydrationWarning>
        {/* GA4 analytics (G23): only when a validated Measurement ID is
            configured. React 19 hoists the async loader into <head>. */}
        {config.gaMeasurementId && (
          <>
            <script
              async
              src={`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(config.gaMeasurementId)}`}
            />
            <script
              dangerouslySetInnerHTML={{
                __html: `window.dataLayer = window.dataLayer || []; function gtag(){window.dataLayer.push(arguments);} gtag("js", new Date()); gtag("config", ${JSON.stringify(config.gaMeasurementId)});`,
              }}
            />
          </>
        )}
        <StorefrontProvider
          catalogueProducts={catalogue.products}
          currency={config.currency}
          brandName={config.brandName}
          siteContent={siteContent}
          stripeFeeBps={config.stripeFeeBps}
          stripeFeeFixedCents={config.stripeFeeFixedCents}
          cardEnabled={config.cardEnabled}
          litChromeEnabled={config.litChromeEnabled}
        >
          <ExhibitionHeader
            lang={locale}
            brandName={config.brandName}
            brandNameNative={config.brandNameNative}
            brandLogoUrl={config.brandLogoUrl}
            brandLogoDarkUrl={config.brandLogoDarkUrl}
          />
          <BagDrawer lang={locale} />
          <main style={{ containerType: "inline-size" }}>{children}</main>
          <footer className="no-print border-t border-[var(--border-hairline)] bg-[var(--surface-card)]">
            <div className="mx-auto flex max-w-7xl flex-col justify-between gap-6 px-5 py-12 sm:px-10 lg:flex-row lg:items-end">
              {(() => {
                const footerDay = config.brandFooterLogoUrl?.trim() ?? "";
                const footerNight = config.brandFooterLogoDarkUrl?.trim() ?? "";
                const mode = resolveLogoSlotMode(footerDay, footerNight);
                if (mode === "wordmark") {
                  return (
                    <p className="text-[11px] tracking-[0.22em] uppercase text-[var(--text-secondary)]">
                      {displayBrand} · {location}
                    </p>
                  );
                }
                return (
                  <div className="flex flex-col items-start gap-2">
                    {mode === "dual" ? (
                      <>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={footerDay}
                          alt={displayBrand}
                          className="brand-logo-day h-10 w-auto max-w-full object-contain sm:h-12"
                          loading="lazy"
                        />
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={footerNight}
                          alt={displayBrand}
                          className="brand-logo-night h-10 w-auto max-w-full object-contain sm:h-12"
                          loading="lazy"
                        />
                      </>
                    ) : mode === "day-only" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={footerDay}
                        alt={displayBrand}
                        className="h-10 w-auto max-w-full object-contain sm:h-12"
                        loading="lazy"
                      />
                    ) : (
                      <>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={footerNight}
                          alt={displayBrand}
                          className="brand-logo-night h-10 w-auto max-w-full object-contain sm:h-12"
                          loading="lazy"
                        />
                        <span className="brand-logo-day text-[11px] tracking-[0.22em] uppercase text-[var(--text-secondary)]">
                          {displayBrand}
                        </span>
                      </>
                    )}
                    <p className="text-[11px] tracking-[0.22em] uppercase text-[var(--text-secondary)]">
                      {location}
                    </p>
                  </div>
                );
              })()}
              {/* Public footer surfaces only: the operator studio is reached
                  directly at /admin, never advertised on the storefront. */}
              <div className="flex flex-wrap gap-6 text-xs tracking-[0.16em] uppercase text-[var(--text-secondary)]">
                <Link href={`/${locale}/orders`} className="hover:text-[var(--text-primary)]">
                  {t(ui.navOrderLookup, locale)}
                </Link>
                <Link href={`/${locale}/contact`} className="hover:text-[var(--text-primary)]">
                  {t(ui.navContact, locale)}
                </Link>
              </div>
            </div>
          </footer>
          <DevAgentation />
        </StorefrontProvider>
      </body>
    </html>
  );
}
