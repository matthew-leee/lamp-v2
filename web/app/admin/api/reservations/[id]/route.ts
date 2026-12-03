import { revalidatePath } from "next/cache";
import {
  adminFetch,
  verifyAdminSession,
  verifySameOriginRequest,
} from "@/lib/admin-auth";
import { getApiBaseUrl, loadStorefrontData } from "@/lib/api";
import { dispatchTransactionalEmail } from "@/lib/email-receipt";
import {
  buildOperatorReservationAlertEmail,
  recordReservationNotification,
  resolveOperatorNotifyEmail,
} from "@/lib/reservation-email";
import { isLocale, t, ui, type Locale } from "@/lib/i18n";

export const dynamic = "force-dynamic";

interface AdminReservationRow {
  id: number;
  request_code: string;
  product_slug: string;
  product_title: string;
  product_price_cents?: number | null;
  quantity: number;
  locale: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  preferred_contact: string;
  notes: string;
  status: string;
}

function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location } });
}

async function findReservation(id: string): Promise<AdminReservationRow | null> {
  const { ok, data } = await adminFetch("/api/admin/reservations");
  if (!ok || !data || typeof data !== "object" || Array.isArray(data)) return null;
  const rows = (data as { reservations?: AdminReservationRow[] }).reservations;
  if (!Array.isArray(rows)) return null;
  return rows.find((row) => Number(row?.id) === Number(id)) ?? null;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  if (!verifySameOriginRequest(request)) {
    return Response.json(
      { error: "Cross-origin request rejected" },
      { status: 403 },
    );
  }
  const session = await verifyAdminSession();
  if (!session) {
    return redirect("/admin/login");
  }
  const { id } = await params;
  if (!/^\d+$/.test(id)) {
    return redirect(`/admin/reservations?error=${encodeURIComponent(`Invalid reservation id: ${id}`)}`);
  }
  const form = await request.formData();
  const action = String(form.get("action") ?? "");

  if (action === "update") {
    const status = String(form.get("status") ?? "").trim();
    const adminNotes = String(form.get("admin_notes") ?? "");
    const { ok, data } = await adminFetch(`/api/admin/reservations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, admin_notes: adminNotes }),
    });
    revalidatePath("/admin", "layout");
    if (!ok) {
      const err = (data as { error?: string } | null)?.error ?? "Reservation update failed";
      return redirect(`/admin/reservations?error=${encodeURIComponent(err)}`);
    }
    return redirect(
      `/admin/reservations?saved=${encodeURIComponent(`Reservation #${id} updated`)}`,
    );
  }

  if (action === "resend_alert") {
    const row = await findReservation(id);
    if (!row) {
      return redirect(
        `/admin/reservations?error=${encodeURIComponent(`Reservation #${id} not found for re-send`)}`,
      );
    }
    try {
      const storefront = await loadStorefrontData().catch(() => null);
      const locale: Locale =
        typeof row.locale === "string" && isLocale(row.locale) ? row.locale : "en";
      const brandName = storefront?.config.brandName?.trim() || t(ui.defaultExhibitionTitle, locale);
      const siteUrl = storefront?.config.siteUrl?.trim() || "";
      const currency = storefront?.config.currency ?? "HKD";
      const operatorEmail = resolveOperatorNotifyEmail(
        storefront?.config.contactEmail ?? null,
        process.env as unknown as Record<string, string | undefined>,
      );
      const mail = buildOperatorReservationAlertEmail({
        requestCode: row.request_code,
        productSlug: row.product_slug,
        productTitle: row.product_title || row.product_slug,
        quantity: row.quantity,
        unitPriceCents:
          typeof row.product_price_cents === "number" ? row.product_price_cents : undefined,
        currency,
        customerName: row.customer_name,
        customerEmail: row.customer_email || undefined,
        customerPhone: row.customer_phone,
        preferredContact: row.preferred_contact,
        notes: row.notes,
        locale,
        siteUrl,
        brandName,
      });
      const result = await dispatchTransactionalEmail({
        to: operatorEmail,
        subject: mail.subject,
        html: mail.html,
        brandName,
      });
      await recordReservationNotification(getApiBaseUrl(), row.request_code, {
        operator_notified: result.dispatched,
        operator_notify_error: result.dispatched
          ? ""
          : (result.detail ?? "Email transport not configured"),
      });
      if (!result.dispatched) {
        return redirect(
          `/admin/reservations?error=${encodeURIComponent(
            `Operator alert re-send failed for ${row.request_code}: ${result.detail ?? "Email transport not configured or failed"}`,
          )}`,
        );
      }
      return redirect(
        `/admin/reservations?saved=${encodeURIComponent(
          `Operator alert re-sent for ${row.request_code}`,
        )}`,
      );
    } catch (err) {
      return redirect(
        `/admin/reservations?error=${encodeURIComponent(
          `Operator alert re-send failed: ${err instanceof Error ? err.message : "unknown error"}`,
        )}`,
      );
    }
  }

  return redirect("/admin/reservations?error=Unknown+reservation+action");
}
