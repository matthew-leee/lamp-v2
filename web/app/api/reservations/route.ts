import { revalidatePath } from "next/cache";
import { getApiBaseUrl, loadStorefrontData } from "@/lib/api";
import { dispatchTransactionalEmail } from "@/lib/email-receipt";
import {
  buildClientReservationConfirmationEmail,
  buildOperatorReservationAlertEmail,
  recordReservationNotification,
  resolveOperatorNotifyEmail,
} from "@/lib/reservation-email";
import { isLocale, t, ui, type Locale } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "Invalid JSON request body" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const locale: Locale =
    typeof body.locale === "string" && isLocale(body.locale) ? body.locale : "en";

  const forwardHeaders: Record<string, string> = {
    "Content-Type": "application/json",
  };
  for (const name of ["cf-connecting-ip", "x-forwarded-for", "x-real-ip"]) {
    const value = request.headers.get(name)?.trim();
    if (value) forwardHeaders[name] = value;
  }

  const apiBase = getApiBaseUrl();
  let data: Record<string, unknown>;
  try {
    const res = await fetch(`${apiBase}/api/reservations`, {
      method: "POST",
      cache: "no-store",
      headers: forwardHeaders,
      body: JSON.stringify({
        product_slug: body.product_slug ?? "",
        quantity: body.quantity ?? 1,
        locale,
        customer_name: body.customer_name ?? "",
        customer_email: body.customer_email ?? "",
        customer_phone: body.customer_phone ?? "",
        preferred_contact: body.preferred_contact ?? "",
        notes: body.notes ?? "",
        website: body.website ?? "",
      }),
    });
    data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return Response.json(data, {
        status: res.status,
        headers: { "Cache-Control": "no-store" },
      });
    }
  } catch {
    return Response.json(
      { error: "Reservation service temporarily unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (data.honeypot === true) {
    return Response.json(
      { ...data, client_email_sent: false },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  }

  const requestCode = String(data.request_code ?? "");
  const customerEmail = String(data.customer_email ?? "").trim();
  const catalogueTitle = String(data.product_title ?? "");
  const cataloguePriceCents: number | undefined =
    typeof data.product_price_cents === "number" ? data.product_price_cents : undefined;
  const emailData = {
    requestCode,
    productSlug: String(data.product_slug ?? body.product_slug ?? ""),
    productTitle: catalogueTitle,
    quantity: Number(data.quantity ?? body.quantity ?? 1),
    unitPriceCents: cataloguePriceCents,
    currency: "HKD",
    customerName: String(data.customer_name ?? body.customer_name ?? ""),
    customerEmail: customerEmail || undefined,
    customerPhone: String(data.customer_phone ?? body.customer_phone ?? ""),
    preferredContact: String(data.preferred_contact ?? body.preferred_contact ?? ""),
    notes: String(data.notes ?? body.notes ?? ""),
    locale: (typeof data.locale === "string" && isLocale(data.locale)
      ? data.locale
      : locale) as Locale,
    siteUrl: "",
    brandName: "",
  };

  let operatorResult: { dispatched: boolean; transport: "resend" | "smtp" | "preview-only"; detail?: string } = {
    dispatched: false,
    transport: "preview-only",
    detail: "Email transport not configured",
  };
  let clientResult: { dispatched: boolean; transport: string; detail?: string } | null = null;

  try {
    const storefront = await loadStorefrontData().catch(() => null);
    const config = storefront?.config ?? null;
    const brandName = config?.brandName?.trim() || t(ui.defaultExhibitionTitle, emailData.locale);
    const siteUrl = config?.siteUrl?.trim() || "";
    const currency = config?.currency ?? "HKD";
    // Enrich title/price from the live catalogue when the Rust row omits them.
    const catalogueProduct = storefront?.catalogue.products.find(
      (p) => p.slug === emailData.productSlug,
    );
    const enriched = {
      ...emailData,
      productTitle: catalogueTitle || catalogueProduct?.model || emailData.productSlug,
      unitPriceCents: cataloguePriceCents ?? catalogueProduct?.price_cents,
      currency,
      siteUrl,
      brandName,
    };

    const operatorEmail = resolveOperatorNotifyEmail(
      config?.contactEmail ?? null,
      process.env as unknown as Record<string, string | undefined>,
    );

    const operatorMail = buildOperatorReservationAlertEmail(enriched);
    operatorResult = await dispatchTransactionalEmail({
      to: operatorEmail,
      subject: operatorMail.subject,
      html: operatorMail.html,
      brandName,
    });

    if (customerEmail !== "") {
      const clientMail = buildClientReservationConfirmationEmail(enriched);
      clientResult = await dispatchTransactionalEmail({
        to: customerEmail,
        subject: clientMail.subject,
        html: clientMail.html,
        brandName,
      });
    }

    await recordReservationNotification(apiBase, requestCode, {
      operator_notified: operatorResult.dispatched,
      operator_notify_error: operatorResult.dispatched
        ? ""
        : (operatorResult.detail ?? "Email transport not configured"),
      client_emailed: clientResult?.dispatched ?? false,
    });
  } catch (err) {
    console.error("[reservations/route] Email dispatch error:", err);
  }

  revalidatePath("/admin", "layout");

  return Response.json(
    { ...data, client_email_sent: clientResult?.dispatched ?? false },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
}
