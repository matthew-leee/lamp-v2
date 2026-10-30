/**
 * W2-C — Hydration stability contracts.
 *
 * React 19 diffs the WHOLE document on hydration, so anything that writes to the
 * root (`<html data-atmosphere>`, `--header-height`) or appends nodes to
 * `<body>` while Next is still hydrating a streamed route segment can surface as
 * a hydration-mismatch diagnostic against the `<html>` chain:
 *
 *   "A tree hydrated but some attributes of the server rendered HTML didn't
 *    match the client properties. This won't be patched up."
 *
 * The pixel/console-level proof is the real-browser Stage 3 audit
 * (`run-stage3.mjs`, 25/25 with zero console errors). The invariants here are
 * the ones that must never silently regress:
 *   1. `<html>` keeps the React-owned attributes deterministic
 *      (`lang`, `data-scroll-behavior`) and declares
 *      `suppressHydrationWarning` for the two values that client code owns.
 *   2. Exactly one code path owns each non-react root value:
 *      `StorefrontProvider` -> `data-atmosphere`, `ExhibitionHeader` ->
 *      `--header-height` measured from its INNER wrapper (never the header box,
 *      which would ratchet through `min-block-size`).
 *   3. The server-rendered atmosphere default matches the client's first render,
 *      so the only thing an effect can do is flip the visitor's persisted choice
 *      — never a server/client branch.
 *   4. The dev-only annotation toolbar (which appends a portal host, shadow
 *      styles and a textarea straight into `document.body`) is mounted only
 *      after `load` + an idle window, so its DOM writes can never interleave
 *      with hydration.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readSource(relativePath) {
  return fs.readFileSync(path.join(webRoot, relativePath), "utf8");
}

/** Locate the `<html ...>` opening tag of the locale layout. */
function localeLayoutHtmlTag() {
  const layout = readSource("app/[lang]/layout.tsx");
  const start = layout.indexOf("<html");
  assert.notEqual(start, -1, "locale layout must render the <html> element");
  const end = layout.indexOf(">", layout.indexOf('data-scroll-behavior', start));
  assert.notEqual(end, -1, "locale layout <html> tag must be closed");
  return { layout, tag: layout.slice(start, end + 1) };
}

test("locale layout: <html> declares React-owned attributes and the hydration opt-out (W2-C)", () => {
  const { tag } = localeLayoutHtmlTag();

  assert.match(
    tag,
    /lang=\{htmlLang\[locale\]\}/,
    "<html lang> must come from the locale map so SSR and client agree",
  );
  assert.match(
    tag,
    /data-scroll-behavior="smooth"/,
    "Next 15.5 requires data-scroll-behavior=smooth on <html> to own the " +
      "stylesheet's smooth scrolling (otherwise every route transition logs a " +
      "console warning and Next stops force-disabling it for us)",
  );
  assert.match(
    tag,
    /suppressHydrationWarning/,
    "<html> must keep suppressHydrationWarning for the two script-owned values " +
      "(data-atmosphere, --header-height)",
  );
  assert.match(
    tag,
    /data-atmosphere="night"/,
    "SSR atmosphere default must be the same value StorefrontProvider starts " +
      "with (night), so hydration never sees a server/client branch",
  );
});

test("locale layout: no browser branch in the document shell (W2-C)", () => {
  const layout = readSource("app/[lang]/layout.tsx");
  assert.doesNotMatch(
    layout,
    /typeof\s+window/,
    "the document shell must not branch on `typeof window` — that is the " +
      "classic source of a server/client attribute mismatch",
  );
  assert.doesNotMatch(
    layout,
    /Math\.random|Date\.now\(\)/,
    "the document shell must not render non-deterministic values",
  );
});

test("storefront provider: atmosphere state starts at the SSR default and is restored from one key (W2-C)", () => {
  const provider = readSource("components/storefront-context.tsx");

  assert.match(
    provider,
    /useState<boolean>\(true\)/,
    "`lit` must start `true` (night = the SSR attribute) so the first client " +
      "render matches the server HTML",
  );
  assert.match(
    provider,
    /const ATMOSPHERE_STORAGE_KEY = "lamp_atmosphere_lit_v2";/,
    "the persisted atmosphere key must stay single-sourced",
  );
  assert.match(
    provider,
    /document\.documentElement\.dataset\.atmosphere/,
    "the provider is the owner of data-atmosphere",
  );

  // Only effects/handlers may write to the root: a module-scope write would run
  // before hydration everywhere it is imported.
  const moduleScope = provider.slice(0, provider.indexOf("export function StorefrontProvider"));
  assert.doesNotMatch(
    moduleScope,
    /document\./,
    "no module-scope DOM writes — root attributes are set from effects/handlers",
  );
});

