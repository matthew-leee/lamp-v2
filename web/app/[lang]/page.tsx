import { notFound } from "next/navigation";
import { loadStorefrontData, readSiteCopy } from "@/lib/api";
import { sanitizeFramingCopy, sanitizeHeroLeadCopy } from "@/lib/format";
import { isLocale, t, ui, type Locale } from "@/lib/i18n";
import ExhibitionHomeClient from "@/components/exhibition-home-client";

export const dynamic = "force-dynamic";

export default async function ExhibitionHomePage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  if (!isLocale(lang)) notFound();
  const locale: Locale = lang;

  const { catalogue, siteContent, settings, config } = await loadStorefrontData();
  const totalPieces = catalogue.total_pieces;
  const displayBrand =
    config.brandName.trim() !== ""
      ? config.brandName
      : t(ui.defaultExhibitionTitle, locale);
  const vars = { brand: displayBrand, pieces: totalPieces };

  // NAME-01 / DROP-01: the hero brand emblem uses the operator-supplied logo
  // when configured (`brand.logo_url` public setting, or the typed config
  // once the site config exposes it).
  const brandLogoUrl =
    (config as { brandLogoUrl?: string | null }).brandLogoUrl?.trim() ||
    settings["brand.logo_url"]?.trim() ||
    null;

  // Founder-approved homepage copy surface: the hero slogan and one line of
  // framing. The telemetry bar, the eyebrow badge, the atmosphere caption and
  // the provenance/concierge panel were removed, so their CMS keys are no
  // longer resolved (and can never leak a "parallel import" or piece-count
  // line onto the page through a stale default).
  // …and the two rows that survive are sanitized HERE, on the server, so the
  // raw operator text is never serialized into the client component's props:
  // a legacy "16 numbered pieces" or "15% under showroom retail" line cannot
  // be read out of the page source either, not just off the rendered page.
  const copy = {
    // The HEADLINE gets its own gate + its own fallback (`ui.heroLeadFallback`):
    // routing it through `sanitizeFramingCopy` would replace an unsafe headline
    // with the PARAGRAPH default.
    heroLead: sanitizeHeroLeadCopy(
      readSiteCopy(siteContent, "hero.lead", locale, vars),
      locale,
    ),
    dropFraming: sanitizeFramingCopy(
      readSiteCopy(siteContent, "drop.framing", locale, vars),
      locale,
    ),
  };

  return (
    <ExhibitionHomeClient
      lang={locale}
      products={catalogue.products}
      currency={config.currency}
      brandName={config.brandName}
      brandNameNative={config.brandNameNative}
      brandLogoUrl={brandLogoUrl}
      copy={copy}
    />
  );
}
