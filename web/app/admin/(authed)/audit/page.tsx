import type { Metadata } from "next";
import { adminFetch, requireAdmin } from "@/lib/admin-auth";

export const metadata: Metadata = { title: "Audit Log" };
export const dynamic = "force-dynamic";

interface AuditRow {
  id: number;
  actor: string;
  action: string;
  entity: string;
  entity_id: string | null;
  detail: unknown;
  created_at: string;
}

const COLUMNS =
  "grid grid-cols-[auto_auto_auto_auto_minmax(0,1fr)] items-start gap-x-4";

export default async function AdminAuditPage() {
  await requireAdmin();
  const { data } = await adminFetch("/api/admin/audit-log");
  const rows = Array.isArray(data) ? (data as AuditRow[]) : [];

  return (
    <div className="space-y-6">
      <div className="border-b border-[var(--border-hairline)] pb-5">
        <p className="text-[11px] tracking-[0.22em] uppercase text-[var(--color-glow)]">
          TRANSACTIONAL ACCOUNTABILITY LEDGER
        </p>
        <h1 className="mt-1 font-serif text-3xl">
          Audit Trail (Last {rows.length} Mutations)
        </h1>
      </div>

      {/*
        Rendered as an ARIA grid instead of a native <table>. The audit list is
        long and streamed by Next's dev server; React 19 replays the streamed
        segment during hydration, and the HTML parser's implicit <tbody>
        adoption for native tables made that replay intermittently compare a
        <tbody> against a <tr> (finding W2-B-02: 1/8 loads). A grid of role
        table/row/cell nodes has the same accessible semantics without any
        parser-adopted wrappers, so the replayed tree always matches the DOM.
      */}
      <div className="scroll-contain overflow-x-auto border border-[var(--border-hairline)] bg-[var(--surface-card)]">
        <div role="table" aria-label="Audit trail" className="min-w-max text-xs">
          <div role="rowgroup">
            <div
              role="row"
              className={`${COLUMNS} border-b border-[var(--border-hairline)] px-4 py-3 uppercase tracking-[0.14em] text-[var(--text-secondary)]`}
            >
              <div role="columnheader">Timestamp (UTC)</div>
              <div role="columnheader">Actor</div>
              <div role="columnheader">Action</div>
              <div role="columnheader">Entity</div>
              <div role="columnheader">Detail Payload</div>
            </div>
          </div>
          <div role="rowgroup">
            {rows.map((row) => (
              <div
                key={row.id}
                role="row"
                className={`${COLUMNS} border-b border-[var(--border-hairline)] px-4 py-2.5`}
              >
                <div role="cell" className="font-mono whitespace-nowrap">
                  {row.created_at}
                </div>
                <div role="cell" className="font-medium whitespace-nowrap">
                  {row.actor}
                </div>
                <div
                  role="cell"
                  className="font-mono whitespace-nowrap text-[var(--color-glow)]"
                >
                  {row.action}
                </div>
                <div role="cell" className="font-mono whitespace-nowrap">
                  {row.entity}
                  {row.entity_id ? ` #${row.entity_id}` : ""}
                </div>
                <div
                  role="cell"
                  className="max-w-md font-mono text-[11px] text-[var(--text-secondary)] break-all"
                >
                  {row.detail ? JSON.stringify(row.detail) : "—"}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
