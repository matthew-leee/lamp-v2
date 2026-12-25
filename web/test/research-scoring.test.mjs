import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const WEB_ROOT = path.resolve(import.meta.dirname, "..");
const DATA_ROOT = path.join(WEB_ROOT, "research-data");

function readJson(file) {
  return JSON.parse(readFileSync(path.join(DATA_ROOT, file), "utf8"));
}

test("plan1 dataset integrity: unique IDs, valid refs, scores 0-10, all assets present", () => {
  const meta = readJson("meta.json");
  const brands = readJson("plan1-brands.json");
  const skus = readJson("plan1-skus.json");
  const sources = readJson("plan1-sources.json");
  const assetFiles = new Set(readdirSync(path.join(DATA_ROOT, "assets")));

  assert.equal(brands.length, 18, "expected 18 core Plan 1 brands");

  const brandIds = new Set();
  for (const b of brands) {
    assert.ok(!brandIds.has(b.id), `duplicate brand id: ${b.id}`);
    brandIds.add(b.id);
    if (b.heroAssetFile) {
      assert.ok(assetFiles.has(b.heroAssetFile), `missing hero asset for ${b.id}: ${b.heroAssetFile}`);
    }
    for (const key of ["overlap", "aesthetic", "practicality", "priceLadder", "marginSupply", "trustRisk"]) {
      const s = b.scores[key];
      assert.ok(s && typeof s.value === "number", `missing score ${key} on ${b.id}`);
      assert.ok(s.value >= 0 && s.value <= 10, `out-of-range score ${key}=${s.value} on ${b.id}`);
      assert.ok(typeof s.reason === "string" && s.reason.length > 10, `missing reason for ${key} on ${b.id}`);
    }
    // Hard electrical filter: never ship 100V/120V-only corded lamps
    assert.match(b.powerBadge, /220–240V|USB-C/, `invalid powerBadge on ${b.id}: ${b.powerBadge}`);
  }

  const skuIds = new Set();
  for (const s of skus) {
    assert.ok(!skuIds.has(s.id), `duplicate sku id: ${s.id}`);
    skuIds.add(s.id);
    assert.ok(brandIds.has(s.brandId), `unknown brandId ${s.brandId} on sku ${s.id}`);
    if (s.assetFile) {
      assert.ok(assetFiles.has(s.assetFile), `missing sku asset for ${s.id}: ${s.assetFile}`);
    }
    assert.doesNotMatch(s.powerSpec, /\b100V only\b|\b120V only\b/i, `excluded voltage on ${s.id}`);
  }

  for (const b of brands) {
    assert.ok(skuIds.has(b.heroSkuId), `missing heroSkuId ${b.heroSkuId} on ${b.id}`);
  }

  const srcIds = new Set();
  for (const src of sources) {
    assert.ok(!srcIds.has(src.id), `duplicate source id: ${src.id}`);
    srcIds.add(src.id);
    assert.match(src.url, /^https?:\/\//, `invalid URL on ${src.id}: ${src.url}`);
  }

  for (const b of brands) {
    for (const sid of b.sourceIds) {
      assert.ok(srcIds.has(sid), `brand ${b.id} references unknown source ${sid}`);
    }
  }

  for (const lp of meta.lpBenchmarks) {
    assert.ok(assetFiles.has(lp.assetFile), `missing LP benchmark asset: ${lp.assetFile}`);
  }
});

test("private asset handler blocks unauthenticated access and path traversal", () => {
  const routeText = readFileSync(
    path.join(WEB_ROOT, "app", "admin", "api", "research", "asset", "[filename]", "route.ts"),
    "utf8",
  );
  assert.match(routeText, /verifyAdminSession\(\)/, "must check admin session");
  assert.match(routeText, /status:\s*401/, "must return 401 when unauthenticated");
  assert.match(routeText, /FILENAME_RE\.test/, "must validate filename with strict allowlist regex");
  assert.match(routeText, /lstat\(resolved\)/, "must reject symlinks/non-files");
  assert.match(routeText, /realpath\(resolved\)/, "must verify realpath containment");
  assert.match(routeText, /Cache-Control": "private, no-store"/, "must prevent shared/persistent caching");
});

test("weighting engine math: normalization, all-zero guard, presets, rank deltas", async () => {
  // Dynamically test via compiled/pure TS logic mirrored carefully? Better: import TS directly in Node 24!
  const mod = await import("../lib/research-scoring.ts");
  const {
    PLAN1_DIMENSIONS,
    PLAN1_PRESETS,
    defaultWeightsFor,
    normalizeWeights,
    computeWeightedScore,
    rankBrands,
    paginate,
    calcSpreadPct,
    tierFromScore,
  } = mod;

  const def = defaultWeightsFor(PLAN1_DIMENSIONS);
  const norm = normalizeWeights(def, PLAN1_DIMENSIONS);
  const sumEff = Object.values(norm.effective).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumEff - 1) < 1e-9);
  assert.equal(norm.allZero, false);

  const zeroNorm = normalizeWeights(
    { overlap: 0, aesthetic: 0, practicality: 0, priceLadder: 0, marginSupply: 0, trustRisk: 0 },
    PLAN1_DIMENSIONS,
  );
  assert.equal(zeroNorm.allZero, true);
  assert.ok(Math.abs(zeroNorm.effective.overlap - 1 / 6) < 1e-9);

  const brands = readJson("plan1-brands.json");
  const balanced = rankBrands(brands, def, PLAN1_DIMENSIONS);
  assert.equal(balanced[0].brand.id, "flos");
  assert.equal(balanced[0].totalScore, 84.8);
  assert.equal(balanced[0].rankDelta, 0);

  const marginPreset = PLAN1_PRESETS.find((p) => p.id === "margin");
  const marginRanked = rankBrands(brands, marginPreset.weights, PLAN1_DIMENSIONS);
  const ambientec = marginRanked.find((r) => r.brand.id === "ambientec");
  assert.ok(ambientec.rankDelta > 0, `expected Ambientec to climb under Margin First, got delta=${ambientec.rankDelta}`);
  assert.equal(ambientec.totalScore, 81.8);

  const p2 = paginate(brands, 2, 6);
  assert.equal(p2.slice.length, 6);
  assert.equal(p2.start, 7);
  assert.equal(p2.end, 12);
  assert.equal(p2.totalPages, 3);

  assert.equal(calcSpreadPct(2000, 1500), 25);
  assert.equal(calcSpreadPct(null, 1500), null);
  assert.equal(tierFromScore(75), "A");
  assert.equal(tierFromScore(60), "B");
  assert.equal(tierFromScore(59.9), "C");

  // Single score contribution sum matches total within rounding tolerance
  const sample = computeWeightedScore(brands[0].scores, norm.effective, PLAN1_DIMENSIONS);
  const contribSum = Object.values(sample.contributions).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(contribSum - sample.total) <= 0.3);
});

