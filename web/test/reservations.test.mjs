import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ui, t } from "../lib/i18n.ts";
import {
  buildClientReservationConfirmationEmail,
  buildOperatorReservationAlertEmail,
  recordReservationNotification,
  resolveOperatorNotifyEmail,
} from "../lib/reservation-email.ts";
import { escapeHtml } from "../lib/email-receipt.ts";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readSource(relativePath) {
  return fs.readFileSync(path.join(webRoot, relativePath), "utf8");
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

// NAME-01: forbidden white-label literals assembled from fragments so this
// file never embeds the brand strings it scans for.
const FORBIDDEN_BRAND_TOKENS = [
  ["H", "V", "I", "L", "E"].join(""),
  ["H", "A", "V", "N"].join(""),
  ["L", "Y", "S", "I", "E"].join(""),
  ["L", "A", "Z", "Y", "L", "A", "M", "P"].join(""),
  ["A", "T", "E", "L", "I", "E", "R"].join(""),
];
const FORBIDDEN_BRAND_RE = new RegExp(
  FORBIDDEN_BRAND_TOKENS.map((token) => `\\b${token}\\b`).join("|"),
  "i",
);

test("reservations: bilingual reservation copy exists in both locales (LANG-01)", () => {
  assert.equal(ui.stockReservation.en, "Available by Reservation");
  assert.equal(ui.stockReservation["zh-HK"], "預訂留貨");
  assert.equal(ui.reserveCta.en, "Reserve");
  assert.equal(ui.reserveCta["zh-HK"], "預訂留貨");
  assert.equal(ui.reservePieceCta.en, "Reserve This Piece");
  assert.equal(ui.reservePieceCta["zh-HK"], "預訂此作品");
  assert.equal(ui.reservePieceLabel.en, "Piece");
  assert.equal(ui.reservePieceLabel["zh-HK"], "作品");

  for (const key of [
    "reservePieceLabel",
    "reserveEyebrow",
    "reserveHeading",
    "reserveIntro",
    "reserveBackToPiece",
    "reserveFieldName",
    "reserveFieldEmail",
    "reserveFieldPhone",
    "reservePreferredContact",
    "reserveContactWhatsApp",
    "reserveContactEmail",
    "reserveContactPhone",
    "reserveQuantity",
    "reserveNotesLabel",
    "reserveNotesPlaceholder",
    "reserveSubmit",
    "reserveSubmitting",
    "reserveConfirmHeading",
    "reserveConfirmCopy",
    "reserveReferenceCode",
    "reserveConciergeCta",
    "reserveErrorName",
    "reserveErrorContact",
    "reserveErrorEmail",
    "reserveErrorPhone",
    "reserveErrorServer",
    "reserveErrorRateLimited",
    "reserveErrorNotFound",
    "reserveErrorInvalid",
  ]) {
    assert.ok(ui[key], `ui.${key} must exist`);
    assert.ok(typeof ui[key].en === "string" && ui[key].en.trim() !== "", `ui.${key}.en`);
    assert.ok(typeof ui[key]["zh-HK"] === "string" && ui[key]["zh-HK"].trim() !== "", `ui.${key}.zh-HK`);
  }
  assert.equal(t(ui.stockReservation, "en"), "Available by Reservation");
  assert.equal(t(ui.stockReservation, "zh-HK"), "預訂留貨");
});

test("reservations: no zero-stock surface renders Sold Out / Edition Collected / red stock dot", () => {
  const surfaces = [
    "lib/i18n.ts",
    "components/exhibition-home-client.tsx",
    "components/product-story-client.tsx",
    "components/bag-drawer.tsx",
    "components/reservation-form-client.tsx",
    "app/[lang]/reserve/[slug]/page.tsx",
  ];
  for (const file of surfaces) {
    const code = stripComments(readSource(file));
    assert.doesNotMatch(code, /"Sold Out"|'Sold Out'|Sold Out/, `${file} must not render Sold Out`);
    assert.doesNotMatch(code, /Edition Collected/, `${file} must not render Edition Collected`);
    assert.doesNotMatch(code, /典藏已售罄/, `${file} must not render 典藏已售罄`);
    assert.doesNotMatch(code, /bg-\[var\(--color-error\)\]\s*"/, `${file} must not use red stock dot`);
    if (file !== "lib/i18n.ts") {
      assert.doesNotMatch(code, /stockSoldOut/, `${file} must not reference stockSoldOut`);
    }
  }
  assert.equal(typeof ui.stockSoldOut, "undefined", "ui.stockSoldOut must be removed");
  // Warm / neutral dot is used everywhere zero-stock renders.
  for (const file of [
    "components/exhibition-home-client.tsx",
    "components/product-story-client.tsx",
    "components/bag-drawer.tsx",
    "components/reservation-form-client.tsx",
  ]) {
    const code = readSource(file);
    assert.match(code, /border border-\[var\(--color-glow-ember\)\] bg-\[var\(--color-linen\)\]/, `${file} must use warm neutral dot`);
  }
});

test("reservations: home + PDP + bag link to /reserve while preserving subgrid + @container", () => {
  const home = stripComments(readSource("components/exhibition-home-client.tsx"));
  assert.match(home, /row-span-5 grid grid-rows-subgrid/);
  assert.match(home, /row-span-4 grid grid-rows-subgrid/);
  assert.match(home, /@container/);
  assert.match(
    home,
    /\{\s*activeHeroProduct && isProductSoldOut\(activeHeroProduct\) \? \(\s*<Link\s+href=\{`\/\$\{lang\}\/reserve\/\$\{activeHeroProduct\.slug\}`\}/,
  );
  assert.match(
    home,
    /<Link\s+href=\{`\/\$\{lang\}\/reserve\/\$\{activeProduct\.slug\}`\}/,
  );
  assert.match(
    home,
    /<Link\s+href=\{`\/\$\{lang\}\/reserve\/\$\{product\.slug\}`\}/,
  );
  assert.match(home, /<IntrinsicBilingualSpan text=\{ui\.reserveCta\} lang=\{lang\} \/>/);
  assert.match(home, /t\(ui\.stockReservation, lang\)/);
  // No @container + subgrid on the same element: article keeps subgrid, inner bar keeps @container.
  assert.match(home, /className="card-exhibition row-span-5 grid grid-rows-subgrid/);
  assert.match(home, /className="card-exhibition row-span-4 grid grid-rows-subgrid/);
  assert.match(home, /className="@container self-end border-t/);

  const pdp = stripComments(readSource("components/product-story-client.tsx"));
  assert.match(pdp, /Recover pending order/);
  assert.match(pdp, /恢復未完成訂單/);
  assert.match(pdp, /<Link\s+href=\{`\/\$\{lang\}\/reserve\/\$\{product\.slug\}`\}/);
  assert.match(pdp, /<IntrinsicBilingualSpan text=\{ui\.reservePieceCta\} lang=\{lang\} \/>/);
  assert.match(pdp, /t\(ui\.reserveCta, lang\)/);
  assert.match(pdp, /t\(ui\.stockReservation, lang\)/);
  assert.match(pdp, /buyNowBtnRef = useRef<HTMLElement \| null>/);
  assert.match(pdp, /isSoldOut && !canRecoverPending/);

  const drawer = stripComments(readSource("components/bag-drawer.tsx"));
  assert.match(drawer, /<Link\s+href=\{`\/\$\{lang\}\/reserve\/\$\{prod\.slug\}`\}/);
  assert.match(drawer, /<Link\s+href=\{`\/\$\{lang\}\/reserve\/\$\{slug\}`\}/);
  assert.match(drawer, /t\(ui\.reserveCta, lang\)/);
  assert.match(drawer, /t\(ui\.stockReservation, lang\)/);
  assert.match(drawer, /setBagOpen\(false\)/);
});

test("reservations: dedicated reserve page + client contract", () => {
  const page = stripComments(readSource("app/[lang]/reserve/[slug]/page.tsx"));
  assert.match(page, /isLocale\(lang\)/);
  assert.match(page, /loadStorefrontData/);
  assert.match(page, /notFound\(\)/);
  assert.match(page, /alternates/);
  assert.match(page, /\/en\/reserve\//);
  assert.match(page, /\/zh-HK\/reserve\//);
  assert.match(page, /<ReservationFormClient/);

  const client = stripComments(readSource("components/reservation-form-client.tsx"));
  assert.match(client, /<LampStage/);
  assert.match(client, /useStorefront\(\)/);
  assert.match(client, /formatDesignYear/);
  assert.match(client, /formatProductTitle/);
  assert.match(client, /formatMoney/);
  assert.match(client, /t\(ui\.stockReservation, lang\)/);
  assert.match(client, /href=\{`\/\$\{lang\}\/products\/\$\{product\.slug\}`\}/);
  assert.match(client, /type="email"/);
  assert.match(client, /type="tel"/);
  assert.match(client, /isValidEmailAddress/);
  assert.match(client, /min-h-11/);
  assert.match(client, /min-w-11/);
  assert.match(client, /text-base sm:text-sm/);
  assert.match(client, /name="website"/);
  assert.match(client, /aria-hidden="true"/);
  assert.match(client, /tabIndex=\{-1\}/);
  assert.match(client, /autoComplete="off"/);
  assert.match(client, /role="alert"/);
  assert.match(client, /font-mono tabular-nums break-all/);
  assert.match(client, /buildWhatsAppUrl/);
  assert.match(client, /\/api\/reservations/);
  assert.match(client, /product_slug/);
  // Never wipes typed inputs on failure: no clearing resets.
  assert.doesNotMatch(client, /setCustomerName\(""\)|setCustomerEmail\(""\)|setCustomerPhone\(""\)|setNotes\(""\)/);
  // No CAPTCHA.
  assert.doesNotMatch(client, /captcha|Captcha|CAPTCHA/i);
});

test("reservations: form maps HTTP status to localized errors and never renders data.error (LANG-01)", () => {
  const client = stripComments(readSource("components/reservation-form-client.tsx"));
  // Status -> localized UI key mapping.
  assert.match(client, /res\.status === 429/);
  assert.match(client, /t\(ui\.reserveErrorRateLimited, lang\)/);
  assert.match(client, /res\.status === 404/);
  assert.match(client, /t\(ui\.reserveErrorNotFound, lang\)/);
  assert.match(client, /res\.status === 400/);
  assert.match(client, /t\(ui\.reserveErrorInvalid, lang\)/);
  assert.match(client, /t\(ui\.reserveErrorServer, lang\)/);
  // Server English-only string must never reach the UI.
  assert.doesNotMatch(client, /setErrorMsg\(\s*data\.error/);
  assert.doesNotMatch(client, /data\.error \?\?/);
  assert.doesNotMatch(client, /\{\s*data\.error\s*\}/);
  // Touch targets: inputs + back link are min-h-11.
  assert.match(client, /id="reserve-cust-name"[\s\S]*?min-h-11/);
  assert.match(client, /id="reserve-cust-email"[\s\S]*?min-h-11/);
  assert.match(client, /id="reserve-cust-phone"[\s\S]*?min-h-11/);
  assert.doesNotMatch(client, /min-h-9/);
});

test("reservations: resolveOperatorNotifyEmail fallback chain", () => {
  assert.equal(
    resolveOperatorNotifyEmail("contact@example.com", {
      OPERATOR_NOTIFY_EMAIL: "op@example.com",
      SMTP_USER: "smtp@example.com",
    }),
    "contact@example.com",
  );
  assert.equal(
    resolveOperatorNotifyEmail("", {
      OPERATOR_NOTIFY_EMAIL: "op@example.com",
      SMTP_USER: "smtp@example.com",
    }),
    "op@example.com",
  );
  assert.equal(
    resolveOperatorNotifyEmail(null, { SMTP_USER: "smtp@example.com" }),
    "smtp@example.com",
  );
  assert.equal(
    resolveOperatorNotifyEmail(undefined, {}),
    undefined,
  );
  assert.equal(
    resolveOperatorNotifyEmail("  ", {
      OPERATOR_NOTIFY_EMAIL: "  ",
      SMTP_USER: "smtp@example.com",
    }),
    "smtp@example.com",
  );
});

test("reservations: email builders escape XSS and localize client copy (LANG-01)", () => {
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  const base = {
    requestCode: "RSV-ABC123",
    productSlug: "ph-table",
    productTitle: "PH Table",
    quantity: 2,
    unitPriceCents: 161500,
    currency: "HKD",
    customerName: "Ada <script>alert(1)</script>",
    customerEmail: "ada@example.com",
    customerPhone: "+852 9123 4567",
    preferredContact: "whatsapp",
    notes: '<b>note</b> "quoted"',
    locale: "en",
    siteUrl: "https://shop.example.com",
    brandName: "KRONOS",
  };
  const operator = buildOperatorReservationAlertEmail(base);
  assert.doesNotMatch(operator.html, /<script>/i);
  assert.match(operator.html, /&lt;script&gt;/);
  assert.match(operator.html, /RSV-ABC123/);
  assert.match(operator.html, /PH Table/);
  assert.match(operator.html, /ph-table/);
  assert.match(operator.html, /https:\/\/shop\.example\.com\/admin\/reservations/);
  assert.match(operator.html, /HK\$1,615/);
  assert.match(operator.subject, /RSV-ABC123/);

  const clientEn = buildClientReservationConfirmationEmail(base);
  assert.match(clientEn.html, /RSV-ABC123/);
  assert.match(clientEn.html, /We Received Your Reservation Request/);
  assert.match(clientEn.html, /\/en\/products\/ph-table/);
  assert.doesNotMatch(clientEn.html, /已收到閣下預訂申請/);

  const clientZh = buildClientReservationConfirmationEmail({ ...base, locale: "zh-HK" });
  assert.match(clientZh.html, /已收到閣下預訂申請/);
  assert.match(clientZh.html, /\/zh-HK\/products\/ph-table/);
  assert.doesNotMatch(clientZh.html, /We Received Your Reservation Request/);
});

test("reservations: recordReservationNotification posts ledger payload", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response("{}", { status: 200 });
  };
  try {
    await recordReservationNotification("http://api:8080/", "RSV-1/2", {
      operator_notified: true,
      operator_notify_error: "",
      client_emailed: true,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://api:8080/api/reservations/RSV-1%2F2/notification");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    operator_notified: true,
    operator_notify_error: "",
    client_emailed: true,
  });
});

test("reservations: proxy route persists first, honeypot skips email, reports ledger", () => {
  const route = stripComments(readSource("app/api/reservations/route.ts"));
  assert.match(route, /Invalid JSON request body/);
  assert.match(route, /cf-connecting-ip/);
  assert.match(route, /x-forwarded-for/);
  assert.match(route, /x-real-ip/);
  assert.match(route, /loadStorefrontData/);
  assert.match(route, /resolveOperatorNotifyEmail\(\s*config\?\.contactEmail/);
  assert.match(route, /dispatchTransactionalEmail/);
  assert.match(route, /buildOperatorReservationAlertEmail/);
  assert.match(route, /buildClientReservationConfirmationEmail/);
  assert.match(route, /recordReservationNotification/);
  assert.match(route, /revalidatePath\("\/admin", "layout"\)/);
  assert.match(route, /client_email_sent/);
  assert.match(route, /if \(data\.honeypot === true\)/);
  assert.match(route, /status: 201/);
  // Persist-first: Rust error returns immediately before any email dispatch.
  const rustCheck = route.indexOf("if (!res.ok)");
  const honeypotCheck = route.indexOf("if (data.honeypot === true)");
  const emailDispatch = route.indexOf(
    "await dispatchTransactionalEmail",
    honeypotCheck,
  );
  assert.ok(rustCheck !== -1 && honeypotCheck > rustCheck && emailDispatch > honeypotCheck, "persist-first order: Rust error → honeypot → email");
  // No dead upstreamStatus, no STUDIO/localhost fallbacks, blank-safe brand/site.
  assert.doesNotMatch(route, /upstreamStatus/);
  assert.doesNotMatch(route, /STUDIO/);
  assert.doesNotMatch(route, /localhost:3002/);
  assert.match(route, /brandName\?\.trim\(\) \|\| t\(ui\.defaultExhibitionTitle, emailData\.locale\)/);
  assert.match(route, /siteUrl\?\.trim\(\) \|\| ""/);
  assert.match(route, /status: res\.status/);
});

test("reservations: admin layout badge, dashboard KPI and console", () => {
  const layout = stripComments(readSource("app/admin/(authed)/layout.tsx"));
  assert.match(layout, /adminFetch\("\/api\/admin\/reservations"\)/);
  assert.match(layout, /href="\/admin\/reservations"/);
  assert.match(layout, /Reservations/);
  assert.match(layout, /newReservationCount > 0/);
  assert.match(layout, /aria-label=\{`\$\{newReservationCount\} new reservation requests`\}/);

  const dashboard = stripComments(readSource("app/admin/(authed)/page.tsx"));
  assert.match(dashboard, /adminFetch\("\/api\/admin\/reservations"\)/);
  assert.match(dashboard, /href="\/admin\/reservations"/);
  assert.match(dashboard, /Reservation Requests/);
  assert.match(dashboard, /lg:grid-cols-5/);

  const consolePage = stripComments(
    readSource("app/admin/(authed)/reservations/page.tsx"),
  );
  for (const status of ["all", "new", "contacted", "quoted", "converted", "closed"]) {
    assert.match(consolePage, new RegExp(`"${status}"`), `console must offer ${status} filter`);
  }
  assert.match(consolePage, /scroll-contain overflow-x-auto/);
  assert.match(consolePage, /<table/);
  assert.match(consolePage, /mailto:/);
  assert.match(consolePage, /https:\/\/wa\.me\//);
  assert.match(consolePage, /Resend Alert/);
  assert.match(consolePage, /value="resend_alert"/);
  assert.match(consolePage, /value="update"/);
  assert.match(consolePage, /name="status"/);
  assert.match(consolePage, /name="admin_notes"/);
  assert.match(consolePage, /\/\$\{row\.locale\}\/products\/\$\{row\.product_slug\}/);
  assert.match(consolePage, /inline-flex min-h-11 items-center/);
  assert.match(consolePage, /min-h-11 border border-\[var\(--border-hairline\)\] px-2\.5/);
  // Every form control in admin reservations opts out of autofill hydration.
  const suppressed = (consolePage.match(/suppressHydrationWarning/g) ?? []).length;
  assert.ok(suppressed >= 4, `console needs per-control suppressHydrationWarning, got ${suppressed}`);
  for (const control of consolePage.match(/<(input|select|textarea)\b[^>]*>/g) ?? []) {
    assert.match(control, /suppressHydrationWarning/, `control must suppress hydration: ${control.slice(0, 80)}`);
  }
  assert.match(consolePage, /text-base sm:text-xs/);

  const adminRoute = stripComments(
    readSource("app/admin/api/reservations/[id]/route.ts"),
  );
  assert.match(adminRoute, /verifySameOriginRequest\(request\)/);
  assert.match(adminRoute, /status: 403/);
  assert.match(adminRoute, /verifyAdminSession\(\)/);
  assert.match(adminRoute, /redirect\("\/admin\/login"\)/);
  assert.match(adminRoute, /action === "update"/);
  assert.match(adminRoute, /action === "resend_alert"/);
  assert.match(adminRoute, /method: "PATCH"/);
  assert.match(adminRoute, /\/api\/admin\/reservations\/\$\{id\}/);
  assert.match(adminRoute, /dispatchTransactionalEmail/);
  assert.match(adminRoute, /recordReservationNotification/);
  assert.match(adminRoute, /revalidatePath\("\/admin", "layout"\)/);
  assert.match(adminRoute, /\/api\/admin\/reservations/);
  assert.match(adminRoute, /\^\\d\+\$/);
  assert.match(adminRoute, /brandName\?\.trim\(\) \|\| t\(ui\.defaultExhibitionTitle, locale\)/);
  assert.match(adminRoute, /siteUrl\?\.trim\(\) \|\| ""/);
  assert.doesNotMatch(adminRoute, /STUDIO/);
  assert.doesNotMatch(adminRoute, /localhost:3002/);
});

test("reservations: settings contact.email is the notification address with fallbacks", () => {
  const settings = stripComments(readSource("app/admin/(authed)/settings/page.tsx"));
  assert.match(settings, /key: "contact\.email"/);
  assert.match(settings, /envVar: "NEXT_PUBLIC_CONTACT_EMAIL"/);
  assert.match(settings, /label: "Notification \/ Concierge Email"/);
  assert.match(settings, /OPERATOR_NOTIFY_EMAIL/);
  assert.match(settings, /SMTP_USER/);
  assert.match(settings, /reservation requests/);
});

test("reservations: stage 4 visual-review fixes (scroll/focus, labels, touch targets)", () => {
  const client = stripComments(readSource("components/reservation-form-client.tsx"));
  // Major Blocker #1: confirmation resets scroll and focuses its heading.
  assert.match(client, /useEffect/);
  assert.match(client, /useRef/);
  assert.match(client, /confirmHeadingRef/);
  assert.match(client, /window\.scrollTo\(\{\s*top:\s*0/);
  assert.match(client, /confirmHeadingRef[.]current[?][.]focus/);
  assert.match(client, /<h1\s+ref=\{confirmHeadingRef\}\s+tabIndex=\{-1\}/);
  assert.match(client, /focus:outline-none/);
  // Minor #7: confirmation summary labels the product title as Piece, not stock copy.
  assert.match(client, /t\(ui\.reservePieceLabel,\s*lang\)/);
  // Minor #5: quantity input meets the 44px touch-target floor.
  assert.match(client, /id="reserve-quantity"[\s\S]*?min-h-11/);
  // Minor #8: confirmation actions stay on one balanced row at sm and up.
  assert.match(client, /flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center/);
  assert.match(client, /px-4 py-2\.5/);
  assert.match(client, /whitespace-nowrap/);
  // Minor #9: the piece summary card does not stretch under the price.
  assert.match(client, /<aside[^>]*lg:self-start/);
  assert.match(client, /min-h-11/);

  const page = stripComments(readSource("app/[lang]/reserve/[slug]/page.tsx"));
  assert.match(page, /lg:self-start/);

  const consolePage = stripComments(
    readSource("app/admin/(authed)/reservations/page.tsx"),
  );
  // Minor #4: WhatsApp never wraps mid-word; email keeps its icon with the address.
  assert.match(consolePage, /whitespace-nowrap/);
  assert.match(consolePage, /WhatsApp ↗/);
  assert.match(consolePage, /inline-flex items-start gap-1/);
  assert.match(consolePage, /\[overflow-wrap:anywhere\]/);
  // Minor #5: inline update controls meet the touch-target floor at text-base.
  assert.match(consolePage, /<select[^>]*name="status"[\s\S]*?min-h-11/);
  assert.match(consolePage, /<textarea[^>]*name="admin_notes"[\s\S]*?min-h-11/);
  assert.match(consolePage, /<select[^>]*text-base/);
  assert.match(consolePage, /<textarea[^>]*text-base/);
});

test("reservations: NAME-01 compliance on all new files", () => {
  const files = [
    "lib/i18n.ts",
    "lib/reservation-email.ts",
    "components/exhibition-home-client.tsx",
    "components/product-story-client.tsx",
    "components/bag-drawer.tsx",
    "components/reservation-form-client.tsx",
    "app/[lang]/reserve/[slug]/page.tsx",
    "app/api/reservations/route.ts",
    "app/admin/(authed)/layout.tsx",
    "app/admin/(authed)/page.tsx",
    "app/admin/(authed)/reservations/page.tsx",
    "app/admin/api/reservations/[id]/route.ts",
    "app/admin/(authed)/settings/page.tsx",
  ];
  for (const file of files) {
    const code = stripComments(readSource(file));
    assert.doesNotMatch(code, FORBIDDEN_BRAND_RE, `${file} must not hardcode brand names (NAME-01)`);
  }
});
