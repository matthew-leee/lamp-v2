import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveSiteConfig, loadPublicSiteConfig } from "../lib/api.ts";
import {
  SETTING_VALUE_RULES,
  validateSettingValue,
} from "../lib/settings-validation.ts";
import { computeTrimBounds } from "../lib/image-trim.ts";
import { buildOrderEmailHtml } from "../lib/email-receipt.ts";
import { resolveLogoSlotMode } from "../lib/brand-logo-slot.ts";
import {
  buildSiteIconsMetadata,
  extractLocalUploadFilename,
  inferIconMimeType,
  resolveFaviconAction,
} from "../lib/site-icons.ts";
import {
  buildClientReservationConfirmationEmail,
  buildOperatorReservationAlertEmail,
} from "../lib/reservation-email.ts";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readSource(relativePath) {
  return fs.readFileSync(path.join(webRoot, relativePath), "utf8");
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\s)\/\/.*$/gm, "$1");
}

function withEnv(map, fn) {
  const saved = {};
  for (const [key, value] of Object.entries(map)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const NEW_LOGO_KEYS = [
  "brand.logo_dark_url",
  "brand.footer_logo_url",
  "brand.footer_logo_dark_url",
  "brand.favicon_url",
];

test("resolveSiteConfig: dark/header/footer/favicon slots resolve with env fallback", () => {
  withEnv(
    {
      NEXT_PUBLIC_BRAND_LOGO_DARK_URL: "https://cdn.example/env-dark.png",
      NEXT_PUBLIC_BRAND_FOOTER_LOGO_URL: "https://cdn.example/env-footer.png",
      NEXT_PUBLIC_BRAND_FOOTER_LOGO_DARK_URL: "https://cdn.example/env-footer-dark.png",
      NEXT_PUBLIC_BRAND_FAVICON_URL: "https://cdn.example/env-favicon.png",
    },
    () => {
      // No overrides -> env defaults.
      const fromEnv = resolveSiteConfig({});
      assert.equal(fromEnv.brandLogoDarkUrl, "https://cdn.example/env-dark.png");
      assert.equal(fromEnv.brandFooterLogoUrl, "https://cdn.example/env-footer.png");
      assert.equal(fromEnv.brandFooterLogoDarkUrl, "https://cdn.example/env-footer-dark.png");
      assert.equal(fromEnv.brandFaviconUrl, "https://cdn.example/env-favicon.png");

      // Overrides win.
      const overridden = resolveSiteConfig({
        "brand.logo_dark_url": "/uploads/admin-dark.png",
        "brand.footer_logo_url": "/uploads/admin-footer.png",
        "brand.footer_logo_dark_url": "/uploads/admin-footer-dark.png",
        "brand.favicon_url": "/uploads/admin-favicon.png",
      });
      assert.equal(overridden.brandLogoDarkUrl, "/uploads/admin-dark.png");
      assert.equal(overridden.brandFooterLogoUrl, "/uploads/admin-footer.png");
      assert.equal(overridden.brandFooterLogoDarkUrl, "/uploads/admin-footer-dark.png");
      assert.equal(overridden.brandFaviconUrl, "/uploads/admin-favicon.png");

      // Empty override is explicit OFF -> null, never env fallback.
      assert.equal(resolveSiteConfig({ "brand.logo_dark_url": "" }).brandLogoDarkUrl, null);
      assert.equal(resolveSiteConfig({ "brand.footer_logo_url": "" }).brandFooterLogoUrl, null);
      assert.equal(resolveSiteConfig({ "brand.footer_logo_dark_url": "" }).brandFooterLogoDarkUrl, null);
      assert.equal(resolveSiteConfig({ "brand.favicon_url": "" }).brandFaviconUrl, null);
      assert.equal(resolveSiteConfig({ "brand.logo_dark_url": "   " }).brandLogoDarkUrl, null);
    },
  );

  withEnv(
    {
      NEXT_PUBLIC_BRAND_LOGO_DARK_URL: undefined,
      NEXT_PUBLIC_BRAND_FOOTER_LOGO_URL: undefined,
      NEXT_PUBLIC_BRAND_FOOTER_LOGO_DARK_URL: undefined,
      NEXT_PUBLIC_BRAND_FAVICON_URL: undefined,
    },
    () => {
      assert.equal(resolveSiteConfig({}).brandLogoDarkUrl, null);
      assert.equal(resolveSiteConfig({}).brandFooterLogoUrl, null);
      assert.equal(resolveSiteConfig({}).brandFooterLogoDarkUrl, null);
      assert.equal(resolveSiteConfig({}).brandFaviconUrl, null);
    },
  );
});

test("settings validation: 4 new logo keys accept uploads/http(s) and reject dangerous schemes", () => {
  for (const key of NEW_LOGO_KEYS) {
    assert.ok(SETTING_VALUE_RULES[key], `${key} must have a rule`);
    assert.equal(typeof SETTING_VALUE_RULES[key].hint, "string");
    assert.equal(validateSettingValue(key, "/api/uploads/logo.png").ok, true, key);
    assert.equal(validateSettingValue(key, "/uploads/logo.png").ok, true, key);
    assert.equal(validateSettingValue(key, "https://cdn.example.com/mark.png").ok, true, key);
    assert.equal(validateSettingValue(key, "").ok, true, key);
    assert.equal(validateSettingValue(key, "   ").ok, true, key);

    for (const bad of [
      "javascript:alert(1)",
      "data:image/svg+xml;base64,AAAA",
      "//evil.example/mark.png",
      "http:///mark.png",
      "mark.png",
      "/uploads/mark.png onerror=alert(1)",
      '/uploads/mark"onerror="alert(1)',
      "ftp://cdn.example.com/mark.png",
    ]) {
      assert.equal(
        validateSettingValue(key, bad).ok,
        false,
        `${key} must reject ${bad}`,
      );
    }
  }
});

function makeRgba(width, height, painter) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const alpha = painter(x, y);
      rgba[index] = 30;
      rgba[index + 1] = 20;
      rgba[index + 2] = 10;
      rgba[index + 3] = alpha;
    }
  }
  return rgba;
}

