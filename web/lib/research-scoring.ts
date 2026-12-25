export type ResearchTier = "A" | "B" | "C";

export type WhiteSpaceLevel = "L0" | "L1" | "L2";

export type BuyerSegment = "portable-entry" | "investment-renovation" | "bridge-ladder";

export type BrandRelationship = "complement" | "substitute" | "upgrade" | "complement-substitute";

export type EvidenceTier = "tier1-hk" | "tier2-crossborder" | "tier3-global" | "meta-muse";

export interface DimensionDef {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  defaultWeight: number;
  color: string;
}

export interface WeightPreset {
  id: string;
  label: string;
  description: string;
  weights: Record<string, number>;
}

export interface ScoreDetail {
  value: number; // 0..10 raw normalized score
  reason: string;
}

export interface ResearchSku {
  id: string;
  brandId: string;
  name: string;
  designer: string;
  category: "portable" | "table" | "pendant" | "floor" | "wall";
  powerSpec: string;
  plugNote: string;
  hkDealer: string;
  hkPriceMin: number | null;
  hkPriceMax: number | null;
  hkPriceUrl: string | null;
  selfImportPriceHkd: number | null;
  selfImportSource: string | null;
  selfImportUrl: string | null;
  selfImportNote: string | null;
  material: string;
  fragility: "low" | "medium" | "high";
  mohdUrl: string | null;
  assetFile: string | null;
  imageCredit: string;
  imageCreditUrl: string | null;
}

export interface ChannelSignal {
  dealerMyConcept: number; // 0=absent, 1=listed/limited, 2=core/high SKU count
  dealerManks: number;
  dealerHomeless: number;
  dealerColourLiving: number;
  dealerLaneCrawford: number;
  crossBorderFdsMohd: number;
  hkMedia: number;
  hkForumsAndSocial: number; // LIHKG / HK Discuss / Carousell / Muse Meta
}

export interface SocialAudit {
  igHandle: string;
  igFollowers: number;
  observedDate: string;
  organicPresence: "Low" | "Low–Med" | "Med" | "High";
  organicNote: string;
  buzzWarning?: string;
  hkMetaPresence: string;
  topPostedModels: string;
  samplePostUrl: string;
}

export interface BuyerPitch {
  hookEn: string;
  pitchEn: string;
  bestForEn: string;
  objectionEn: string;
  hookZh: string;
  pitchZh: string;
  bestForZh: string;
  objectionZh: string;
}

export interface ResearchBrand {
  id: string;
  name: string;
  origin: string;
  originCode: string;
  founded: number | null;
  whiteSpaceLevel?: WhiteSpaceLevel;
  whyNotInHk?: string;
  socialAudit?: SocialAudit;
  buyerPitch?: BuyerPitch;
  segment: BuyerSegment;
  relationship: BrandRelationship;
  powerBadge: "USB-C" | "220–240V" | "USB-C + 220–240V";
  mohdStocked: boolean;
  hkPriceBandMin: number;
  hkPriceBandMax: number;
  heroSkuId: string;
  heroAssetFile: string | null;
  tagline: string;
  hkStockists: string[];
  lpPairingNote: string;
  pros: string[];
  risks: string[];
  verdict: "Drop-2 Priority" | "Strong Addition" | "High-Ticket Anchor" | "Selective / Watch" | "Entry Traffic Pair";
  channelSignals: ChannelSignal;
  evidenceTierCounts: {
    tier1Hk: number;
    tier2CrossBorder: number;
    tier3Global: number;
    metaMuse: number;
  };
  scores: Record<string, ScoreDetail>;
  sourceIds: string[];
}

export interface ResearchSource {
  id: string;
  title: string;
  url: string;
  channel: string;
  tier: EvidenceTier;
  status: "verified" | "secondary" | "unverified";
  accessedDate: string;
  note: string;
}

export interface ResearchBenchmarkItem {
  name: string;
  origin: string;
  exampleSku: string;
  hkPriceNote: string;
  channel: string;
  whyOutsideCore: string;
  url: string;
}

export interface ResearchMeta {
  plan1UpdatedAt: string;
  fxBaseDate: string;
  eurToHkd: number;
  usdToHkd: number;
  lpBenchmarks: {
    name: string;
    category: string;
    hkRetailMin: number;
    hkRetailMax: number;
    houseDirectRef: number | null;
    selfImportRef: number | null;
    assetFile: string;
    url: string;
  }[];
  museSummaryBullets: string[];
  museBuyerLanguage: {
    theme: string;
    phrase: string;
    context: string;
    sourceUrl: string;
  }[];
  coverageLimits: string[];
  runnersUp: ResearchBenchmarkItem[];
  plan2Status: "pending" | "ready";
  plan2UpdatedAt?: string;
  plan2Message: string;
  plan2FxNote?: string;
  plan2ExcludedL3?: {
    name: string;
    origin: string;
    hkEvidence: string;
    note: string;
  }[];
  plan2RunnersUp?: ResearchBenchmarkItem[];
  plan2Trends?: string[];
  plan2MuseAuditBullets?: string[];
}