test("plan2 white-space dataset integrity: L0/L1/L2, voltage filter, assets, refs, presets", async () => {
  const meta = readJson("meta.json");
  const brands = readJson("plan2-brands.json");
  const skus = readJson("plan2-skus.json");
  const sources = readJson("plan2-sources.json");
  const assetFiles = new Set(readdirSync(path.join(DATA_ROOT, "assets")));

  assert.equal(meta.plan2Status, "ready");
  assert.equal(brands.length, 12, "expected 12 verified L0/L1/L2 white-space brands");
  assert.ok(Array.isArray(meta.plan2ExcludedL3) && meta.plan2ExcludedL3.length >= 10, "expected Gate A L3 exclusions");
  assert.ok(Array.isArray(meta.plan2RunnersUp) && meta.plan2RunnersUp.length >= 4, "expected Plan 2 runners-up");
  assert.ok(Array.isArray(meta.plan2Trends) && meta.plan2Trends.length >= 4, "expected Plan 2 trends");
  assert.ok(Array.isArray(meta.plan2MuseAuditBullets) && meta.plan2MuseAuditBullets.length >= 4, "expected Muse Prompt 3 bullets");

  const brandIds = new Set();
  for (const b of brands) {
    assert.ok(!brandIds.has(b.id), `duplicate plan2 brand id: ${b.id}`);
    brandIds.add(b.id);
    assert.match(b.whiteSpaceLevel, /^L[012]$/, `invalid whiteSpaceLevel on ${b.id}: ${b.whiteSpaceLevel}`);
    assert.ok(typeof b.whyNotInHk === "string" && b.whyNotInHk.length > 15, `missing whyNotInHk on ${b.id}`);
    assert.ok(b.socialAudit && /^@[a-z0-9_.]+$/i.test(b.socialAudit.igHandle), `invalid socialAudit.igHandle on ${b.id}`);
    assert.ok(typeof b.socialAudit.igFollowers === "number" && b.socialAudit.igFollowers > 0, `invalid igFollowers on ${b.id}`);
    assert.match(b.socialAudit.organicPresence, /^(Low|Low–Med|Med|High)$/, `invalid organicPresence on ${b.id}`);
    assert.match(b.socialAudit.samplePostUrl, /^https:\/\//, `invalid samplePostUrl on ${b.id}`);
    assert.match(b.powerBadge, /220–240V|USB-C/, `invalid powerBadge on ${b.id}: ${b.powerBadge}`);
    if (b.heroAssetFile) {
      assert.ok(assetFiles.has(b.heroAssetFile), `missing plan2 hero asset for ${b.id}: ${b.heroAssetFile}`);
    }
    for (const key of ["overseasMomentum", "hkWhitespace", "aesthetic", "practicality", "marginSupply", "trustRisk"]) {
      const s = b.scores[key];
      assert.ok(s && typeof s.value === "number", `missing plan2 score ${key} on ${b.id}`);
      assert.ok(s.value >= 0 && s.value <= 10, `out-of-range plan2 score ${key}=${s.value} on ${b.id}`);
      assert.ok(typeof s.reason === "string" && s.reason.length > 10, `missing reason for ${key} on ${b.id}`);
    }
  }

  const skuIds = new Set();
  for (const s of skus) {
    assert.ok(!skuIds.has(s.id), `duplicate plan2 sku id: ${s.id}`);
    skuIds.add(s.id);
    assert.ok(brandIds.has(s.brandId), `unknown plan2 brandId ${s.brandId} on sku ${s.id}`);
    if (s.assetFile) {
      assert.ok(assetFiles.has(s.assetFile), `missing plan2 sku asset for ${s.id}: ${s.assetFile}`);
    }
    assert.doesNotMatch(s.powerSpec, /\b100V only\b|\b120V only\b/i, `excluded voltage on ${s.id}`);
  }
  for (const b of brands) {
    assert.ok(skuIds.has(b.heroSkuId), `missing heroSkuId ${b.heroSkuId} on ${b.id}`);
  }

  const srcIds = new Set();
  for (const src of sources) {
    assert.ok(!srcIds.has(src.id), `duplicate plan2 source id: ${src.id}`);
    srcIds.add(src.id);
    assert.match(src.url, /^https?:\/\//, `invalid URL on ${src.id}: ${src.url}`);
  }
  for (const b of brands) {
    for (const sid of b.sourceIds) {
      assert.ok(srcIds.has(sid), `plan2 brand ${b.id} references unknown source ${sid}`);
    }
  }

  // Verify Plan 2 preset scoring math (post Muse Prompt 3 recalibration)
  const mod = await import("../lib/research-scoring.ts");
  const { PLAN2_DIMENSIONS, PLAN2_PRESETS, defaultWeightsFor, rankBrands } = mod;

  const def = defaultWeightsFor(PLAN2_DIMENSIONS);
  const balanced = rankBrands(brands, def, PLAN2_DIMENSIONS);
  assert.equal(balanced[0].brand.id, "grau");
  assert.equal(balanced[0].totalScore, 85.5);
  assert.equal(balanced[1].brand.id, "kimu");
  assert.equal(balanced[1].totalScore, 81.0);
  const obtc = balanced.find((r) => r.brand.id === "original-btc");
  assert.equal(obtc.totalScore, 74.7);
  assert.equal(obtc.tier, "B");

  const rarityPreset = PLAN2_PRESETS.find((p) => p.id === "rarity");
  const rarityRanked = rankBrands(brands, rarityPreset.weights, PLAN2_DIMENSIONS);
  assert.equal(rarityRanked[1].brand.id, "rubn", "expected L0 RUBN to move to #2 under Rarity First");
  assert.equal(rarityRanked[1].rankDelta, 3);

  const marginPreset = PLAN2_PRESETS.find((p) => p.id === "margin");
  const marginRanked = rankBrands(brands, marginPreset.weights, PLAN2_DIMENSIONS);
  const karman = marginRanked.find((r) => r.brand.id === "karman");
  assert.equal(karman.rank, 2);
  assert.equal(karman.totalScore, 79.0);
  assert.equal(karman.rankDelta, 4);

  const portablePreset = PLAN2_PRESETS.find((p) => p.id === "portable");
  const portableRanked = rankBrands(brands, portablePreset.weights, PLAN2_DIMENSIONS);
  const neoz = portableRanked.find((r) => r.brand.id === "neoz");
  assert.equal(neoz.rank, 4);
  assert.equal(neoz.totalScore, 80.2);
  assert.equal(neoz.rankDelta, 4);
});

test("source rigor: zero bare homepage URLs (except login-gated allowlist) and 1-to-1 evidenceTierCounts", async () => {
  const { computeEvidenceTierCounts } = await import("../lib/research-scoring.ts");
  const meta = readJson("meta.json");
  const p1Brands = readJson("plan1-brands.json");
  const p1Skus = readJson("plan1-skus.json");
  const p1Sources = readJson("plan1-sources.json");
  const p2Brands = readJson("plan2-brands.json");
  const p2Skus = readJson("plan2-skus.json");
  const p2Sources = readJson("plan2-sources.json");

  const isBare = (u) =>
    typeof u === "string" &&
    /^https?:\/\/[^/]+\/?((en|en-us|en-hk|en-gb|zh-hk|zh-tw|it)\/?)?(index\.(html|php)|home)?\/?$/i.test(u);
  const BARE_ALLOWLIST = new Set(["src-xhs-lamps"]); // native login-gated app — no public deep link

  for (const s of [...p1Sources, ...p2Sources]) {
    if (BARE_ALLOWLIST.has(s.id)) continue;
    assert.ok(!isBare(s.url), `bare homepage URL in source ${s.id}: ${s.url}`);
  }
  for (const k of [...p1Skus, ...p2Skus]) {
    for (const field of ["hkPriceUrl", "selfImportUrl", "mohdUrl", "imageCreditUrl"]) {
      if (k[field]) {
        assert.ok(!isBare(k[field]), `bare homepage URL in sku ${k.id}.${field}: ${k[field]}`);
      }
    }
  }
  for (const r of [...meta.runnersUp, ...(meta.plan2RunnersUp ?? [])]) {
    assert.ok(!isBare(r.url), `bare homepage URL in runner-up ${r.name}: ${r.url}`);
  }

  const p1Map = new Map(p1Sources.map((s) => [s.id, s]));
  for (const b of p1Brands) {
    assert.deepEqual(
      b.evidenceTierCounts,
      computeEvidenceTierCounts(b.sourceIds, p1Map),
      `plan1 evidenceTierCounts drift on ${b.id}`,
    );
  }
  const p2Map = new Map(p2Sources.map((s) => [s.id, s]));
  for (const b of p2Brands) {
    assert.deepEqual(
      b.evidenceTierCounts,
      computeEvidenceTierCounts(b.sourceIds, p2Map),
      `plan2 evidenceTierCounts drift on ${b.id}`,
    );
  }
});

test("customer sales pitches: present on all 30 brands (EN + zh-HK), zero internal jargon leakage", () => {
  const p1Brands = readJson("plan1-brands.json");
  const p2Brands = readJson("plan2-brands.json");
  const internalRe = /\b(mohd|l0|l1|l2|l3|margin|spread|muse|tier a|tier b|authorised dealer|authorized dealer)\b/i;

  for (const b of [...p1Brands, ...p2Brands]) {
    const bp = b.buyerPitch;
    assert.ok(bp, `missing buyerPitch on ${b.id}`);
    for (const key of ["hookEn", "pitchEn", "bestForEn", "objectionEn", "hookZh", "pitchZh", "bestForZh", "objectionZh"]) {
      assert.ok(typeof bp[key] === "string" && bp[key].trim().length >= 12, `short/missing buyerPitch.${key} on ${b.id}`);
      assert.doesNotMatch(bp[key], internalRe, `internal jargon leaked into buyerPitch.${key} on ${b.id}`);
    }
  }
});
