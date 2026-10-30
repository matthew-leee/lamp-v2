import type { Metadata } from "next";
import { adminFetch, requireAdmin } from "@/lib/admin-auth";
import AdminCsvSyncClient from "@/components/admin-csv-sync-client";
import { ui, type BilingualText } from "@/lib/i18n";

export const metadata: Metadata = { title: "Site Copy Studio" };
export const dynamic = "force-dynamic";

/**
 * Every key the storefront actually reads, and nothing else.
 *
 * The founder-approved 2026-10-27 storefront removed the telemetry bar, the
 * hero eyebrow/atmosphere caption, the numbered-edition grid heading, the
 * provenance disclosure panel and the showroom reference-price fallback, so
 * their CMS rows are no longer rendered anywhere. Editing them would be a
 * dead-end control (save, see nothing change) and their old labels still said
 * "Parallel-Import", so they are NOT offered for editing here — they are
 * listed as archived keys instead (the rows stay in the DB for the CSV export
 * and audit history).
 */
const LIVE_KEY_LABELS: Record<
  string,
  { section: string; title: string; defaultValue: BilingualText }
> = {
  // Header & Navigation
  "header.atmosphere.day": {
    section: "Header & Navigation",
    title: "Atmosphere Toggle · Daylight Label",
    defaultValue: ui.atmosphereDay,
  },
  "header.atmosphere.night": {
    section: "Header & Navigation",
    title: "Atmosphere Toggle · Nocturne Label",
    defaultValue: ui.atmosphereNight,
  },
  "nav.backToCollection": {
    section: "Header & Navigation",
    title: "Back to Collection Link",
    defaultValue: ui.backToCollection,
  },

  // Hero Stage
  "hero.lead": {
    section: "Hero Stage",
    title: "Hero Slogan (a newline forces an editorial line break)",
    defaultValue: ui.heroLeadFallback,
  },
  "hero.cta": {
    section: "Hero Stage",
    title: "Hero Call-to-Action Button",
    defaultValue: ui.heroCta,
  },

  // Collection Framing
  "drop.framing": {
    section: "Collection Framing",
    title: "Drop Introduction Paragraph",
    defaultValue: ui.dropFramingFallback,
  },
  "gallery.ph.heading": {
    section: "Collection Framing",
    title: "Gallery I · PH Series Heading",
    defaultValue: ui.galleryPhHeading,
  },
  "gallery.panthella.heading": {
    section: "Collection Framing",
    title: "Gallery II · Panthella Series Heading",
    defaultValue: ui.galleryPanthellaHeading,
  },

  // Product Page
  "product.seriesModelsHeading": {
    section: "Product Page",
    title: "Sibling Switcher · Other Models Heading",
    defaultValue: ui.seriesModelsHeading,
  },
  "product.colourwaysHeading": {
    section: "Product Page",
    title: "Sibling Switcher · Colourway Heading",
    defaultValue: ui.colourwaysHeading,
  },
  "product.heritageHeading": {
    section: "Product Page",
    title: "Below-the-Fold Heritage Heading",
    defaultValue: ui.specHeritage,
  },
  "enquiry.messageTemplate": {
    section: "Product Page",
    title: "WhatsApp Concierge Enquiry Template ({brand}, {subject})",
    defaultValue: ui.enquiryMessageTemplateFallback,
  },

  // Cart & Checkout
  "delivery.note": {
    section: "Cart & Checkout",
    title: "Delivery Note (cart, PDP and certificate)",
    defaultValue: ui.deliveryNote,
  },
  "checkout.method.card": {
    section: "Cart & Checkout",
    title: "Payment Method · Credit Card Label",
    defaultValue: ui.checkoutMethodCard,
  },
  "checkout.method.fps": {
    section: "Cart & Checkout",
    title: "Payment Method · FPS Label",
    defaultValue: ui.checkoutMethodFps,
  },
  "checkout.field.name": {
    section: "Cart & Checkout",
    title: "Checkout Field · Full Name",
    defaultValue: ui.checkoutFieldName,
  },
  "checkout.field.email": {
    section: "Cart & Checkout",
    title: "Checkout Field · Email Address",
    defaultValue: ui.checkoutFieldEmail,
  },
  "checkout.field.phone": {
    section: "Cart & Checkout",
    title: "Checkout Field · WhatsApp / Mobile",
    defaultValue: ui.checkoutFieldPhone,
  },
  "checkout.field.address": {
    section: "Cart & Checkout",
    title: "Checkout Field · Optional Delivery Address",
    defaultValue: ui.checkoutFieldAddress,
  },
  "checkout.hold.title": {
    section: "Cart & Checkout",
    title: "Hold Countdown Banner · Title",
    defaultValue: ui.checkoutHoldTitle,
  },
  "checkout.hold.subtitle": {
    section: "Cart & Checkout",
    title: "Hold Countdown Banner · Subtitle",
    defaultValue: ui.checkoutHoldSubtitle,
  },
  "checkout.summary.subtotal": {
    section: "Cart & Checkout",
    title: "Payment Breakdown · Subtotal (Excl. Stripe Fee)",
    defaultValue: ui.checkoutSummarySubtotal,
  },
  "checkout.summary.stripeFee": {
    section: "Cart & Checkout",
    title: "Payment Breakdown · Stripe Card Processing Fee",
    defaultValue: ui.checkoutSummaryStripeFee,
  },
  "checkout.summary.stripeFeeWaived": {
    section: "Cart & Checkout",
    title: "Payment Breakdown · Stripe Fee Waived (FPS)",
    defaultValue: ui.checkoutSummaryStripeFeeWaived,
  },
  "checkout.summary.total": {
    section: "Cart & Checkout",
    title: "Payment Breakdown · Total Payable",
    defaultValue: ui.checkoutSummaryTotal,
  },
  "checkout.fee.notice": {
    section: "Cart & Checkout",
    title: "Payment Method · Commission Pass-Through Notice",
    defaultValue: ui.checkoutFeeNotice,
  },

  // Footer & SEO
  "footer.location": {
    section: "Footer & SEO",
    title: "Footer City / Location Label",
    defaultValue: ui.footerLocationFallback,
  },
  "meta.home.title": {
    section: "Footer & SEO",
    title: "Homepage Browser Title ({brand} supported)",
    defaultValue: ui.metaHomeTitleFallback,
  },
  "meta.home.description": {
    section: "Footer & SEO",
    title: "Homepage Meta Description ({brand} supported; counters stripped)",
    defaultValue: ui.metaHomeDescriptionFallback,
  },
  "meta.product.descriptionTemplate": {
    section: "Footer & SEO",
    title: "Product Page Meta Description ({brand}, {subject})",
    defaultValue: ui.metaProductDescriptionTemplateFallback,
  },
};

