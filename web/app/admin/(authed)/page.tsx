import Link from "next/link";
import { adminFetch, requireAdmin } from "@/lib/admin-auth";
import { fetchLiveStockMap, loadStorefrontData } from "@/lib/api";

export const dynamic = "force-dynamic";

export default async function AdminDashboardPage() {
  const { username } = await requireAdmin();

  const [prodsRes, ordersRes, stockMap, storefront, reservationsRes] = await Promise.all([
    adminFetch("/api/admin/products"),
    adminFetch("/api/admin/orders"),
    fetchLiveStockMap(),
    loadStorefrontData().catch(() => null),
    adminFetch("/api/admin/reservations"),
  ]);

  const reservationData =
    reservationsRes.ok && reservationsRes.data && typeof reservationsRes.data === "object" && !Array.isArray(reservationsRes.data)
      ? (reservationsRes.data as {
          new_count?: number;
          counts?: Record<string, number>;
          reservations?: unknown[];
        })
      : null;
  const newReservationCount =
    typeof reservationData?.new_count === "number" ? reservationData.new_count : 0;
  const totalReservationCount =
    typeof reservationData?.counts?.all === "number"
      ? reservationData.counts.all
      : typeof reservationData?.reservations?.length === "number"
        ? reservationData.reservations.length
        : 0;

  const products = Array.isArray(prodsRes.data)
    ? (prodsRes.data as Array<{ id: number; slug: string; active: boolean }>)
    : [];
  const orders = Array.isArray(ordersRes.data)
    ? (ordersRes.data as Array<{ status: string }>)
    : [];

  const activeSkus = products.filter((p) => p.active).length;
  const stockEntries = Object.values(stockMap ?? {});
  const totalAvail = stockEntries.reduce((s, r) => s + r.available, 0);
  const totalReserved = stockEntries.reduce((s, r) => s + r.reserved, 0);
  const totalQuarantined = stockEntries.reduce((s, r) => s + r.quarantined, 0);

  const reservedOrders = orders.filter((o) => o.status === "reserved").length;
  const paidOrders = orders.filter(
    (o) => o.status === "paid" || o.status === "fulfilled",
  ).length;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
        <div>
          <p className="text-[11px] tracking-[0.22em] uppercase text-[var(--color-glow)]">
            OPERATOR STUDIO OVERVIEW
          </p>
          <h1 className="mt-1 font-serif text-3xl">
            {storefront?.config.brandName ?? "Flagship"} Control Center
          </h1>
        </div>
        <p className="text-xs text-[var(--text-secondary)]">
          Signed in as <strong>{username}</strong> · All edits propagate to the
          storefront in 0 seconds
        </p>
      </div>

      {/* Live Telemetry Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="card-exhibition p-5">
          <p className="text-xs uppercase tracking-[0.14em] text-[var(--text-secondary)]">
            Catalogue SKUs
          </p>
          <p className="tabular-nums mt-2 font-serif text-3xl">
            {products.length}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {activeSkus} active on storefront · {products.length - activeSkus}{" "}
            hidden
          </p>
        </div>

        <div className="card-exhibition p-5">
          <p className="text-xs uppercase tracking-[0.14em] text-[var(--text-secondary)]">
            Saleable Vault Stock
          </p>
          <p className="tabular-nums mt-2 font-serif text-3xl text-[var(--color-glow)]">
            {totalAvail}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {totalReserved} reserved · {totalQuarantined} quarantined
          </p>
        </div>

        <div className="card-exhibition p-5">
          <p className="text-xs uppercase tracking-[0.14em] text-[var(--text-secondary)]">
            Settled / Paid Orders
          </p>
          <p className="tabular-nums mt-2 font-serif text-3xl">{paidOrders}</p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {reservedOrders} active holds awaiting payment
          </p>
        </div>

        <Link
          href="/admin/reservations"
          className="card-exhibition block p-5"
          aria-label="Reservation Requests — open Reservations console"
        >
          <p className="text-xs uppercase tracking-[0.14em] text-[var(--text-secondary)]">
            Reservation Requests
          </p>
          <p className="tabular-nums mt-2 font-serif text-3xl">
            {newReservationCount}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {totalReservationCount} total · {newReservationCount} new · open console →
          </p>
        </Link>

        <div className="card-exhibition p-5">
          <p className="text-xs uppercase tracking-[0.14em] text-[var(--text-secondary)]">
            Active Brand Identity
          </p>
          <p className="mt-2 font-serif text-2xl">
            {storefront?.config.brandName ?? "—"}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Currency: {storefront?.config.currency ?? "HKD"} · Drop Pieces:{" "}
            {storefront?.catalogue.total_pieces ?? 0}
          </p>
        </div>
      </div>

      {/* Quick Action Studio Cards */}
      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        <Link href="/admin/products" className="card-exhibition block p-6">
          <p className="text-xs tracking-[0.18em] uppercase text-[var(--color-glow)]">
            01 · CATALOGUE & EDITION STUDIO
          </p>
          <h2 className="mt-2 font-serif text-xl">Products & Pieces</h2>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            Create SKUs, upload Daylight & 2700K Lit photos, clone colourways,
            edit bilingual copy, and assign pieces 01–16.
          </p>
        </Link>

        <Link href="/admin/orders" className="card-exhibition block p-6">
          <p className="text-xs tracking-[0.18em] uppercase text-[var(--color-glow)]">
            02 · MONEY PATH & QUARANTINE
          </p>
          <h2 className="mt-2 font-serif text-xl">Orders & Reservations</h2>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            Confirm HK FPS transfers, mark paid orders fulfilled, release stale
            holds, and quarantine returned units.
          </p>
        </Link>

        <Link href="/admin/settings" className="card-exhibition block p-6">
          <p className="text-xs tracking-[0.18em] uppercase text-[var(--color-glow)]">
            03 · WHITE-LABEL & CHANNELS
          </p>
          <h2 className="mt-2 font-serif text-xl">Company Settings</h2>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            Live-swap Brand Name, Native Chinese Wordmark, Currency, WhatsApp
            Concierge, and Analytics with 0s storefront propagation.
          </p>
        </Link>

        <Link href="/admin/site-content" className="card-exhibition block p-6">
          <p className="text-xs tracking-[0.18em] uppercase text-[var(--color-glow)]">
            04 · EDITORIAL VOICE
          </p>
          <h2 className="mt-2 font-serif text-xl">Bilingual Site Copy</h2>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            Edit the Hero slogan, Drop framing, Gallery headings, Checkout
            labels and SEO metadata — every key listed there is rendered on the
            live storefront.
          </p>
        </Link>

        <Link href="/admin/audit" className="card-exhibition block p-6">
          <p className="text-xs tracking-[0.18em] uppercase text-[var(--color-glow)]">
            05 · ACCOUNTABILITY
          </p>
          <h2 className="mt-2 font-serif text-xl">Audit Trail</h2>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            Inspect the last 200 transactional admin mutations with actor,
            timestamp, and JSON change payload.
          </p>
        </Link>

        <Link href="/admin/reservations" className="card-exhibition block p-6">
          <p className="text-xs tracking-[0.18em] uppercase text-[var(--color-glow)]">
            06 · ZERO-STOCK LEADS
          </p>
          <h2 className="mt-2 font-serif text-xl">Reservation Requests</h2>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            Review zero-stock reservation requests, reply via email or WhatsApp,
            and track conversion from new to quoted to converted.
          </p>
          <p className="tabular-nums mt-3 text-sm font-medium text-[var(--text-primary)]">
            {newReservationCount} new · {totalReservationCount} total
          </p>
        </Link>
      </div>
    </div>
  );
}
