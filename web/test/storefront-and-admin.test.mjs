import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_CARD_CHECKOUT_ENABLED,
  DEFAULT_LIT_CHROME_ENABLED,
  DEFAULT_STRIPE_FEE_BPS,
  DEFAULT_STRIPE_FEE_FIXED_CENTS,
  buildSocialProfileUrl,
  buildWhatsAppUrl,
  computeSavingsPercent,
  computeStripeFeeCents,
  formatCentsToDollarsInput,
  formatMoney,
  formatProductTitle,
  interpolateCopy,
  hasPieceCounterMentions,
  parseCardCheckoutEnabled,
  parseLitChromeEnabled,
  parseDollarsToCents,
  parseStripeFeeBps,
  parseStripeFeeFixedCents,
  sanitizeFramingCopy,
  sanitizeMetadataCopy,
  socialProfileHandle,
  stripParallelImportMentions,
  stripPieceCounterMentions,
} from "../lib/format.ts";
import {
  CSV_STOCK_CONFLICT_MODES,
  CSV_SYNC_MAX_BYTES,
  DEFAULT_CSV_STOCK_CONFLICT_MODE,
  buildCsvSyncPayload,
  catalogueProductFromOrderItem,
  coerceArtVariant,
  csvApiPath,
  normalizeCsvSyncReport,
  parseCsvSyncOptions,
  resolveSiteConfig,
  stripUtf8Bom,
} from "../lib/api.ts";
import {
  buildOrderEmailHtml,
  claimPaidOrderEmail,
  dispatchTransactionalEmail,
  escapeHtml,
  recordOrderEmailDelivery,
} from "../lib/email-receipt.ts";
import { buildOrderReceiptEmail } from "../lib/order-email.ts";
import {
  MAX_UPLOAD_BYTES,
  sniffImageMime,
  validateUploadImage,
} from "../lib/upload-validation.ts";
import {
  SETTING_VALUE_RULES,
  isValidEmailAddress,
  isValidHkPhoneNumber,
  validateSettingValue,
} from "../lib/settings-validation.ts";
import {
  PENDING_ATTEMPT_MAX_AGE_MS,
  PENDING_ATTEMPT_STORAGE_KEY,
  clearPendingAttemptKey,
  getOrCreatePendingAttemptKey,
  hasPendingAttemptForSlug,
  newIdempotencyKey,
  pendingAttemptFingerprint,
} from "../lib/recent-order.ts";
import {
  locales,
  resolveBilingualSiteCopy,
  resolveLocaleSiteCopy,
  t,
  ui,
} from "../lib/i18n.ts";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function listSourceFiles(dir, pattern = /\.(ts|tsx)$/) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listSourceFiles(full, pattern));
    } else if (entry.isFile() && pattern.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

/*
  NAME-01: forbidden white-label literals are assembled from fragments so this
  file never embeds the brand strings it scans for. That lets the scan cover
  `test/` alongside app/components/lib without tripping over its own source.
*/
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
// FPS-01 merchant ID, fragmented for the same self-scan-safe reason.
const FORBIDDEN_FPS_ID_RE = new RegExp(["10849", "201"].join(""));

test("white-label static scan: zero hardcoded brand or maker literals in web/{app,components,lib,test}", () => {
  const sourceDirs = ["app", "components", "lib"].map((d) => path.join(webRoot, d));
  const files = [
    ...sourceDirs.flatMap((dir) => listSourceFiles(dir)),
    ...listSourceFiles(path.join(webRoot, "test"), /\.(mjs|ts|tsx)$/),
  ];
  assert.ok(files.length >= 20, `expected >= 20 source files, got ${files.length}`);

  for (const file of files) {
    const rel = path.relative(webRoot, file);
    const code = stripComments(fs.readFileSync(file, "utf8"));
    assert.doesNotMatch(
      code,
      FORBIDDEN_BRAND_RE,
      `${rel} must not hardcode brand names (NAME-01)`,
    );
    assert.doesNotMatch(
      code,
      FORBIDDEN_FPS_ID_RE,
      `${rel} must not hardcode FPS merchant ID (FPS-01)`,
    );
  }
});

test("CART-01 terminology: UI uses Shopping Cart / Cart (購物車) and never Bag", () => {
  const i18nSource = fs.readFileSync(path.join(webRoot, "lib/i18n.ts"), "utf8");
  assert.match(i18nSource, /Shopping Cart/);
  assert.match(i18nSource, /Add to Cart/);
  assert.match(i18nSource, /購物車/);
  assert.match(i18nSource, /加入購物車/);
  assert.doesNotMatch(i18nSource, /Add to Bag|Collector's Bag|購物袋/);
});

test("W1-B foundation: exhibition, navigation and atmosphere labels exist in both locales", () => {
  const keys = [
    "defaultExhibitionTitle",
    "atmosphereDayShort",
    "atmosphereNightShort",
    "navCollection",
    "navOrderLookup",
    "navContact",
  ];
  for (const key of keys) {
    const map = ui[key];
    assert.ok(map, `ui.${key} must exist`);
    for (const locale of locales) {
      assert.equal(typeof map[locale], "string", `ui.${key}.${locale} must be a string`);
      assert.ok(map[locale].trim().length > 0, `ui.${key}.${locale} must not be empty`);
    }
  }
  // Locale-specific copy is the contract W1-C renders; keep it pinned.
  assert.equal(ui.defaultExhibitionTitle.en, "LIGHTING EXHIBITION");
  assert.equal(ui.defaultExhibitionTitle["zh-HK"], "建築燈飾典藏展");
  assert.equal(ui.atmosphereDayShort.en, "5500K");
  assert.equal(ui.atmosphereNightShort.en, "2700K");
  // LANG-01: the language switcher and the Contact nav render exactly these.
  assert.equal(ui.navContact.en, "Contact");
  assert.equal(ui.navContact["zh-HK"], "聯絡我們");
});

test("W1-B foundation: fluid Utopia tokens, touch hygiene and reel-x rail live in globals.css", () => {
  const css = fs.readFileSync(path.join(webRoot, "app/globals.css"), "utf8");
  for (const token of [
    "--space-page-x",
    "--space-section-y",
    "--text-hero",
    "--text-h1",
    "--text-h2",
  ]) {
    assert.match(
      css,
      new RegExp(`${token}:\\s*clamp\\(`),
      `${token} must be a viewport-fluid clamp()`,
    );
  }
  assert.match(css, /touch-action:\s*manipulation/);
  assert.match(css, /\.reel-x\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(css, /\.reel-x\s*\{[^}]*scroll-snap-type:\s*x mandatory/);
  assert.match(css, /\.reel-x\s*>\s*\*\s*\{[^}]*scroll-snap-align:\s*center/);
  assert.match(css, /\.reel-x::-webkit-scrollbar\s*\{\s*display:\s*none/);
  // The dual-atmosphere palette and intrinsic primitives must survive.
  assert.match(css, /:root\s*\{[\s\S]*?--surface-page:/);
  assert.match(css, /html\[data-atmosphere="night"\]\s*\{[\s\S]*?--surface-page:/);
  assert.match(css, /\.intrinsic-stack\s*\{/);
  assert.match(css, /\.intrinsic-stack-start\s*\{/);
  assert.match(css, /\.intrinsic-ghost\s*\{/);
  assert.match(css, /\.scroll-contain\s*\{/);
});

test("resolveSiteConfig: presence-wins settings overrides including FPS-01 keys", () => {
  const config = resolveSiteConfig({
    "brand.name": "KRONOS",
    "brand.name_native": "克羅諾斯",
    "site.url": "https://kronos.example",
    currency: "EUR",
    "contact.whatsapp": "",
    "payment.fps_id": "99887766",
    "payment.fps_account_name": "KRONOS HK LTD",
    "payment.fps_qr_url": "/uploads/fps-qr.png",
  });
  assert.equal(config.brandName, "KRONOS");
  assert.equal(config.brandNameNative, "克羅諾斯");
  assert.equal(config.siteUrl, "https://kronos.example");
  assert.equal(config.currency, "EUR");
  assert.equal(config.whatsappNumber, null);
  assert.equal(config.fpsId, "99887766");
  assert.equal(config.fpsAccountName, "KRONOS HK LTD");
  assert.equal(config.fpsQrUrl, "/uploads/fps-qr.png");
});

test("TRUST-03: no piece-count or edition counter survives in the storefront UI", () => {
  // The founder approved a numbering-free storefront: "Piece 12 of 16",
  // "Pieces 01–04 of 16", "編號 03 / 共 16 件" and the Open Edition fallback must
  // never be rendered again — not on a card, a PDP, the cart, the checkout or
  // the hero carousel.
  assert.equal(typeof ui.openEdition, "undefined");
  assert.equal(typeof ui.housePriceLabel, "undefined");

  const surfaces = [
    "components/exhibition-home-client.tsx",
    "components/product-story-client.tsx",
    "components/bag-drawer.tsx",
    "components/checkout-settlement-client.tsx",
    "components/lamp-stage.tsx",
    "app/[lang]/products/[slug]/page.tsx",
  ];
  for (const file of surfaces) {
    const code = stripComments(readSource(file));
    assert.doesNotMatch(
      code,
      /of \$\{total|共 \$\{|Piece \$\{|Pieces \$\{|Open Edition|常設單品/,
      `${file} must not render a piece-count badge`,
    );
    assert.doesNotMatch(
      code,
      /formatEditionBadge/,
      `${file} must not import the removed edition-badge formatter`,
    );
  }

  // The stage overlay that used to carry the badge is gone for good.
  const stage = stripComments(readSource("components/lamp-stage.tsx"));
  assert.doesNotMatch(stage, /badgeText/);
});

test("TRUST-03: parallel-import phrasing is stripped from any operator copy", () => {
  assert.equal(
    stripParallelImportMentions(
      "Parallel-import stock, tested with Type G plug for Hong Kong use.",
    ),
    "stock, tested with Type G plug for Hong Kong use.",
  );
  assert.equal(
    stripParallelImportMentions("香港平行進口貨品，已配備英規三腳插頭。"),
    "香港，已配備英規三腳插頭。",
  );
  // Clean copy is returned untouched.
  assert.equal(
    stripParallelImportMentions("Original Danish fixture with Type G plug."),
    "Original Danish fixture with Type G plug.",
  );
  // A string that was ONLY the disclaimer collapses to empty, so the PDP
  // renders no empty block.
  assert.equal(stripParallelImportMentions("Parallel Import"), "");
  assert.equal(stripParallelImportMentions("平行進口"), "");
});

test("CON-01: social handles resolve to canonical profile links, URLs pass through", () => {
  assert.equal(
    buildSocialProfileUrl("instagram", "@lamp.studio"),
    "https://www.instagram.com/lamp.studio",
  );
  assert.equal(
    buildSocialProfileUrl("facebook", "light.hk"),
    "https://www.facebook.com/light.hk",
  );
  assert.equal(
    buildSocialProfileUrl("carousell", "lightshop"),
    "https://www.carousell.com.hk/u/lightshop",
  );
  assert.equal(
    buildSocialProfileUrl("instagram", "https://www.instagram.com/light.hk/"),
    "https://www.instagram.com/light.hk/",
  );
  // Unconfigured / unusable values never produce a link.
  assert.equal(buildSocialProfileUrl("instagram", null), null);
  assert.equal(buildSocialProfileUrl("instagram", "   "), null);
  assert.equal(buildSocialProfileUrl("instagram", "javascript:alert(1)"), null);

  // Display handle: last path segment for a URL, bare handle otherwise.
  assert.equal(socialProfileHandle("https://www.instagram.com/light.hk/"), "light.hk");
  assert.equal(socialProfileHandle("@light.hk"), "light.hk");
  assert.equal(socialProfileHandle(""), "");
});

test("formatMoney and human dollar <-> integer cents conversions", () => {
  assert.equal(formatMoney(161500, "HKD"), "HK$1,615");
  assert.equal(formatMoney(714000, "HKD"), "HK$7,140");
  assert.equal(formatMoney(42550, "USD"), "$425.50");
  assert.equal(parseDollarsToCents("1615"), 161500);
  assert.equal(parseDollarsToCents("1,615.50"), 161550);
  assert.equal(parseDollarsToCents("-5"), null);
  assert.equal(formatCentsToDollarsInput(161500), "1615");
  assert.equal(formatCentsToDollarsInput(161550), "1615.50");
});

test("computeSavingsPercent: calculates showroom discount range accurately", () => {
  const savings = computeSavingsPercent(161500, 190000, 280000);
  assert.deepEqual(savings, { minPct: 15, maxPct: 42 });
  assert.equal(computeSavingsPercent(300000, 190000, 280000), null);
});

test("resolveSiteConfig: presence-wins settings overrides and white-label swap", () => {
  const config = resolveSiteConfig({
    "brand.name": "KRONOS",
    "brand.name_native": "克羅諾斯",
    "site.url": "https://kronos.example",
    currency: "EUR",
    "contact.whatsapp": "",
    "payment.fps_id": "",
  });
  assert.equal(config.brandName, "KRONOS");
  assert.equal(config.brandNameNative, "克羅諾斯");
  assert.equal(config.siteUrl, "https://kronos.example");
  assert.equal(config.currency, "EUR");
  assert.equal(config.whatsappNumber, null);
  assert.equal(config.fpsId, null);
});

test("CON-01: resolveSiteConfig exposes the four contact channels with env layering", () => {
  const config = resolveSiteConfig({
    "contact.email": "hello@lampstudio.example",
    "contact.facebook": "lampstudio",
    "contact.instagram": "",
    "contact.carousell": "https://www.carousell.com.hk/u/lampstudio/",
  });
  assert.equal(config.contactEmail, "hello@lampstudio.example");
  assert.equal(config.facebookUrl, "lampstudio");
  // An EMPTY override means "hidden": the env default must not leak back in.
  assert.equal(config.instagramUrl, null);
  assert.equal(
    config.carousellUrl,
    "https://www.carousell.com.hk/u/lampstudio/",
  );

  withEnv("NEXT_PUBLIC_CONTACT_EMAIL", "env@lampstudio.example", () => {
    assert.equal(resolveSiteConfig({}).contactEmail, "env@lampstudio.example");
    assert.equal(
      resolveSiteConfig({ "contact.email": "admin@lampstudio.example" })
        .contactEmail,
      "admin@lampstudio.example",
    );
    assert.equal(resolveSiteConfig({ "contact.email": "" }).contactEmail, null);
  });
  withEnv("NEXT_PUBLIC_FACEBOOK_URL", "https://facebook.com/envpage", () => {
    assert.equal(resolveSiteConfig({}).facebookUrl, "https://facebook.com/envpage");
  });
  withEnv("NEXT_PUBLIC_INSTAGRAM_URL", "@envpage", () => {
    assert.equal(resolveSiteConfig({}).instagramUrl, "@envpage");
  });
  withEnv("NEXT_PUBLIC_CAROUSELL_URL", "envshop", () => {
    assert.equal(resolveSiteConfig({}).carousellUrl, "envshop");
  });
  // Nothing configured anywhere -> null, never an inline literal.
  withEnv("NEXT_PUBLIC_CONTACT_EMAIL", undefined, () => {
    assert.equal(resolveSiteConfig({}).contactEmail, null);
  });
});

test("formatProductTitle & interpolateCopy & buildWhatsAppUrl", () => {
  assert.equal(
    formatProductTitle("Panthella 160", "Panthella 160 便攜檯燈", "米色", "zh-HK"),
    "Panthella 160 便攜檯燈（米色）",
  );
  assert.equal(
    formatProductTitle("Panthella 160", "Panthella 160 便攜檯燈", "Beige", "en"),
    "Panthella 160 (Beige)",
  );
  assert.equal(
    interpolateCopy("{pieces} pieces by {brand}", { brand: "KRONOS", pieces: 16 }),
    "16 pieces by KRONOS",
  );
  assert.equal(
    buildWhatsAppUrl("85291234567", "Hello KRONOS"),
    "https://wa.me/85291234567?text=Hello%20KRONOS",
  );
  assert.equal(buildWhatsAppUrl("", "Hello"), null);
});

test("buildOrderEmailHtml: escapes XSS in customer fields and localizes zh-HK status (EMAIL-01, LANG-01)", () => {
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  const receipt = buildOrderEmailHtml({
    orderCode: "ORD-100",
    status: "paid",
    paymentMethod: "fps",
    productTitle: "Panthella 160",
    productSlug: "panthella-160-v3-beige",
    quantity: 2,
    unitPriceCents: 161500,
    totalCents: 323000,
    currency: "HKD",
    fpsReference: '<script>alert("xss")</script>',
    expiresAt: "2026-10-16T12:00:00Z",
    createdAt: "2026-10-16T10:00:00Z",
    brandName: "KRONOS",
    siteUrl: "https://shop.example.com",
    locale: "zh-HK",
  });
  assert.doesNotMatch(receipt.html, /<script>/i);
  assert.match(receipt.html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  assert.match(receipt.html, /已付款 · 訂單已確認/);
  assert.match(receipt.html, /香港轉數快 \(FPS\)/);
});

// ---------------------------------------------------------------------------
// Bounded Task 2 — email receipt generation (EMAIL-01, findings G02/G15)
// ---------------------------------------------------------------------------

test("buildOrderEmailHtml: en multi-SKU paid receipt renders every line and the total (EMAIL-01)", () => {
  const receipt = buildOrderEmailHtml({
    orderCode: "ORD-200",
    status: "paid",
    paymentMethod: "card",
    productTitle: "Panthella 160",
    productSlug: "panthella-160-v3-beige",
    quantity: 1,
    unitPriceCents: 161500,
    totalCents: 232900,
    currency: "HKD",
    items: [
      {
        productTitle: "Panthella 160 (Beige)",
        productSlug: "panthella-160-v3-beige",
        quantity: 1,
        unitPriceCents: 161500,
        lineTotalCents: 161500,
      },
      {
        productTitle: "PH 3/2 Table (Chrome)",
        productSlug: "ph-3-2-table-chrome",
        quantity: 1,
        unitPriceCents: 71400,
        lineTotalCents: 71400,
      },
    ],
    expiresAt: "2026-10-16T12:00:00Z",
    createdAt: "2026-10-16T10:00:00Z",
    brandName: "KRONOS",
    siteUrl: "https://shop.example.com",
    locale: "en",
  });
  assert.match(receipt.subject, /Payment Confirmed & Collector Pass/);
  assert.match(receipt.html, /Panthella 160 \(Beige\) × 1/);
  assert.match(receipt.html, /PH 3\/2 Table \(Chrome\) × 1/);
  assert.match(receipt.html, /HK\$2,329/);
  assert.match(receipt.html, /\/en\/checkout\/ORD-200/);
});

test("buildOrderReceiptEmail: localizes product titles and status per order locale (G02, LANG-01)", () => {
  const catalogue = {
    total_pieces: 16,
    products: [
      {
        slug: "panthella-160-v3-beige",
        brand: "B",
        model: "Panthella 160",
        price_cents: 161500,
        family: "Portable",
        active: true,
        art_variant: "dome",
        art_hue: 38,
        image_day_url: "",
        image_lit_url: "",
        designer: "Verner Panton",
        design_year: "1971",
        dimensions: "H16cm",
        light_source: "LED",
        content: {
          en: { model_alt: "Panthella 160 Portable", colourway: "Beige" },
          "zh-HK": { model_alt: "Panthella 160 便攜檯燈", colourway: "米色" },
        },
        reference_price: null,
        pieces: [1, 2],
        units_in_drop: 2,
      },
    ],
  };
  const order = {
    order_code: "ORD-9",
    product_slug: "panthella-160-v3-beige",
    quantity: 1,
    unit_price_cents: 161500,
    total_cents: 161500,
    currency: "HKD",
    payment_method: "fps",
    status: "paid",
    fps_reference: "FPS-REF-1",
    expires_at: "2026-10-16T12:00:00Z",
    created_at: "2026-10-16T10:00:00Z",
    items: [
      {
        product_slug: "panthella-160-v3-beige",
        quantity: 1,
        unit_price_cents: 161500,
        line_total_cents: 161500,
      },
    ],
  };
  const brand = { brandName: "KRONOS", siteUrl: "https://shop.example.com" };
  const zh = buildOrderReceiptEmail(order, catalogue, brand, "zh-HK");
  assert.ok(zh.html.includes("Panthella 160 便攜檯燈（米色）"));
  assert.match(zh.html, /已付款 · 訂單已確認/);
  const en = buildOrderReceiptEmail(order, catalogue, brand, "en");
  // `model_alt` is the CJK-only title: English keeps the catalogue `model`.
  assert.match(en.html, /Panthella 160 \(Beige\)/);
  assert.match(en.html, /PAID/);
});

test("recordOrderEmailDelivery: posts the sent/error ledger payload to the Rust API (G02)", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response("{}", { status: 200 });
  };
  try {
    await recordOrderEmailDelivery("http://api:8080/", "ORD-1/2", {
      dispatched: true,
      transport: "smtp",
    });
    await recordOrderEmailDelivery("http://api:8080", "ORD-9", {
      dispatched: false,
      transport: "resend",
      detail: "Resend HTTP 500",
    });
    await recordOrderEmailDelivery("http://api:8080", "ORD-10", {
      dispatched: false,
      transport: "preview-only",
    });
    // The re-sent HOLD confirmation reports `kind: "reservation"` so the API
    // never stamps the PAID-email ledger for it (findings G02).
    await recordOrderEmailDelivery(
      "http://api:8080",
      "ORD-11",
      { dispatched: true, transport: "smtp" },
      "reservation",
    );
    await recordOrderEmailDelivery(
      "http://api:8080",
      "ORD-12",
      { dispatched: true, transport: "smtp" },
      "paid",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls.length, 5);
  assert.equal(
    calls[0].url,
    "http://api:8080/api/orders/ORD-1%2F2/email-delivery",
  );
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { sent: true, error: "" });
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    sent: false,
    error: "Resend HTTP 500",
  });
  assert.deepEqual(JSON.parse(calls[2].init.body), {
    sent: false,
    error: "Email transport not configured or failed",
  });
  assert.deepEqual(
    JSON.parse(calls[3].init.body),
    { sent: true, error: "", kind: "reservation" },
    "the kind rides along when the caller names the email",
  );
  assert.deepEqual(JSON.parse(calls[4].init.body), {
    sent: true,
    error: "",
    kind: "paid",
  });
});

test("claimPaidOrderEmail: only the atomic claim winner may send (G02)", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    // First call wins the claim, the duplicate loses it.
    return new Response(
      JSON.stringify({ ok: true, paid_email_sent: true, claimed: calls.length === 1 }),
      { status: 200 },
    );
  };
  try {
    assert.equal(await claimPaidOrderEmail("http://api:8080/", "ORD-7"), true);
    assert.equal(
      await claimPaidOrderEmail("http://api:8080", "ORD-7"),
      false,
      "a lost claim must stay silent (no second receipt)",
    );
    globalThis.fetch = async () => new Response("{}", { status: 503 });
    assert.equal(
      await claimPaidOrderEmail("http://api:8080", "ORD-7"),
      false,
      "an unreachable ledger must fail closed",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls.length, 2);
  assert.equal(
    calls[0].url,
    "http://api:8080/api/orders/ORD-7/email-delivery",
  );
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { claim: true, sent: false });
});

test("dispatchTransactionalEmail: Resend failure falls through to SMTP instead of giving up (G15)", async () => {
  const savedEnv = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 500 });
  process.env.RESEND_API_KEY = "test_key";
  // Local-only SMTP endpoint that refuses instantly: no external network.
  process.env.SMTP_HOST = "127.0.0.1";
  process.env.SMTP_PORT = "1";
  process.env.SMTP_USER = "user";
  process.env.SMTP_PASS = "pass";
  try {
    const result = await dispatchTransactionalEmail({
      to: "collector@example.com",
      subject: "S",
      html: "<p>h</p>",
      brandName: "KRONOS",
    });
    // The attempt REACHED the SMTP branch (transport "smtp") instead of
    // returning early with the Resend failure — the fallback ran.
    assert.equal(result.dispatched, false);
    assert.equal(result.transport, "smtp");
    assert.match(result.detail ?? "", /^Resend HTTP 500; /);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("dispatchTransactionalEmail: Resend-only failure is reported honestly when no SMTP fallback exists (G15)", async () => {
  const savedEnv = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 503 });
  process.env.RESEND_API_KEY = "test_key";
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_PORT;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  try {
    const result = await dispatchTransactionalEmail({
      to: "collector@example.com",
      subject: "S",
      html: "<p>h</p>",
      brandName: "KRONOS",
    });
    assert.equal(result.dispatched, false);
    assert.equal(result.transport, "resend");
    assert.equal(result.detail, "Resend HTTP 503");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

// ---------------------------------------------------------------------------
// Bounded Task 2 — upload magic-byte validation (findings G18)
// ---------------------------------------------------------------------------

function bytesOf(...parts) {
  return Buffer.concat(
    parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))),
  );
}

test("upload validation: magic bytes prove JPEG / PNG / WebP / AVIF and pick the canonical extension (G18)", () => {
  const jpeg = bytesOf([0xff, 0xd8, 0xff, 0xe0], "JFIF-payload");
  assert.deepEqual(validateUploadImage({ declaredType: "image/jpeg", bytes: jpeg }), {
    ok: true,
    mime: "image/jpeg",
    ext: ".jpg",
  });

  const png = bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "payload");
  assert.deepEqual(validateUploadImage({ declaredType: "image/png", bytes: png }), {
    ok: true,
    mime: "image/png",
    ext: ".png",
  });

  const webp = bytesOf("RIFF", [0, 0, 0, 0], "WEBPVP8 ");
  assert.deepEqual(validateUploadImage({ declaredType: "image/webp", bytes: webp }), {
    ok: true,
    mime: "image/webp",
    ext: ".webp",
  });

  for (const box of ["ftypavif", "ftypavis"]) {
    const avif = bytesOf([0, 0, 0, 24], box, [0, 0, 0, 0], "payload");
    assert.deepEqual(
      validateUploadImage({ declaredType: "image/avif", bytes: avif }),
      { ok: true, mime: "image/avif", ext: ".avif" },
      `AVIF box ${box} must be accepted`,
    );
    assert.equal(sniffImageMime(avif), "image/avif");
  }
});

test("upload validation: SVG, HTML, GIF and mismatched magic bytes are all rejected (G18)", () => {
  const svg = bytesOf('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.equal(validateUploadImage({ declaredType: "image/svg+xml", bytes: svg }).ok, false);
  assert.equal(validateUploadImage({ declaredType: "image/png", bytes: svg }).ok, false);

  const html = bytesOf("<!DOCTYPE html><html><body>phish</body></html>");
  assert.equal(validateUploadImage({ declaredType: "text/html", bytes: html }).ok, false);

  const gif = bytesOf("GIF89a", [0, 0, 0]);
  assert.equal(validateUploadImage({ declaredType: "image/gif", bytes: gif }).ok, false);
  assert.equal(validateUploadImage({ declaredType: "image/png", bytes: gif }).ok, false);

  // Real PNG bytes declared as JPEG: content and declaration must agree.
  const png = bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "x");
  const mismatch = validateUploadImage({ declaredType: "image/jpeg", bytes: png });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error, /does not match the declared type/);

  // A 4-byte PNG prefix is NOT the PNG signature — all 8 bytes must match.
  const fakePng = bytesOf([0x89, 0x50, 0x4e, 0x47], "JUNK-not-a-png");
  assert.equal(
    validateUploadImage({ declaredType: "image/png", bytes: fakePng }).ok,
    false,
    "a truncated PNG signature must be rejected",
  );

  // Generic ISO-BMFF brand boxes are NOT proof of AVIF content (strict
  // magic bytes): `mif1`/`miaf` may wrap non-AVIF media, `heic` is another
  // format entirely.
  for (const box of ["ftypmif1", "ftypmiaf", "ftypheic"]) {
    const bmff = bytesOf([0, 0, 0, 24], box, [0, 0, 0, 0], "payload");
    assert.equal(sniffImageMime(bmff), null, `box ${box} must be refused`);
    assert.equal(
      validateUploadImage({ declaredType: "image/avif", bytes: bmff }).ok,
      false,
      `box ${box} must not pass upload validation`,
    );
  }

  const empty = validateUploadImage({ declaredType: "image/jpeg", bytes: Buffer.alloc(0) });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /empty/);

  const oversized = validateUploadImage({
    declaredType: "image/jpeg",
    bytes: Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0xab),
  });
  assert.equal(oversized.ok, false);
  assert.match(oversized.error, /16MB/);
});

// ---------------------------------------------------------------------------
// Bounded Task 2 — settings save-time validation (findings G23)
// ---------------------------------------------------------------------------

test("settings validation: GA / WhatsApp / site URL formats are enforced when non-empty (G23)", () => {
  assert.deepEqual(validateSettingValue("analytics.ga_measurement_id", "G-ABC12345"), {
    ok: true,
  });
  assert.equal(validateSettingValue("analytics.ga_measurement_id", "  G-ABC12345  ").ok, true);
  assert.equal(validateSettingValue("analytics.ga_measurement_id", "G-abc").ok, false);
  assert.equal(validateSettingValue("analytics.ga_measurement_id", "UA-123456").ok, false);
  assert.equal(validateSettingValue("analytics.ga_measurement_id", "<script>" ).ok, false);
  // Empty = "clear the setting" — always allowed.
  assert.deepEqual(validateSettingValue("analytics.ga_measurement_id", ""), { ok: true });

  assert.equal(validateSettingValue("contact.whatsapp", "+852 9123-4567").ok, true);
  assert.equal(validateSettingValue("contact.whatsapp", "85291234567").ok, true);
  assert.equal(validateSettingValue("contact.whatsapp", "not-a-phone").ok, false);
  assert.equal(validateSettingValue("contact.whatsapp", "+1 (555) 000-1234").ok, false);
  // Digit boundaries: 7–15 actual digits (formatting spaces/dashes aside).
  assert.equal(validateSettingValue("contact.whatsapp", "1234567").ok, true, "7 digits is the minimum");
  assert.equal(validateSettingValue("contact.whatsapp", "  +12-34 567-890-12345  ").ok, true, "15 digits is the maximum");
  assert.equal(validateSettingValue("contact.whatsapp", "123456").ok, false, "6 digits is too short");
  assert.equal(validateSettingValue("contact.whatsapp", "+1234567890123456").ok, false, "16 digits is too long");
  assert.equal(validateSettingValue("contact.whatsapp", "+852-").ok, false, "punctuation is not a number");
  assert.equal(validateSettingValue("contact.whatsapp", "").ok, true);

  assert.equal(validateSettingValue("site.url", "https://shop.example.com").ok, true);
  assert.equal(validateSettingValue("site.url", "http://localhost:3002").ok, true);
  assert.equal(validateSettingValue("site.url", "  https://shop.example.com/path?q=1#frag  ").ok, true);
  assert.equal(validateSettingValue("site.url", "ftp://shop.example.com").ok, false);
  assert.equal(validateSettingValue("site.url", "javascript:alert(1)").ok, false);
  assert.equal(validateSettingValue("site.url", "https://").ok, false, "a hostname is required");
  assert.equal(validateSettingValue("site.url", "not a url").ok, false);
  assert.equal(validateSettingValue("site.url", "").ok, true);

  // Unlisted keys (e.g. brand.name) stay free-form.
  assert.deepEqual(validateSettingValue("brand.name", "anything at all"), { ok: true });
  assert.ok(SETTING_VALUE_RULES["site.url"] instanceof RegExp === false); // rules carry hint text
  assert.equal(typeof SETTING_VALUE_RULES["site.url"].hint, "string");
});

test("newIdempotencyKey: unique per pay attempt and API-safe (G01)", () => {
  const a = newIdempotencyKey();
  const b = newIdempotencyKey();
  assert.notEqual(a, b);
  assert.ok(a.length > 0 && a.length <= 128);
  assert.ok(!a.includes("\u0000"));
});

// ---------------------------------------------------------------------------
// Bounded Task 3 — durable pay-attempt identity across reload & tabs (G01)
// ---------------------------------------------------------------------------

/** Runs `fn` with a fresh in-memory `window.localStorage` fake. */
function withFakeStorage(fn) {
  const store = new Map();
  const fake = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  const originalWindow = globalThis.window;
  globalThis.window = { localStorage: fake };
  try {
    fn(store);
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
}

test("pendingAttemptFingerprint: identity is items + payment method + email only (G01)", () => {
  const items = [
    { slug: "a", quantity: 1 },
    { slug: "b", quantity: 2 },
  ];
  const base = pendingAttemptFingerprint(items, "card", " Ada@Example.com ");
  assert.equal(
    base,
    pendingAttemptFingerprint(
      [
        { slug: "b", quantity: 2 },
        { slug: "a", quantity: 1 },
      ],
      "card",
      "ada@example.com",
    ),
    "cart order and email casing must not change the attempt",
  );
  assert.notEqual(
    base,
    pendingAttemptFingerprint(items, "fps", "ada@example.com"),
    "a different payment method is a different attempt",
  );
  assert.notEqual(
    base,
    pendingAttemptFingerprint(items, "card", "other@example.com"),
    "a different email is a different attempt",
  );
  assert.notEqual(
    base,
    pendingAttemptFingerprint(
      [{ slug: "a", quantity: 1 }, { slug: "b", quantity: 3 }],
      "card",
      "ada@example.com",
    ),
    "different quantities are a different attempt",
  );
});

test("getOrCreatePendingAttemptKey: survives reload/tabs and retires on success (G01)", () => {
  withFakeStorage(() => {
    const fingerprint = pendingAttemptFingerprint(
      [{ slug: "a", quantity: 1 }],
      "card",
      "ada@example.com",
    );
    const key = getOrCreatePendingAttemptKey(fingerprint);
    assert.ok(key.length > 0 && key.length <= 128);
    assert.equal(
      getOrCreatePendingAttemptKey(fingerprint),
      key,
      "a refresh or a second TAB retrying the same cart must reuse the SAME key",
    );

    const otherFingerprint = pendingAttemptFingerprint(
      [{ slug: "a", quantity: 2 }],
      "card",
      "ada@example.com",
    );
    assert.notEqual(
      getOrCreatePendingAttemptKey(otherFingerprint),
      key,
      "a different cart is a different pay attempt",
    );

    clearPendingAttemptKey(fingerprint);
    assert.notEqual(
      getOrCreatePendingAttemptKey(fingerprint),
      key,
      "once the reservation succeeded the NEXT pay tap is a new order",
    );
    clearPendingAttemptKey(fingerprint);
  });
});

test("getOrCreatePendingAttemptKey: stale attempt identities expire after 30 minutes (G01)", () => {
  withFakeStorage((store) => {
    const fingerprint = "a x1|card|ada@example.com";
    const key = getOrCreatePendingAttemptKey(fingerprint);
    // Age the stored attempt past the TTL without sleeping.
    const raw = JSON.parse(store.get(PENDING_ATTEMPT_STORAGE_KEY));
    raw[fingerprint].created_at = new Date(
      Date.now() - PENDING_ATTEMPT_MAX_AGE_MS - 1000,
    ).toISOString();
    store.set(PENDING_ATTEMPT_STORAGE_KEY, JSON.stringify(raw));
    assert.notEqual(
      getOrCreatePendingAttemptKey(fingerprint),
      key,
      "an attempt older than the TTL is a NEW pay tap",
    );
  });
});

test("pendingAttemptFingerprint: `${slug}:` namespace prefix is order-insensitive (G01 recovery)", () => {
  const single = pendingAttemptFingerprint(
    [{ slug: "lamp-x", quantity: 1 }],
    "card",
    "ada@example.com",
  );
  assert.ok(
    single.startsWith("lamp-x:"),
    `single-SKU attempts live in their product namespace, got ${single}`,
  );
  const multi = pendingAttemptFingerprint(
    [
      { slug: "b", quantity: 2 },
      { slug: "a", quantity: 1 },
    ],
    "card",
    "ada@example.com",
  );
  assert.ok(
    multi.startsWith("a:"),
    "the sorted lead SKU is the namespace, cart order aside",
  );
});

test("hasPendingAttemptForSlug: a lost response on the last unit stays recoverable (G01)", () => {
  withFakeStorage((store) => {
    assert.equal(
      hasPendingAttemptForSlug("lamp-x"),
      false,
      "no attempt, no recovery affordance",
    );
    const fingerprint = pendingAttemptFingerprint(
      [{ slug: "lamp-x", quantity: 1 }],
      "card",
      "ada@example.com",
    );
    getOrCreatePendingAttemptKey(fingerprint);
    assert.equal(
      hasPendingAttemptForSlug("lamp-x"),
      true,
      "the replayable attempt opens the checkout even when stock reads 0",
    );
    assert.equal(
      hasPendingAttemptForSlug("lamp-y"),
      false,
      "another product's namespace must not match",
    );
    assert.equal(
      hasPendingAttemptForSlug("lamp"),
      false,
      "the prefix boundary is `${slug}:` — a slug that is only a PREFIX must not match",
    );

    // Expired attempts are invisible: recovery never replays a dead tap.
    const raw = JSON.parse(store.get(PENDING_ATTEMPT_STORAGE_KEY));
    raw[fingerprint].created_at = new Date(
      Date.now() - PENDING_ATTEMPT_MAX_AGE_MS - 1000,
    ).toISOString();
    store.set(PENDING_ATTEMPT_STORAGE_KEY, JSON.stringify(raw));
    assert.equal(hasPendingAttemptForSlug("lamp-x"), false);
  });
  // Storage failure / SSR: recovery is an affordance, never a blocker.
  assert.equal(hasPendingAttemptForSlug("lamp-x"), false);
});

// ---------------------------------------------------------------------------
// Bounded Task 2A — brand logo slot, 1-Click CSV bulk sync contract, Admin
// Studio concurrency guards and inactive-SKU checkout resilience
// (DATA-01 / ADMIN-01 / CART-01 / ENV-01)
// ---------------------------------------------------------------------------

function readSource(relativePath) {
  return fs.readFileSync(path.join(webRoot, relativePath), "utf8");
}

function withEnv(key, value, fn) {
  const saved = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
}

test("resolveSiteConfig: brand.logo_url is an env-overridable slot, empty override means no logo (ENV-01)", () => {
  // Presence wins: a stored override beats the bootstrap env default.
  withEnv("NEXT_PUBLIC_BRAND_LOGO_URL", "https://cdn.example/env-logo.png", () => {
    assert.equal(
      resolveSiteConfig({ "brand.logo_url": "/uploads/admin-logo.png" }).brandLogoUrl,
      "/uploads/admin-logo.png",
    );
    // No override -> env default.
    assert.equal(
      resolveSiteConfig({}).brandLogoUrl,
      "https://cdn.example/env-logo.png",
    );
    // An EMPTY override is an explicit "no logo": the header falls back to the
    // wordmark instead of leaking the env default back in.
    assert.equal(resolveSiteConfig({ "brand.logo_url": "" }).brandLogoUrl, null);
    assert.equal(
      resolveSiteConfig({ "brand.logo_url": "   " }).brandLogoUrl,
      null,
    );
  });
  // Nothing configured at all -> null, never an inline literal.
  withEnv("NEXT_PUBLIC_BRAND_LOGO_URL", undefined, () => {
    assert.equal(resolveSiteConfig({}).brandLogoUrl, null);
  });
});

test("site layout passes the resolved logo into the header slot (ENV-01)", () => {
  const layout = readSource("app/[lang]/layout.tsx");
  assert.match(layout, /brandLogoUrl=\{config\.brandLogoUrl\}/);
});

test("settings validation: brand.logo_url accepts upload paths and http(s) URLs only (ENV-01/G23)", () => {
  assert.ok(SETTING_VALUE_RULES["brand.logo_url"]);
  assert.equal(typeof SETTING_VALUE_RULES["brand.logo_url"].hint, "string");

  // Uploaded assets under the site's own tree.
  assert.equal(validateSettingValue("brand.logo_url", "/uploads/logo.png").ok, true);
  assert.equal(
    validateSettingValue("brand.logo_url", "/uploads/2026/brand-logo.webp").ok,
    true,
  );
  assert.equal(validateSettingValue("brand.logo_url", "  /uploads/logo.png  ").ok, true);
  // Absolute http(s) URLs.
  assert.equal(
    validateSettingValue("brand.logo_url", "https://cdn.example.com/logo.svg").ok,
    true,
  );
  assert.equal(
    validateSettingValue("brand.logo_url", "http://localhost:3002/logo.png").ok,
    true,
  );
  // Empty clears the override.
  assert.equal(validateSettingValue("brand.logo_url", "").ok, true);
  assert.equal(validateSettingValue("brand.logo_url", "   ").ok, true);

  // Refused: foreign schemes, protocol-relative hosts, bare filenames, markup.
  for (const bad of [
    "javascript:alert(1)",
    "data:image/svg+xml;base64,AAAA",
    "//evil.example/logo.png",
    "http:///logo.png",
    "logo.png",
    "/uploads/logo.png onerror=alert(1)",
    '/uploads/logo"onerror="alert(1)',
    "ftp://cdn.example.com/logo.png",
  ]) {
    assert.equal(
      validateSettingValue("brand.logo_url", bad).ok,
      false,
      `${bad} must be rejected`,
    );
  }
});

test("admin settings page exposes the brand.logo_url field with its own env fallback (ENV-01)", () => {
  const settings = readSource("app/admin/(authed)/settings/page.tsx");
  assert.match(settings, /key: "brand\.logo_url"/);
  assert.match(settings, /envVar: "NEXT_PUBLIC_BRAND_LOGO_URL"/);
});

// ---------------------------------------------------------------------------
// VAL-01 / CON-01 — checkout field validation and the five contact channels
// ---------------------------------------------------------------------------

test("VAL-01: email validation requires a real local@domain.tld address", () => {
  for (const good of [
    "a@b.co",
    "hello@lamp-studio.example",
    "collector.name+orders@mail.example.com",
    "  hello@lamp.hk  ",
  ]) {
    assert.equal(isValidEmailAddress(good), true, `${good} must be accepted`);
  }
  for (const bad of [
    "",
    "   ",
    "a@com",
    "hello@lamp",
    "hello@",
    "@lamp.hk",
    ".hello@lamp.hk",
    "hello.@lamp.hk",
    "hel..lo@lamp.hk",
    "hello@@lamp.hk",
    "hello lamp@lamp.hk",
    "hello@lamp..hk",
    "hello@.lamp.hk",
    "hello@lamp.hk.",
    "hello@-lamp.hk",
    "hello@lamp-.hk",
    "hello@lamp.h",
    "hello@lamp.h2",
  ]) {
    assert.equal(isValidEmailAddress(bad), false, `${bad} must be rejected`);
  }
});

test("VAL-01: HK phone validation needs 8 digits starting 2-9, +852 optional", () => {
  for (const good of [
    "91234567",
    "9123 4567",
    "+852 6123-4567",
    "2123 4567",
    "85291234567",
    "(852) 9123 4567",
    "  9123-4567  ",
  ]) {
    assert.equal(isValidHkPhoneNumber(good), true, `${good} must be accepted`);
  }
  for (const bad of [
    "",
    "a",
    "12345",
    "12345678",
    "01234567",
    "9123456",
    "912345678",
    "+852 1234 5678",
    "+1 (555) 000-1234",
    "9123 4567 ext 2",
  ]) {
    assert.equal(isValidHkPhoneNumber(bad), false, `${bad} must be rejected`);
  }
  // A genuine 8-digit landline starting with 852 keeps its leading 8.
  assert.equal(isValidHkPhoneNumber("8523 4567"), true);
});

test("CON-01: contact setting rules accept emails, profile URLs and clean handles (G23)", () => {
  assert.ok(SETTING_VALUE_RULES["contact.email"]);
  assert.equal(validateSettingValue("contact.email", "hello@lamp.hk").ok, true);
  assert.equal(validateSettingValue("contact.email", "  hello@lamp.hk  ").ok, true);
  assert.equal(validateSettingValue("contact.email", "a@com").ok, false);
  assert.equal(validateSettingValue("contact.email", "not-an-email").ok, false);
  // Empty = "clear the override", always allowed.
  assert.equal(validateSettingValue("contact.email", "").ok, true);

  for (const key of [
    "contact.facebook",
    "contact.instagram",
    "contact.carousell",
  ]) {
    assert.ok(SETTING_VALUE_RULES[key], `${key} must have a save-time rule`);
    assert.equal(typeof SETTING_VALUE_RULES[key].hint, "string");
    // Either a full http(s) URL ...
    assert.equal(
      validateSettingValue(key, "https://www.instagram.com/lamp.studio/").ok,
      true,
    );
    assert.equal(validateSettingValue(key, "http://localhost:3002/shop").ok, true);
    // ... or a clean handle.
    assert.equal(validateSettingValue(key, "@lamp.studio").ok, true);
    assert.equal(validateSettingValue(key, "lamp_studio-1").ok, true);
    assert.equal(validateSettingValue(key, "").ok, true);
    assert.equal(validateSettingValue(key, "   ").ok, true);

    for (const bad of [
      "javascript:alert(1)",
      "data:text/html;base64,AAAA",
      "https://",
      "//evil.example/shop",
      "lamp studio",
      "lamp/studio",
      "../shop",
      "shop?ref=1",
      "shop#top",
    ]) {
      assert.equal(
        validateSettingValue(key, bad).ok,
        false,
        `${key} must reject ${bad}`,
      );
    }

    assert.equal(
      validateSettingValue(key, "not a url").ok,
      false,
      `${key} must reject a value with whitespace`,
    );
  }
});

test("CON-01: admin settings page exposes the four contact channel fields", () => {
  const settings = readSource("app/admin/(authed)/settings/page.tsx");
  for (const [key, envVar] of [
    ["contact.email", "NEXT_PUBLIC_CONTACT_EMAIL"],
    ["contact.facebook", "NEXT_PUBLIC_FACEBOOK_URL"],
    ["contact.instagram", "NEXT_PUBLIC_INSTAGRAM_URL"],
    ["contact.carousell", "NEXT_PUBLIC_CAROUSELL_URL"],
  ]) {
    assert.match(
      settings,
      new RegExp(`key: "${key.replace(/\./g, "\\.")}"`),
      `${key} must appear in SETTING_DEFS`,
    );
    assert.match(
      settings,
      new RegExp(`envVar: "${envVar}"`),
      `${key} must document its ${envVar} fallback`,
    );
  }
});

// ---------------------------------------------------------------------------
// NAV-01 / HOME-01 — founder-approved navigation, contact page and homepage
// ---------------------------------------------------------------------------

test("NAV-01: Provenance leaves the header, Contact joins desktop and mobile navigation", () => {
  const header = stripComments(readSource("components/exhibition-header.tsx"));
  assert.doesNotMatch(header, /#provenance/, "the Provenance anchor must be gone");
  assert.doesNotMatch(header, /ui\.navProvenance/);

  // Both the desktop 3-zone nav and the mobile Tier 2 row link to the new page.
  const contactLinks = header.match(/href=\{`\/\$\{lang\}\/contact`\}/g) ?? [];
  assert.equal(contactLinks.length, 2, "desktop Zone 2 and mobile Tier 2 must both link to Contact");
  const orderLinks = header.match(/href=\{`\/\$\{lang\}\/orders`\}/g) ?? [];
  assert.equal(orderLinks.length, 2, "Order Lookup stays in both navigation tiers");

  // Mobile Tier 2 stays a three-item strip: Collection | Order Lookup | Contact.
  const tier2 = header.slice(
    header.indexOf("grid grid-cols-3 items-center divide-x"),
  );
  assert.match(tier2, /ui\.navCollection/);
  assert.match(tier2, /ui\.navOrderLookup/);
  assert.match(tier2, /ui\.navContact/);
  assert.equal(
    (tier2.match(/<Link\b/g) ?? []).length,
    3,
    "the mobile tier must hold exactly Collection, Order Lookup and Contact",
  );
  // Mobile-first: the primary navigation is never `hidden` without a counterpart.
  assert.match(header, /md:hidden/, "the mobile Tier 2 row must survive");
});

test("NAV-01: footer drops the operator link and the parallel-import disclosure", () => {
  const layout = stripComments(readSource("app/[lang]/layout.tsx"));
  assert.doesNotMatch(layout, /href="\/admin"/, "the storefront must not advertise the admin studio");
  assert.doesNotMatch(layout, /Studio Admin|後台管理/);
  assert.doesNotMatch(layout, /trust\.disclosure/, "no provenance disclaimer in the footer");
  assert.match(layout, /href=\{`\/\$\{locale\}\/orders`\}/);
  assert.match(layout, /href=\{`\/\$\{locale\}\/contact`\}/);
  assert.match(layout, /t\(ui\.navContact, locale\)/);
});

test("CON-01: /[lang]/contact renders all five channels from live SiteConfig", () => {
  const page = readSource("app/[lang]/contact/page.tsx");

  // Loaded from the live settings/config channel, not a hardcoded list.
  assert.match(page, /loadStorefrontData/);
  for (const label of [
    "contactFacebook",
    "contactInstagram",
    "contactCarousell",
    "contactWhatsapp",
    "contactEmail",
  ]) {
    assert.match(page, new RegExp(`ui\\.${label}`), `${label} must render`);
    const map = ui[label];
    assert.ok(map, `ui.${label} must exist`);
    for (const locale of locales) {
      assert.ok(
        typeof map[locale] === "string" && map[locale].trim() !== "",
        `ui.${label}.${locale} must be a non-empty string`,
      );
    }
  }

  // Links are built from the shared helpers, never concatenated ad hoc.
  assert.match(page, /buildSocialProfileUrl/);
  assert.match(page, /buildWhatsAppUrl/);
  assert.match(page, /isValidEmailAddress/);
  assert.match(page, /mailto:/);

  // Unset channels get clean bilingual fallback copy instead of a dead link.
  assert.match(page, /ui\.contactUnset/);
  assert.match(page, /channel\.href !== null/);

  // LANG-01 / mobile-first hygiene: one locale per route, no magic widths, no
  // horizontal-overflow masking.
  assert.match(page, /isLocale\(lang\)/);
  assert.match(page, /t\(ui\.navContact, locale\)/);
  assert.doesNotMatch(page, /w-\[\d/, "no hardcoded inline width");
  assert.doesNotMatch(page, /overflow-x-hidden/, "never mask horizontal overflow");
  assert.doesNotMatch(page, /<html|hidden md:flex/);
});

test("HOME-01: homepage drops the telemetry bar, hero chrome, badges and provenance panel", () => {
  const source = stripComments(readSource("components/exhibition-home-client.tsx"));

  // Removed content blocks.
  assert.doesNotMatch(source, /NUMBERED EDITION|AVAILABLE IN HK VAULT/);
  assert.doesNotMatch(source, /copy\.heroEyebrow|copy\.atmosphereCaption|copy\.piecesHeading/);
  assert.doesNotMatch(source, /CURATED EXHIBITION CATALOGUE/);
  assert.doesNotMatch(source, /All 5 portable colourways|橫向並列展示/);
  assert.doesNotMatch(source, /id="provenance"/);
  assert.doesNotMatch(source, /ui\.specDisclosure|ui\.conciergeCta/);

  // Removed carousel control strip (prev/next, pause, blueprint toggle, reel).
  assert.doesNotMatch(source, /heroCarousel/);
  assert.doesNotMatch(source, /reel-x|reel-\$\{|className="reel-/);
  assert.doesNotMatch(source, /stageModeScale|stageModeDay/);

  // Removed card furniture: edition badge, dimensions line, price label.
  assert.doesNotMatch(source, /badgeText|formatEditionBadge/);
  assert.doesNotMatch(source, /dimensionsText|product\.dimensions/);
  assert.doesNotMatch(source, /housePriceLabel|House Direct Price/);

  // The hero atmosphere toggle is gone; the only hero CTA left is the anchor.
  assert.equal(
    (source.match(/toggleLit/g) ?? []).length,
    0,
    "the duplicate Daylight/Nocturne hero button must be gone",
  );
  assert.match(source, /href="#collection"/);

  // The rotating stage is itself a link to the active product's PDP.
  assert.match(
    source,
    /<Link\s+href=\{`\/\$\{lang\}\/products\/\$\{activeHeroProduct\.slug\}`\}/,
  );

  // Subgrid cards keep their span aligned with their direct children count.
  assert.match(source, /row-span-5 grid grid-rows-subgrid/);
  assert.match(source, /row-span-4 grid grid-rows-subgrid/);

  // The laptop-only first-fold contract survives: the shipped Hero is centred
  // inside `100dvh - --header-height` at 1440x740 and 1440x900.
  assert.match(
    source,
    /lg:min-h-\[calc\(100dvh-var\(--header-height\)\)\]/,
  );
  assert.match(source, /lg:justify-center/);
  assert.match(source, /lg:flex-1 lg:min-h-0/);
  // ADMIN-01: a `lg:max-h` cap turned operator-edited hero copy (hero.lead /
  // drop.framing are configurable in the Site Copy Studio) into content that
  // overflowed the hero box onto the galleries. Longer copy must grow the Hero.
  assert.doesNotMatch(
    source,
    /lg:max-h-\[calc\(100dvh-var\(--header-height\)\)\]/,
    "the hero must not cap its height: operator copy is unbounded",
  );
});

test("TRUST-03 / VAL-01: PDP and cart drop the provenance block and validate checkout fields", () => {
  for (const file of [
    "components/product-story-client.tsx",
    "components/bag-drawer.tsx",
  ]) {
    const source = stripComments(readSource(file));

    // Email + phone are format-checked before any order is created.
    assert.match(source, /isValidEmailAddress\(customerEmail\)/, `${file} must validate email`);
    assert.match(source, /isValidHkPhoneNumber\(customerPhone\)/, `${file} must validate phone`);
    const emailCheck = source.indexOf("isValidEmailAddress(customerEmail)");
    const phoneCheck = source.indexOf("isValidHkPhoneNumber(customerPhone)");
    const reserve = source.indexOf('fetch("/api/orders/reserve"');
    assert.ok(
      emailCheck !== -1 && phoneCheck !== -1 && reserve !== -1 &&
        emailCheck < reserve && phoneCheck < reserve,
      `${file} must reject invalid details before reserving stock`,
    );

    // Bilingual, non-destructive error copy (fields are controlled state and
    // are never reset on a validation failure).
    assert.match(source, /電郵地址格式不正確/);
    assert.match(source, /email address looks incomplete/);
    assert.match(source, /電話號碼格式不正確/);
    assert.match(source, /phone number looks incomplete/);
    assert.doesNotMatch(source, /setCustomerEmail\(""\)|setCustomerPhone\(""\)/);

    // Delivery address is optional and labelled from the single shared copy
    // default, so the studio, the resolver and the JSX can never disagree.
    const addrId = file.includes("bag-drawer") ? 'id="bag-cust-addr"' : 'id="pdp-cust-addr"';
    const at = source.indexOf(addrId);
    assert.notEqual(at, -1, `${file} must render the delivery address field`);
    const label = source.slice(source.lastIndexOf("<label", at), at);
    assert.match(
      label,
      /ui\.checkoutFieldAddress/,
      `${file} address label must resolve ui.checkoutFieldAddress`,
    );
    const field = source.slice(at, source.indexOf("/>" , at));
    assert.doesNotMatch(field, /\brequired\b/, `${file} address field must not be required`);
  }

  // The "optional" contract lives in one place: the shared bilingual default.
  assert.match(ui.checkoutFieldAddress.en, /\(Optional\)/);
  assert.match(ui.checkoutFieldAddress["zh-HK"], /（選填）/);

  // The PDP no longer carries the disclosure block, the price label or the
  // electrical copy's parallel-import sentence.
  const pdp = stripComments(readSource("components/product-story-client.tsx"));
  assert.doesNotMatch(pdp, /copy\.disclosure|ui\.specDisclosure|Parallel-Import/);
  assert.doesNotMatch(pdp, /housePriceLabel|House Direct Price/);
  assert.match(pdp, /stripParallelImportMentions\(localeCopy\.electrical/);

  // The cart line items and the settlement page no longer show a badge.
  const drawer = stripComments(readSource("components/bag-drawer.tsx"));
  assert.doesNotMatch(drawer, /formatEditionBadge|it\.badge/);
  const settlement = stripComments(readSource("components/checkout-settlement-client.tsx"));
  assert.doesNotMatch(settlement, /formatEditionBadge|it\.badge/);
});

test("coerceArtVariant: only real silhouettes render, anything else falls back (MEDIA-01)", () => {
  for (const variant of ["dome", "shades", "shades-tall", "piano", "none"]) {
    assert.equal(coerceArtVariant(variant), variant);
  }
  assert.equal(coerceArtVariant("unknown-shape"), "dome");
  assert.equal(coerceArtVariant(""), "dome");
  assert.equal(coerceArtVariant(undefined), "dome");
  assert.equal(coerceArtVariant(null, "none"), "none");
});

test("catalogueProductFromOrderItem: deactivated SKU keeps its title/photo/stage on checkout (CART-01/DATA-01)", () => {
  const snapshot = {
    product_id: 7,
    product_slug: "ph-3-2-table-chrome",
    quantity: 2,
    unit_price_cents: 71400,
    line_total_cents: 142800,
    model: "PH 3/2 Table",
    brand: "Maker",
    image_day_url: "/uploads/ph-day.png",
    image_lit_url: "/uploads/ph-lit.png",
    art_variant: "shades",
    art_hue: 41,
    dimensions: "Ø 290 × H 320 mm",
  };
  const rebuilt = catalogueProductFromOrderItem(snapshot);
  assert.ok(rebuilt, "an enriched item must rebuild a renderable product");
  assert.equal(rebuilt.slug, "ph-3-2-table-chrome");
  assert.equal(rebuilt.model, "PH 3/2 Table");
  assert.equal(rebuilt.brand, "Maker");
  assert.equal(rebuilt.price_cents, 71400);
  assert.equal(rebuilt.image_day_url, "/uploads/ph-day.png");
  assert.equal(rebuilt.image_lit_url, "/uploads/ph-lit.png");
  assert.equal(rebuilt.art_variant, "shades");
  assert.equal(rebuilt.art_hue, 41);
  assert.equal(rebuilt.dimensions, "Ø 290 × H 320 mm");
  // The reconstructed snapshot is never presented as a buyable catalogue row.
  assert.equal(rebuilt.active, false);
  assert.deepEqual(rebuilt.pieces, []);

  // Bad/missing art config degrades to a safe render instead of undefined.
  const bare = catalogueProductFromOrderItem({
    ...snapshot,
    art_variant: "nonsense",
    art_hue: Number.NaN,
    image_day_url: undefined,
    image_lit_url: undefined,
    dimensions: undefined,
  });
  assert.equal(bare.art_variant, "dome");
  assert.equal(bare.art_hue, 38);
  assert.equal(bare.image_day_url, "");
  assert.equal(bare.dimensions, "");

  // Legacy orders written before item enrichment keep the slug fallback.
  assert.equal(
    catalogueProductFromOrderItem({
      product_id: 1,
      product_slug: "legacy",
      quantity: 1,
      unit_price_cents: 100,
      line_total_cents: 100,
    }),
    null,
  );
  assert.equal(catalogueProductFromOrderItem(null), null);
  assert.equal(catalogueProductFromOrderItem(undefined), null);
});

test("checkout surfaces render the enriched order snapshot, not a bare slug (CART-01)", () => {
  const page = readSource("app/[lang]/checkout/[code]/page.tsx");
  assert.match(page, /catalogueProductFromOrderItem/);
  const client = readSource("components/checkout-settlement-client.tsx");
  assert.match(client, /catalogueProductFromOrderItem/);
});

test("bag drawer sends the cart total the customer saw so a mid-checkout price change cannot charge a different amount (CART-01)", () => {
  const source = readSource("components/bag-drawer.tsx");
  assert.match(source, /expected_total_cents: payableTotalCents/);
  // The BFF must forward the same authoritative payable total to the Rust API,
  // otherwise the price/fee-change guard never runs server-side.
  const reserve = stripComments(readSource("app/api/orders/reserve/route.ts"));
  assert.match(reserve, /expected_total_cents: body\.expected_total_cents/);
});

test("PDP express checkout sends the total the collector saw, incl. the Stripe pass-through fee (CART-01)", () => {
  const source = stripComments(readSource("components/product-story-client.tsx"));
  assert.match(source, /expected_total_cents: payableTotalCents/);
  // `payableTotalCents` must be goods + Stripe fee, never the bare subtotal,
  // otherwise the PDP guard and the charge disagree for card payers.
  assert.match(source, /payableTotalCents = subtotalCents \+ stripeFeeCents/);
  // HK$1,000.00 goods at 3.4% + HK$2.35 -> true gross-up 103763, raw fee
  // 3763, rounded UP to HK$38.00 -> HK$1,038.00 payable.
  assert.equal(computeStripeFeeCents(100_000, "card", 340, 235), 3_800);
});

test("studio draft: four copy fields per locale are always sent so clearing a box deletes the DB row (ADMIN-01)", () => {
  const studio = stripComments(
    readSource("components/admin-product-studio-client.tsx"),
  );
  // No conditional trimming: every field is part of the payload, empty included.
  assert.doesNotMatch(studio, /if \(enModelAlt\.trim\(\)\)/);
  assert.doesNotMatch(studio, /if \(zhModelAlt\.trim\(\)\)/);
  for (const field of ["model_alt", "colourway", "heritage", "electrical"]) {
    assert.match(
      studio,
      new RegExp(`en: \\{[^}]*${field}: en`),
      `en ${field} must be sent unconditionally`,
    );
    assert.match(
      studio,
      new RegExp(`"zh-HK": \\{[^}]*${field}: zh`),
      `zh-HK ${field} must be sent unconditionally`,
    );
  }
});

test("studio stale-tab guard: version_hash is typed, drafted and sent as expected_version_hash (ADMIN-01)", () => {
  const studio = readSource("components/admin-product-studio-client.tsx");
  assert.match(studio, /version_hash\?: string/);
  assert.match(studio, /baseVersionHash/);
  assert.match(studio, /payload\.expected_version_hash = baseVersionHash/);
  // The saved row rebases the form so the next save is not a self-conflict.
  assert.match(studio, /setBaseVersionHash\(data\.version_hash \?\? ""\)/);
});

test("studio slug lock: read-only by default behind an explicit unlock toggle (ADMIN-01)", () => {
  const studio = readSource("components/admin-product-studio-client.tsx");
  assert.match(studio, /readOnly=\{!slugUnlocked\}/);
  assert.match(studio, /Unlock URL Slug/);
  assert.match(studio, /setSlugUnlocked/);
});

test("studio stage preview: art_variant = none renders an explicit CAD placeholder (MEDIA-01)", () => {
  const studio = readSource("components/admin-product-studio-client.tsx");
  assert.match(studio, /artVariant === "none"/);
  assert.match(studio, /1:10 CAD Schematic Disabled \(art_variant = none\)/);
});

test("CSV sync contract: endpoint paths per kind and phase (DATA-01)", () => {
  assert.equal(csvApiPath("products", "export"), "/api/admin/csv/products");
  assert.equal(
    csvApiPath("products", "preview"),
    "/api/admin/csv/products/preview",
  );
  assert.equal(csvApiPath("products", "commit"), "/api/admin/csv/products/commit");
  assert.equal(csvApiPath("site-content", "export"), "/api/admin/csv/site-content");
  assert.equal(
    csvApiPath("site-content", "commit"),
    "/api/admin/csv/site-content/commit",
  );
  assert.ok(CSV_SYNC_MAX_BYTES >= 1024 * 1024);
});

test("parseCsvSyncOptions: defaults are the safe ones and opt-ins are explicit (DATA-01)", () => {
  // `apply_delta` = the API's snapshot-aware mode: added stock applies, a
  // concurrent sale is never rewound.
  assert.equal(DEFAULT_CSV_STOCK_CONFLICT_MODE, "apply_delta");
  assert.deepEqual([...CSV_STOCK_CONFLICT_MODES], [
    "keep_db",
    "apply_delta",
    "force_override",
  ]);
  assert.equal(parseCsvSyncOptions(null).applyStock, false);
  assert.equal(parseCsvSyncOptions(undefined).allowSlugRename, false);
  assert.equal(parseCsvSyncOptions(null).stockConflictMode, "apply_delta");

  const untouched = new FormData();
  assert.deepEqual(parseCsvSyncOptions(untouched), {
    applyStock: false,
    stockConflictMode: "apply_delta",
    allowSlugRename: false,
  });

  // HTML checkboxes post "on"; JSON clients post booleans.
  const form = new FormData();
  form.append("apply_stock", "on");
  form.append("allow_slug_rename", "true");
  form.append("stock_conflict_mode", "force_override");
  assert.deepEqual(parseCsvSyncOptions(form), {
    applyStock: true,
    stockConflictMode: "force_override",
    allowSlugRename: true,
  });

  const jsonFlags = { apply_stock: true, allow_slug_rename: "1" };
  assert.deepEqual(
    parseCsvSyncOptions({ get: (name) => jsonFlags[name] }),
    {
      applyStock: true,
      stockConflictMode: "apply_delta",
      allowSlugRename: true,
    },
  );

  // Unchecked boxes and unknown modes never enable anything.
  const offFlags = {
    apply_stock: "off",
    allow_slug_rename: "no",
    stock_conflict_mode: "yolo",
  };
  assert.deepEqual(
    parseCsvSyncOptions({ get: (name) => offFlags[name] }),
    {
      applyStock: false,
      stockConflictMode: "apply_delta",
      allowSlugRename: false,
    },
  );
  for (const mode of CSV_STOCK_CONFLICT_MODES) {
    assert.equal(
      parseCsvSyncOptions({ get: () => mode }).stockConflictMode,
      mode,
    );
  }
});

test("buildCsvSyncPayload: strips only the leading BOM and forwards every option (DATA-01)", () => {
  const payload = buildCsvSyncPayload("\uFEFFslug,price_cents\nph-5,1615\n", {
    applyStock: false,
    stockConflictMode: "keep_db",
    allowSlugRename: false,
  });
  assert.equal(payload.csv, "slug,price_cents\nph-5,1615\n");
  assert.equal(payload.apply_stock, false);
  assert.equal(payload.stock_conflict_mode, "keep_db");
  assert.equal(payload.allow_slug_rename, false);
  // A BOM in the middle is data, not a header marker.
  assert.equal(stripUtf8Bom("a\uFEFFb"), "a\uFEFFb");
});

test("normalizeCsvSyncReport: renders the canonical diff and honours blocking errors (DATA-01)", () => {
  const report = normalizeCsvSyncReport({
    ok: true,
    dry_run: true,
    changes: [
      {
        row: "12",
        slug: "ph-5",
        field: "price_cents",
        before: "161500",
        after: "170000",
        action: "update",
      },
      {
        row: "13",
        slug: "ph-6",
        field: "model",
        before: "",
        after: "PH 6",
        action: "create",
      },
    ],
    errors: [],
    summary: { created: 1, updated: 1, unchanged: 0, errors: 0 },
  });
  assert.equal(report.ok, true);
  assert.equal(report.dryRun, true);
  assert.equal(report.changes.length, 2);
  assert.deepEqual(report.changes[0], {
    row: "12",
    slug: "ph-5",
    field: "price_cents",
    before: "161500",
    after: "170000",
    action: "update",
  });
  assert.deepEqual(report.summary, {
    created: 1,
    updated: 1,
    unchanged: 0,
    errors: 0,
  });

  // Any reported error makes the report NOT committable, even if the API said ok.
  const blocked = normalizeCsvSyncReport({
    ok: true,
    errors: [
      { row: 4, column: "price_cents", message: "price_cents must be an integer" },
      "unknown column 'foo'",
    ],
    changes: [
      { row: "4", slug: "ph-5", field: "price_cents", before: "1", after: "x" },
    ],
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.errors.length, 2);
  assert.equal(blocked.errors[0].message, "price_cents must be an integer");
  assert.equal(blocked.errors[0].row, "4");
  assert.equal(blocked.errors[0].column, "price_cents");
  assert.equal(blocked.errors[1].message, "unknown column 'foo'");
  assert.equal(blocked.errors[1].column, "");
  // Action + summary are derived when the API omits them.
  assert.equal(blocked.changes[0].action, "update");
  assert.equal(blocked.summary.updated, 1);
  assert.equal(blocked.summary.errors, 2);

  // Aliased field names still render (rows/diffs, column, from/to); with no
  // line number the identifier doubles as the row label.
  const aliased = normalizeCsvSyncReport({
    ok: true,
    rows: [{ slug: "ph-5", column: "model", from: "PH5", to: "PH 5" }],
  });
  assert.deepEqual(aliased.changes[0], {
    row: "",
    slug: "ph-5",
    field: "model",
    before: "PH5",
    after: "PH 5",
    action: "update",
  });

  // Garbage in never throws and never claims success.
  const empty = normalizeCsvSyncReport(null);
  assert.equal(empty.ok, false);
  assert.deepEqual(empty.changes, []);
  assert.deepEqual(empty.errors, []);
  assert.equal(normalizeCsvSyncReport({ ok: false }).ok, false);
});

test("CSV sync client: 1-click export, dry-run diff table, apply_stock default OFF and commit gate (DATA-01)", () => {
  const client = readSource("components/admin-csv-sync-client.tsx");
  assert.match(client, /href=\{`\/admin\/api\/csv\/\$\{mode\}`\}/);
  assert.match(client, /download/);
  assert.match(client, /useState\(false\)/);
  assert.match(client, /CSV_STOCK_CONFLICT_MODES\.map/);
  assert.match(client, /allow_slug_rename|allowSlugRename/);
  assert.match(client, /Before \(database\)/);
  assert.match(client, /After \(spreadsheet\)/);
  // Nothing can be committed that was not previewed exactly as uploaded.
  assert.match(
    client,
    /const canCommit = canPreview && report !== null && report\.ok/,
  );
  assert.match(client, /function invalidatePreview\(\)/);
});

test("CSV proxy route: session cookie, same-origin guard, XRW header and commit-only revalidation (DATA-01/G17)", () => {
  const route = readSource("app/admin/api/csv/[...slug]/route.ts");
  assert.match(route, /verifySameOriginRequest\(request\)/);
  assert.match(route, /verifyAdminSession\(\)/);
  assert.match(route, /getAdminCookie\(\)/);
  assert.match(route, /ADMIN_COOKIE_NAME/);
  assert.match(route, /\[XRW_HEADER\]: XRW_VALUE/);
  assert.match(route, /csvApiPath\(route\.kind, route\.phase\)/);
  // Only a COMMIT may revalidate the storefront.
  assert.match(route, /if \(ok && route\.phase === "commit"\)/);
  assert.match(route, /revalidatePath\("\/", "layout"\)/);
  // Byte-for-byte pass-through keeps the UTF-8 BOM Excel needs.
  assert.match(route, /new Response\(upstream\.body/);
  assert.match(route, /text\/csv; charset=utf-8/);
});

test("admin pages mount the CSV sync client for both products and site copy (DATA-01)", () => {
  assert.match(
    readSource("app/admin/(authed)/products/page.tsx"),
    /<AdminCsvSyncClient mode="products" \/>/,
  );
  assert.match(
    readSource("app/admin/(authed)/site-content/page.tsx"),
    /<AdminCsvSyncClient mode="site-content" \/>/,
  );
});

// ---------------------------------------------------------------------------
// Stage-2 red-team polish (2026-10-27): the eight hardening items that had to
// land before real-browser execution. Each test pins the DEFECT, not the
// implementation: the failure mode it prevents is named in the assertion.
// ---------------------------------------------------------------------------

test("Stage-2 #1: a failed photo URL never suppresses the next slide's valid photo (MEDIA-01)", () => {
  const stage = stripComments(readSource("components/lamp-stage.tsx"));
  // `onError` state is per-URL, so it must be cleared when the URL changes —
  // otherwise the Hero carousel's slide 2 inherits slide 1's broken image and
  // renders empty.
  assert.match(stage, /import \{ useEffect, useState, type CSSProperties \} from "react"/);
  assert.match(
    stage,
    /useEffect\(\(\) => \{\s*setDayImgFailed\(false\);\s*\}, \[imageDayUrl\]\)/,
    "day photo failure must reset when imageDayUrl changes",
  );
  assert.match(
    stage,
    /useEffect\(\(\) => \{\s*setLitImgFailed\(false\);\s*\}, \[imageLitUrl\]\)/,
    "lit photo failure must reset when imageLitUrl changes",
  );
});

test("Stage-2 #2: legacy meta.home copy can never leak piece counters or provenance (TRUST-03/DROP-01)", () => {
  // The gate itself.
  const fallback = "Clean exhibition copy.";
  const en = sanitizeMetadataCopy(
    "KRONOS curated designer homeware. The opening drop of designer lighting: 16 numbered pieces, the whole drop physically in Hong Kong.",
    fallback,
  );
  assert.doesNotMatch(en, /numbered|16/, "the piece counter must be stripped");
  assert.ok(en.length > fallback.length, "readable copy survives the strip");
  const zh = sanitizeMetadataCopy(
    "KRONOS 精選設計家居。設計燈飾首發登場，16 件編號作品，整批俱在香港。",
    fallback,
  );
  assert.doesNotMatch(zh, /16|件編號/, "the 件編號 counter must be stripped");
  assert.match(zh, /整批俱在香港/);
  // A provenance line is stripped, and copy that was ONLY a counter (or a
  // mangled fragment) falls back wholesale instead of being half-rendered.
  assert.equal(
    sanitizeMetadataCopy(
      "An independent parallel-import design house in Hong Kong. 16 numbered pieces.",
      fallback,
    ),
    "An independent design house in Hong Kong.",
  );
  for (const dirty of [
    "Parallel Import",
    "16 numbered pieces",
    "編號 01 至 16 · 共 16 件 · 平行進口貨品",
    "Edition of 16, pieces 01-04 available.",
    "",
  ]) {
    assert.equal(
      sanitizeMetadataCopy(dirty, fallback),
      fallback,
      `${JSON.stringify(dirty)} must fall back to clean copy`,
    );
  }
  // A counter in the MIDDLE of a template is never surgically rewired into a
  // mangled fragment ("… (Chrome). of the …"): the clean fallback wins.
  assert.equal(
    sanitizeMetadataCopy(
      "PH 2/1 Table (Chrome). A numbered piece of the KRONOS opening drop of designer lighting. KRONOS is an independent seller.",
      "PH 2/1 Table (Chrome) · KRONOS",
    ),
    "PH 2/1 Table (Chrome) · KRONOS",
  );
  // An adjective between the count and the participle is still a counter.
  assert.equal(
    stripPieceCounterMentions("An opening release of 16 individually numbered pieces."),
    "An opening release of.",
  );
  assert.equal(hasPieceCounterMentions("An opening release of 16 individually numbered pieces."), true);
  assert.equal(hasPieceCounterMentions("12 hand-numbered lamps, held in Hong Kong."), true);
  assert.equal(hasPieceCounterMentions("Two units in stock today."), false);

  // Clean copy is never rewritten, including a sentence that starts with "A".
  for (const clean of [
    "A curated designer homeware store in Hong Kong.",
    "The opening drop of designer lighting, held in Hong Kong.",
  ]) {
    assert.equal(sanitizeMetadataCopy(clean, fallback), clean);
  }

  // Wired into BOTH metadata surfaces, not just the home route.
  for (const file of ["app/[lang]/layout.tsx", "app/[lang]/products/[slug]/page.tsx"]) {
    const source = stripComments(readSource(file));
    assert.match(
      source,
      /sanitizeMetadataCopy\(/,
      `${file} must pass CMS metadata copy through the sanitizer`,
    );
  }
  const layout = stripComments(readSource("app/[lang]/layout.tsx"));
  assert.match(layout, /"meta\.home\.title"/);
  assert.match(layout, /"meta\.home\.description"/);

  // The hero/drop copy is sanitized on the SERVER before it is serialized into
  // the client component's props, so even the page source is counter-free.
  const homePage = stripComments(readSource("app/[lang]/page.tsx"));
  // The HEADLINE has its own gate + fallback (`ui.heroLeadFallback`); routing it
  // through `sanitizeFramingCopy` would replace an unsafe headline with the
  // PARAGRAPH default. The paragraph keeps the framing gate.
  assert.match(homePage, /heroLead: sanitizeHeroLeadCopy\(/);
  assert.match(homePage, /dropFraming: sanitizeFramingCopy\(/);

  // Framing sanitizer behaviour is shared, not duplicated in the component.
  const home = readSource("components/exhibition-home-client.tsx");
  assert.doesNotMatch(home, /function sanitizeFramingCopy/, "single-sourced in lib/format.ts");
  assert.match(home, /sanitizeFramingCopy/);
  assert.equal(
    sanitizeFramingCopy("16 numbered pieces of Danish architectural lighting.", "en"),
    "Authentic European lighting icons, curated in Hong Kong for direct local delivery.",
  );
  assert.equal(
    sanitizeFramingCopy("Sculptural light, held in Hong Kong.", "en"),
    "Sculptural light, held in Hong Kong.",
  );
  assert.equal(
    sanitizeFramingCopy("Parallel import, inspected in Hong Kong.", "en"),
    "Inspected in Hong Kong.",
  );
});

test("Stage-2 #3: the sitemap lists the contact page (and order lookup) per locale", () => {
  const sitemap = stripComments(readSource("app/sitemap.ts"));
  assert.match(sitemap, /const STATIC_PATHS = \["", "\/orders", "\/contact"\] as const/);
  // Every entry is still locale-prefixed and product URLs keep their shape.
  assert.match(sitemap, /`\$\{config\.siteUrl\}\/\$\{locale\}\$\{staticPath\}`/);
  assert.match(sitemap, /`\$\{config\.siteUrl\}\/\$\{locale\}\/products\/\$\{product\.slug\}`/);
  // Private settlement passes and the operator studio stay out of the sitemap.
  assert.doesNotMatch(sitemap, /checkout/);
  assert.doesNotMatch(sitemap, /admin/);
});

test("Stage-2 #4: the site-copy studio only offers live keys and no provenance labels (ADMIN-01)", () => {
  const page = stripComments(readSource("app/admin/(authed)/site-content/page.tsx"));
  // Retired rows are never given a form (no dead-end control).
  for (const retired of [
    "hero.eyebrow",
    "atmosphere.caption",
    "drop.piecesHeading",
    "trust.disclosure",
    "reference.pending",
    // Warranty sections were removed site-wide (Agentation 1793197570677).
    "warranty.pending",
  ]) {
    assert.doesNotMatch(
      page,
      new RegExp(`"${retired.replace(/\./g, "\\.")}"\\s*:`),
      `${retired} must not be an editable studio key`,
    );
  }
  // …but they are still disclosed as archived, read-only rows.
  assert.match(page, /Archived Keys/);
  // Every live key the storefront actually reads stays editable: 6 pre-existing
  // + 18 configurable copy keys + enquiry.messageTemplate = 25
  // (enquiry.messageTemplate is the PDP's live WhatsApp concierge template, so
  // it belongs here, not under archived rows).
  const liveKeys = [
    "hero.lead",
    "drop.framing",
    "footer.location",
    "meta.home.title",
    "meta.home.description",
    "meta.product.descriptionTemplate",
    "header.atmosphere.day",
    "header.atmosphere.night",
    "nav.backToCollection",
    "hero.cta",
    "gallery.ph.heading",
    "gallery.panthella.heading",
    "product.seriesModelsHeading",
    "product.colourwaysHeading",
    "product.heritageHeading",
    "delivery.note",
    "checkout.method.card",
    "checkout.method.fps",
    "checkout.field.name",
    "checkout.field.email",
    "checkout.field.phone",
    "checkout.field.address",
    "checkout.hold.title",
    "checkout.hold.subtitle",
    "checkout.summary.subtotal",
    "checkout.summary.stripeFee",
    "checkout.summary.stripeFeeWaived",
    "checkout.summary.total",
    "checkout.fee.notice",
    "enquiry.messageTemplate",
  ];
  for (const live of liveKeys) {
    assert.match(page, new RegExp(`"${live.replace(/\./g, "\\.")}"\\s*:`), `${live} must stay editable`);
  }
  assert.equal(
    liveKeys.length,
    30,
    "25 pre-existing live keys + 5 Stripe fee breakdown keys = 30 live keys",
  );

  // Clearing a field must fall back to the shipped default: the admin form
  // endpoint deletes the override row instead of storing an empty string, and
  // a 404 (row already absent) is success, not an error.
  const saveRoute = stripComments(readSource("app/admin/api/site-content/route.ts"));
  assert.match(saveRoute, /method: "DELETE"/);
  assert.match(
    saveRoute,
    /\/api\/admin\/site-content\/\$\{encodeURIComponent\(key\)\}\/\$\{encodeURIComponent\(locale\)\}/,
  );
  assert.match(saveRoute, /status !== 404/);

  // Whole-site warranty removal: no section, label or copy map survives.
  for (const file of [
    "lib/i18n.ts",
    "components/product-story-client.tsx",
    "app/[lang]/products/[slug]/page.tsx",
    "app/admin/(authed)/page.tsx",
  ]) {
    const source = stripComments(readSource(file));
    assert.doesNotMatch(source, /warranty/i, `${file} must not mention warranty`);
    assert.doesNotMatch(source, /specWarranty/, `${file} must not reference specWarranty`);
    assert.doesNotMatch(source, /Warranty statement/, `${file} must not label a warranty statement`);
  }

  // The old "Parallel-Import …" label wording is gone from the operator UI.
  assert.doesNotMatch(page, /Parallel-Import/);
  assert.doesNotMatch(readSource("app/admin/(authed)/page.tsx"), /Provenance disclosure/);
});

test("Round-2 Agentation: warranty sections removed and all 18 configurable copy keys are wired", () => {
  // -----------------------------------------------------------------------
  // 1. Warranty sections are gone site-wide (annotation 1793197570677).
  // -----------------------------------------------------------------------
  const pdpPage = stripComments(readSource("app/[lang]/products/[slug]/page.tsx"));
  assert.doesNotMatch(pdpPage, /warranty\.pending|warrantyPending/);
  const pdpClient = stripComments(readSource("components/product-story-client.tsx"));
  assert.doesNotMatch(pdpClient, /warrantyPending|specWarranty/);
  // The electrical <dl> is conditional on real electrical copy.
  assert.match(pdpClient, /\{electricalCopy !== "" && \(\s*<dl/);

  // -----------------------------------------------------------------------
  // 2. The resolver helpers: DB value per locale, ui.* default when unset.
  // -----------------------------------------------------------------------
  const fallback = { en: "Default EN", "zh-HK": "預設中文" };
  assert.deepEqual(resolveBilingualSiteCopy(undefined, "hero.cta", fallback), fallback);
  assert.deepEqual(resolveBilingualSiteCopy(null, "hero.cta", fallback), fallback);
  assert.deepEqual(resolveBilingualSiteCopy({}, "hero.cta", fallback), fallback);
  assert.deepEqual(
    resolveBilingualSiteCopy(
      { "hero.cta": { en: "  DB EN  ", "zh-HK": " 資料庫中文 " } },
      "hero.cta",
      fallback,
    ),
    { en: "DB EN", "zh-HK": "資料庫中文" },
  );
  // A blank locale falls back independently, never to the other locale.
  assert.deepEqual(
    resolveBilingualSiteCopy(
      { "hero.cta": { en: "DB EN", "zh-HK": "   " } },
      "hero.cta",
      fallback,
    ),
    { en: "DB EN", "zh-HK": fallback["zh-HK"] },
  );
  assert.equal(
    resolveLocaleSiteCopy(
      { "hero.cta": { en: "DB EN", "zh-HK": "資料庫中文" } },
      "hero.cta",
      fallback,
      "zh-HK",
    ),
    "資料庫中文",
  );
  assert.equal(
    resolveLocaleSiteCopy({}, "hero.cta", fallback, "en"),
    fallback.en,
  );

  // -----------------------------------------------------------------------
  // 3. Every configurable key is consumed by its storefront surface.
  // -----------------------------------------------------------------------
  const expectations = {
    "components/exhibition-header.tsx": [
      "header.atmosphere.day",
      "header.atmosphere.night",
    ],
    "components/exhibition-home-client.tsx": [
      "hero.cta",
      "gallery.ph.heading",
      "gallery.panthella.heading",
    ],
    "components/product-story-client.tsx": [
      "nav.backToCollection",
      "product.colourwaysHeading",
      "product.seriesModelsHeading",
      "product.heritageHeading",
      "delivery.note",
      "checkout.field.name",
      "checkout.field.email",
      "checkout.field.phone",
      "checkout.field.address",
    ],
    "components/bag-drawer.tsx": [
      "checkout.method.card",
      "checkout.method.fps",
      "checkout.field.name",
      "checkout.field.email",
      "checkout.field.phone",
      "checkout.field.address",
      "delivery.note",
    ],
    "components/checkout-settlement-client.tsx": [
      "nav.backToCollection",
      "checkout.hold.title",
      "checkout.hold.subtitle",
      "delivery.note",
    ],
    "app/[lang]/orders/page.tsx": ["nav.backToCollection"],
  };
  const consumed = new Set();
  for (const [file, keys] of Object.entries(expectations)) {
    const source = stripComments(readSource(file));
    for (const key of keys) {
      consumed.add(key);
      assert.ok(
        source.includes(`"${key}"`),
        `${file} must read configurable site copy key ${key}`,
      );
    }
    assert.match(
      source,
      /useStorefront\(\)/,
      `${file} must read siteContent from the storefront context`,
    );
  }
  assert.equal(consumed.size, 18, "all 18 configurable copy keys must be wired");

  // The 18 keys also live in `ui` as the single source of fallback defaults.
  for (const key of [
    "heroCta",
    "galleryPhHeading",
    "galleryPanthellaHeading",
    "checkoutMethodCard",
    "checkoutMethodFps",
    "checkoutFieldName",
    "checkoutFieldEmail",
    "checkoutFieldPhone",
    "checkoutFieldAddress",
    "checkoutHoldTitle",
    "checkoutHoldSubtitle",
  ]) {
    const map = ui[key];
    assert.ok(map, `ui.${key} must exist`);
    for (const locale of locales) {
      assert.ok(map[locale].trim().length > 0, `ui.${key}.${locale} must not be empty`);
    }
  }
});

test("Stage-2 #5: checkout receipt modal is localized and an empty address is explained, not blank", () => {
  const client = stripComments(readSource("components/checkout-settlement-client.tsx"));
  // LANG-01: the dialog name speaks the route's language.
  assert.match(
    client,
    /aria-label=\{\s*lang === "zh-HK" \? "電郵收據預覽" : "Email Receipt Preview",?\s*\}/,
  );
  assert.doesNotMatch(client, /aria-label="Sent Email Notification Preview"/);
  // VAL-02: optional delivery address + a localized concierge fallback.
  assert.match(client, /delivery_address\?: string \| null/);
  assert.match(client, /const deliveryAddress = \(order\.delivery_address \?\? ""\)\.trim\(\)/);
  assert.match(client, /"專人將透過 WhatsApp \/ 電話與你確認送遞地址"/);
  assert.match(
    client,
    /"Our concierge will confirm your delivery address via WhatsApp \/ phone"/,
  );
  // The route normalizes the field for both payload shapes.
  const page = stripComments(readSource("app/[lang]/checkout/[code]/page.tsx"));
  assert.match(page, /delivery_address: \(order\.delivery_address \?\? ""\)\.trim\(\)/);
  assert.match(page, /initialOrder=\{initialOrder\}/);
});

test("Stage-2 #6: vps.mjs applies migration 0009 on deploy AND on a database reset (OPS-01)", () => {
  const vps = fs.readFileSync(path.join(webRoot, "..", "scripts/vps.mjs"), "utf8");
  const migration = "api/migrations/0009_clean_parallel_import_copy.sql";
  assert.ok(vps.includes(migration), "the migration file must be referenced");
  // Deploy hook: piped into psql exactly like 0008, before the rebuild.
  const deployAt = vps.indexOf("migration 0009");
  assert.ok(deployAt > 0, "deploy must announce 0009");
  assert.ok(
    vps.indexOf(migration, deployAt) > deployAt,
    "0009 must be applied by the post-receive deploy hook",
  );
  // Reset: the same idempotent file is part of the reset session's SQL.
  assert.match(
    vps,
    /const copyCleanupMigration = fs\.readFileSync\(\s*path\.join\(repoRoot, "api\/migrations\/0009_clean_parallel_import_copy\.sql"\),\s*"utf8",?\s*\)/,
  );
  assert.match(vps, /const sql = \[\s*copyCleanupMigration,/);
});

// ---------------------------------------------------------------------------
// PAY-FEE-01 — Stripe commission pass-through (pure integer fee math)
// ---------------------------------------------------------------------------

test("parseStripeFeeBps: explicit OFF, valid bps, bounds and fallback layering (PAY-FEE-01)", () => {
  assert.equal(DEFAULT_STRIPE_FEE_BPS, 340);
  assert.equal(parseStripeFeeBps(null), 340);
  assert.equal(parseStripeFeeBps(undefined), 340);
  // An EMPTY override is an explicit OFF state, not the env fallback.
  assert.equal(parseStripeFeeBps(""), 0);
  assert.equal(parseStripeFeeBps("   "), 0);
  assert.equal(parseStripeFeeBps("3.4"), 340);
  assert.equal(parseStripeFeeBps("3.40"), 340);
  assert.equal(parseStripeFeeBps(" 3.4 "), 340);
  assert.equal(parseStripeFeeBps("0"), 0);
  assert.equal(parseStripeFeeBps("0.1"), 10);
  assert.equal(parseStripeFeeBps("0.01"), 1);
  assert.equal(parseStripeFeeBps("50"), 5000);
  // Out of the accepted 0..=5000 bps range falls back (50.01% > 50%).
  assert.equal(parseStripeFeeBps("50.01"), 340);
  assert.equal(parseStripeFeeBps("51"), 340);
  // Malformed values never reach the live config.
  assert.equal(parseStripeFeeBps("abc"), 340);
  assert.equal(parseStripeFeeBps("3.456"), 340);
  assert.equal(parseStripeFeeBps("-1"), 340);
  // A caller-specific fallback wins over the shipped default.
  assert.equal(parseStripeFeeBps(null, 500), 500);
  assert.equal(parseStripeFeeBps("nonsense", 500), 500);
  assert.equal(parseStripeFeeBps("", 500), 0);
});

test("parseStripeFeeFixedCents: explicit OFF, valid dollars, bounds and fallback layering (PAY-FEE-01)", () => {
  assert.equal(DEFAULT_STRIPE_FEE_FIXED_CENTS, 235);
  assert.equal(parseStripeFeeFixedCents(null), 235);
  assert.equal(parseStripeFeeFixedCents(undefined), 235);
  assert.equal(parseStripeFeeFixedCents(""), 0);
  assert.equal(parseStripeFeeFixedCents("   "), 0);
  assert.equal(parseStripeFeeFixedCents("2.35"), 235);
  assert.equal(parseStripeFeeFixedCents("2.3"), 230);
  assert.equal(parseStripeFeeFixedCents("2"), 200);
  assert.equal(parseStripeFeeFixedCents("0"), 0);
  assert.equal(parseStripeFeeFixedCents("10000"), 1_000_000);
  assert.equal(parseStripeFeeFixedCents("10000.01"), 235);
  assert.equal(parseStripeFeeFixedCents("2.345"), 235);
  assert.equal(parseStripeFeeFixedCents("-2.35"), 235);
  assert.equal(parseStripeFeeFixedCents("abc"), 235);
  assert.equal(parseStripeFeeFixedCents(null, 100), 100);
  assert.equal(parseStripeFeeFixedCents("bad", 100), 100);
  assert.equal(parseStripeFeeFixedCents("", 100), 0);
});

test("computeStripeFeeCents: Option A true gross-up + round up to the nearest whole dollar (PAY-FEE-01)", () => {
  // HK$1,615 goods -> gross = ceil((161500 + 235) * 10000 / 9660) = 167428,
  // raw fee = 5928 -> rounded up to HK$60.00 (6000 cents).
  assert.equal(computeStripeFeeCents(161500, "card"), 6000);
  assert.equal(computeStripeFeeCents(71400, "card"), 2800);
  // Multi-item cart + whole-dollar rounding stay exact (no float drift).
  assert.equal(
    computeStripeFeeCents(161500 + 71400, "card"),
    computeStripeFeeCents(232900, "card"),
  );
  // HK FPS incurs zero card commission.
  assert.equal(computeStripeFeeCents(161500, "fps"), 0);
  assert.equal(computeStripeFeeCents(161500, "FPS"), 0);
  // Zero / negative subtotals never produce a fee.
  assert.equal(computeStripeFeeCents(0, "card"), 0);
  assert.equal(computeStripeFeeCents(-500, "card"), 0);
  // Explicit OFF config (both components zero) produces no fee.
  assert.equal(computeStripeFeeCents(161500, "card", 0, 0), 0);
  // An unrepresentable percentage is refused rather than divided by zero.
  assert.equal(computeStripeFeeCents(161500, "card", 10000, 0), 0);
  // Custom config: 1% + HK$0.00 on HK$100.00 -> gross ceil(10000*10000/9900)=10102,
  // raw fee 102 -> rounded up to HK$2.00.
  assert.equal(computeStripeFeeCents(10000, "card", 100, 0), 200);
  // Integer inputs are truncated, never rounded through a float.
  assert.equal(computeStripeFeeCents(161500.9, "card"), 6000);
});

test("resolveSiteConfig: Stripe fee keys layer override > env > shipped default (PAY-FEE-01)", () => {
  // No env, no override -> shipped defaults.
  withEnv("NEXT_PUBLIC_STRIPE_FEE_PERCENT", undefined, () => {
    withEnv("NEXT_PUBLIC_STRIPE_FEE_FIXED", undefined, () => {
      const config = resolveSiteConfig({});
      assert.equal(config.stripeFeeBps, DEFAULT_STRIPE_FEE_BPS);
      assert.equal(config.stripeFeeFixedCents, DEFAULT_STRIPE_FEE_FIXED_CENTS);
    });
  });

  // Env defaults apply when the key is absent.
  withEnv("NEXT_PUBLIC_STRIPE_FEE_PERCENT", "2.9", () => {
    withEnv("NEXT_PUBLIC_STRIPE_FEE_FIXED", "1.50", () => {
      const config = resolveSiteConfig({});
      assert.equal(config.stripeFeeBps, 290);
      assert.equal(config.stripeFeeFixedCents, 150);
      // Admin override wins over the env default.
      const overridden = resolveSiteConfig({
        "payment.stripe_fee_percent": "4.2",
        "payment.stripe_fee_fixed": "3.25",
      });
      assert.equal(overridden.stripeFeeBps, 420);
      assert.equal(overridden.stripeFeeFixedCents, 325);
      // An EMPTY override is an explicit OFF state, NOT an env fallback.
      const off = resolveSiteConfig({
        "payment.stripe_fee_percent": "",
        "payment.stripe_fee_fixed": "",
      });
      assert.equal(off.stripeFeeBps, 0);
      assert.equal(off.stripeFeeFixedCents, 0);
      // Malformed overrides fall back to the env default, never to NaN.
      const malformed = resolveSiteConfig({
        "payment.stripe_fee_percent": "nonsense",
        "payment.stripe_fee_fixed": "-5",
      });
      assert.equal(malformed.stripeFeeBps, 290);
      assert.equal(malformed.stripeFeeFixedCents, 150);
    });
  });
});

test("validateSettingValue: Stripe fee settings accept 0..50% / 0..10000 dollars with 2 decimals (PAY-FEE-01)", () => {
  for (const good of ["0", "3.4", "3.40", "0.01", "50", "50.00", " 3.4 "]) {
    assert.equal(
      validateSettingValue("payment.stripe_fee_percent", good).ok,
      true,
      `payment.stripe_fee_percent must accept ${JSON.stringify(good)}`,
    );
  }
  for (const bad of ["50.01", "51", "-1", "3.456", "abc", "3,4", "+3.4"]) {
    assert.equal(
      validateSettingValue("payment.stripe_fee_percent", bad).ok,
      false,
      `payment.stripe_fee_percent must reject ${JSON.stringify(bad)}`,
    );
  }
  for (const good of ["0", "2.35", "2.3", "10000", "10000.00", " 2.35 "]) {
    assert.equal(
      validateSettingValue("payment.stripe_fee_fixed", good).ok,
      true,
      `payment.stripe_fee_fixed must accept ${JSON.stringify(good)}`,
    );
  }
  for (const bad of ["10000.01", "-2.35", "2.345", "abc", "2,35", "+2.35"]) {
    assert.equal(
      validateSettingValue("payment.stripe_fee_fixed", bad).ok,
      false,
      `payment.stripe_fee_fixed must reject ${JSON.stringify(bad)}`,
    );
  }
  // Empty means "clear the override" and always passes.
  assert.equal(validateSettingValue("payment.stripe_fee_percent", "").ok, true);
  assert.equal(validateSettingValue("payment.stripe_fee_percent", "   ").ok, true);
  assert.equal(validateSettingValue("payment.stripe_fee_fixed", "").ok, true);
  assert.equal(validateSettingValue("payment.stripe_fee_fixed", "   ").ok, true);
});

test("buildOrderEmailHtml: renders Subtotal + Stripe fee + Total Payable, including site-copy overrides (PAY-FEE-01)", () => {
  const base = {
    orderCode: "ORD-FEE-1",
    status: "paid",
    paymentMethod: "card",
    productTitle: "Panthella 160",
    productSlug: "panthella-160-v3-beige",
    quantity: 1,
    unitPriceCents: 161500,
    subtotalCents: 161500,
    paymentFeeCents: 6000,
    totalCents: 167500,
    currency: "HKD",
    expiresAt: "2026-10-16T12:00:00Z",
    createdAt: "2026-10-16T10:00:00Z",
    brandName: "KRONOS",
    siteUrl: "https://shop.example.com",
    locale: "en",
  };
  const card = buildOrderEmailHtml(base);
  assert.match(card.html, /Subtotal \(Excl\. Stripe Fee\)/);
  assert.match(card.html, /Stripe Card Processing Fee/);
  assert.match(card.html, /HK\$1,615/);
  assert.match(card.html, /\+HK\$60/);
  assert.match(card.html, /Total Payable/);
  assert.match(card.html, /HK\$1,675/);

  // FPS never charges the card commission and says so explicitly.
  const fps = buildOrderEmailHtml({
    ...base,
    orderCode: "ORD-FEE-2",
    paymentMethod: "fps",
    paymentFeeCents: 0,
    totalCents: 161500,
  });
  assert.match(fps.html, /Waived \(HK\$0 via FPS\)/);
  assert.doesNotMatch(fps.html, /\+HK\$0/);

  // zh-HK labels are fully localized.
  const zh = buildOrderEmailHtml({ ...base, locale: "zh-HK" });
  assert.match(zh.html, /作品小計（未含手續費）/);
  assert.match(zh.html, /Stripe 信用卡手續費/);
  assert.match(zh.html, /應付總額/);
  assert.match(zh.html, /\+HK\$60/);

  // Operator site-copy overrides replace the shipped labels everywhere.
  const overridden = buildOrderEmailHtml({
    ...base,
    siteContent: {
      "checkout.summary.subtotal": { en: "Goods only", "zh-HK": "貨品金額" },
      "checkout.summary.stripeFee": {
        en: "Gateway Commission",
        "zh-HK": "閘道佣金",
      },
      "checkout.summary.total": { en: "Amount Due", "zh-HK": "應繳金額" },
    },
  });
  assert.match(overridden.html, /Goods only/);
  assert.match(overridden.html, /Gateway Commission/);
  assert.match(overridden.html, /Amount Due/);
  assert.doesNotMatch(overridden.html, /Subtotal \(Excl\. Stripe Fee\)/);

  // Legacy payloads without the split derive subtotal = total - fee.
  const legacy = buildOrderEmailHtml({
    ...base,
    subtotalCents: undefined,
    paymentFeeCents: 6000,
    totalCents: 167500,
  });
  assert.match(legacy.html, /HK\$1,615/);
  assert.match(legacy.html, /\+HK\$60/);
});

test("buildOrderReceiptEmail: forwards subtotal/fee/siteContent into the rendered receipt (PAY-FEE-01)", () => {
  const catalogue = {
    total_pieces: 16,
    products: [
      {
        slug: "panthella-160-v3-beige",
        brand: "B",
        model: "Panthella 160",
        price_cents: 161500,
        family: "Portable",
        active: true,
        art_variant: "dome",
        art_hue: 38,
        image_day_url: "",
        image_lit_url: "",
        designer: "Verner Panton",
        design_year: "1971",
        dimensions: "H16cm",
        light_source: "LED",
        content: {
          en: { model_alt: "Panthella 160 Portable", colourway: "Beige" },
          "zh-HK": { model_alt: "Panthella 160 便攜檯燈", colourway: "米色" },
        },
        reference_price: null,
        pieces: [1, 2],
        units_in_drop: 2,
      },
    ],
  };
  const order = {
    order_code: "ORD-FEE-R",
    product_slug: "panthella-160-v3-beige",
    quantity: 1,
    unit_price_cents: 161500,
    subtotal_cents: 161500,
    payment_fee_cents: 6000,
    total_cents: 167500,
    currency: "HKD",
    payment_method: "card",
    status: "paid",
    fps_reference: "",
    expires_at: "2026-10-16T12:00:00Z",
    created_at: "2026-10-16T10:00:00Z",
    items: [
      {
        product_slug: "panthella-160-v3-beige",
        quantity: 1,
        unit_price_cents: 161500,
        line_total_cents: 161500,
      },
    ],
  };
  const brand = { brandName: "KRONOS", siteUrl: "https://shop.example.com" };
  const plain = buildOrderReceiptEmail(order, catalogue, brand, "en");
  assert.match(plain.html, /Subtotal \(Excl\. Stripe Fee\)/);
  assert.match(plain.html, /\+HK\$60/);
  assert.match(plain.html, /Total Payable/);

  const overridden = buildOrderReceiptEmail(order, catalogue, brand, "en", {
    siteContent: {
      "checkout.summary.stripeFee": { en: "Card Commission", "zh-HK": "信用卡佣金" },
    },
  });
  assert.match(overridden.html, /Card Commission/);
  assert.doesNotMatch(overridden.html, /Stripe Card Processing Fee/);
});

test("email receipt: a card settlement with the fee turned OFF shows HK$0, never the FPS 'Waived' copy (PAY-FEE-01)", () => {
  const base = {
    orderCode: "ORD-FEE-OFF",
    status: "paid",
    paymentMethod: "card",
    productTitle: "Panthella 160",
    productSlug: "panthella-160-v3-beige",
    quantity: 1,
    unitPriceCents: 161500,
    subtotalCents: 161500,
    // Operator turned Stripe commission OFF in /admin/settings.
    paymentFeeCents: 0,
    totalCents: 161500,
    currency: "HKD",
    expiresAt: "2026-10-16T12:00:00Z",
    createdAt: "2026-10-16T10:00:00Z",
    brandName: "KRONOS",
    siteUrl: "https://shop.example.com",
    locale: "en",
  };
  const cardOff = buildOrderEmailHtml({ ...base, orderCode: "ORD-FEE-OFF-1" });
  assert.match(cardOff.html, /Stripe Card Processing Fee/);
  assert.match(cardOff.html, /HK\$0/);
  assert.doesNotMatch(
    cardOff.html,
    /Waived \(HK\$0 via FPS\)/,
    "a zero card commission is HK$0 — the FPS waiver wording would be a lie",
  );
  assert.doesNotMatch(cardOff.html, /\+HK\$0/);

  // zh-HK must not leak the FPS waiver label either.
  const zhCardOff = buildOrderEmailHtml({
    ...base,
    orderCode: "ORD-FEE-OFF-2",
    locale: "zh-HK",
  });
  assert.match(zhCardOff.html, /Stripe 信用卡手續費/);
  assert.doesNotMatch(zhCardOff.html, /免手續費（轉數快 HK\$0）/);

  // FPS still says waived, and a configured card fee still passes through.
  const fps = buildOrderEmailHtml({
    ...base,
    orderCode: "ORD-FEE-OFF-3",
    paymentMethod: "fps",
  });
  assert.match(fps.html, /Waived \(HK\$0 via FPS\)/);
  const cardCharged = buildOrderEmailHtml({
    ...base,
    orderCode: "ORD-FEE-OFF-4",
    paymentFeeCents: 6000,
    totalCents: 167500,
  });
  assert.match(cardCharged.html, /\+HK\$60/);
});

test("cart/PDP/checkout disclose the commission only when one is configured (PAY-FEE-01, honest fee-off)", () => {
  for (const file of [
    "components/bag-drawer.tsx",
    "components/product-story-client.tsx",
  ]) {
    const source = stripComments(readSource(file));
    // The disclosure depends on the CONFIGURED card fee, not on the method the
    // shopper happens to have selected, so a fee-off setting hides it entirely.
    assert.match(
      source,
      /const cardFeePreviewCents = computeStripeFeeCents\(\s*subtotalCents,\s*"card",\s*stripeFeeBps,\s*stripeFeeFixedCents,?\s*\)/,
      `${file} must preview the configured card commission`,
    );
    assert.match(
      source,
      /\{cardEnabled && cardFeePreviewCents > 0 && \(/,
      `${file} must render checkout.fee.notice only when Card is offered and a fee exists`,
    );
    // FPS is the only method that may claim the fee is waived.
    assert.match(
      source,
      /paymentMethod === "fps"[\s\S]{0,400}?checkout\.summary\.stripeFeeWaived/,
      `${file} must gate the FPS waiver copy on the FPS method`,
    );
    // A card order whose configured fee is 0 renders an honest HK$0.
    assert.match(
      source,
      /: formatMoney\(0, currency\)/,
      `${file} must render HK$0 for a zero card commission`,
    );
  }

  const settlement = stripComments(
    readSource("components/checkout-settlement-client.tsx"),
  );
  assert.match(
    settlement,
    /\{paymentFeeCents > 0 && \(/,
    "the checkout fee notice must disappear when the order carries no fee",
  );
  assert.match(
    settlement,
    /order\.payment_method === "fps"[\s\S]{0,400}?checkout\.summary\.stripeFeeWaived/,
    "the FPS waiver copy must be gated on the order's FPS method",
  );
  assert.match(
    settlement,
    /formatMoney\(0, order\.currency\)/,
    "a zero-fee card order must render HK$0 instead of the FPS waiver",
  );
});

test("customer surfaces read the fee config from the storefront context and disclose the breakdown (PAY-FEE-01)", () => {
  for (const file of [
    "components/bag-drawer.tsx",
    "components/product-story-client.tsx",
  ]) {
    const source = stripComments(readSource(file));
    assert.match(source, /stripeFeeBps/, `${file} must read stripeFeeBps`);
    assert.match(
      source,
      /stripeFeeFixedCents/,
      `${file} must read stripeFeeFixedCents`,
    );
    assert.match(
      source,
      /computeStripeFeeCents\(/,
      `${file} must compute the commission`,
    );
    assert.match(source, /payableTotalCents/, `${file} must render the payable total`);
    for (const key of [
      "checkout.fee.notice",
      "checkout.summary.subtotal",
      "checkout.summary.stripeFee",
      "checkout.summary.stripeFeeWaived",
      "checkout.summary.total",
    ]) {
      assert.ok(
        source.includes(`"${key}"`),
        `${file} must read configurable site copy key ${key}`,
      );
    }
  }

  const layout = stripComments(readSource("app/[lang]/layout.tsx"));
  assert.match(layout, /stripeFeeBps=\{config\.stripeFeeBps\}/);
  // F1 (Stage 5): every per-key Save button in the Site Copy Studio keeps the
  // 44px coarse-pointer tap floor at all five audited viewports.
  const studio = stripComments(
    readSource("app/admin/(authed)/site-content/page.tsx"),
  );
  const saveButton = studio.match(
    /className="([^"]*)"[\s\S]{0,160}?Save EN \+ 繁體中文/,
  );
  assert.ok(saveButton, "the Save EN + 繁體中文 submit button must exist");
  assert.ok(
    saveButton[1].split(/\s+/).includes("min-h-11"),
    `Save button needs the 44px tap floor (min-h-11), found: ${saveButton[1]}`,
  );
  assert.match(layout, /stripeFeeFixedCents=\{config\.stripeFeeFixedCents\}/);

  const settlement = stripComments(
    readSource("components/checkout-settlement-client.tsx"),
  );
  assert.match(settlement, /subtotal_cents\?: number/);
  assert.match(settlement, /payment_fee_cents\?: number/);
  assert.match(settlement, /const paymentFeeCents = Number\(order\.payment_fee_cents \?\? 0\)/);
  assert.match(settlement, /"checkout\.summary\.stripeFeeWaived"/);

  const payCard = stripComments(
    readSource("app/api/orders/[code]/pay-card/route.ts"),
  );
  assert.match(payCard, /const feeIdx = rawItems\.length/);
  assert.match(payCard, /`line_items\[\$\{feeIdx\}\]\[price_data\]\[unit_amount\]`/);
  assert.match(payCard, /"checkout\.summary\.stripeFee"/);

  for (const file of [
    "app/api/orders/reserve/route.ts",
    "app/api/orders/[code]/route.ts",
    "app/[lang]/checkout/[code]/page.tsx",
    "app/api/webhooks/stripe/route.ts",
    "app/admin/api/orders/[id]/route.ts",
  ]) {
    const source = stripComments(readSource(file));
    assert.match(
      source,
      /siteContent/,
      `${file} must pass siteContent into the receipt builder`,
    );
  }
});

test("Round-3 Agentation: homepage has zero desktop scrollbar overflow and PDP thumbnails swap main display + sync atmosphere", () => {
  const home = stripComments(
    readSource("components/exhibition-home-client.tsx"),
  );
  assert.doesNotMatch(
    home,
    /100vw-80rem/,
    "homepage hero stage bleed must use 100cqi (scrollbar-aware inline width) instead of 100vw so desktop vertical scrollbars never cause an x-axis scrollbar",
  );
  assert.match(home, /"--page-inline-width":\s*"100cqi"/);
  assert.match(
    home,
    /lg:mr-\[calc\(-1\*max\(2\.5rem,\(var\(--page-inline-width\)-80rem\)\/2\+2\.5rem\)\)\]/,
  );

  const pdp = stripComments(readSource("components/product-story-client.tsx"));
  assert.match(
    pdp,
    /const preferredAtmospherePhotoIndex = useMemo\(/,
    "PDP must compute preferredAtmospherePhotoIndex from lit state (Nocturne -> lit photo, Daylight -> daylight photo)",
  );
  assert.match(
    pdp,
    /setActivePhotoIndex\(preferredAtmospherePhotoIndex\)/,
    "PDP must sync active display photo when atmosphere toggles between Daylight and Nocturne",
  );
  assert.match(
    pdp,
    /onClick=\{\(\) => setActivePhotoIndex\(plateIndex\)\}/,
    "clicking a PDP Bento thumbnail must replace the main display photo instead of opening the full-page lightbox",
  );
  assert.match(
    pdp,
    /onClick=\{\(\) =>\s*activeHeroPlate\?\.url && openLightbox\(resolvedActivePhotoIndex\)\s*\}/,
    "clicking the main display photo must open the full-page lightbox at the currently displayed photo",
  );
  assert.match(
    pdp,
    /const syncDesktopGalleryHeight = \(\) =>/,
    "desktop PDP gallery must align its bottom edge with the right-hand Buy Now button",
  );
  assert.match(
    pdp,
    /const mobileLoopPlates:/,
    "mobile PDP gallery must wrap slides in head/tail clones for infinite loop scrolling",
  );
});

test("MEDIA-02: Admin Product Studio manages additional_images with upload, reorder, remove, draft & 0013 deploy hooks", () => {
  const studio = stripComments(
    readSource("components/admin-product-studio-client.tsx"),
  );
  assert.match(studio, /additional_images\?: string\[\]/);
  assert.match(studio, /additionalImages: string\[\]/);
  assert.match(studio, /newAdditionalUrl: string/);
  assert.match(studio, /applyStr\(draft\.newAdditionalUrl, setNewAdditionalUrl\)/);
  assert.match(studio, /handleAdditionalFilesUpload/);
  assert.match(studio, /handleMoveAdditionalPhoto/);
  assert.match(studio, /handleRemoveAdditionalPhoto/);
  assert.match(studio, /additional_images:\s*normalizedAdditionalImages/);
  assert.match(
    studio,
    /if \(editVersionRef\.current === editVersionAtSaveStart\) \{\s*setAdditionalImages\(data\.additional_images \?\? normalizedAdditionalImages\);\s*setNewAdditionalUrl\(""\);/,
    "in-flight saves must only reset additionalImages and newAdditionalUrl inside the editVersionAtSaveStart guard",
  );

  const vpsScript = fs.readFileSync(
    path.join(webRoot, "../scripts/vps.mjs"),
    "utf8",
  );
  assert.match(
    vpsScript,
    /0013_product_additional_images\.sql/,
    "vps.mjs must apply migration 0013 on deploy and reset-db",
  );
});

// ---------------------------------------------------------------------------
// CARD-TOGGLE-01 — operator-switchable Card (Stripe) checkout
// ---------------------------------------------------------------------------

test("parseCardCheckoutEnabled: absent -> fallback, empty -> OFF, tokens -> boolean (CARD-TOGGLE-01)", () => {
  // Absent key / unset env: the caller's fallback, which ships as ON.
  assert.equal(parseCardCheckoutEnabled(null), DEFAULT_CARD_CHECKOUT_ENABLED);
  assert.equal(parseCardCheckoutEnabled(undefined), DEFAULT_CARD_CHECKOUT_ENABLED);
  assert.equal(parseCardCheckoutEnabled(null, false), false);
  assert.equal(parseCardCheckoutEnabled(undefined, false), false);

  // Explicitly cleared / Turn OFF is an explicit grey-out, never a fallback.
  assert.equal(parseCardCheckoutEnabled(""), false);
  assert.equal(parseCardCheckoutEnabled("   "), false);
  assert.equal(parseCardCheckoutEnabled("", true), false);

  // Every documented truthy spelling, in any case and with padding.
  for (const raw of ["true", "TRUE", "True", "1", "yes", "YES", "on", "ON", "  true  "]) {
    assert.equal(
      parseCardCheckoutEnabled(raw, false),
      true,
      `${JSON.stringify(raw)} must enable card checkout`,
    );
  }
  // Every documented falsy spelling.
  for (const raw of ["false", "FALSE", "False", "0", "no", "NO", "off", "OFF", " off "]) {
    assert.equal(
      parseCardCheckoutEnabled(raw, true),
      false,
      `${JSON.stringify(raw)} must grey card checkout out`,
    );
  }

  // Anything unrecognised falls back instead of guessing a state.
  for (const raw of ["maybe", "2", "enabled", "disabled", "y", "n"]) {
    assert.equal(
      parseCardCheckoutEnabled(raw, true),
      true,
      `${JSON.stringify(raw)} must fall back to the enabled default`,
    );
    assert.equal(
      parseCardCheckoutEnabled(raw, false),
      false,
      `${JSON.stringify(raw)} must fall back to the disabled default`,
    );
  }
});

test("resolveSiteConfig: cardEnabled layers override > env > shipped default (CARD-TOGGLE-01)", () => {
  // No env, no override -> the shipped default is ON.
  withEnv("NEXT_PUBLIC_CARD_CHECKOUT_ENABLED", undefined, () => {
    assert.equal(
      resolveSiteConfig({}).cardEnabled,
      DEFAULT_CARD_CHECKOUT_ENABLED,
      "an unconfigured storefront offers Card",
    );
    // An EMPTY override is an explicit grey-out, never an env fallback.
    assert.equal(
      resolveSiteConfig({ "payment.card_enabled": "" }).cardEnabled,
      false,
      "Turn OFF must grey Card out even with no env default",
    );
    assert.equal(
      resolveSiteConfig({ "payment.card_enabled": "false" }).cardEnabled,
      false,
    );
    assert.equal(
      resolveSiteConfig({ "payment.card_enabled": "TRUE" }).cardEnabled,
      true,
    );
    // A malformed override keeps the (default) fallback.
    assert.equal(
      resolveSiteConfig({ "payment.card_enabled": "maybe" }).cardEnabled,
      true,
    );
  });

  // The env var supplies the default when the admin key is absent…
  withEnv("NEXT_PUBLIC_CARD_CHECKOUT_ENABLED", "off", () => {
    assert.equal(resolveSiteConfig({}).cardEnabled, false);
    // …an admin override still wins over it…
    assert.equal(
      resolveSiteConfig({ "payment.card_enabled": "on" }).cardEnabled,
      true,
    );
    // …and an empty override stays OFF rather than resuming the env value.
    assert.equal(
      resolveSiteConfig({ "payment.card_enabled": "" }).cardEnabled,
      false,
    );
  });

  // An env value that is not a recognised token falls back to the default (ON).
  withEnv("NEXT_PUBLIC_CARD_CHECKOUT_ENABLED", "sometimes", () => {
    assert.equal(
      resolveSiteConfig({}).cardEnabled,
      DEFAULT_CARD_CHECKOUT_ENABLED,
    );
  });

  // A blank env var is "unset", not "OFF" — a stray `NEXT_PUBLIC_…=` in a
  // docker-compose template must not silently disable card payments.
  withEnv("NEXT_PUBLIC_CARD_CHECKOUT_ENABLED", "  ", () => {
    assert.equal(
      resolveSiteConfig({}).cardEnabled,
      DEFAULT_CARD_CHECKOUT_ENABLED,
    );
  });
});

test("validateSettingValue: payment.card_enabled accepts the documented boolean tokens (CARD-TOGGLE-01)", () => {
  assert.ok(SETTING_VALUE_RULES["payment.card_enabled"], "the rule must be registered");
  assert.equal(
    SETTING_VALUE_RULES["payment.card_enabled"].hint,
    "must be true or false (or empty to disable)",
  );
  // Strict boolean only: the Rust config parser has no documented mapping
  // for 1/0/yes/no/on/off, so accepting them could silently re-enable Card.
  for (const good of ["true", "false", "TRUE", "FALSE", " true ", " False "]) {
    assert.equal(
      validateSettingValue("payment.card_enabled", good).ok,
      true,
      `payment.card_enabled must accept ${JSON.stringify(good)}`,
    );
  }
  for (const bad of [
    "1",
    "0",
    "yes",
    "no",
    "on",
    "off",
    "maybe",
    "2",
    "-1",
    "enabled",
    "disabled",
    "y",
    "n",
    "true false",
  ]) {
    assert.equal(
      validateSettingValue("payment.card_enabled", bad).ok,
      false,
      `payment.card_enabled must reject ${JSON.stringify(bad)}`,
    );
  }
  // Empty / whitespace = the documented "Turn OFF" path and always passes.
  assert.equal(validateSettingValue("payment.card_enabled", "").ok, true);
  assert.equal(validateSettingValue("payment.card_enabled", "   ").ok, true);
});

test("ui.checkoutMethodCardDisabledNote: bilingual, non-empty, and never an English-only string (CARD-TOGGLE-01)", () => {
  const note = ui.checkoutMethodCardDisabledNote;
  assert.ok(note, "the greyed-out Card note must exist in ui");
  assert.equal(note.en, "Temporarily unavailable — use FPS");
  assert.equal(note["zh-HK"], "暫未開放 — 請選用轉數快");
  for (const locale of locales) {
    assert.ok(
      t(note, locale).trim().length > 0,
      `ui.checkoutMethodCardDisabledNote.${locale} must not be empty`,
    );
  }
});

test("ui.checkoutCardDisabledBanner{Title,Body}: bilingual hold banner copy (CARD-TOGGLE-01)", () => {
  const title = ui.checkoutCardDisabledBannerTitle;
  const body = ui.checkoutCardDisabledBannerBody;
  assert.ok(title, "the card-disabled banner title must exist in ui");
  assert.ok(body, "the card-disabled banner body must exist in ui");
  assert.equal(title.en, "Card checkout is currently unavailable");
  assert.equal(title["zh-HK"], "信用卡結帳暫未開放");
  assert.equal(
    body.en,
    "Card settlement is temporarily turned off. Please cancel this hold below and place your order via HK FPS (0% fee).",
  );
  assert.equal(
    body["zh-HK"],
    "信用卡付款功能暫時關閉。請於下方取消此留貨訂單，並改用香港轉數快 (FPS，HK$0 手續費) 重新下單。",
  );
  for (const locale of locales) {
    assert.ok(t(title, locale).trim().length > 0);
    assert.ok(t(body, locale).trim().length > 0);
  }
});

test("StorefrontProvider/LocaleLayout plumb cardEnabled from the resolved config (CARD-TOGGLE-01)", () => {
  const context = stripComments(readSource("components/storefront-context.tsx"));
  assert.match(context, /cardEnabled: boolean;/, "the context value must expose cardEnabled");
  assert.match(
    context,
    /cardEnabled = true,/,
    "the provider must default cardEnabled to true so an unconfigured install keeps Card",
  );
  assert.match(context, /cardEnabled\?: boolean;/, "the provider prop is optional");
  assert.match(context, /cardEnabled,\n\s*\}\}/, "the provider must publish cardEnabled");

  const layout = stripComments(readSource("app/[lang]/layout.tsx"));
  assert.match(
    layout,
    /cardEnabled=\{config\.cardEnabled\}/,
    "LocaleLayout must pass the resolved config.cardEnabled into the provider",
  );
});

test("BagDrawer greys Card out, defaults to FPS, and hides the card fee notice (CARD-TOGGLE-01)", () => {
  const source = stripComments(readSource("components/bag-drawer.tsx"));
  assert.match(source, /cardEnabled,/, "the drawer must read cardEnabled from the context");
  assert.match(
    source,
    /useState<"card" \| "fps">\(\s*cardEnabled \? "card" : "fps",?\s*\)/,
    "the drawer must open on FPS when Card is greyed out",
  );
  assert.match(
    source,
    /useEffect\(\(\) => \{\s*if \(!cardEnabled && paymentMethod === "card"\) setPaymentMethod\("fps"\);\s*\}, \[cardEnabled, paymentMethod\]\);/,
    "a Card selection must be downgraded to FPS when the operator greys Card out",
  );
  // The radio input is genuinely disabled, not just styled as such.
  assert.match(
    source,
    /disabled=\{!cardEnabled\}\s*\n\s*aria-disabled=\{!cardEnabled\}/,
    "the Card radio must be disabled + aria-disabled",
  );
  assert.match(
    source,
    /cardEnabled \? "cursor-pointer" : "cursor-not-allowed opacity-65"/,
    "the Card label must look disabled (but legible) when Card is off",
  );
  assert.match(
    source,
    /\{!cardEnabled && \(\s*\n\s*<span className="ml-1\.5 inline-block border border-\[var\(--border-hairline\)\] bg-\[var\(--surface-elevated\)\] px-2 py-0\.5 text-xs font-normal text-\[var\(--text-primary\)\]">\s*\n\s*\{t\(ui\.checkoutMethodCardDisabledNote, lang\)\}/,
    "the drawer must explain why Card is unavailable in a legible pill",
  );
  // No card commission notice while Card is not offered at all.
  assert.match(
    source,
    /\{cardEnabled && cardFeePreviewCents > 0 && \(/,
    "the drawer fee notice must require Card to be offered",
  );
});

test("PDP express checkout greys Card out, defaults to FPS, and hides the card fee notice (CARD-TOGGLE-01)", () => {
  const source = stripComments(readSource("components/product-story-client.tsx"));
  assert.match(source, /cardEnabled,/, "the PDP must read cardEnabled from the context");
  assert.match(
    source,
    /useState<"card" \| "fps">\(\s*cardEnabled \? "card" : "fps",?\s*\)/,
    "the express panel must open on FPS when Card is greyed out",
  );
  assert.match(
    source,
    /useEffect\(\(\) => \{\s*if \(!cardEnabled && paymentMethod === "card"\) setPaymentMethod\("fps"\);\s*\}, \[cardEnabled, paymentMethod\]\);/,
    "a Card selection must be downgraded to FPS when the operator greys Card out",
  );
  // The Card method button is a real disabled control with the greyed-out look.
  const cardButton = (source.match(/<button\b(?:(?!<\/button>)[\s\S])*?<\/button>/g) ?? []).find(
    (block) =>
      block.includes('"checkout.method.card"') &&
      block.includes("disabled={!cardEnabled}"),
  );
  assert.ok(cardButton, "the PDP Card method button must be disabled when Card is off");
  const buttonClass = cardButton.match(/className=\{`([^`]*)`\}/);
  assert.ok(buttonClass, "the Card method button must keep its template class");
  for (const token of [
    "cursor-not-allowed",
    "opacity-65",
    "border-[var(--border-hairline)]",
    "text-[var(--text-secondary)]",
  ]) {
    assert.ok(
      buttonClass[1].includes(token),
      `the greyed-out Card button must carry ${token}`,
    );
  }
  assert.match(
    cardButton,
    /aria-disabled=\{!cardEnabled\}/,
    "the Card method button must expose aria-disabled",
  );
  assert.match(
    cardButton,
    /\{!cardEnabled && \([\s\S]*?checkoutMethodCardDisabledNote/,
    "the PDP must explain why Card is unavailable",
  );
  assert.match(
    cardButton,
    /className="mt-1 block text-xs font-normal tracking-normal normal-case text-\[var\(--text-secondary\)\]"/,
    "the PDP unavailable note must be legible, not 10px micro-copy",
  );
  // CARD-02: one-column stack so the bilingual method label never crams into
  // a two-up box at 390x844.
  assert.match(
    source,
    /<div className="grid grid-cols-1 gap-2\.5">/,
    "the PDP payment methods must stack in a single clean column",
  );
  // CARD-04: all four customer fields share one vertical stack.
  assert.match(
    source,
    /<div className="flex flex-col gap-3">[\s\S]*?pdp-cust-addr/,
    "the PDP customer fields must stack vertically at full panel width",
  );
  assert.match(
    source,
    /\{cardEnabled && cardFeePreviewCents > 0 && \(/,
    "the PDP fee notice must require Card to be offered",
  );
});

test("admin settings: payment.card_enabled is editable, effective-labelled and defaults to true (CARD-TOGGLE-01)", () => {
  const settings = stripComments(readSource("app/admin/(authed)/settings/page.tsx"));
  assert.match(settings, /key: "payment\.card_enabled"/);
  assert.match(settings, /label: "Card \(Stripe\) Checkout Enabled"/);
  assert.match(
    settings,
    /hint: "Controls whether Credit \/ Debit Card \(Stripe\) is selectable at checkout/,
  );
  assert.match(settings, /envVar: "NEXT_PUBLIC_CARD_CHECKOUT_ENABLED"/);
  // The effective column states the boolean plainly in both directions.
  assert.match(settings, /"OFF \(Greyed Out — FPS Only\)"/);
  assert.match(settings, /"true \(Card Enabled\)"/);
  // The input is pre-filled with "true" when nothing is configured, so the
  // operator can Save Live Override (enable) or Turn OFF (grey out) directly.
  assert.match(
    settings,
    /isCardToggle\s*\n?\s*\? "true"/,
    "the card input must default to \"true\" when unset",
  );
  assert.match(
    settings,
    /parseCardCheckoutEnabled\(\s*hasOverride \? overrideVal : envVal === "" \? null : envVal,\s*DEFAULT_CARD_CHECKOUT_ENABLED,?\s*\)/,
    "the effective value must run through parseCardCheckoutEnabled",
  );
  // CARD-01: a prominent status badge and an explicit, single-purpose toggle.
  assert.match(
    settings,
    /inline-flex items-center border border-\[var\(--color-error\)\] bg-\[var\(--surface-elevated\)\] px-3 py-1 font-mono text-xs font-semibold text-\[var\(--text-primary\)\]/,
    "the card toggle must render a high-contrast status pill",
  );
  assert.match(settings, /STATUS: OFF \(FPS-Only Mode — Card Greyed Out\)/);
  assert.match(settings, /STATUS: ON \(Card & FPS Enabled\)/);
  assert.match(
    settings,
    /<button[\s\S]*?name="action"[\s\S]*?value="on"[\s\S]*?Turn ON \(Enable Card Checkout\)/,
    "the card toggle must offer an explicit Turn ON submit",
  );
  assert.match(
    settings,
    /<button[\s\S]*?name="action"[\s\S]*?value="off"[\s\S]*?Turn OFF \(FPS-Only Mode\)/,
    "the card toggle must offer an explicit Turn OFF submit",
  );
  assert.match(
    settings,
    /min-h-11 bg-\[var\(--color-glow\)\] px-5 py-2 text-xs font-semibold tracking-\[0\.16em\] uppercase text-\[var\(--text-on-glow\)\]/,
    "the Turn ON control must be the primary action",
  );
});

test("admin settings route: the explicit on/off card actions write real overrides (CARD-01)", () => {
  const route = stripComments(
    readSource("app/admin/api/settings/[key]/route.ts"),
  );
  assert.match(
    route,
    /action === "off" \? "" : action === "on" \? "true" : value/,
    "action=on must persist `true` and action=off must clear the override",
  );
});

test("checkout settlement: cardEnabled reaches the client and a pre-existing card hold is explained (CARD-TOGGLE-01)", () => {
  const page = stripComments(readSource("app/[lang]/checkout/[code]/page.tsx"));
  assert.match(page, /cardEnabled=\{config\.cardEnabled\}/);

  const client = stripComments(
    readSource("components/checkout-settlement-client.tsx"),
  );
  assert.match(client, /cardEnabled\?: boolean;/);
  assert.match(client, /cardEnabled = true,/, "the prop must default to true");
  // The banner only speaks for a RESERVED card order while Card is off.
  assert.match(
    client,
    /\{isReserved && order\.payment_method === "card" && \([\s\S]*?\{!cardEnabled && \(/,
    "the disabled-card alert must live inside the reserved-card block",
  );
  assert.match(client, /role="alert"/);
  // The banner copy must come from the studio-editable site-copy keys (not
  // inline strings), falling back to the shipped ui defaults.
  assert.match(
    client,
    /resolveLocaleSiteCopy\(\s*siteContent,\s*"checkout\.cardDisabled\.title",\s*ui\.checkoutCardDisabledBannerTitle,\s*lang,?\s*\)/,
    "the banner title must resolve through the site-copy key",
  );
  assert.match(
    client,
    /resolveLocaleSiteCopy\(\s*siteContent,\s*"checkout\.cardDisabled\.body",\s*ui\.checkoutCardDisabledBannerBody,\s*lang,?\s*\)/,
    "the banner body must resolve through the site-copy key",
  );
  assert.doesNotMatch(client, /Card checkout is currently disabled/);
  assert.doesNotMatch(client, /信用卡結帳暫未開放/);
  // Both card payment controls are disabled, not merely styled.
  const disabledCardButtons =
    client.match(/(?<!aria-)disabled=\{paying \|\| !cardEnabled\}/g) ?? [];
  assert.equal(
    disabledCardButtons.length,
    2,
    "both the hosted Stripe button and the local Pay button must be disabled",
  );
});

test("pay-card route: every non-verify card path is refused with 409 while Card is off (CARD-TOGGLE-01)", () => {
  const payCard = stripComments(
    readSource("app/api/orders/[code]/pay-card/route.ts"),
  );
  assert.match(
    payCard,
    /const storefrontPromise =\s*\n?\s*body\.mode === "verify_session"\s*\n?\s*\? null/,
    "verify_session must be exempt from the toggle (money may already be captured)",
  );
  assert.match(
    payCard,
    /if \(storefront && !storefront\.config\.cardEnabled\) \{/,
    "the route must refuse card settlement while Card is off",
  );
  // Fail CLOSED: a config fetch failure must return 503, never assume Card on.
  assert.match(
    payCard,
    /if \(body\.mode !== "verify_session" && !storefront\) \{/,
    "the route must fail closed when the storefront config cannot be loaded",
  );
  assert.match(
    payCard,
    /"Payment configuration temporarily unavailable\. Please try again\."/,
  );
  assert.match(payCard, /"暫時無法讀取付款設定，請稍後再試。"/);
  assert.match(payCard, /\{ status: 503 \}/, "the fail-closed guard must be HTTP 503");
  assert.match(
    payCard,
    /"Card checkout is currently disabled — please select FPS\."/,
    "the refusal must be the documented EN copy",
  );
  assert.match(
    payCard,
    /"信用卡結帳暫未開放，請改用轉數快 \(FPS\) 付款。"/,
    "the refusal must be the documented zh-HK copy",
  );
  assert.match(payCard, /\{ status: 409 \}/, "the refusal must be HTTP 409");
  // The Stripe session branch reuses the config it already loaded instead of
  // issuing a second round-trip (the fail-closed guard above guarantees it).
  assert.doesNotMatch(
    payCard,
    /storefront \?\? \(await loadStorefrontData\(\)\)/,
    "the Stripe checkout branch must not re-fetch the storefront config",
  );
  assert.match(
    payCard,
    /const \{ catalogue, config, siteContent \} = storefront!/,
    "the Stripe checkout branch must reuse the already-loaded storefront",
  );
});

test("Bucket A2 polish + Daylight/Nocturne alignment: palette tokens match brand spec", () => {
  const css = fs.readFileSync(path.join(webRoot, "app/globals.css"), "utf8");
  const nightBlock = css.match(/html\[data-atmosphere="night"\]\s*\{[\s\S]*?\n\}/);
  assert.ok(nightBlock, "the Nocturne palette block must exist");
  assert.match(
    nightBlock[0],
    /--color-ink-soft:\s*#c4b8aa;/,
    "Nocturne --color-ink-soft must use #c4b8aa",
  );
  assert.match(
    nightBlock[0],
    /--text-secondary:\s*#c4b8aa;/,
    "Nocturne --text-secondary must use #c4b8aa",
  );
  assert.doesNotMatch(
    nightBlock[0],
    /#a89f91/,
    "the old #a89f91 (≈6.4:1) must be gone from the Nocturne block",
  );
  const rootBlock = css.match(/^:root\s*\{[\s\S]*?\n\}/m);
  assert.ok(rootBlock, "the Daylight palette block must exist");
  assert.match(rootBlock[0], /--text-secondary:\s*#6b574c;/);

  const home = stripComments(readSource("components/exhibition-home-client.tsx"));
  assert.doesNotMatch(
    home,
    /const FALLBACK_BRAND_WORDMARK/,
    "the duplicated fallback wordmark constant must be gone",
  );
  assert.doesNotMatch(
    home,
    /resolveBrandWordmark/,
    "the Hero no longer resolves a brand wordmark (logo lives in Header + Footer)",
  );
});

// ---------------------------------------------------------------------------
// Dark-mode warm glow & Kelvin overlay checkbox (`stage.lit_chrome_enabled`)
// ---------------------------------------------------------------------------
test("parseLitChromeEnabled & resolveSiteConfig: stage.lit_chrome_enabled defaults OFF with presence-wins layering", () => {
  assert.equal(DEFAULT_LIT_CHROME_ENABLED, false);
  assert.equal(parseLitChromeEnabled(null), false);
  assert.equal(parseLitChromeEnabled(undefined), false);
  assert.equal(parseLitChromeEnabled("", true), false);
  assert.equal(parseLitChromeEnabled("true"), true);
  assert.equal(parseLitChromeEnabled("FALSE", true), false);

  withEnv("NEXT_PUBLIC_LIT_CHROME_ENABLED", undefined, () => {
    assert.equal(resolveSiteConfig({}).litChromeEnabled, false);
    assert.equal(
      resolveSiteConfig({ "stage.lit_chrome_enabled": "true" }).litChromeEnabled,
      true,
    );
    assert.equal(
      resolveSiteConfig({ "stage.lit_chrome_enabled": "false" }).litChromeEnabled,
      false,
    );
    assert.equal(
      resolveSiteConfig({ "stage.lit_chrome_enabled": "" }).litChromeEnabled,
      false,
    );
  });

  withEnv("NEXT_PUBLIC_LIT_CHROME_ENABLED", "true", () => {
    assert.equal(resolveSiteConfig({}).litChromeEnabled, true);
    assert.equal(
      resolveSiteConfig({ "stage.lit_chrome_enabled": "false" }).litChromeEnabled,
      false,
    );
    assert.equal(
      resolveSiteConfig({ "stage.lit_chrome_enabled": "" }).litChromeEnabled,
      false,
    );
  });
});

test("validateSettingValue: stage.lit_chrome_enabled accepts true, false, or empty only", () => {
  assert.ok(SETTING_VALUE_RULES["stage.lit_chrome_enabled"]);
  for (const good of ["true", "TRUE", "false", "False", "", "  "]) {
    assert.equal(
      validateSettingValue("stage.lit_chrome_enabled", good).ok,
      true,
      `stage.lit_chrome_enabled must accept ${JSON.stringify(good)}`,
    );
  }
  for (const bad of ["1", "0", "yes", "no", "on", "off", "maybe"]) {
    assert.equal(
      validateSettingValue("stage.lit_chrome_enabled", bad).ok,
      false,
      `stage.lit_chrome_enabled must reject ${JSON.stringify(bad)}`,
    );
  }
});

test("admin settings & LampStage: checkbox gates halo, warm cast, and Kelvin badge while keeping lit photo swap", () => {
  const settings = stripComments(readSource("app/admin/(authed)/settings/page.tsx"));
  assert.match(settings, /key: "stage\.lit_chrome_enabled"/);
  assert.match(settings, /type="checkbox"/);
  assert.match(settings, /defaultChecked=\{litChromeEnabledEffective\}/);

  const route = stripComments(readSource("app/admin/api/settings/[key]/route.ts"));
  assert.match(
    route,
    /key === "stage\.lit_chrome_enabled" && !form\.has\("value"\)/,
    "unchecked checkbox submission must persist explicit false",
  );

  const stage = stripComments(readSource("components/lamp-stage.tsx"));
  assert.match(stage, /const hasLitEffect = validDayUrl !== "" && validLitUrl !== ""/);
  assert.match(stage, /const showLitChrome = litChromeEnabled \?\? contextLitChromeEnabled;/);
  assert.match(stage, /\{showLitChrome && \(\s*<div[\s\S]*?halo-2700k/);
  assert.match(stage, /\{showLitChrome && hasLitEffect && \(\s*<div[\s\S]*?warm-photo-cast/);
  assert.match(
    stage,
    /\{showLitChrome && !compact && !borderless && \(!showPhotos \|\| hasLitEffect\) && variant !== "none" && \(/,
  );
  // Lit photo cross-fade stays independent of showLitChrome.
  assert.match(
    stage,
    /const canCrossFade =\s*hasLitEffect && primaryDay !== "" && primaryLit !== "" && primaryDay !== primaryLit;/,
  );
});