test("exhibition header: --header-height is measured from the inner wrapper, never the header box (W2-C)", () => {
  const header = readSource("components/exhibition-header.tsx");

  assert.match(
    header,
    /document\.documentElement\.style\.setProperty\(\s*"--header-height"/,
    "--header-height must be published on the document root",
  );
  assert.match(
    header,
    /inner\.getBoundingClientRect\(\)\.height/,
    "measurement must come from the inner content wrapper + border chrome",
  );
  assert.doesNotMatch(
    header,
    /header\.getBoundingClientRect\(/,
    "measuring the <header> itself feeds min-block-size: var(--header-height) " +
      "back into its own input and ratchets the header taller on every pass",
  );
  assert.match(
    header,
    /ResizeObserver/,
    "the measurement must be observer-driven (tiers, wrapping, locale, fonts)",
  );
  assert.match(
    header,
    /requestAnimationFrame/,
    "observers must coalesce bursts into one measurement per frame",
  );
});

test("dev annotation toolbar mounts only after load + idle, never during hydration (W2-C)", () => {
  const source = readSource("components/dev-agentation.tsx");

  // The toolbar renders only behind the `mounted` flag ...
  assert.match(
    source,
    /if \(process\.env\.NODE_ENV !== "development" \|\| !mounted\) \{\s*return null;\s*\}/,
    "Agentation must never render before the deferred mount flag flips",
  );
  // ... which is flipped after the window `load` event ...
  assert.match(
    source,
    /addEventListener\("load", onLoad, \{ once: true \}\)/,
    "the toolbar must wait for the window load event",
  );
  assert.match(
    source,
    /readyState === "complete"/,
    "an already-loaded document must still take the deferred path",
  );
  // ... and after an idle window on the main thread ...
  assert.match(
    source,
    /requestIdleCallback\(mount, \{ timeout: IDLE_TIMEOUT_MS \}\)/,
    "the toolbar must mount from a requestIdleCallback window",
  );
  assert.match(
    source,
    /setTimeout\(mount, IDLE_TIMEOUT_MS\)/,
    "engines without requestIdleCallback must fall back to a timeout",
  );
  // ... after the hydration commit has been painted.
  assert.match(
    source,
    /requestAnimationFrame/,
    "two animation frames guarantee the hydration commit is painted first",
  );
  assert.match(
    source,
    /cancelAnimationFrame|cancelIdleCallback|clearTimeout/,
    "deferred handles must be cleaned up on unmount",
  );

  // The <Agentation> element itself must appear after the mount gate.
  const gate = source.indexOf("!mounted");
  const render = source.indexOf("<Agentation");
  assert.ok(gate !== -1 && render > gate, "the toolbar JSX must render after the mount gate");
  assert.match(
    source,
    /data-agentation-portal/,
    "the deferral exists because the toolbar appends a portal host to <body> — " +
      "keep the reason documented with the component",
  );
});

// ---------------------------------------------------------------------------
// Browser-injected attributes on the operator studio (founder report 2026-10-30)
//
// Chromium's built-in Autofill agent stamps `__gcruniqueid` onto text-like form
// controls (and their `<form>`) and `__gcrremoteframetoken` onto the frame
// BEFORE React hydrates the server HTML. React 19 then logs
//   "A tree hydrated but some attributes of the server rendered HTML didn't
//    match the client properties. This won't be patched up."
// on every admin page with a form, even though the server HTML contains none of
// those attributes (verified: `/admin/login` output is clean, and headless
// Chromium without the desktop autofill agent injects nothing).
//
// `suppressHydrationWarning` is React's documented one-level escape hatch, so it
// must sit on the ROOT shell (frame token) AND on each control (field id) — a
// root-only suppression does not cover descendants. Removing either half
// brings the diagnostic straight back in the operator's browser.
// ---------------------------------------------------------------------------
function stripJsComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

test("admin studio: the root shell opts out of browser-injected frame tokens", () => {
  const raw = readSource("app/admin/layout.tsx");
  const layout = stripJsComments(raw);

  const htmlStart = layout.indexOf("<html");
  const htmlTag = layout.slice(htmlStart, layout.indexOf(">", htmlStart) + 1);
  assert.match(
    htmlTag,
    /suppressHydrationWarning/,
    "<html> must suppress the `__gcrremoteframetoken` Chromium's autofill agent " +
      "adds before hydration (the locale layout already does this)",
  );

  // The <body> opening tag, read as a tag (not an arbitrary character slice).
  const bodyStart = layout.indexOf("<body");
  const bodyTag = layout.slice(bodyStart, layout.indexOf(">", bodyStart) + 1);
  assert.match(
    bodyTag,
    /suppressHydrationWarning/,
    "<body> carries the same root-level contract as the storefront shell",
  );

  // The rationale lives once, centrally — not repeated in every file.
  assert.match(
    raw,
    /Autofill|autofill/,
    "app/admin/layout.tsx must document WHY (browser-injected, not our mismatch)",
  );
});

/**
 * Every admin surface that renders a form control opts out individually.
 *
 * `suppressHydrationWarning` is a React prop, is ONE level deep, and leaves no
 * DOM trace, so a source scan is the only static check available; the browser
 * contract is proven by `scripts/hydration-injection.mjs`
 * (it stamps the real attributes before hydration and asserts zero warnings).
 *
 * The invariant is per-element, not per-file: an admin page could keep one
 * suppression and silently lose the rest, which is exactly what a
 * "file contains the string" assertion fails to catch.
 */
function autofillTargets(source) {
  // Chromium's autofill agent stamps TEXT-LIKE controls and the <form> that owns
  // them. Hidden / submit / file / button / reset inputs are never stamped, and
  // a button-only form has no field to stamp — so neither needs an opt-out.
  const controlRe = /<(input|textarea|select)\b([^>]*)>/g;
  const textLike = [];
  let match;
  while ((match = controlRe.exec(source)) !== null) {
    const [, tag, attrs] = match;
    if (tag === "input" && /type="(hidden|submit|file|button|reset)"/.test(attrs)) continue;
    textLike.push(match.index);
  }

  // Which of those controls live inside a <form>? Each such form is stamped too
  // (a button-only or hidden-input-only form is not an autofill target).
  const hasTextLike = (block) => {
    const re = /<(input|textarea|select)\b([^>]*)>/g;
    let m;
    let i;
    while ((m = re.exec(block)) !== null) {
      const [, tag, attrs] = m;
      if (tag === "input" && /type="(hidden|submit|file|button|reset)"/.test(attrs)) continue;
      i = 1;
    }
    return i === 1;
  };
  const formRe = /<form\b/g;
  let stampedForms = 0;
  let formMatch;
  while ((formMatch = formRe.exec(source)) !== null) {
    const end = source.indexOf("</form>", formMatch.index);
    const block = source.slice(formMatch.index, end === -1 ? source.length : end);
    if (hasTextLike(block)) stampedForms += 1;
  }
  return textLike.length + stampedForms;
}

test("admin studio: every form control opts out of the autofill field id", () => {
  const surfaces = [
    "app/admin/login/page.tsx",
    "app/admin/(authed)/settings/page.tsx",
    "app/admin/(authed)/products/page.tsx",
    "app/admin/(authed)/orders/page.tsx",
    "app/admin/(authed)/site-content/page.tsx",
    "components/admin-product-studio-client.tsx",
    "components/admin-csv-sync-client.tsx",
  ];

  for (const file of surfaces) {
    const source = stripJsComments(readSource(file));
    const targets = autofillTargets(source);
    const suppressed = (source.match(/suppressHydrationWarning/g) ?? []).length;
    assert.ok(targets > 0, `${file} should render at least one autofill target`);
    assert.ok(
      suppressed >= targets,
      `${file}: ${targets} autofill targets but only ${suppressed} ` +
        `suppressHydrationWarning — every form control needs its own (the ` +
        `suppression is not inherited by children)`,
    );
  }
});

test("admin studio: the Site Copy Studio form is generated once and suppresses per key", () => {
  const studio = stripJsComments(readSource("app/admin/(authed)/site-content/page.tsx"));
  // One mapped form template, not one hand-written form per key.
  assert.equal(
    (studio.match(/action="\/admin\/api\/site-content"/g) ?? []).length,
    1,
    "the studio renders a single mapped form template",
  );
  assert.match(studio, /suppressHydrationWarning/g);
  // The body of the map must carry the suppressions, so the generated instances
  // inherit them; a suppression outside the map would cover nothing.
  const formStart = studio.indexOf("<form");
  const formEnd = studio.indexOf("</form>", formStart);
  const formBlock = studio.slice(formStart, formEnd);
  assert.match(formBlock, /suppressHydrationWarning/, "the mapped <form> opts out");
  assert.equal(
    (formBlock.match(/<(textarea|input)\b[^>]*suppressHydrationWarning/g) ?? []).length,
    2,
    "both locale textareas opt out individually",
  );
});
