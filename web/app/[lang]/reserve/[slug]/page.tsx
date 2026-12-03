import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { loadStorefrontData } from "@/lib/api";
import { formatProductTitle } from "@/lib/format";
import { isLocale, t, ui, type Locale } from "@/lib/i18n";
import ReservationFormClient from "@/components/reservation-form-client";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ lang: string; slug: string }>;
}): Promise<Metadata> {
  const { lang, slug } = await params;
  const locale: Locale = isLocale(lang) ? lang : "en";
  const { catalogue, config } = await loadStorefrontData();
  const displayBrand =
    config.brandName.trim() !== ""
      ? config.brandName
      : t(ui.defaultExhibitionTitle, locale);
  const product = catalogue.products.find((p) => p.slug === slug);
  if (!product) {
    return {
      title:
        locale === "zh-HK"
          ? `找不到作品 | ${displayBrand}`
          : `Not Found | ${displayBrand}`,
    };
  }
  const localeCopy = product.content[locale] ?? {};
  const displayTitle = formatProductTitle(
    product.model,
    localeCopy.model_alt,
    localeCopy.colourway,
    locale,
  );
  const title = `${t(ui.reserveHeading, locale)} · ${displayTitle} | ${displayBrand}`;
  const description = t(ui.reserveIntro, locale);
  return {
    title,
    description,
    alternates: {
      canonical: `${config.siteUrl}/${locale}/reserve/${product.slug}`,
      languages: {
        en: `${config.siteUrl}/en/reserve/${product.slug}`,
        "zh-Hant-HK": `${config.siteUrl}/zh-HK/reserve/${product.slug}`,
        "x-default": `${config.siteUrl}/en/reserve/${product.slug}`,
      },
    },
  };
}

export default async function ReservePage({
  params,
}: {
  params: Promise<{ lang: string; slug: string }>;
}) {
  const { lang, slug } = await params;
  if (!isLocale(lang)) notFound();
  const locale: Locale = lang;

  const { catalogue, config } = await loadStorefrontData();
  const product = catalogue.products.find((p) => p.slug === slug && p.active);
  if (!product) {
    notFound();
  }

  return (
    <div className="lg:self-start">
      <ReservationFormClient
        lang={locale}
        product={product}
        currency={config.currency}
        whatsappNumber={config.whatsappNumber}
      />
    </div>
  );
}
