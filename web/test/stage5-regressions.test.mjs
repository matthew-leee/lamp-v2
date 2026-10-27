/**
 * Stage 5 fix-loop regression contracts (G-01 … G-07).
 *
 * The pixel-level proof for every one of these lives in the real-browser audit
 * (`artifacts/ui-audit/<session>/`, Stage 5 `stage5-fix1`): eight viewports with
 * `scrollWidth <= clientWidth` and a bounding-box sweep, zero console/page
 * errors, zero broken images. These tests pin down the INVARIANTS that made
 * those findings possible in the first place, so a later refactor cannot
 * silently bring them back:
 *
 *   G-01  the app ships a real icon route, so Chromium never 404s /favicon.ico
 *   G-02  the checkout hold countdown is deterministic on the server + first
 *         hydration pass (no `Date.now()` inside `useState`)
 *   G-03  the desktop header's wide utility labels only appear at `xl:`, and the
 *         3-zone tracks are not the symmetric `1fr auto 1fr` that doubled the
 *         wider side and pushed the cart past the viewport between 768–1400px
 *   G-04  the sticky glass is opaque enough (0.96) that cards cannot bleed
 *         through it while scrolled
 *   G-05  spec copy is localised at render time (see spec-localization.test.mjs)
 *   G-06  the Hero rotation order comes from product data (hero-order.test.mjs)
 *   G-07  the five-column colourway card keeps readable typography while still
 *         aligning rows with CSS subgrid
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

// ---------------------------------------------------------------------------
// G-01 — favicon / app icon
// ---------------------------------------------------------------------------
test("G-01: app/icon.svg is a valid, brand-neutral architectural mark", () => {
  const svg = readSource("app/icon.svg");
  assert.match(svg, /^<svg\b/, "icon.svg must be an SVG document");
  assert.match(svg, /viewBox="0 0 \d+ \d+"/, "SVG needs a viewBox to scale to 16px");
  assert.match(svg, /<title>/, "the icon must carry an accessible title");
  // NAME-01: the icon is presentation-only. It is a pure vector mark — no
  // lettering — so whatever white-label operator configures `brand.name`, the
  // artwork can never smuggle a different brand identity into the tab.
  assert.doesNotMatch(svg, /<text\b/, "the icon must not letter a brand name");
  assert.doesNotMatch(svg, /<foreignObject\b/);
  assert.doesNotMatch(svg, /<image\b/, "the icon must be vector, not an embedded raster");
});

test("G-01: app/favicon.ico is a real ICO that Chromium can decode", () => {
  const ico = fs.readFileSync(path.join(webRoot, "app/favicon.ico"));
  assert.ok(ico.length > 100, "/favicon.ico must not be a placeholder");
  assert.equal(ico.readUInt16LE(0), 0, "ICONDIR.reserved");
  assert.equal(ico.readUInt16LE(2), 1, "ICONDIR.type must be 1 (icon)");
  const count = ico.readUInt16LE(4);
  assert.ok(count >= 1, "the ICO must contain at least one image");
  const size = ico.readUInt32LE(6 + 8);
  const offset = ico.readUInt32LE(6 + 12);
  assert.equal(
    ico.length,
    offset + size,
    "the ICO payload offset/size must match the file length",
  );
  // PNG-in-ICO (Vista+) is what the rasteriser emits; verify the signature.
  assert.equal(ico.subarray(offset, offset + 8).toString("hex"), "89504e470d0a1a0a");
});

// ---------------------------------------------------------------------------
// G-02 — deterministic checkout countdown
// ---------------------------------------------------------------------------
test("G-02: the hold countdown never reads the clock during SSR/hydration", () => {
  const source = readSource("components/checkout-settlement-client.tsx");

  const stateInit = /useState<\{[\s\S]*?\}>\(\s*\(\)\s*=>\s*\(\s*\{([\s\S]*?)\}\s*\)\s*,?\s*\)/.exec(
    source,
  );
  assert.ok(stateInit, "countdown state must be an explicitly typed initialiser");
  assert.doesNotMatch(
    stateInit[1],
    /formatRemainingTime|Date\.now/,
    "a `Date.now()`-derived value inside useState() renders differently on the " +
      "server and during hydration — that IS the G-02 mismatch",
  );
  assert.match(
    stateInit[1],
    /label:\s*"--:--"/,
    "the SSR/first-paint label must be a deterministic placeholder",
  );
  assert.match(stateInit[1], /expired:\s*false/);

  // The real value is computed from the effect, which only runs client-side.
  assert.match(
    source,
    /useEffect\(\(\)\s*=>\s*\{[\s\S]*?formatRemainingTime\(order\.expires_at\)[\s\S]*?\}, \[order\.expires_at\]\)/,
    "the countdown must be filled from a client effect keyed on expires_at",
  );
  const effect = source.slice(
    source.indexOf("useEffect(() => {\n    const tick"),
    source.indexOf("}, [order.expires_at]);"),
  );
  assert.match(effect, /tick\(\);/, "the effect must paint the real value on mount");
  assert.match(effect, /setInterval\(tick, 1000\)/, "and keep ticking every second");
});

// ---------------------------------------------------------------------------
// G-03 — header fits every width
// ---------------------------------------------------------------------------
test("G-03: the desktop header uses auto|1fr|auto tracks, not symmetric 1fr|auto|1fr", () => {
  const header = readSource("components/exhibition-header.tsx");
  assert.match(
    header,
    /md:grid-cols-\[auto_minmax\(0,1fr\)_auto\]/,
    "symmetric `1fr auto 1fr` reserves the wider side twice (≈986px for the " +
      "utility cluster), which cannot coexist with the centre nav inside " +
      "max-w-7xl — the cart used to overflow the viewport from 768px up",
  );
  assert.doesNotMatch(
    header,
    /md:grid-cols-\[1fr_auto_1fr\]/,
    "keep the asymmetric tracks: the middle track absorbs the slack",
  );
});

test("G-03: the wide utility labels only appear from xl:, compact ones below", () => {
  const header = readSource("components/exhibition-header.tsx");

  // Shopping Cart: glyph + count badge below xl, full bilingual label from xl.
  assert.match(
    header,
    /<span className="hidden xl:inline-flex">\s*<BilingualIntrinsicLabel text=\{ui\.navBag\}/,
    "the full `Shopping Cart / 購物車` label is ~179px wide and must wait for xl:",
  );
  assert.match(header, /className="size-4 sm:size-\[18px\] xl:hidden"/);
  assert.match(
    header,
    /xl:static xl:right-auto xl:top-auto xl:min-w-0 xl:px-1\.5 xl:text-\[11px\]/,
    "the count pill only joins the label inline from xl:; below it is a badge",
  );

  // Room dimmer: compact Kelvin read-out below xl, full daylight label from xl.
  assert.match(
    header,
    /className="tabular-nums hidden min-\[360px\]:inline-flex xl:hidden"/,
    "the compact Kelvin read-out must cover 360px → 1279px",
  );
  assert.match(
    header,
    /<span className="hidden xl:inline-flex">\s*<span className="intrinsic-stack">\s*<span>\{activeAtmosphereLabel\}/,
    "the full `Daylight 5500K / Nocturne 2700K` label (~204px) waits for xl:",
  );
  assert.match(
    header,
    /px-1\.5 py-0\.5 text-\[10px\] leading-none text-\[var\(--text-secondary\)\] xl:inline-block/,
    "the `L` shortcut hint belongs to the full label, so it starts at xl: too",
  );

  // Both compact labels stay intrinsic stacks, so a state toggle or a locale
  // swap cannot change the button width (zero shift requirement).
  assert.match(
    header,
    /allAtmosphereShortLabels\.map/,
    "the compact label must reserve both temperatures intrinsically",
  );
  assert.match(
    header,
    /const allAtmosphereShortLabels = Array\.from\(\s*new Set\(\[/,
    "the reserved labels must be deduped: both locales render `5500K`/`2700K`, " +
      "so a raw list collides on its React key (a console error on every page)",
  );
  assert.doesNotMatch(
    header,
    /sm-only-inline-grid/,
    "the retired sm-only-inline-grid tier showed the full label from 640px",
  );
});

test("G-03: the centre nav can shrink instead of pushing the utilities off-screen", () => {
  const header = readSource("components/exhibition-header.tsx");
  assert.match(
    header,
    /className="hidden min-w-0 items-center justify-self-center gap-4/,
    "the nav sits in the minmax(0,1fr) track, so it needs min-w-0 to wrap " +
      "rather than overflow for an unusually long operator brand",
  );
  // The zero-shift primitive is unchanged.
  assert.match(header, /\.intrinsic-stack|className="intrinsic-stack"/);
  assert.match(readSource("app/globals.css"), /\.intrinsic-stack \{/);
});

// ---------------------------------------------------------------------------
// G-04 — sticky header opacity
// ---------------------------------------------------------------------------
test("G-04: the sticky glass is 0.96 opaque in both atmospheres", () => {
  const css = readSource("app/globals.css");
  assert.match(css, /--surface-glass: rgba\(246, 241, 235, 0\.96\)/, "daylight");
  assert.match(css, /--surface-glass: rgba\(17, 16, 14, 0\.96\)/, "nocturne");
  assert.doesNotMatch(css, /0\.86\)/, "no stale 0.86 alpha may remain");
});

test("G-04: the 20px blur ships as the Tailwind utility, not a literal longhand", () => {
  // Tailwind v4 minifies globals.css with Lightning CSS, which rewrites a
  // literal `backdrop-filter: blur(20px)` / `-webkit-backdrop-filter: blur(20px)`
  // pair down to the vendor-only longhand. Current Chrome has removed that
  // alias, so the header computed `backdrop-filter: none` and the glass never
  // blurred. The utility's `var(--tw-backdrop-blur, …)` chain survives minification
  // and emits BOTH longhands.
  const css = readSource("app/globals.css");
  const header = readSource("components/exhibition-header.tsx");
  // Comments explain the trap, so only real declarations are checked.
  const declarations = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(
    header,
    /className="glass-header backdrop-blur-\[20px\] no-print sticky/,
    "the frosted blur must be applied by the surviving utility",
  );
  assert.doesNotMatch(
    declarations,
    /backdrop-filter:\s*blur\(/,
    "a literal backdrop-filter in globals.css is silently reduced to the " +
      "vendor-only longhand by Lightning CSS and does NOT blur in Chrome",
  );
  assert.match(css, /Lightning CSS/ , "keep the reason documented next to the rule");
});

// ---------------------------------------------------------------------------
// G-05 — spec localisation wiring
// ---------------------------------------------------------------------------
test("G-05: storefront metadata lines and PDP spec rows are localised", () => {
  const home = readSource("components/exhibition-home-client.tsx");
  const story = readSource("components/product-story-client.tsx");

  assert.match(
    home,
    /formatDesignYear\(product\.design_year, lang\)/,
    "the lineup metadata line must localise design_year",
  );
  assert.match(story, /value: formatDesignYear\(product\.design_year, lang\)/);
  assert.match(story, /value: formatLightSource\(product\.light_source, lang\)/);
  assert.match(
    story,
    /formatDesignYear\(product\.design_year, lang\),\s*\]\s*\.filter\(Boolean\)/,
    "the PDP header metadata line must localise design_year",
  );
});

// ---------------------------------------------------------------------------
// G-06 — Hero ordering + daylight framing
// ---------------------------------------------------------------------------
test("G-06: the Hero rotates the data-derived order, not raw database order", () => {
  const home = readSource("components/exhibition-home-client.tsx");
  assert.match(home, /orderHeroSlides\(products\)/);
  assert.match(
    home,
    /const activeHeroProduct = heroSlides\[heroIndex\] \?\? heroSlides\[0\]/,
    "the stage must read the ordered slide list",
  );
  assert.match(
    home,
    /const heroCount = heroSlides\.length/,
    "rotation bounds must use the ordered list length",
  );
  // Galleries keep operator order (no re-sorting of the lineup data).
  assert.match(home, /const phProducts = products\.filter/);
  assert.match(home, /const panthellaProducts = products\.filter/);
});

test("G-06: contained photos get a matte so a dark cut-out reads as a framed print", () => {
  const stage = readSource("components/lamp-stage.tsx");
  assert.match(
    stage,
    /fit === "contain" \? "object-contain p-4 sm:p-6"/,
    "the hero/dialogue stage uses fit=contain; the matte is what frames a " +
      "single-photo cut-out inside the light stage",
  );
  // MEDIA-01 plain-photo path: no tinting/bloom for single-photo SKUs.
  assert.match(stage, /const hasLitEffect = validDayUrl !== "" && validLitUrl !== ""/);
});

// ---------------------------------------------------------------------------
// G-07 — Gallery II card readability
// ---------------------------------------------------------------------------
test("G-07: the colourway card keeps subgrid + container queries and readable CTAs", () => {
  const home = readSource("components/exhibition-home-client.tsx");
  const cardStart = home.indexOf("const renderPortableCard");
  const cardEnd = home.indexOf('return (\n    <div className="mx-auto max-w-7xl', cardStart);
  assert.ok(cardStart !== -1 && cardEnd > cardStart, "renderPortableCard must exist");
  const card = home.slice(cardStart, cardEnd);

  assert.match(
    card,
    /className="card-exhibition row-span-4 grid grid-rows-subgrid gap-y-2 p-3\.5"/,
    "cross-card row alignment must stay on CSS subgrid",
  );
  assert.match(
    card,
    /className="@container self-end border-t border-\[var\(--border-hairline\)\] pt-3"/,
    "`@container` must stay on the inner CTA/footer wrapper — container-type on " +
      "the <article> would disqualify it from subgrid",
  );
  assert.match(card, /text-\[11px\] font-medium leading-snug/, "subtitle readability");
  assert.match(
    card,
    /@\[15rem\]:grid-cols-2/,
    "two-up CTAs only once the container can hold a full label",
  );
  assert.match(card, /text-\[11px\] font-medium tracking-\[0\.04em\]/);
  assert.doesNotMatch(
    card,
    /text-\[10px\] font-medium tracking-\[0\.08em\] uppercase text-\[var\(--surface-page\)\]/,
    "the old 10px CTA label must be gone",
  );
  // Titles still wrap instead of truncating (no magic heights, no truncate).
  assert.doesNotMatch(card, /truncate|min-h-\[/);
});
