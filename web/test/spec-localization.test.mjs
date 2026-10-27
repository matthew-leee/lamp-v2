/**
 * LANG-01 — operator-entered English spec copy rendered in 繁體中文 (G-05).
 *
 * `products.design_year` / `products.light_source` are free text the operator
 * types in the operator studio (English source values, DATA-02). A zh-HK PDP
 * used to show them verbatim — `1931 / 2026 Collector Issue` and
 * `Integrated Warm LED · 2700K · Four-Layer …` — which breaks the single-locale
 * guarantee on the very spec grid that is supposed to build trust.
 *
 * The helpers are pure and locale-typed: EN passes the operator's value through
 * untouched, zh-HK translates only the descriptive phrases and keeps the
 * numeric / factual tokens (years, Kelvin, wattage, lamp cap) verbatim.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { formatDesignYear, formatLightSource } from "../lib/format.ts";

const SEEDED_DESIGN_YEARS = ["1971", "1927", "1931 / 2026 Collector Issue"];
const SEEDED_LIGHT_SOURCES = [
  "2700K Integrated LED · 2.5W · Stepless / 3-Step Dimmer",
  "E14 · 2700K Warm White · Hand-Blown Triple Opal Glass",
  "Integrated Warm LED · 2700K · Four-Layer Dusty Terracotta Opal Glass",
];

test("formatDesignYear: zh-HK translates the descriptive tail, keeps the years", () => {
  assert.equal(
    formatDesignYear("1931 / 2026 Collector Issue", "zh-HK"),
    "1931 / 2026 限量珍藏版",
  );
  assert.equal(formatDesignYear("1971", "zh-HK"), "1971");
  assert.equal(formatDesignYear("1927", "zh-HK"), "1927");
  assert.equal(
    formatDesignYear("2026 Limited Edition", "zh-HK"),
    "2026 限量版",
  );
});

test("formatDesignYear: EN passes the operator's value through unchanged", () => {
  for (const raw of SEEDED_DESIGN_YEARS) {
    assert.equal(formatDesignYear(raw, "en"), raw);
  }
});

test("formatDesignYear: blank input stays blank in both locales", () => {
  assert.equal(formatDesignYear("", "zh-HK"), "");
  assert.equal(formatDesignYear("   ", "zh-HK"), "");
  assert.equal(formatDesignYear("", "en"), "");
});

test("formatLightSource: every seeded spec string is fully localised for zh-HK", () => {
  assert.equal(
    formatLightSource(
      "2700K Integrated LED · 2.5W · Stepless / 3-Step Dimmer",
      "zh-HK",
    ),
    "2700K 內置暖白光 LED · 2.5W · 無段 / 三段式觸控調光",
  );
  assert.equal(
    formatLightSource(
      "E14 · 2700K Warm White · Hand-Blown Triple Opal Glass",
      "zh-HK",
    ),
    "E14 · 2700K 暖白光 · 三層手工吹製蛋白石玻璃",
  );
  // The Kelvin temperature leads the emitter clause in Chinese.
  assert.equal(
    formatLightSource(
      "Integrated Warm LED · 2700K · Four-Layer Dusty Terracotta Opal Glass",
      "zh-HK",
    ),
    "2700K 內置暖白光 LED · 四層手工吹製赤陶色蛋白石玻璃",
  );
});

test("formatLightSource: no English descriptive phrase survives on zh-HK", () => {
  const banned = /Integrated|Warm White|Stepless|Dimmer|Hand-Blown|Opal Glass/i;
  for (const raw of SEEDED_LIGHT_SOURCES) {
    const zh = formatLightSource(raw, "zh-HK");
    assert.doesNotMatch(zh, banned, `untouched English phrase in "${zh}"`);
    // Numeric / factual tokens must survive verbatim.
    for (const token of raw.match(/\b(?:\d{4}K|\d+(?:\.\d+)?W|E14)\b/g) ?? []) {
      assert.ok(zh.includes(token), `zh-HK spec lost the token ${token}`);
    }
  }
});

test("formatLightSource: EN passes the operator's value through unchanged", () => {
  for (const raw of SEEDED_LIGHT_SOURCES) {
    assert.equal(formatLightSource(raw, "en"), raw);
  }
  assert.equal(formatLightSource("", "zh-HK"), "");
});

test("formatDesignYear / formatLightSource are pure (no Date/Math/global state)", () => {
  const now = Date.now;
  try {
    Date.now = () => {
      throw new Error("spec formatting must not read the clock");
    };
    assert.equal(formatDesignYear("1971", "zh-HK"), "1971");
    assert.equal(
      formatLightSource("2700K Integrated LED", "zh-HK"),
      "2700K 內置暖白光 LED",
    );
  } finally {
    Date.now = now;
  }
});
