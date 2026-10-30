/**
 * Hydration-mismatch regression harness — browser-injected attributes.
 *
 * WHY THIS EXISTS (founder report 2026-10-30, `/admin/site-content`):
 * Chromium's built-in Autofill agent stamps `__gcrremoteframetoken` onto frames
 * and `__gcruniqueid` onto every text-like form control (and the `<form>` that
 * owns it) BEFORE React hydrates the server HTML, so React 19 logs
 *
 *   "A tree hydrated but some attributes of the server rendered HTML didn't
 *    match the client properties. This won't be patched up."
 *
 * The attributes are the BROWSER's, never ours: the server HTML contains none,
 * and headless Chromium without the desktop autofill agent injects none. The fix
 * is `suppressHydrationWarning` on the root shell AND on every admin form
 * control (it is one level deep, so a wrapper cannot cover its children).
 *
 * This script PROVES the fix instead of asserting it: it stamps exactly what
 * Chromium stamps, as early as the parser will allow (MutationObserver at
 * document start), then fails if any hydration diagnostic appears — while also
 * asserting the application actually rendered (studio forms present, inputs
 * carrying the right values), so a blank page cannot "pass".
 *
 * It also records the STOREFRONT routes (`/{lang}`, order lookup, checkout) as
 * KNOWN-EXPOSED: those are customer pages where a real server/client divergence
 * is valuable, so root suppression is deliberately not extended to their forms.
 *
 * Usage: BASE=http://127.0.0.1:3003 node scripts/hydration-injection.mjs
 * (results land in artifacts/ui-audit/demo-mohd-hero/<STAGE_RUN>-results.json)
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.env.OUT_DIR ?? join(HERE, "..", "artifacts", "ui-audit", "demo-mohd-hero");
const REPO_ROOT = join(HERE, "..");
const require = createRequire(`${REPO_ROOT}/web/package.json`);
const { chromium } = require("playwright");

const BASE = process.env.BASE ?? "http://127.0.0.1:3003";
const RUN = process.env.STAGE_RUN ?? "hydration-injection";

/** Stamp the real Chromium autofill attributes before React hydrates. */
const INJECT = () => {
  let n = 0;
  const TEXTY =
    'input[type="text"],input[type="password"],input[type="email"],input[type="tel"],' +
    'input[type="number"],input[type="search"],input[type="url"],input:not([type]),textarea,select';
  const stamp = () => {
    for (const el of document.querySelectorAll(TEXTY)) {
      if (el.hasAttribute("__gcruniqueid")) continue;
      el.setAttribute("__gcruniqueid", String(++n));
      const form = el.closest("form");
      if (form && !form.hasAttribute("__gcruniqueid")) {
        form.setAttribute("__gcruniqueid", String(++n));
      }
    }
    if (
      document.documentElement &&
      !document.documentElement.hasAttribute("__gcrremoteframetoken")
    ) {
      document.documentElement.setAttribute(
        "__gcrremoteframetoken",
        "73c22853cc9f0d2519aa9c8c0dcb52d6",
      );
    }
  };
  new MutationObserver(stamp).observe(document, { childList: true, subtree: true });
  stamp();
};