const LIVE_KEYS = new Set(Object.keys(LIVE_KEY_LABELS));

/**
 * HYDRATION-MISMATCH (founder report 2026-10-30): Chromium's built-in Autofill
 * agent stamps `__gcruniqueid` onto every text-like form control and the form
 * element that owns it BEFORE React hydrates this page, so React 19 logs
 * "A tree hydrated but some attributes of the server rendered HTML didn't match
 * the client properties."
 *
 * The attributes are the browser's, never ours — the server HTML contains none —
 * and nothing here reads them. `suppressHydrationWarning` is React's documented
 * one-level escape hatch, so it is applied to the generated form element AND to
 * both locale textareas (a parent-only suppression does not cover children).
 * Removing either half brings the diagnostic straight back in the operator's
 * browser; `test/hydration-stability.test.mjs` pins that contract.
 */
export default async function AdminSiteContentPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  await requireAdmin();
  const { saved, error } = await searchParams;

  const { data } = await adminFetch("/api/site-content");
  const content =
    (data as { content?: Record<string, Record<string, string>> } | null)
      ?.content ?? {};
  const allKeys = Object.keys(content);
  // Only storefront-consumed keys get an editor: a retired row must never look
  // like a working control. Iterate the live catalog (not the DB rows) so a
  // freshly migrated database that has not yet run the 0010 seed still shows
  // every editor, pre-populated from its shipped default.
  const keys = Object.keys(LIVE_KEY_LABELS);
  const archivedKeys = allKeys.filter((key) => !LIVE_KEYS.has(key));

  return (
    <div className="space-y-8">
      <div className="border-b border-[var(--border-hairline)] pb-5">
        <p className="text-[11px] tracking-[0.22em] uppercase text-[var(--color-glow)]">
          SIDE-BY-SIDE BILINGUAL COPY STUDIO
        </p>
        <h1 className="mt-1 font-serif text-3xl">
          Site Copy ({keys.length} Live{" "}
          {keys.length === 1 ? "Key" : "Keys"})
        </h1>
        <p className="mt-2 text-xs text-[var(--text-secondary)]">
          Edit English and 繁體中文 side-by-side and save both in one click.
          Variables <code>{"{brand}"}</code> and <code>{"{subject}"}</code> are
          interpolated automatically. Every key below is rendered on the live
          storefront.
        </p>
      </div>

      {saved && (
        <div
          role="status"
          className="border-l-4 border-[var(--color-glow)] bg-[var(--surface-card)] p-4 text-sm"
        >
          Saved: {saved}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="border-l-4 border-[var(--color-error)] bg-[var(--surface-card)] p-4 text-sm text-[var(--color-error)]"
        >
          {error}
        </div>
      )}

      {/* 1-Click Excel/CSV Bulk Sync for bilingual site copy (DATA-01) */}
      <AdminCsvSyncClient mode="site-content" />

      <div className="space-y-5">
        {keys.map((key) => {
          const meta = LIVE_KEY_LABELS[key];
          // Mirrors `resolveBilingualSiteCopy` exactly: a blank or
          // whitespace-only override is treated as unset, so clearing a box
          // shows (and saves) the shipped default instead of an empty control.
          // ADMIN-01: the editor shows the RAW stored row, never the
          // render-time-sanitised value. Showing the sanitised text made the
          // field look like it had ignored the operator's save (and a
          // subsequent save would then overwrite their copy with the default).
          // The storefront still sanitises at render time.
          const enVal = (content[key]?.en ?? "").trim() || meta.defaultValue.en;
          const zhVal =
            (content[key]?.["zh-HK"] ?? "").trim() ||
            meta.defaultValue["zh-HK"];
          return (
            <form
              key={key}
              method="post"
              action="/admin/api/site-content"
              suppressHydrationWarning
              className="card-exhibition space-y-4 p-5"
            >
              <input type="hidden" name="key" value={key} />
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
                <div>
                  {meta && (
                    <span className="mr-2 text-[10px] tracking-[0.18em] uppercase text-[var(--color-glow)]">
                      {meta.section} ·
                    </span>
                  )}
                  <span className="font-serif text-lg">
                    {meta?.title ?? key}
                  </span>
                </div>
                <code className="font-mono text-xs text-[var(--text-secondary)]">
                  {key}
                </code>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs text-[var(--text-secondary)]">
                    English (en)
                  </label>
                  <textarea
                    name="value_en"
                    rows={3}
                    defaultValue={enVal}
                    suppressHydrationWarning
                    className="mt-1 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3 py-2 text-base sm:text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)]">
                    繁體中文 (zh-HK)
                  </label>
                  <textarea
                    name="value_zh"
                    rows={3}
                    defaultValue={zhVal}
                    suppressHydrationWarning
                    className="mt-1 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3 py-2 text-base sm:text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  name="action"
                  value="save_pair"
                  /* TAP-44: coarse-pointer primary action keeps the 44px floor
                     at every viewport (320px phone -> 1440px laptop). */
                  className="min-h-11 bg-[var(--text-primary)] px-5 py-2 text-xs font-medium tracking-[0.16em] uppercase text-[var(--surface-page)]"
                >
                  Save EN + 繁體中文
                </button>
              </div>
            </form>
          );
        })}
      </div>

      {/* Archived rows (read-only): nothing here changes the storefront, so no
          editor and no save button is offered — only a plain explanation. */}
      {archivedKeys.length > 0 && (
        <section className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-5">
          <h2 className="font-serif text-lg">
            Archived Keys ({archivedKeys.length})
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            These rows exist in the database but are no longer rendered on the
            storefront, so they are read-only here. They stay available in the
            CSV export above for audit history; delete them with the bulk sync
            if they are no longer wanted.
          </p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {archivedKeys.map((key) => (
              <li
                key={key}
                className="font-mono text-xs text-[var(--text-secondary)]"
              >
                <code>{key}</code>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
