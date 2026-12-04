import { escapeHtml } from "./email-receipt.ts";
import { formatMoney } from "./format.ts";
import type { Locale } from "./i18n.ts";

export interface ReservationEmailData {
  requestCode: string;
  productSlug: string;
  productTitle: string;
  quantity: number;
  unitPriceCents?: number;
  currency: string;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  preferredContact?: string;
  notes?: string;
  locale: Locale;
  siteUrl: string;
  brandName: string;
}

type EnvLike = Record<string, string | undefined>;

/**
 * Resolves where the operator reservation alert goes.
 * Priority: `contact.email` setting -> `OPERATOR_NOTIFY_EMAIL` -> `SMTP_USER`.
 */
export function resolveOperatorNotifyEmail(
  contactEmail: string | null | undefined,
  env?: EnvLike,
): string | undefined {
  const source: EnvLike =
    env ?? (process.env as unknown as EnvLike);
  const candidates = [
    (contactEmail ?? "").trim(),
    (source.OPERATOR_NOTIFY_EMAIL ?? "").trim(),
    (source.SMTP_USER ?? "").trim(),
  ];
  for (const candidate of candidates) {
    if (candidate !== "" && candidate.includes("@")) return candidate;
  }
  return undefined;
}

function houseShell(
  lang: string,
  brand: string,
  title: string,
  bodyRows: string,
  ctaUrl: string,
  ctaLabel: string,
  footnote: string,
): string {
  return `<!DOCTYPE html>
<html lang="${lang}">
<head><meta charset="utf-8" /><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:32px;background:#fcf9ef;color:#2b1f1a;font-family:Georgia,serif;">
  <div style="max-width:600px;margin:0 auto;background:#fffdf8;color:#2b1f1a;border:1px solid #e6dccb;padding:40px;">
    <div style="font-family:sans-serif;font-size:11px;letter-spacing:0.24em;text-transform:uppercase;color:#6b574c;">
      ${escapeHtml(brand)}
    </div>
    <h1 style="font-size:24px;font-weight:normal;margin:16px 0 8px;color:#2b1f1a;">${escapeHtml(title)}</h1>
    <table style="width:100%;border-collapse:collapse;font-family:sans-serif;font-size:14px;color:#2b1f1a;border-top:1px solid #e6dccb;border-bottom:1px solid #e6dccb;margin:20px 0;">
      ${bodyRows}
    </table>
    <div style="margin:28px 0;">
      <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#2b1f1a;color:#fcf9ef;text-decoration:none;font-family:sans-serif;font-size:12px;letter-spacing:0.18em;text-transform:uppercase;padding:14px 28px;">
        ${escapeHtml(ctaLabel)}
      </a>
    </div>
    <p style="font-family:sans-serif;font-size:12px;color:#6b574c;line-height:1.6;margin-top:28px;border-top:1px solid #e6dccb;padding-top:16px;">
      ${escapeHtml(footnote)}
    </p>
  </div>
</body>
</html>`;
}

function row(label: string, value: string): string {
  return `<tr><td style="padding:12px 0;border-top:1px solid #f0e7d8;color:#6b574c;">${escapeHtml(label)}</td><td style="padding:12px 0;border-top:1px solid #f0e7d8;text-align:right;color:#2b1f1a;font-weight:600;">${escapeHtml(value)}</td></tr>`;
}

/**
 * Concise operator alert for a new reservation request.
 */
export function buildOperatorReservationAlertEmail(data: ReservationEmailData): {
  subject: string;
  html: string;
} {
  const siteUrl = (data.siteUrl ?? "").replace(/\/+$/, "");
  const adminUrl = `${siteUrl}/admin/reservations`;
  const priceLabel =
    typeof data.unitPriceCents === "number" && data.unitPriceCents > 0
      ? formatMoney(data.unitPriceCents, data.currency)
      : "";
  const rows = [
    row("Request Code", data.requestCode),
    row("Piece", `${data.productTitle} (${data.productSlug})`),
    row("Quantity", String(data.quantity)),
    priceLabel ? row("Unit Price", priceLabel) : "",
    row("Customer", data.customerName),
    row("Email", data.customerEmail ?? "—"),
    row("Phone", data.customerPhone ?? "—"),
    row("Preferred Contact", data.preferredContact ?? "—"),
    row("Locale", data.locale),
    data.notes ? row("Notes", data.notes) : "",
  ]
    .filter(Boolean)
    .join("");

  const subject = `[${data.brandName}] New Reservation Request ${data.requestCode} · ${data.productTitle}`;
  const html = houseShell(
    data.locale === "zh-HK" ? "zh-Hant-HK" : "en",
    data.brandName,
    `New Reservation Request ${data.requestCode}`,
    rows,
    adminUrl,
    "Open Reservations Console",
    "Please contact the customer via their preferred method and update the request status in the console.",
  );
  return { subject, html };
}

/**
 * Localized client confirmation email (LANG-01 single locale).
 */
export function buildClientReservationConfirmationEmail(
  data: ReservationEmailData,
): { subject: string; html: string } {
  const isZh = data.locale === "zh-HK";
  const siteUrl = (data.siteUrl ?? "").replace(/\/+$/, "");
  const pieceUrl = `${siteUrl}/${data.locale}/products/${encodeURIComponent(data.productSlug)}`;
  const totalCents =
    typeof data.unitPriceCents === "number" && data.unitPriceCents > 0
      ? data.unitPriceCents * data.quantity
      : 0;

  const subject = isZh
    ? `[${data.brandName}] 預訂申請已收到 · ${data.requestCode}`
    : `[${data.brandName}] Reservation Request Received · ${data.requestCode}`;

  const heading = isZh ? "已收到閣下預訂申請" : "We Received Your Reservation Request";
  const rows = [
    row(isZh ? "參考編號" : "Reference Code", data.requestCode),
    row(isZh ? "作品" : "Piece", data.productTitle),
    row(isZh ? "數量" : "Quantity", String(data.quantity)),
    totalCents > 0
      ? row(isZh ? "金額" : "Amount", formatMoney(totalCents, data.currency))
      : "",
  ]
    .filter(Boolean)
    .join("");

  const html = houseShell(
    isZh ? "zh-Hant-HK" : "en",
    data.brandName,
    heading,
    rows,
    pieceUrl,
    isZh ? "查看作品" : "View Piece",
    isZh
      ? "專員將盡快與閣下聯絡，確認貨況及交收安排。"
      : "Our concierge will contact you shortly to confirm availability and arrangements.",
  );
  return { subject, html };
}

/**
 * Reports delivery status to the Rust notification ledger.
 */
export async function recordReservationNotification(
  apiBaseUrl: string,
  requestCode: string,
  payload: {
    operator_notified?: boolean;
    operator_notify_error?: string;
    client_emailed?: boolean;
  },
): Promise<void> {
  const base = apiBaseUrl.replace(/\/+$/, "");
  try {
    const res = await fetch(
      `${base}/api/reservations/${encodeURIComponent(requestCode)}/notification`,
      {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) {
      console.warn(
        `[reservation-email] Could not record notification for ${requestCode} (HTTP ${res.status})`,
      );
    }
  } catch (err) {
    console.warn(
      `[reservation-email] Could not record notification for ${requestCode}: ${
        err instanceof Error ? err.message : "network error"
      }`,
    );
  }
}