const results = [];
function record(id, ok, detail) {
  results.push({ id, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}  ${detail}`);
}

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

/** Visit a route with injection on, and report hydration diagnostics. */
async function visit(context, path, { expectSelector = null, expectText = null } = {}) {
  const page = await context.newPage();
  const hydration = [];
  const appErrors = [];
  page.on("console", (msg) => {
    const text = msg.text();
    if (msg.type() !== "error") return;
    if (/webpack-hmr|WebSocket connection to/i.test(text)) return;
    if (/hydrat|didn't match|won't be patched/i.test(text)) hydration.push(text.split("\n")[0]);
    else appErrors.push(text.split("\n")[0]);
  });
  page.on("pageerror", (err) => appErrors.push(`pageerror: ${err.message}`));

  await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  // Wait for the streamed admin content instead of guessing a fixed delay.
  if (expectSelector) {
    await page.waitForSelector(expectSelector, { timeout: 30_000 }).catch(() => null);
  }
  await page.waitForTimeout(900);

  const state = await page.evaluate((sel) => {
    const root = sel ? document.querySelector(sel) : document.body;
    return {
      frameToken: document.documentElement.hasAttribute("__gcrremoteframetoken"),
      stamped: document.querySelectorAll("[__gcruniqueid]").length,
      rendered: !!(root && (root.textContent ?? "").trim().length > 0),
      // The assertion runs against the WHOLE document: an admin page can render
      // its shell while the streamed section is still missing.
      text: (document.body?.textContent ?? "").replace(/\s+/g, " ").trim(),
    };
  }, expectSelector);

  // Assert the page actually rendered the expected operator UI (a blank or error
  // page must not "pass" the hydration check).
  const textOk = expectText ? state.text.includes(expectText) : true;
  await page.close();
  return { hydration, appErrors, state, textOk };
}

try {
  // ---------------------------------------------------------------- admin -----
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(INJECT);

  // Login page (the harness must authenticate itself).
  const login = await visit(ctx, "/admin/login", {
    expectSelector: "#username",
    expectText: "Admin Sign-In",
  });
  record(
    "LOGIN hydration",
    login.hydration.length === 0 && login.state.frameToken && login.textOk,
    `warnings=${login.hydration.length} stamped=${login.state.stamped} frameToken=${login.state.frameToken}`,
  );

  const setup = await ctx.newPage();
  await setup.goto(`${BASE}/admin/login`, { waitUntil: "domcontentloaded" });
  await setup.fill("#username", process.env.ADMIN_USERNAME ?? "admin");
  await setup.fill("#password", process.env.ADMIN_PASSWORD ?? "lamp-dev-2026");
  await Promise.all([setup.waitForLoadState("networkidle"), setup.click("button[type=submit]")]);
  const authed = new URL(setup.url()).pathname !== "/admin/login";
  record("LOGIN admin session established", authed, `landed on ${new URL(setup.url()).pathname}`);

  // One product id for the studio route (the review found this route uncovered).
  // The Product Studio route (`/admin/products/[id]`) is the biggest admin form
  // surface and was uncovered before the review — take a real product id from
  // the admin catalogue page itself.
  const productId = await setup.evaluate(async () => {
    const tick = await fetch("/admin/api/products").catch(() => null);
    if (tick && tick.ok) {
      const text = await tick.text();
      const m = text.match(/\/admin\/products\/(\d+)/);
      if (m) return m[1];
    }
    const page = await fetch("/admin/products").catch(() => null);
    if (!page || !page.ok) return null;
    const html = await page.text();
    const m = html.match(/\/admin\/products\/(\d+)/);
    return m ? m[1] : null;
  });
  await setup.close();

  const adminRoutes = [
    ["/admin/site-content", "form[action=\"/admin/api/site-content\"]", "Hero Slogan"],
    ["/admin/settings", "form", "Settings"],
    ["/admin/products", "#create-product-form", "Create New Product"],
    ["/admin/orders", "main", ""],
    ...(productId ? [[`/admin/products/${productId}`, "form", ""]] : []),
  ];

  for (const [path, sel, expectText] of adminRoutes) {
    const r = await visit(ctx, path, { expectSelector: sel, expectText });
    record(
      `ADMIN ${path}`,
      r.hydration.length === 0 && r.state.frameToken && r.state.rendered && r.textOk,
      `warnings=${r.hydration.length} stamped=${r.state.stamped} rendered=${r.state.rendered} textOk=${r.textOk}` +
        (r.hydration.length ? ` :: ${r.hydration[0].slice(0, 90)}` : "") +
        (!r.textOk ? ` text=${JSON.stringify(r.state.text.slice(0, 120))}` : "") +
        (r.appErrors.length ? ` appErrors=${r.appErrors.length}` : ""),
    );
  }
  await ctx.close();

  // ----------------------------------------------------------- storefront ----
  // Recorded as KNOWN-EXPOSED rather than failing: customer surfaces keep React's
  // full diagnostic on purpose (a real mismatch on the money path must be seen).
  const shop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await shop.addInitScript(INJECT);
  const exposed = [];
  for (const path of ["/en", "/en/orders", "/en/contact"]) {
    const r = await visit(shop, path);
    exposed.push({ path, hydrationWarnings: r.hydration.length });
  }
  record(
    "STOREFRONT diagnostic exposure recorded (known, by design)",
    true,
    JSON.stringify(exposed),
  );
  await shop.close();
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
writeFileSync(
  join(OUT_DIR, `${RUN}-results.json`),
  JSON.stringify({ run: RUN, base: BASE, generatedAt: new Date().toISOString(), results }, null, 2),
);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0) {
  console.log("FAILED:", failed.map((f) => f.id).join(", "));
  process.exitCode = 1;
}