test("computeTrimBounds: trims transparent border with safe padding", () => {
  // 10x10 image, artwork in center 4x4 at [3..6, 3..6].
  const rgba = makeRgba(10, 10, (x, y) =>
    x >= 3 && x <= 6 && y >= 3 && y <= 6 ? 255 : 0,
  );
  const bounds = computeTrimBounds(rgba, 10, 10);
  assert.deepEqual(bounds, { x: 1, y: 1, width: 8, height: 8 });
});

test("computeTrimBounds: returns null for all-transparent images", () => {
  const rgba = makeRgba(6, 6, () => 0);
  assert.equal(computeTrimBounds(rgba, 6, 6), null);
  // Alpha at threshold does not count as artwork.
  const faint = makeRgba(6, 6, () => 8);
  assert.equal(computeTrimBounds(faint, 6, 6), null);
});

test("computeTrimBounds: returns null when artwork already touches all edges", () => {
  const rgba = makeRgba(6, 6, (x, y) =>
    x === 0 || y === 0 || x === 5 || y === 5 ? 255 : 0,
  );
  assert.equal(computeTrimBounds(rgba, 6, 6), null);
});

test("resolveLogoSlotMode: covers all four modes with trimming", () => {
  assert.equal(resolveLogoSlotMode("/day.png", "/night.png"), "dual");
  assert.equal(resolveLogoSlotMode("  /day.png  ", " /night.png "), "dual");
  assert.equal(resolveLogoSlotMode("/day.png", ""), "day-only");
  assert.equal(resolveLogoSlotMode("/day.png", "   "), "day-only");
  assert.equal(resolveLogoSlotMode("/day.png", null), "day-only");
  assert.equal(resolveLogoSlotMode("/day.png", undefined), "day-only");
  assert.equal(resolveLogoSlotMode("", "/night.png"), "night-only");
  assert.equal(resolveLogoSlotMode("   ", "/night.png"), "night-only");
  assert.equal(resolveLogoSlotMode(null, "/night.png"), "night-only");
  assert.equal(resolveLogoSlotMode(undefined, "/night.png"), "night-only");
  assert.equal(resolveLogoSlotMode("", ""), "wordmark");
  assert.equal(resolveLogoSlotMode("   ", "  "), "wordmark");
  assert.equal(resolveLogoSlotMode(null, null), "wordmark");
  assert.equal(resolveLogoSlotMode(undefined, undefined), "wordmark");
  assert.equal(resolveLogoSlotMode(null, ""), "wordmark");
  assert.equal(resolveLogoSlotMode("", null), "wordmark");
});

