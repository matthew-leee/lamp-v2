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

import {
  conciseHeroSlogan,
  heroSloganClauses,
  sanitizeHeroLeadCopy,
} from "../lib/format.ts";
import {
  buildHeroFilmstripSlots,
  heroFilmstripSlotCount,
  heroSlideA11yProps,
  isHeroSlotAccessible,
  orderHeroSlides,
  resolveHeroTrackIndex,
} from "../lib/hero-order.ts";
import { t, ui } from "../lib/i18n.ts";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readSource(relativePath) {
  return fs.readFileSync(path.join(webRoot, relativePath), "utf8");
}

/**
 * A stand-in catalogue of `count` Hero pieces. Only the identity matters here:
 * the filmstrip slot maths is pure and never looks at the media fields.
 */
function heroCatalogue(count) {
  return Array.from({ length: count }, (_, index) => ({
    slug: `piece-${index}`,
    art_variant: "dome",
    image_day_url: `/demo-assets/piece-${index}-day.webp`,
    image_lit_url: `/demo-assets/piece-${index}-lit.webp`,
  }));
}

// ---------------------------------------------------------------------------
// G-01 — favicon / app icon
// ---------------------------------------------------------------------------
test("G-01: public/default-icon.svg is a valid, brand-neutral architectural mark", () => {
  const svg = readSource("public/default-icon.svg");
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

test("G-01: public/default-favicon.ico is a real ICO that Chromium can decode", () => {
  const ico = fs.readFileSync(path.join(webRoot, "public/default-favicon.ico"));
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

test("G-01: no static app icon ships — the dynamic /favicon.ico route owns the tab icon", () => {
  // Next.js auto-injects `<link rel="icon" href="/favicon.ico" sizes="32x32"/>`
  // whenever `app/favicon.ico` (or `app/icon.svg`) exists as a static
  // App Router metadata file, and Chrome prefers that exact static .ico over
  // `brand.favicon_url`. The fallback therefore lives in `public/` and
  // `app/favicon.ico/route.ts` serves the configured upload / http(s)
  // redirect / default ICO — so the static files must stay gone.
  assert.equal(
    fs.existsSync(path.join(webRoot, "app/favicon.ico/route.ts")),
    true,
    "the dynamic /favicon.ico route must exist",
  );
  assert.equal(
    fs.existsSync(path.join(webRoot, "app/icon.svg")),
    false,
    "static app/icon.svg must not exist (Next would emit a conflicting icon link)",
  );
  const faviconStat = fs.statSync(path.join(webRoot, "app/favicon.ico"), {
    throwIfNoEntry: false,
  });
  assert.ok(
    faviconStat ? !faviconStat.isFile() : true,
    "static app/favicon.ico file must not exist (a directory holding route.ts is expected)",
  );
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
  assert.match(css, /--surface-glass: rgba\(252, 249, 239, 0\.96\)/, "daylight");
  assert.match(css, /--surface-glass: rgba\(20, 17, 15, 0\.96\)/, "nocturne");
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
  assert.match(
    home,
    /orderHeroSlides\(selectHeroProducts\(products\)\)/,
    "the Hero rotates the in-stock-scoped, data-derived order",
  );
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
  // Galleries keep operator order (no re-sorting of the lineup data): the
  // grouping partition preserves database order inside each gallery.
  assert.match(home, /partitionHomepageGalleries\(products\)/);
  assert.match(home, /panthellaProducts/);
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

// ---------------------------------------------------------------------------
// G-08…G-10 — demo/mohd-hero Hero (v2 continuous filmstrip)
//
// The pixel proof lives in `artifacts/ui-audit/demo-mohd-hero/` (`stage3-v2`
// plus the `stage5-fix2` re-capture): 320x568 / 390x844 / 768x1024 / 1024x768 /
// 1440x740 / 1440x900 in `/en` and `/zh-HK`, both atmospheres, plus
// mid-transition frames proving the track really glides.
//
// Per the AGENTS.md anti-handcuff rule these tests assert BEHAVIOUR and DOMAIN
// invariants — the real output of the pure copy helpers, the accessibility
// contract of the visible slides, the intrinsic filmstrip maths — not a snapshot
// of Tailwind utility strings a legitimate redesign would have to preserve.
// ---------------------------------------------------------------------------
test("G-08: the headline splits into whole ` · ` clauses, never mid-word", () => {
  const ZH = "丹麥建築光影 · 香港現貨典藏";
  const EN = "Sculptural Danish light, in Hong Kong.";

  // Behaviour of the real helper the component renders from.
  assert.deepEqual(heroSloganClauses(ZH), ["丹麥建築光影", "香港現貨典藏"]);

  for (const [label, slogan] of [
    ["zh-HK shipped headline", ZH],
    ["operator override", "丹麥光影 · 香港現貨 · 限量典藏"],
    ["en shipped headline", EN],
  ]) {
    const clauses = heroSloganClauses(slogan);
    assert.ok(clauses.length > 0, `${label}: never an empty clause list`);
    for (const clause of clauses) {
      assert.equal(clause.trim(), clause, `${label}: clauses are trimmed`);
      assert.notEqual(clause, "", `${label}: no empty clause`);
      assert.doesNotMatch(
        clause,
        /·/,
        `${label}: the separator must NOT live inside a clause — it rides with ` +
          "the clause it introduces, so no line can start with a lone middot",
      );
    }
    // Lossless at the seam: re-joining reproduces the normalized headline, so
    // the split can never drop or duplicate operator copy.
    assert.equal(clauses.join(" · "), slogan.replace(/\s*·\s*/g, " · ").trim());
  }

  // EN has no separator, so the shipped English markup stays byte-identical.
  assert.deepEqual(heroSloganClauses(EN), [EN]);

  // The LIVE zh-HK headline really is two clauses, so the seam is exercised by
  // the shipped copy and not only by an operator override.
  assert.equal(heroSloganClauses(t(ui.heroLeadFallback, "zh-HK")).length, 2);

});

test("G-08: conciseHeroSlogan renders operator copy VERBATIM, never a silent length fallback", () => {
  const enFallback = t(ui.heroLeadFallback, "en");
  const zhFallback = t(ui.heroLeadFallback, "zh-HK");

  // ADMIN-01: `hero.lead` is configurable in the Site Copy Studio, so a saved
  // value must reach the storefront EXACTLY as typed. A length gate here made
  // the studio a dead-end control (the founder saved a slogan and the Hero kept
  // rendering the shipped line).
  const eightWords = "Sculptural Danish light held in Hong Kong stock";
  const nineWords = `${eightWords} today`;
  const longSlogan =
    "Sculptural lighting from Copenhagen, held in Hong Kong for you.";
  assert.equal(conciseHeroSlogan(eightWords, "en"), eightWords);
  assert.equal(conciseHeroSlogan(nineWords, "en"), nineWords);
  assert.equal(conciseHeroSlogan(longSlogan, "en"), longSlogan);

  const twentyFourChars = "光".repeat(24);
  assert.equal(conciseHeroSlogan(twentyFourChars, "zh-HK"), twentyFourChars);

  // A forced editorial line break survives the round trip.
  const twoLines = "Sculptural Danish\nlight, in Hong Kong.";
  assert.equal(conciseHeroSlogan(twoLines, "en"), twoLines);
  assert.deepEqual(heroSloganClauses(twoLines), [
    "Sculptural Danish",
    "light, in Hong Kong.",
  ]);

  // Unsafe copy is still sanitised (TRUST-03 / DROP-01): a piece counter is
  // stripped, and copy that was ONLY a counter/provenance line falls back.
  assert.doesNotMatch(conciseHeroSlogan("16 numbered pieces in stock", "en"), /16|numbered/);
  assert.equal(conciseHeroSlogan("16 numbered pieces", "en"), enFallback);
  assert.equal(conciseHeroSlogan("16 件編號作品", "zh-HK"), zhFallback);
  assert.doesNotMatch(
    conciseHeroSlogan("Parallel import, curated for you", "en"),
    /parallel[\s-]*import/i,
  );
  assert.equal(conciseHeroSlogan("Parallel import", "en"), enFallback);

  // Empty input falls back to the shipped line: the Hero is never blank.
  for (const locale of ["en", "zh-HK"]) {
    const fallback = t(ui.heroLeadFallback, locale);
    assert.equal(conciseHeroSlogan("", locale), fallback);
    assert.equal(conciseHeroSlogan("   \n\t ", locale), fallback);
    assert.notEqual(fallback.trim(), "");
  }
});

test("G-08: operator Hero copy still passes the shared storefront safety gate", () => {
  const enFallback = t(ui.heroLeadFallback, "en");
  const zhFallback = t(ui.heroLeadFallback, "zh-HK");

  // TRUST-02: a competitor / showroom price comparison may never reach the
  // headline. (Defect found by the reviewer 2026-10-30: the raw-siteContent path
  // rendered "Save 15% under showroom retail" verbatim on the Hero.)
  for (const unsafe of [
    "Save 15% under showroom retail",
    "Priced under local retail",
    "低於本地陳列室定價",
    "15% off list price",
  ]) {
    assert.equal(
      sanitizeHeroLeadCopy(unsafe, /[\u3400-\u9fff]/.test(unsafe) ? "zh-HK" : "en"),
      /[\u3400-\u9fff]/.test(unsafe) ? zhFallback : enFallback,
      `competitor comparison must never render in the headline: ${unsafe}`,
    );
  }

  // DROP-01: every counter spelling the pattern set knows about is handled —
  // never left as a visible remnant like "of 16" or "01/16 of".
  for (const counter of [
    "Piece 03 of 16",
    "16 numbered pieces",
    "16-piece collection",
    "An edition of 16",
    "共 16 件",
    "編號 03",
  ]) {
    const out = sanitizeHeroLeadCopy(counter, /[\u3400-\u9fff]/.test(counter) ? "zh-HK" : "en");
    assert.doesNotMatch(out, /\b16\b|16 件|編號|numbered|edition of/i, `counter remnant: ${counter} -> ${out}`);
  }

  // A clean operator headline is untouched, and it is NEVER swapped for the
  // paragraph default (the two keys have different fallbacks).
  assert.equal(
    sanitizeHeroLeadCopy("Timeless Danish form, lit for Hong Kong.", "en"),
    "Timeless Danish form, lit for Hong Kong.",
  );
  assert.notEqual(
    sanitizeHeroLeadCopy("16 numbered pieces", "en"),
    t(ui.dropFramingFallback, "en"),
    "the headline must fall back to ui.heroLeadFallback, never the paragraph",
  );

  // Interpolation happens UPSTREAM (`readSiteCopy`), so a value that still holds
  // a placeholder is not silently rendered as literal `{brand}` copy: the
  // server-side gate is what the storefront relies on, and this asserts the
  // client-side second pass does not reintroduce it.
  assert.equal(
    sanitizeHeroLeadCopy("{brand} light, in Hong Kong.", "en"),
    "{brand} light, in Hong Kong.",
    "the placeholder is interpolated by readSiteCopy() before this runs",
  );
});

test("G-09: buildHeroFilmstripSlots renders one continuous track (real slides + cloned head)", () => {
  assert.deepEqual(buildHeroFilmstripSlots([]), [], "an empty drop renders no slot at all");

  const single = buildHeroFilmstripSlots(heroCatalogue(1));
  assert.equal(single.length, heroFilmstripSlotCount(1));
  assert.equal(single.length, 1, "a single piece has nothing to wrap to");
  assert.deepEqual(single.map((slot) => slot.isClone), [false]);
  assert.deepEqual(single.map((slot) => slot.logicalIndex), [0]);
  assert.equal(single[0].isActive, true, "the only slot is the active one");
  assert.equal(single[0].isVisible, true, "…and it is reachable");

  for (const count of [2, 3, 8]) {
    const slides = heroCatalogue(count);
    const slots = buildHeroFilmstripSlots(slides);
    assert.equal(slots.length, heroFilmstripSlotCount(count));
    assert.equal(
      slots.length,
      count + 2,
      `${count} pieces must render ${count + 2} slots: the loop glides onto a cloned head`,
    );
    assert.deepEqual(
      slots.map((slot) => slot.slot),
      Array.from({ length: slots.length }, (_, index) => index),
      "slots are numbered in track order",
    );
    // Every slot is a real slide or a clone OF one, so the label, the PDP link
    // and the stage can never diverge from the catalogue the operator published.
    for (const slot of slots) {
      assert.equal(slot.product, slides[slot.logicalIndex]);
    }
    assert.deepEqual(
      slots.filter((slot) => slot.isClone).map((slot) => slot.logicalIndex),
      [0, 1],
      "the cloned tail repeats the head pieces so the wrap is a pixel-identical state",
    );
    assert.deepEqual(
      slides.map((product) => product.slug),
      heroCatalogue(count).map((product) => product.slug),
      "the slot builder never mutates the catalogue",
    );
    // Exactly ONE slot is active, for every requested (even absurd) index.
    for (const requested of [-4, 0, 2, count, count + 1, 37]) {
      const rendered = buildHeroFilmstripSlots(slides, requested);
      const activeSlots = rendered.filter((slot) => slot.isActive);
      assert.equal(activeSlots.length, 1, `${count} pieces @ ${requested}: one active slot`);
      assert.equal(activeSlots[0].slot, resolveHeroTrackIndex(requested, count));
    }
  }
});

test("G-09: only the active slot and its visible peek are exposed", () => {
  for (const count of [0, 1, 2, 3, 8]) {
    const slides = heroCatalogue(count);
    const slotCount = heroFilmstripSlotCount(count);
    for (let active = 0; active < Math.max(slotCount, 1); active += 1) {
      const label = `${count} pieces @ slot ${active}`;
      const slots = buildHeroFilmstripSlots(slides, active);
      const expected = [];
      if (count >= 1) expected.push(active);
      if (count > 1 && active + 1 < slotCount) expected.push(active + 1);
      assert.deepEqual(
        slots.filter((slot) => slot.isVisible).map((slot) => slot.slot),
        expected,
        `${label}: the active slide plus the peeking slide, nothing else`,
      );
      // The pure predicate the component renders from agrees, slot by slot.
      for (const slot of slots) {
        assert.equal(
          slot.isVisible,
          isHeroSlotAccessible(slot.slot, active, count),
          `${label}: slot ${slot.slot} exposure`,
        );
      }
      // While the track still sits inside the real slides, a cloned tail slot is
      // never exposed on its own: it can only BE the peeking slide of the wrap.
      if (count > 1 && active < count) {
        assert.deepEqual(
          slots.filter((slot) => slot.isClone && slot.isVisible).map((slot) => slot.slot),
          active + 1 >= count ? [active + 1] : [],
          `${label}: a clone is only exposed as the peeking slide of the wrap`,
        );
      }
    }
  }
  // Nothing outside the track exists, so nothing outside it can be exposed.
  for (const count of [0, 1, 2, 8]) {
    const slotCount = heroFilmstripSlotCount(count);
    for (const slot of [-1, slotCount, slotCount + 5, 1.5, Number.NaN]) {
      assert.equal(isHeroSlotAccessible(slot, 0, count), false, `slot ${slot} is off-track`);
    }
  }
});

test("G-09: an over-eager swipe folds back onto the track, never past its end", () => {
  for (const count of [2, 3, 8]) {
    const lastSlot = heroFilmstripSlotCount(count) - 1;
    for (let slot = 0; slot <= lastSlot; slot += 1) {
      assert.equal(resolveHeroTrackIndex(slot, count), slot, "in-range slots are kept as-is");
    }
    // Beyond the cloned tail (or before the start) the index wraps, so the track
    // can never translate onto an empty slot.
    for (const requested of [lastSlot + 1, lastSlot + 7, -1, -count - 2]) {
      const resolved = resolveHeroTrackIndex(requested, count);
      assert.ok(
        resolved >= 0 && resolved <= lastSlot,
        `slot ${requested} must fold back onto the track`,
      );
      assert.equal(resolved, ((requested % count) + count) % count);
    }
  }
  // A single-piece drop never moves at all.
  for (const requested of [-3, 0, 1, 9]) {
    assert.equal(resolveHeroTrackIndex(requested, 1), 0);
    assert.equal(resolveHeroTrackIndex(requested, 0), 0);
  }
});

test("G-09: orderHeroSlides derives the rotation from product data, never hardcoded slugs", () => {
  // Dual-photo architectural shade pieces lead; single-photo domes follow.
  const catalogue = [
    { slug: "dome-single", art_variant: "dome", image_day_url: "/a.webp", image_lit_url: "/a.webp" },
    { slug: "shade-single", art_variant: "shades", image_day_url: "/b.webp", image_lit_url: "/b.webp" },
    { slug: "dome-dual", art_variant: "dome", image_day_url: "/c.webp", image_lit_url: "/c-lit.webp" },
    { slug: "shade-dual", art_variant: "shades", image_day_url: "/d.webp", image_lit_url: "/d-lit.webp" },
  ];
  const ordered = orderHeroSlides(catalogue);

  assert.deepEqual(
    ordered.map((product) => product.slug),
    ["shade-dual", "dome-dual", "shade-single", "dome-single"],
  );
  // Never drops, duplicates or mutates a product; operator order survives
  // inside each group.
  assert.equal(ordered.length, catalogue.length);
  assert.deepEqual(
    new Set(ordered.map((product) => product.slug)),
    new Set(catalogue.map((product) => product.slug)),
  );
  assert.deepEqual(
    catalogue.map((product) => product.slug),
    ["dome-single", "shade-single", "dome-dual", "shade-dual"],
    "the input catalogue is not mutated",
  );
  // When every piece has dual photography and the same silhouette class,
  // nothing distinguishes the rows, so the operator's order is preserved.
  const allDual = catalogue.map((product) => ({
    ...product,
    art_variant: "shades",
    image_lit_url: `${product.image_day_url}-lit`,
  }));
  assert.deepEqual(
    orderHeroSlides(allDual).map((product) => product.slug),
    allDual.map((product) => product.slug),
  );
  assert.deepEqual(orderHeroSlides([]), []);
});

test("G-10: keyboard + screen-reader parity on the two VISIBLE slides", () => {
  // ONE pure predicate decides exposure for BOTH the accessibility tree and the
  // tab order: the active slide and the visible peeking slide are exposed, the
  // off-screen slides and the cloned tail are not. A pointer-clickable peek a
  // keyboard user cannot reach is a WCAG 2.1.1 failure, so the tab order and the
  // visible set are asserted to be the SAME set.
  for (const count of [1, 2, 3, 8]) {
    const slides = heroCatalogue(count);
    for (let active = 0; active < heroFilmstripSlotCount(count); active += 1) {
      const label = `${count} pieces @ slot ${active}`;
      const slots = buildHeroFilmstripSlots(slides, active);
      assert.deepEqual(
        slots
          .filter((slot) => heroSlideA11yProps(slot).tabIndex === undefined)
          .map((slot) => slot.slot),
        slots.filter((slot) => slot.isVisible).map((slot) => slot.slot),
        `${label}: exactly the visible slides sit in the tab order`,
      );
      for (const slot of slots) {
        const props = heroSlideA11yProps(slot);
        if (slot.isVisible) {
          assert.equal(
            props["aria-hidden"],
            undefined,
            `${label}: visible slides stay in the accessibility tree`,
          );
          assert.equal(
            props.tabIndex,
            undefined,
            `${label}: visible slides keep the native tab order`,
          );
        } else {
          assert.equal(props["aria-hidden"], true, `${label}: off-screen slides are AT-hidden`);
          assert.equal(props.tabIndex, -1, `${label}: off-screen slides leave the tab order`);
        }
      }
    }
  }

  // The contract is a pure function of exposure alone: two slots with the same
  // exposure produce the same props, whatever their position or clone status.
  assert.deepEqual(heroSlideA11yProps({ isVisible: true }), {
    "aria-hidden": undefined,
    tabIndex: undefined,
  });
  assert.deepEqual(heroSlideA11yProps({ isVisible: false }), {
    "aria-hidden": true,
    tabIndex: -1,
  });

  // Tabbing onto the peek slide promotes it instead of yanking the filmstrip
  // backwards: the slot index is kept, only the logical piece changes.
  const eight = heroCatalogue(8);
  for (const start of [0, 3, 9]) {
    for (const slot of buildHeroFilmstripSlots(eight, start)) {
      if (!slot.isVisible) continue;
      const promoted = buildHeroFilmstripSlots(eight, slot.slot).find((entry) => entry.isActive);
      assert.equal(promoted.slot, slot.slot, "focus keeps the slot the visitor is looking at");
      assert.equal(promoted.product, eight[slot.logicalIndex], "…and shows that slide's piece");
      assert.equal(slot.logicalIndex, slot.slot % 8, "a clone maps back onto its head piece");
    }
  }

  // Every visible slide is a real product link with a name; only the active one
  // is at full strength. Both follow from the slot's logical identity.
  for (const slot of buildHeroFilmstripSlots(eight, 3)) {
    assert.equal(slot.product, eight[slot.logicalIndex]);
    assert.equal(slot.isActive, slot.slot === resolveHeroTrackIndex(3, 8));
  }
  for (const locale of ["en", "zh-HK"]) {
    assert.notEqual(t(ui.viewDetails, locale).trim(), "", `${locale}: the link needs a name`);
  }
});

test("G-10: heroFilmstripSlotCount keeps the track maths coherent for every catalogue size", () => {
  // Empty and single-piece drops have no cloned tail to wrap to.
  assert.equal(heroFilmstripSlotCount(0), 0);
  assert.equal(heroFilmstripSlotCount(1), 1);
  // From two pieces up, the two-head clone tail always exists.
  for (const count of [2, 3, 8, 16]) {
    assert.equal(heroFilmstripSlotCount(count), count + 2);
  }
  // Non-finite / negative / fractional input normalises to a safe count.
  for (const invalid of [-1, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const count = heroFilmstripSlotCount(invalid);
    assert.ok(Number.isInteger(count) && count >= 0, `${invalid} normalises to a safe count`);
  }
  assert.equal(heroFilmstripSlotCount(3.9), 5, "fractional counts truncate before adding clones");

  // The slot count is exactly the length the builder renders, for every size.
  for (const count of [0, 1, 2, 5, 16]) {
    assert.equal(buildHeroFilmstripSlots(heroCatalogue(count)).length, heroFilmstripSlotCount(count));
  }
});
