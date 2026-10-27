import type { MetadataRoute } from "next";
import { loadStorefrontData } from "@/lib/api";
import { locales } from "@/lib/i18n";

export const dynamic = "force-dynamic";

/**
 * Public, indexable storefront routes per locale.
 *
 * The homepage, every active PDP, the order-lookup form (`/[lang]/orders`) and
 * the contact channels page (`/[lang]/contact`) are the only public pages that
 * belong in the sitemap — `/admin` and `/api` are disallowed in `robots.ts`,
 * and a checkout hold (`/[lang]/checkout/[code]`) is a private, short-lived
 * settlement pass that is never advertised for indexing.
 */
const STATIC_PATHS = ["", "/orders", "/contact"] as const;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { catalogue, config } = await loadStorefrontData();
  const entries: MetadataRoute.Sitemap = [];
  for (const locale of locales) {
    for (const staticPath of STATIC_PATHS) {
      entries.push({ url: `${config.siteUrl}/${locale}${staticPath}` });
    }
    for (const product of catalogue.products) {
      entries.push({
        url: `${config.siteUrl}/${locale}/products/${product.slug}`,
      });
    }
  }
  return entries;
}