export interface ScoredBrandResult {
  brand: ResearchBrand;
  totalScore: number;
  defaultScore: number;
  scoreDelta: number;
  rank: number;
  defaultRank: number;
  rankDelta: number; // positive = moved UP compared to default
  tier: ResearchTier;
  contributions: Record<string, number>;
}

export interface ResearchDatasetPayload {
  meta: ResearchMeta;
  brands: ResearchBrand[];
  skus: ResearchSku[];
  sources: ResearchSource[];
  plan2Brands: ResearchBrand[];
  plan2Skus: ResearchSku[];
  plan2Sources: ResearchSource[];
}

export const PLAN1_DIMENSIONS: DimensionDef[] = [
  {
    id: "overlap",
    label: "HK Overlap w/ LP",
    shortLabel: "HK Overlap",
    description: "Evidence of co-stocking, editorial pairing, or social co-occurrence with Louis Poulsen in Hong Kong.",
    defaultWeight: 30,
    color: "#8a533b",
  },
  {
    id: "aesthetic",
    label: "LP Vibe & Craft",
    shortLabel: "Vibe",
    description: "Architectural heritage, warm diffused lighting quality, and Daylight/Nocturne photographic appeal.",
    defaultWeight: 15,
    color: "#6b574c",
  },
  {
    id: "practicality",
    label: "HK Power & Shipping",
    shortLabel: "HK Fit",
    description: "Compact flat scale, native 220–240V or USB-C charging (zero 100V/120V), and transit durability.",
    defaultWeight: 15,
    color: "#436352",
  },
  {
    id: "priceLadder",
    label: "Price & Ladder Fit",
    shortLabel: "Ladder",
    description: "Fits Panthella acquisition (~HK$1–3.5k), PH flagship (~HK$6–15k), or bridges both for LTV.",
    defaultWeight: 15,
    color: "#a57d3e",
  },
  {
    id: "marginSupply",
    label: "Margin & Supply",
    shortLabel: "Margin",
    description: "HK retail vs self-import spread, Mohd/EU supplier access, and exposure to 20–25% promo wars.",
    defaultWeight: 15,
    color: "#3f5973",
  },
  {
    id: "trustRisk",
    label: "Anti-Dupe & Risk",
    shortLabel: "Trust",
    description: "HK brand recognition, authentic-marker clarity, dupe noise, and distributor-friction risk.",
    defaultWeight: 10,
    color: "#7c5b6e",
  },
];

export const PLAN2_DIMENSIONS: DimensionDef[] = [
  {
    id: "overseasMomentum",
    label: "Overseas Popularity",
    shortLabel: "Overseas",
    description: "Design fairs, press awards, global dealer depth, Reddit, and Meta buzz abroad.",
    defaultWeight: 25,
    color: "#8a533b",
  },
  {
    id: "hkWhitespace",
    label: "Missing in HK",
    shortLabel: "Rarity",
    description: "Verified L0/L1/L2 absence from HK showrooms and parallel-import resellers.",
    defaultWeight: 20,
    color: "#3f5973",
  },
  {
    id: "aesthetic",
    label: "LP Vibe & Craft",
    shortLabel: "Vibe",
    description: "How naturally a Louis Poulsen buyer would respect and desire it.",
    defaultWeight: 15,
    color: "#6b574c",
  },
  {
    id: "practicality",
    label: "HK Power & Shipping",
    shortLabel: "HK Fit",
    description: "Native 220–240V or USB-C only, compact size, and low breakage risk.",
    defaultWeight: 15,
    color: "#436352",
  },
  {
    id: "marginSupply",
    label: "Margin & Supply",
    shortLabel: "Margin",
    description: "EU/wholesale access, landed spread, and low DTC promo cannibalisation.",
    defaultWeight: 15,
    color: "#a57d3e",
  },
  {
    id: "trustRisk",
    label: "Easy Sell & Risk",
    shortLabel: "Trust",
    description: "One-line story clarity, awards credibility, and low clone confusion.",
    defaultWeight: 10,
    color: "#7c5b6e",
  },
];

