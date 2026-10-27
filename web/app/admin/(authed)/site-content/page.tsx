import type { Metadata } from "next";
import { adminFetch, requireAdmin } from "@/lib/admin-auth";
import AdminCsvSyncClient from "@/components/admin-csv-sync-client";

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
const LIVE_KEY_LABELS: Record<string, { section: string; title: string }> = {
  "hero.lead": {
    section: "Hero Stage",
    title: "Hero Slogan (five to six words; longer copy falls back)",
  },
  "drop.framing": {
    section: "Collection Framing",
    title: "Drop Introduction Paragraph",
  },
  "warranty.pending": {
    section: "Product Page",
    title: "House Warranty Statement ({brand} supported)",
  },
  "footer.location": {
    section: "Footer & SEO",
    title: "Footer City / Location Label",
  },
  "meta.home.title": {
    section: "Footer & SEO",
    title: "Homepage Browser Title ({brand} supported)",
  },
  "meta.home.description": {
    section: "Footer & SEO",
    title: "Homepage Meta Description ({brand} supported; counters stripped)",
  },
  "meta.product.descriptionTemplate": {
    section: "Footer & SEO",
    title: "Product Page Meta Description ({brand}, {subject})",
  },
};

const LIVE_KEYS = new Set(Object.keys(LIVE_KEY_LABELS));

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
  // like a working control.
  const keys = allKeys.filter((key) => LIVE_KEYS.has(key));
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
          const enVal = content[key]?.en ?? "";
          const zhVal = content[key]?.["zh-HK"] ?? "";
          return (
            <form
              key={key}
              method="post"
              action="/admin/api/site-content"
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
                    className="mt-1 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3 py-2 text-base sm:text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  name="action"
                  value="save_pair"
                  className="bg-[var(--text-primary)] px-5 py-2 text-xs font-medium tracking-[0.16em] uppercase text-[var(--surface-page)]"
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