test("computeTrimBounds: partial edge touch clamps padding", () => {
  // Artwork touches left + top edges only; right/bottom padding must clamp.
  const rgba = makeRgba(6, 6, (x, y) =>
    x <= 1 && y <= 1 ? 255 : 0,
  );
  const bounds = computeTrimBounds(rgba, 6, 6);
  assert.deepEqual(bounds, { x: 0, y: 0, width: 4, height: 4 });
});

test("computeTrimBounds: 1x1 opaque returns null (no trim possible)", () => {
  const rgba = new Uint8ClampedArray([190, 150, 100, 255]);
  assert.equal(computeTrimBounds(rgba, 1, 1), null);
});

test("computeTrimBounds: short buffer returns null", () => {
  assert.equal(computeTrimBounds(new Uint8ClampedArray(4), 2, 2), null);
  assert.equal(computeTrimBounds(new Uint8ClampedArray(0), 0, 0), null);
  assert.equal(computeTrimBounds(new Uint8ClampedArray(12), 3, 2), null);
});

test("computeTrimBounds: custom alphaThreshold and padding", () => {
  // Alpha 50 counts when threshold is 10 but not when threshold is 60.
  const rgba = makeRgba(8, 8, (x, y) =>
    x === 4 && y === 4 ? 50 : 0,
  );
  assert.deepEqual(computeTrimBounds(rgba, 8, 8, { alphaThreshold: 10, padding: 0 }), {
    x: 4,
    y: 4,
    width: 1,
    height: 1,
  });
  assert.equal(computeTrimBounds(rgba, 8, 8, { alphaThreshold: 60, padding: 0 }), null);
  // Padding 0 vs 3.
  const rgba2 = makeRgba(10, 10, (x, y) =>
    x === 5 && y === 5 ? 255 : 0,
  );
  assert.deepEqual(computeTrimBounds(rgba2, 10, 10, { padding: 0 }), {
    x: 5,
    y: 5,
    width: 1,
    height: 1,
  });
  assert.deepEqual(computeTrimBounds(rgba2, 10, 10, { padding: 3 }), {
    x: 2,
    y: 2,
    width: 7,
    height: 7,
  });
});