export const PLAN1_PRESETS: WeightPreset[] = [
  {
    id: "balanced",
    label: "Balanced (Default)",
    description: "Plan 1 baseline: HK LP-buyer evidence leads (30%) with equal commercial pillars.",
    weights: {
      overlap: 30,
      aesthetic: 15,
      practicality: 15,
      priceLadder: 15,
      marginSupply: 15,
      trustRisk: 10,
    },
  },
  {
    id: "margin",
    label: "Margin & Supply First",
    description: "Prioritises spread vs self-import, Mohd availability, and low promo-war exposure.",
    weights: {
      overlap: 15,
      aesthetic: 10,
      practicality: 15,
      priceLadder: 15,
      marginSupply: 40,
      trustRisk: 5,
    },
  },
  {
    id: "safe",
    label: "Safest HK Fit",
    description: "Favourites proven HK recognition, USB-C/durable shipping, and low headache.",
    weights: {
      overlap: 35,
      aesthetic: 10,
      practicality: 25,
      priceLadder: 10,
      marginSupply: 5,
      trustRisk: 15,
    },
  },
  {
    id: "vibe",
    label: "Design & Vibe First",
    description: "Elevates aesthetic prestige, flagship presence, and Panthella-to-PH ladder appeal.",
    weights: {
      overlap: 15,
      aesthetic: 40,
      practicality: 10,
      priceLadder: 20,
      marginSupply: 5,
      trustRisk: 10,
    },
  },
];

export const PLAN2_PRESETS: WeightPreset[] = [
  {
    id: "balanced",
    label: "Balanced (Default)",
    description: "Plan 2 baseline: overseas momentum (25%) & HK absence (20%) lead commercial checks.",
    weights: {
      overseasMomentum: 25,
      hkWhitespace: 20,
      aesthetic: 15,
      practicality: 15,
      marginSupply: 15,
      trustRisk: 10,
    },
  },
  {
    id: "rarity",
    label: "L0/L1 Rarity First",
    description: "Maximises true HK white space (45%) to surface brands competitors do not carry.",
    weights: {
      overseasMomentum: 15,
      hkWhitespace: 45,
      aesthetic: 10,
      practicality: 10,
      marginSupply: 10,
      trustRisk: 10,
    },
  },
  {
    id: "margin",
    label: "Margin & Mohd First",
    description: "Elevates Mohd EU supplier access, landed margin headroom, and low DTC leakage (40%).",
    weights: {
      overseasMomentum: 15,
      hkWhitespace: 15,
      aesthetic: 10,
      practicality: 15,
      marginSupply: 40,
      trustRisk: 5,
    },
  },
  {
    id: "portable",
    label: "Portable & HK Power",
    description: "Favours compact USB-C / universal-plug lamps with low shipping breakage risk (30%).",
    weights: {
      overseasMomentum: 20,
      hkWhitespace: 15,
      aesthetic: 15,
      practicality: 30,
      marginSupply: 10,
      trustRisk: 10,
    },
  },
];

export function defaultWeightsFor(dimensions: DimensionDef[]): Record<string, number> {
  const weights: Record<string, number> = {};
  for (const dim of dimensions) {
    weights[dim.id] = dim.defaultWeight;
  }
  return weights;
}

export function normalizeWeights(
  rawWeights: Record<string, number>,
  dimensions: DimensionDef[],
): { effective: Record<string, number>; sum: number; allZero: boolean } {
  const sanitized: Record<string, number> = {};
  let sum = 0;
  for (const dim of dimensions) {
    const val = rawWeights[dim.id];
    const clean = typeof val === "number" && Number.isFinite(val) && val > 0 ? val : 0;
    sanitized[dim.id] = clean;
    sum += clean;
  }
  const effective: Record<string, number> = {};
  if (sum === 0) {
    const equal = dimensions.length > 0 ? 1 / dimensions.length : 0;
    for (const dim of dimensions) {
      effective[dim.id] = equal;
    }
    return { effective, sum: 0, allZero: true };
  }
  for (const dim of dimensions) {
    effective[dim.id] = sanitized[dim.id] / sum;
  }
  return { effective, sum, allZero: false };
}

export function computeWeightedScore(
  rawScores: Record<string, ScoreDetail>,
  effectiveWeights: Record<string, number>,
  dimensions: DimensionDef[],
): { total: number; contributions: Record<string, number> } {
  const contributions: Record<string, number> = {};
  let total = 0;
  for (const dim of dimensions) {
    const raw = rawScores[dim.id]?.value ?? 0;
    const clamped = Math.max(0, Math.min(10, Number.isFinite(raw) ? raw : 0));
    const contrib = clamped * 10 * (effectiveWeights[dim.id] ?? 0);
    contributions[dim.id] = Math.round(contrib * 10) / 10;
    total += contrib;
  }
  return {
    total: Math.round(total * 10) / 10,
    contributions,
  };
}

export function tierFromScore(score: number): ResearchTier {
  if (score >= 75) return "A";
  if (score >= 60) return "B";
  return "C";
}

