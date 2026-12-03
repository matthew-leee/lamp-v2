import type { Metadata } from "next";
import Link from "next/link";
import { adminFetch, requireAdmin } from "@/lib/admin-auth";
import { formatMoney } from "@/lib/format";

export const metadata: Metadata = { title: "Reservation Requests" };
export const dynamic = "force-dynamic";

interface AdminReservationRow {
  id: number;
  request_code: string;
  product_id: number;
  product_slug: string;
  product_title: string;
  product_brand?: string;
  product_model?: string;
  product_price_cents?: number | null;
  product_image_day_url?: string;
  product_image_lit_url?: string;
  quantity: number;
  locale: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  preferred_contact: string;
  notes: string;
  status: string;
  admin_notes: string;
  operator_notified_at: string | null;
  operator_notify_error: string;
  client_emailed_at: string | null;
  created_at: string;
  updated_at: string;
}

const STATUSES = ["all", "new", "contacted", "quoted", "converted", "closed"] as const;

function phoneDigits(value: string): string {
  return (value ?? "").replace(/\D/g, "");
}

function formatTimestamp(value: string): string {
  if (!value) return "";
  return value.slice(0, 19).replace("T", " ");
}

export default async function AdminReservationsPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string; status?: string }>;
}) {
  await requireAdmin();
  const { saved, error, status: statusFilter } = await searchParams;

  const filter = statusFilter && (STATUSES as readonly string[]).includes(statusFilter)
    ? statusFilter
    : "all";
  const query = filter === "all" ? "" : `?status=${filter}`;
  const { ok, data } = await adminFetch(`/api/admin/reservations${query}`);
  const payload =
    ok && data && typeof data === "object" && !Array.isArray(data)
      ? (data as {
          new_count?: number;
          counts?: Record<string, number>;
          reservations?: AdminReservationRow[];
        })
      : { new_count: 0, counts: {}, reservations: [] };
  const rows = Array.isArray(payload.reservations) ? payload.reservations : [];
  const counts = payload.counts ?? {};
  const countFor = (status: string) =>
    typeof counts[status] === "number" ? counts[status] : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
        <div>
          <p className="text-[11px] tracking-[0.22em] uppercase text-[var(--color-glow)]">
            ZERO-STOCK RESERVATION CONSOLE
          </p>
          <h1 className="mt-1 font-serif text-3xl">
            Reservation Requests ({rows.length})
          </h1>
          <p className="mt-2 text-xs text-[var(--text-secondary)]">
            New reservation requests needing concierge follow-up:{" "}
            <strong>{payload.new_count ?? 0}</strong>
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 text-xs">
          {STATUSES.map((st) => {
            const active = filter === st;
            const count = countFor(st);
            return (
              <Link
                key={st}
                href={st === "all" ? "/admin/reservations" : `/admin/reservations?status=${st}`}
                className={`inline-flex min-h-11 items-center border px-3 py-1.5 uppercase tracking-[0.1em] ${
                  active
                    ? "border-[var(--text-primary)] bg-[var(--text-primary)] text-[var(--surface-page)]"
                    : "border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--text-secondary)]"
                }`}
              >
                {st} ({count})
              </Link>
            );
          })}
        </div>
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

      <div className="scroll-contain overflow-x-auto border border-[var(--border-hairline)] bg-[var(--surface-card)]">
        <table className="w-full min-w-[960px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-[var(--border-hairline)] text-xs uppercase tracking-[0.14em] text-[var(--text-secondary)]">
              <th className="px-4 py-3">Request</th>
              <th className="px-4 py-3">Piece</th>
              <th className="px-4 py-3">Customer</th>
              <th className="px-4 py-3">Email Delivery</th>
              <th className="px-4 py-3">Status & Notes</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={5}
                  className="px-4 py-8 text-center text-xs text-[var(--text-secondary)]"
                >
                  No reservation requests matching this filter.
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const digits = phoneDigits(row.customer_phone ?? "");
                const hasPhone = digits.length >= 6;
                const waMessage = encodeURIComponent(
                  `Hello, regarding your reservation request ${row.request_code} for ${row.product_title} × ${row.quantity}.`,
                );
                const mailSubject = encodeURIComponent(
                  `Re: Reservation ${row.request_code} · ${row.product_title ?? ""}`,
                );
                return (
                  <tr
                    key={row.id}
                    className="border-b border-[var(--border-hairline)] align-top hover:bg-[var(--surface-elevated)]"
                  >
                    <td className="px-4 py-3">
                      <span className="font-mono font-semibold break-all">{row.request_code}</span>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                        <span>{formatTimestamp(row.created_at)}</span>
                        <span
                          className="border border-[var(--border-hairline)] px-1.5 py-0.5 font-mono text-[10px] uppercase"
                          title="Customer language"
                        >
                          {row.locale === "zh-HK" ? "ZH-HK" : "EN"}
                        </span>
                        <span
                          className={`inline-block border px-2 py-0.5 text-xs uppercase ${
                            row.status === "new"
                              ? "border-[var(--color-glow)] font-semibold"
                              : "border-[var(--border-hairline)]"
                          }`}
                        >
                          {row.status}
                        </span>
                        {row.preferred_contact && (
                          <span className="border border-[var(--border-hairline)] px-1.5 py-0.5 text-[10px] uppercase">
                            {row.preferred_contact}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={`/${row.locale}/products/${row.product_slug}`}
                        className="font-medium underline"
                      >
                        {row.product_title || row.product_slug}
                      </Link>
                      <div className="mt-1 break-all font-mono text-xs text-[var(--text-secondary)]">
                        {row.product_slug}
                      </div>
                      <div className="tabular-nums mt-1 text-xs text-[var(--text-secondary)]">
                        × {row.quantity}
                        {typeof row.product_price_cents === "number" && row.product_price_cents > 0
                          ? ` · ${formatMoney(row.product_price_cents, "HKD")}`
                          : ""}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-medium break-words">{row.customer_name}</div>
                      {row.customer_email && (
                        <a
                          href={`mailto:${row.customer_email}?subject=${mailSubject}`}
                          className="mt-1 inline-flex items-start gap-1 text-[var(--color-glow)] underline"
                        >
                          <span aria-hidden="true">✉</span>
                          <span className="[overflow-wrap:anywhere]">{row.customer_email}</span>
                        </a>
                      )}
                      {hasPhone && (
                        <a
                          href={`https://wa.me/${digits}?text=${waMessage}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 block whitespace-nowrap underline"
                        >
                          {row.customer_phone} · WhatsApp ↗
                        </a>
                      )}
                      {row.notes && (
                        <div className="mt-2 max-w-56 break-words text-[var(--text-secondary)]">
                          {row.notes}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="text-[11px] leading-relaxed">
                        {row.operator_notified_at ? (
                          <span className="text-[var(--color-success)]">
                            ✓ Operator alert sent {formatTimestamp(row.operator_notified_at)}
                          </span>
                        ) : row.operator_notify_error ? (
                          <span className="text-[var(--color-error)]">
                            ✗ Operator alert failed: {row.operator_notify_error}
                          </span>
                        ) : (
                          <span className="text-[var(--text-secondary)]">
                            Operator alert: not yet sent
                          </span>
                        )}
                        <span className="mt-1 block">
                          {row.client_emailed_at ? (
                            <span className="text-[var(--color-success)]">
                              ✓ Client emailed {formatTimestamp(row.client_emailed_at)}
                            </span>
                          ) : (
                            <span className="text-[var(--text-secondary)]">
                              Client email: not yet sent
                            </span>
                          )}
                        </span>
                      </div>
                      <form
                        method="post"
                        action={`/admin/api/reservations/${row.id}`}
                        suppressHydrationWarning
                      >
                        <input
                          type="hidden"
                          name="action"
                          value="resend_alert"
                          suppressHydrationWarning
                        />
                        <button
                          type="submit"
                          className="mt-2 min-h-11 border border-[var(--border-hairline)] px-2.5 py-1 text-xs uppercase hover:border-[var(--color-glow)]"
                        >
                          Resend Alert
                        </button>
                      </form>
                    </td>
                    <td className="px-4 py-3">
                      <form
                        method="post"
                        action={`/admin/api/reservations/${row.id}`}
                        suppressHydrationWarning
                        className="flex min-w-48 flex-col gap-2"
                      >
                        <label className="text-[11px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                          Status
                          <select
                            name="status"
                            defaultValue={row.status}
                            suppressHydrationWarning
                            className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 py-1 text-base sm:text-xs"
                          >
                            {(["new", "contacted", "quoted", "converted", "closed"] as const).map(
                              (option) => (
                                <option key={option} value={option}>
                                  {option}
                                </option>
                              ),
                            )}
                          </select>
                        </label>
                        <label className="text-[11px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                          Admin Notes
                          <textarea
                            name="admin_notes"
                            rows={3}
                            defaultValue={row.admin_notes ?? ""}
                            suppressHydrationWarning
                            className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 py-1 text-base sm:text-xs"
                          />
                        </label>
                        <button
                          type="submit"
                          name="action"
                          value="update"
                          className="min-h-11 bg-[var(--text-primary)] px-3 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-[var(--surface-page)]"
                        >
                          Save
                        </button>
                      </form>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