test("reservation-email: aligns to Daylight palette", () => {
  const data = {
    requestCode: "RSV-000123",
    productSlug: "test-piece",
    productTitle: "Test Piece",
    quantity: 1,
    unitPriceCents: 10000,
    currency: "HKD",
    customerName: "Chan Tai Man",
    customerEmail: "chan@example.com",
    customerPhone: "85291234567",
    preferredContact: "email",
    notes: "Please deliver after 3pm",
    locale: "en",
    siteUrl: "https://shop.example.com",
    brandName: "TEST",
  };
  const client = buildClientReservationConfirmationEmail(data);
  assert.match(client.html, /background:#fcf9ef/);
  assert.match(client.html, /background:#fffdf8/);
  assert.match(client.html, /color:#2b1f1a/);
  assert.match(client.html, /color:#6b574c/);
  assert.match(client.html, /#e6dccb/);
  assert.match(client.html, /#f0e7d8/);
  assert.match(client.html, /background:#2b1f1a;color:#fcf9ef/);
  const operator = buildOperatorReservationAlertEmail(data);
  assert.match(operator.html, /background:#fcf9ef/);
  assert.match(operator.html, /background:#fffdf8/);
  assert.match(operator.html, /color:#2b1f1a/);
  assert.match(operator.html, /color:#6b574c/);
  assert.match(operator.html, /#e6dccb/);
  assert.match(operator.html, /#f0e7d8/);
});

test("compose and env examples expose all four new brand logo env vars", () => {
  const compose = fs.readFileSync(
    path.join(webRoot, "..", "docker-compose.yml"),
    "utf8",
  );
  for (const key of [
    "NEXT_PUBLIC_BRAND_LOGO_DARK_URL",
    "NEXT_PUBLIC_BRAND_FOOTER_LOGO_URL",
    "NEXT_PUBLIC_BRAND_FOOTER_LOGO_DARK_URL",
    "NEXT_PUBLIC_BRAND_FAVICON_URL",
  ]) {
    assert.match(compose, new RegExp(key), `docker-compose.yml must expose ${key}`);
  }
  const rootEnv = fs.readFileSync(
    path.join(webRoot, "..", ".env.example"),
    "utf8",
  );
  const webEnv = fs.readFileSync(path.join(webRoot, ".env.example"), "utf8");
  for (const key of [
    "NEXT_PUBLIC_BRAND_LOGO_DARK_URL",
    "NEXT_PUBLIC_BRAND_FOOTER_LOGO_URL",
    "NEXT_PUBLIC_BRAND_FOOTER_LOGO_DARK_URL",
    "NEXT_PUBLIC_BRAND_FAVICON_URL",
  ]) {
    assert.match(rootEnv, new RegExp(key), `.env.example must expose ${key}`);
    assert.match(webEnv, new RegExp(key), `web/.env.example must expose ${key}`);
  }
  assert.match(rootEnv, /NEXT_PUBLIC_BRAND_LOGO_URL=/);
  assert.match(webEnv, /NEXT_PUBLIC_BRAND_LOGO_URL=/);
});

test("ExhibitionHeader passes both day/night logos with atmosphere classes", () => {
  const header = stripComments(readSource("components/exhibition-header.tsx"));
  assert.match(header, /brandLogoDarkUrl\?: string \| null/);
  assert.match(header, /brand-logo-day/);
  assert.match(header, /brand-logo-night/);
  assert.match(header, /resolveLogoSlotMode/);
  assert.doesNotMatch(header, /loading="lazy"/);
});

test("Hero does NOT duplicate the logo (Header + Footer only)", () => {
  const home = stripComments(readSource("components/exhibition-home-client.tsx"));
  const copyRegion = (home.match(/data-hero-region="copy"[\s\S]*?<\/section>/) ?? [""])[0];
  assert.doesNotMatch(copyRegion, /<img/, "Hero copy region must not render a logo <img>");
  assert.doesNotMatch(home, /brandLogoUrl/, "Hero client must not reference brandLogoUrl");
  assert.doesNotMatch(home, /brand-logo-day/, "Hero must not use day/night logo classes");

  const page = stripComments(readSource("app/[lang]/page.tsx"));
  assert.doesNotMatch(page, /brandLogoUrl/, "page must not plumb brandLogoUrl to the Hero");
});

test("layout wires brandLogoDarkUrl, footer logo pair, and favicon icons", () => {
  const layout = readSource("app/[lang]/layout.tsx");
  assert.match(layout, /brandLogoDarkUrl=\{config\.brandLogoDarkUrl\}/);
  assert.match(layout, /config\.brandFooterLogoUrl/);
  assert.match(layout, /config\.brandFooterLogoDarkUrl/);
  assert.match(layout, /config\.brandFaviconUrl/);
  assert.match(layout, /buildSiteIconsMetadata\(config\.brandFaviconUrl\)/);
  assert.doesNotMatch(layout, /icons:\s*\{[\s\S]*?url:\s*faviconUrl,\s*sizes:\s*"any"/, "inline favicon object must be gone in favour of the shared builder");
  assert.match(layout, /brand-logo-day/);
  assert.match(layout, /brand-logo-night/);
  assert.match(layout, /resolveLogoSlotMode/);

  const adminLayout = readSource("app/admin/layout.tsx");
  assert.match(adminLayout, /export async function generateMetadata/);
  assert.match(adminLayout, /loadPublicSiteConfig\(\)/);
  assert.match(adminLayout, /buildSiteIconsMetadata\(config\.brandFaviconUrl\)/);
  assert.match(adminLayout, /Operator Studio/);

  const faviconRoute = readSource("app/favicon.ico/route.ts");
  assert.match(faviconRoute, /loadPublicSiteConfig/);
  assert.match(
    faviconRoute,
    /resolveFaviconAction\(config\.brandFaviconUrl\)/,
    "the route must act on the unit-tested decision helper",
  );
  assert.match(faviconRoute, /public.*default-favicon\.ico|default-favicon\.ico/);
  assert.match(faviconRoute, /export const dynamic = "force-dynamic"/);
  // `resolveFaviconAction` lives in lib/site-icons.ts (a route file may not
  // export non-route fields — `next build` rejects them) and applies the
  // strict `extractLocalUploadFilename` allowlist; both are pinned below.
  const siteIcons = readSource("lib/site-icons.ts");
  assert.match(siteIcons, /export function extractLocalUploadFilename/);
  assert.match(siteIcons, /export function resolveFaviconAction/);
});

test("inferIconMimeType maps known extensions, ignoring query/hash and case", () => {
  assert.equal(inferIconMimeType("/uploads/mark.png"), "image/png");
  assert.equal(inferIconMimeType("/uploads/mark.PNG?v=1#frag"), "image/png");
  assert.equal(inferIconMimeType("https://cdn.example/mark.webp"), "image/webp");
  assert.equal(inferIconMimeType("/mark.jpg"), "image/jpeg");
  assert.equal(inferIconMimeType("/mark.JPEG?x=1"), "image/jpeg");
  assert.equal(inferIconMimeType("/mark.avif#frag"), "image/avif");
  assert.equal(inferIconMimeType("/mark.svg"), "image/svg+xml");
  assert.equal(inferIconMimeType("/favicon.ico"), "image/x-icon");
  assert.equal(inferIconMimeType("/mark.gif"), undefined);
  assert.equal(inferIconMimeType("/mark"), undefined);
  assert.equal(inferIconMimeType(""), undefined);
});

test("extractLocalUploadFilename only matches strict upload filenames", () => {
  const uuid = "123e4567-e89b-12d3-a456-426614174000.png";
  assert.equal(extractLocalUploadFilename(`/uploads/${uuid}`), uuid);
  assert.equal(extractLocalUploadFilename(`/api/uploads/${uuid}`), uuid);
  assert.equal(extractLocalUploadFilename(`  /uploads/${uuid}?v=1  `), uuid);
  assert.equal(extractLocalUploadFilename(`/uploads/${uuid}#top`), uuid);
  const uuidWebp = "123e4567-e89b-12d3-a456-426614174000.webp";
  assert.equal(extractLocalUploadFilename(`/uploads/${uuidWebp}`), uuidWebp);

  for (const bad of [
    "/uploads/mark.png",
    "/uploads/../secret.png",
    "/uploads/../../etc/passwd",
    "/uploads/123e4567-e89b-12d3-a456-426614174000.svg",
    "/uploads/123e4567-e89b-12d3-a456-426614174000.PNG",
    "/uploads/123e4567-e89b-12d3-a456-426614174000.png/../x.png",
    "https://cdn.example/mark.png",
    "",
  ]) {
    assert.equal(extractLocalUploadFilename(bad), null, `must reject ${bad}`);
  }
});

test("buildSiteIconsMetadata emits typed 32/192/any entries for a configured favicon", () => {
  const png = buildSiteIconsMetadata("/uploads/mark.png");
  assert.deepEqual(png.icon, [
    { url: "/uploads/mark.png", sizes: "32x32", type: "image/png" },
    { url: "/uploads/mark.png", sizes: "192x192", type: "image/png" },
    { url: "/uploads/mark.png", sizes: "any", type: "image/png" },
  ]);
  assert.deepEqual(png.shortcut, [{ url: "/uploads/mark.png", type: "image/png" }]);
  assert.deepEqual(png.apple, [{ url: "/uploads/mark.png", type: "image/png" }]);

  const webp = buildSiteIconsMetadata("https://cdn.example/mark.webp?v=2");
  assert.deepEqual(webp.icon, [
    { url: "https://cdn.example/mark.webp?v=2", sizes: "32x32", type: "image/webp" },
    { url: "https://cdn.example/mark.webp?v=2", sizes: "192x192", type: "image/webp" },
    { url: "https://cdn.example/mark.webp?v=2", sizes: "any", type: "image/webp" },
  ]);

  // Unknown extension: still offered, but untyped.
  const unknown = buildSiteIconsMetadata("/uploads/mark.gif");
  assert.deepEqual(unknown.icon, [
    { url: "/uploads/mark.gif", sizes: "32x32" },
    { url: "/uploads/mark.gif", sizes: "192x192" },
    { url: "/uploads/mark.gif", sizes: "any" },
  ]);
});

test("resolveFaviconAction decides upload vs redirect vs default", () => {
  const uuid = "123e4567-e89b-12d3-a456-426614174000.png";
  assert.deepEqual(resolveFaviconAction(null), { kind: "default" });
  assert.deepEqual(resolveFaviconAction(undefined), { kind: "default" });
  assert.deepEqual(resolveFaviconAction(""), { kind: "default" });
  assert.deepEqual(resolveFaviconAction("   "), { kind: "default" });
  assert.deepEqual(resolveFaviconAction(`/uploads/${uuid}`), {
    kind: "upload",
    filename: uuid,
  });
  assert.deepEqual(resolveFaviconAction(`/api/uploads/${uuid}`), {
    kind: "upload",
    filename: uuid,
  });
  assert.deepEqual(resolveFaviconAction("https://cdn.example/mark.png"), {
    kind: "redirect",
    url: "https://cdn.example/mark.png",
  });
  assert.deepEqual(resolveFaviconAction("http://cdn.example/mark.png"), {
    kind: "redirect",
    url: "http://cdn.example/mark.png",
  });
  // Path traversal / unknown schemes / non-upload paths all fall back.
  assert.deepEqual(resolveFaviconAction("/uploads/../../etc/passwd"), { kind: "default" });
  assert.deepEqual(resolveFaviconAction("javascript:alert(1)"), { kind: "default" });
  assert.deepEqual(resolveFaviconAction("data:image/svg+xml;base64,AAAA"), { kind: "default" });
});

test("loadPublicSiteConfig is exported and resolves via resolveSiteConfig", () => {
  assert.equal(typeof loadPublicSiteConfig, "function");
});

test("buildSiteIconsMetadata falls back to the default mark when blank", () => {
  const expected = {
    icon: [
      { url: "/default-icon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", type: "image/x-icon", sizes: "32x32" },
    ],
    shortcut: [{ url: "/favicon.ico", type: "image/x-icon" }],
  };
  assert.deepEqual(buildSiteIconsMetadata(null), expected);
  assert.deepEqual(buildSiteIconsMetadata(undefined), expected);
  assert.deepEqual(buildSiteIconsMetadata(""), expected);
  assert.deepEqual(buildSiteIconsMetadata("   "), expected);
});

test("globals.css Daylight/Nocturne tokens match Option B Deep Charcoal spec", () => {
  const css = readSource("app/globals.css");
  // Daylight tokens.
  assert.match(css, /--color-bone:\s*#fcf9ef;/);
  assert.match(css, /--color-ecru:\s*#f5efe2;/);
  assert.match(css, /--color-sand:\s*#e6dccb;/);
  assert.match(css, /--color-linen:\s*#d3c5b1;/);
  assert.match(css, /--color-charcoal:\s*#2b1f1a;/);
  assert.match(css, /--color-ink-soft:\s*#6b574c;/);
  assert.match(css, /--color-glow:\s*#8a533b;/);
  assert.match(css, /--color-glow-ember:\s*#a0654b;/);
  assert.match(css, /--color-lamp-glow:\s*#e59a32;/);
  assert.match(css, /--surface-page:\s*#fcf9ef;/);
  assert.match(css, /--surface-card:\s*#fffdf8;/);
  assert.match(css, /--surface-elevated:\s*#f5efe2;/);
  assert.match(css, /--surface-stage:\s*#f2ebdc;/);
  assert.match(css, /--surface-glass:\s*rgba\(252, 249, 239, 0\.96\);/);
  assert.match(css, /--text-primary:\s*#2b1f1a;/);
  assert.match(css, /--text-secondary:\s*#6b574c;/);
  assert.match(css, /--text-on-glow:\s*#fcf9ef;/);
  assert.match(css, /--border-hairline:\s*#e6dccb;/);
  assert.match(css, /--border-strong:\s*#2b1f1a;/);

  // Nocturne (Option B Deep Charcoal).
  const nightBlock = css.match(/html\[data-atmosphere="night"\]\s*\{[\s\S]*?\n\}/);
  assert.ok(nightBlock);
  assert.match(nightBlock[0], /--color-bone:\s*#14110f;/);
  assert.match(nightBlock[0], /--color-ecru:\s*#1b1714;/);
  assert.match(nightBlock[0], /--color-sand:\s*#2e2823;/);
  assert.match(nightBlock[0], /--color-linen:\s*#403830;/);
  assert.match(nightBlock[0], /--color-charcoal:\s*#fcf9ef;/);
  assert.match(nightBlock[0], /--color-ink-soft:\s*#c4b8aa;/);
  assert.match(nightBlock[0], /--color-glow:\s*#d4936f;/);
  assert.match(nightBlock[0], /--color-glow-ember:\s*#b97755;/);
  assert.match(nightBlock[0], /--color-lamp-glow:\s*#f2a93b;/);
  assert.match(nightBlock[0], /--surface-page:\s*#14110f;/);
  assert.match(nightBlock[0], /--surface-card:\s*#1b1714;/);
  assert.match(nightBlock[0], /--surface-elevated:\s*#211c18;/);
  assert.match(nightBlock[0], /--surface-stage:\s*#171411;/);
  assert.match(nightBlock[0], /--surface-glass:\s*rgba\(20, 17, 15, 0\.96\);/);
  assert.match(nightBlock[0], /--text-primary:\s*#fcf9ef;/);
  assert.match(nightBlock[0], /--text-secondary:\s*#c4b8aa;/);
  assert.match(nightBlock[0], /--text-on-glow:\s*#14110f;/);
  assert.match(nightBlock[0], /--border-hairline:\s*#2e2823;/);
  assert.match(nightBlock[0], /--border-strong:\s*#fcf9ef;/);

  // Lit-lamp halo uses the incandescent glow token, not the AA text token.
  assert.match(css, /\.halo-2700k\s*\{[\s\S]*?var\(--color-lamp-glow\)/);
  assert.match(css, /\.warm-photo-cast\s*\{[\s\S]*?var\(--color-lamp-glow\)/);
  assert.match(css, /html\[data-atmosphere="night"\] \.hero-headline[\s\S]*?rgba\(20, 17, 15/);
  assert.match(css, /\.brand-logo-night\s*\{\s*display:\s*none;/);
  assert.match(css, /html\[data-atmosphere="night"\] \.brand-logo-day/);
});

test("email receipt aligns to Daylight brand palette", () => {
  const receipt = buildOrderEmailHtml({
    orderCode: "ORD-PALETTE-1",
    status: "reserved",
    paymentMethod: "fps",
    productTitle: "Test Piece",
    productSlug: "test-piece",
    quantity: 1,
    unitPriceCents: 10000,
    totalCents: 10000,
    currency: "HKD",
    expiresAt: "2026-10-16T12:00:00Z",
    createdAt: "2026-10-16T10:00:00Z",
    brandName: "TEST",
    siteUrl: "https://shop.example.com",
    locale: "en",
  });
  assert.match(receipt.html, /background:#fcf9ef/);
  assert.match(receipt.html, /background:#fffdf8/);
  assert.match(receipt.html, /color:#2b1f1a/);
  assert.match(receipt.html, /color:#6b574c/);
  assert.match(receipt.html, /#e6dccb/);
  assert.match(receipt.html, /#f0e7d8/);
  assert.match(receipt.html, /#8a533b/);
  assert.match(receipt.html, /background:#2b1f1a;color:#fcf9ef/);
});

test("admin settings exposes 5 logo controls with upload fields", () => {
  const settings = readSource("app/admin/(authed)/settings/page.tsx");
  assert.match(settings, /key: "brand\.logo_url"/);
  assert.match(settings, /key: "brand\.logo_dark_url"/);
  assert.match(settings, /key: "brand\.footer_logo_url"/);
  assert.match(settings, /key: "brand\.footer_logo_dark_url"/);
  assert.match(settings, /key: "brand\.favicon_url"/);
  assert.match(settings, /envVar: "NEXT_PUBLIC_BRAND_LOGO_DARK_URL"/);
  assert.match(settings, /envVar: "NEXT_PUBLIC_BRAND_FOOTER_LOGO_URL"/);
  assert.match(settings, /envVar: "NEXT_PUBLIC_BRAND_FOOTER_LOGO_DARK_URL"/);
  assert.match(settings, /envVar: "NEXT_PUBLIC_BRAND_FAVICON_URL"/);
  assert.match(settings, /AdminLogoUploadField/);
  assert.match(settings, /uploadConfig\?: \{/);
});