export function weightsEqualDefault(
  weights: Record<string, number>,
  dimensions: DimensionDef[],
): boolean {
  const current = normalizeWeights(weights, dimensions).effective;
  const baseline = normalizeWeights(defaultWeightsFor(dimensions), dimensions).effective;
  return dimensions.every((dim) => Math.abs((current[dim.id] ?? 0) - (baseline[dim.id] ?? 0)) < 0.0005);
}

export function rankBrands(
  brands: ResearchBrand[],
  weights: Record<string, number>,
  dimensions: DimensionDef[],
): ScoredBrandResult[] {
  const baselineWeights = defaultWeightsFor(dimensions);
  const baselineNorm = normalizeWeights(baselineWeights, dimensions).effective;
  const currentNorm = normalizeWeights(weights, dimensions).effective;

  const baseOrder = brands
    .map((brand) => ({
      id: brand.id,
      name: brand.name,
      score: computeWeightedScore(brand.scores, baselineNorm, dimensions).total,
    }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  const defaultRankMap = new Map<string, number>();
  const defaultScoreMap = new Map<string, number>();
  baseOrder.forEach((entry, idx) => {
    defaultRankMap.set(entry.id, idx + 1);
    defaultScoreMap.set(entry.id, entry.score);
  });

  const currentOrder = brands
    .map((brand) => {
      const { total, contributions } = computeWeightedScore(brand.scores, currentNorm, dimensions);
      return { brand, total, contributions };
    })
    .sort((a, b) => b.total - a.total || a.brand.name.localeCompare(b.brand.name));

  return currentOrder.map((entry, idx) => {
    const rank = idx + 1;
    const defaultRank = defaultRankMap.get(entry.brand.id) ?? rank;
    const defaultScore = defaultScoreMap.get(entry.brand.id) ?? entry.total;
    return {
      brand: entry.brand,
      totalScore: entry.total,
      defaultScore,
      scoreDelta: Math.round((entry.total - defaultScore) * 10) / 10,
      rank,
      defaultRank,
      rankDelta: defaultRank - rank,
      tier: tierFromScore(entry.total),
      contributions: entry.contributions,
    };
  });
}

export function paginate<T>(
  items: T[],
  requestedPage: number,
  pageSize: number,
): { slice: T[]; page: number; totalPages: number; totalItems: number; start: number; end: number } {
  const safeSize = Math.max(1, pageSize);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const page = Math.min(Math.max(1, Math.floor(requestedPage) || 1), totalPages);
  const startIdx = (page - 1) * safeSize;
  const slice = items.slice(startIdx, startIdx + safeSize);
  return {
    slice,
    page,
    totalPages,
    totalItems,
    start: totalItems === 0 ? 0 : startIdx + 1,
    end: startIdx + slice.length,
  };
}

/** Positive % means HK authorised retail is higher than self-import benchmark. */
export function calcSpreadPct(hkPrice: number | null, selfImportPrice: number | null): number | null {
  if (hkPrice === null || selfImportPrice === null || selfImportPrice <= 0 || hkPrice <= 0) {
    return null;
  }
  return Math.round(((hkPrice - selfImportPrice) / hkPrice) * 1000) / 10;
}

export function totalChannelBreadth(c: ChannelSignal): number {
  let count = 0;
  if (c.dealerMyConcept > 0) count += 1;
  if (c.dealerManks > 0) count += 1;
  if (c.dealerHomeless > 0) count += 1;
  if (c.dealerColourLiving > 0) count += 1;
  if (c.dealerLaneCrawford > 0) count += 1;
  if (c.crossBorderFdsMohd > 0) count += 1;
  if (c.hkMedia > 0) count += 1;
  if (c.hkForumsAndSocial > 0) count += 1;
  return count;
}

export function computeEvidenceTierCounts(
  sourceIds: string[],
  sourcesById: Map<string, ResearchSource>,
): ResearchBrand["evidenceTierCounts"] {
  const counts = { tier1Hk: 0, tier2CrossBorder: 0, tier3Global: 0, metaMuse: 0 };
  for (const id of new Set(sourceIds)) {
    const src = sourcesById.get(id);
    if (!src) continue;
    if (src.tier === "tier1-hk") counts.tier1Hk += 1;
    else if (src.tier === "tier2-crossborder") counts.tier2CrossBorder += 1;
    else if (src.tier === "tier3-global") counts.tier3Global += 1;
    else if (src.tier === "meta-muse") counts.metaMuse += 1;
  }
  return counts;
}

export function formatHkd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `HK$${Math.round(value).toLocaleString("en-US")}`;
}

export function formatHkdRange(min: number | null | undefined, max: number | null | undefined): string {
  if (min === null || min === undefined) return "—";
  if (max === null || max === undefined || max === min) return formatHkd(min);
  return `${formatHkd(min)}–${Math.round(max).toLocaleString("en-US")}`;
}
