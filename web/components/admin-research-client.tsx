"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  PLAN1_DIMENSIONS,
  PLAN2_DIMENSIONS,
  PLAN2_PRESETS,
  type BuyerSegment,
  type DimensionDef,
  type EvidenceTier,
  type ResearchDatasetPayload,
  type ResearchTier,
  type ScoredBrandResult,
  type WhiteSpaceLevel,
  calcSpreadPct,
  defaultWeightsFor,
  formatHkd,
  formatHkdRange,
  normalizeWeights,
  paginate,
  rankBrands,
  totalChannelBreadth,
  weightsEqualDefault,
} from "@/lib/research-scoring";
import AdminResearchWeights from "./admin-research-weights";
import {
  BrandRadarChart,
  ChannelHeatmapChart,
  EvidenceTierChart,
  PriceSpreadBarChart,
  QuadrantBubbleChart,
  StackedBreakdownChart,
  WhiteSpaceQuadrantChart,
} from "./admin-research-charts";

type ViewKey = "overview" | "brands" | "charts" | "segments" | "whitespace" | "sources";

const STORAGE_KEY = "lamp-admin-research-weights-v1";
const PLAN2_STORAGE_KEY = "lamp-admin-research-plan2-weights-v1";

const VALID_VIEWS: ViewKey[] = ["overview", "brands", "charts", "segments", "whitespace", "sources"];

const WS_LEVEL_LABELS: Record<WhiteSpaceLevel, string> = {
  L0: "L0 · Pure Absent",
  L1: "L1 · Trade Only",
  L2: "L2 · Cross-Border",
};

const WS_LEVEL_CLASSES: Record<WhiteSpaceLevel, string> = {
  L0: "bg-[#8a533b] text-[#fcf9ef]",
  L1: "bg-[#3f5973] text-[#fcf9ef]",
  L2: "bg-[#436352] text-[#fcf9ef]",
};

function formatFollowersCompact(count: number): string {
  if (count >= 1000) return `${(count / 1000).toFixed(count >= 100000 ? 0 : 1)}k`;
  return String(count);
}

const SEGMENT_LABELS: Record<BuyerSegment, string> = {
  "bridge-ladder": "Bridge (Portable + Flagship)",
  "portable-entry": "Entry Portable",
  "investment-renovation": "Investment / Renovation",
};

const EVIDENCE_TIER_LABELS: Record<EvidenceTier, string> = {
  "tier1-hk": "Tier 1 · HK Primary",
  "tier2-crossborder": "Tier 2 · Cross-Border",
  "tier3-global": "Tier 3 · Global Proxy",
  "meta-muse": "Meta · Muse Bot",
};

const TIER_BADGE_CLASSES: Record<ResearchTier, string> = {
  A: "bg-[#8a533b] text-[#fcf9ef]",
  B: "bg-[#436352] text-[#fcf9ef]",
  C: "bg-[#e6dccb] text-[#2b1f1a]",
};

function assetUrl(file: string | null): string | null {
  if (!file) return null;
  return `/admin/api/research/asset/${encodeURIComponent(file)}`;
}

function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function DeltaPill({ rankDelta, scoreDelta }: { rankDelta: number; scoreDelta: number }) {
  if (rankDelta === 0 && Math.abs(scoreDelta) < 0.05) {
    return (
      <span className="tabular-nums text-[11px] text-[var(--text-secondary)]">
        — vs default
      </span>
    );
  }
  const up = rankDelta > 0 || (rankDelta === 0 && scoreDelta > 0);
  return (
    <span
      className={`tabular-nums inline-flex items-center gap-1 text-[11px] font-medium ${
        up ? "text-[#26633b]" : "text-[#a3261c]"
      }`}
    >
      {rankDelta !== 0 ? (rankDelta > 0 ? `▲ +${rankDelta}` : `▼ ${rankDelta}`) : "Rank ="}
      <span>({scoreDelta >= 0 ? `+${scoreDelta.toFixed(1)}` : scoreDelta.toFixed(1)})</span>
    </span>
  );
}

function MiniScoreBar({
  contributions,
  total,
  dimensions = PLAN1_DIMENSIONS,
}: {
  contributions: Record<string, number>;
  total: number;
  dimensions?: DimensionDef[];
}) {
  return (
    <div className="space-y-1">
      <div
        className="flex h-2 w-full overflow-clip rounded-sm bg-[var(--surface-elevated)]"
        aria-hidden="true"
      >
        {dimensions.map((dim) => {
          const val = contributions[dim.id] ?? 0;
          if (val <= 0) return null;
          return (
            <div
              key={dim.id}
              style={{ width: `${Math.min(100, val)}%`, backgroundColor: dim.color }}
              title={`${dim.shortLabel}: ${val.toFixed(1)} pts`}
            />
          );
        })}
      </div>
      <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
        <span>Weighted score</span>
        <span className="tabular-nums font-semibold text-[var(--text-primary)]">
          {total.toFixed(1)} / 100
        </span>
      </div>
    </div>
  );
}

function ProductThumb({
  file,
  alt,
  className = "",
}: {
  file: string | null;
  alt: string;
  className?: string;
}) {
  const src = assetUrl(file);
  if (!src) {
    return (
      <div
        className={`flex aspect-[4/3] w-full items-center justify-center bg-[var(--surface-elevated)] text-xs uppercase tracking-[0.14em] text-[var(--text-secondary)] ${className}`}
      >
        No photo
      </div>
    );
  }
  return (
    <div className={`aspect-[4/3] w-full overflow-clip border-b border-[var(--border-hairline)] bg-[#f6f2e8] ${className}`}>
      {/* Private authenticated route handler cannot use next/image optimization */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        width={720}
        height={540}
        className="block h-full w-full object-contain p-2"
      />
    </div>
  );
}

export default function AdminResearchClient({
  dataset,
}: {
  dataset: ResearchDatasetPayload;
}) {
  const { meta, brands, skus, sources, plan2Brands, plan2Skus, plan2Sources } = dataset;

  const viewItems = useMemo<{ id: ViewKey; label: string }[]>(
    () => [
      { id: "overview", label: "Overview" },
      { id: "brands", label: `Brands (${brands.length})` },
      { id: "charts", label: "Charts & Compare" },
      { id: "segments", label: "Basket Map" },
      {
        id: "whitespace",
        label:
          plan2Brands.length > 0
            ? `Plan 2: White-Space (${plan2Brands.length})`
            : "Plan 2: White-Space",
      },
      { id: "sources", label: "Sources" },
    ],
    [brands.length, plan2Brands.length],
  );

  const [view, setView] = useState<ViewKey>("overview");
  const [weights, setWeights] = useState<Record<string, number>>(() =>
    defaultWeightsFor(PLAN1_DIMENSIONS),
  );
  const [plan2Weights, setPlan2Weights] = useState<Record<string, number>>(() =>
    defaultWeightsFor(PLAN2_DIMENSIONS),
  );
  const [selectedBrandId, setSelectedBrandId] = useState<string | null>(null);
  const [lightboxAsset, setLightboxAsset] = useState<{ file: string; caption: string } | null>(null);
  const [pitchLang, setPitchLang] = useState<"en" | "zh">("en");
  const [pitchCopied, setPitchCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setPitchCopied(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [selectedBrandId]);

  // Brand Explorer filters & pagination (Plan 1)
  const [brandSearch, setBrandSearch] = useState("");
  const [tierFilter, setTierFilter] = useState<"ALL" | ResearchTier>("ALL");
  const [segmentFilter, setSegmentFilter] = useState<"ALL" | BuyerSegment>("ALL");
  const [powerFilter, setPowerFilter] = useState<"ALL" | "USB-C" | "220–240V">("ALL");
  const [mohdFilter, setMohdFilter] = useState<"ALL" | "YES" | "NO">("ALL");
  const [brandSort, setBrandSort] = useState<"score" | "price-asc" | "price-desc" | "breadth" | "name">("score");
  const [brandPage, setBrandPage] = useState(1);

  // Plan 2 White-Space filters & pagination
  const [p2Search, setP2Search] = useState("");
  const [p2LevelFilter, setP2LevelFilter] = useState<"ALL" | WhiteSpaceLevel>("ALL");
  const [p2TierFilter, setP2TierFilter] = useState<"ALL" | ResearchTier>("ALL");
  const [p2SegmentFilter, setP2SegmentFilter] = useState<"ALL" | BuyerSegment>("ALL");
  const [p2PowerFilter, setP2PowerFilter] = useState<"ALL" | "USB-C" | "220–240V">("ALL");
  const [p2MohdFilter, setP2MohdFilter] = useState<"ALL" | "YES" | "NO">("ALL");
  const [p2Sort, setP2Sort] = useState<"score" | "price-asc" | "price-desc" | "momentum" | "name">("score");
  const [p2Page, setP2Page] = useState(1);

  // Comparator picks
  const [compareIds, setCompareIds] = useState<[string, string, string]>([
    "flos",
    "audo-copenhagen",
    "ambientec",
  ]);

  // Sources Registry filters & pagination
  const [sourceDatasetFilter, setSourceDatasetFilter] = useState<"all" | "plan1" | "plan2">("all");
  const [sourceSearch, setSourceSearch] = useState("");
  const [sourceTierFilter, setSourceTierFilter] = useState<"ALL" | EvidenceTier>("ALL");
  const [sourceStatusFilter, setSourceStatusFilter] = useState<"ALL" | "verified" | "secondary" | "unverified">("ALL");
  const [sourcePage, setSourcePage] = useState(1);

  const detailDialogRef = useRef<HTMLDialogElement | null>(null);
  const lightboxDialogRef = useRef<HTMLDialogElement | null>(null);

  // Restore saved weights & URL hash view after hydration
  useEffect(() => {
    const restoreWeights = (key: string, dims: DimensionDef[], setter: (w: Record<string, number>) => void) => {
      try {
        const raw = window.localStorage.getItem(key);
        if (!raw) return;
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const next: Record<string, number> = {};
        let valid = false;
        for (const dim of dims) {
          const v = parsed[dim.id];
          if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100) {
            next[dim.id] = v;
            valid = true;
          } else {
            next[dim.id] = dim.defaultWeight;
          }
        }
        if (valid) setter(next);
      } catch {
        // Ignore storage access errors in private browsing
      }
    };
    restoreWeights(STORAGE_KEY, PLAN1_DIMENSIONS, setWeights);
    restoreWeights(PLAN2_STORAGE_KEY, PLAN2_DIMENSIONS, setPlan2Weights);

    const syncFromHash = () => {
      const clean = window.location.hash.replace(/^#\/?/, "") as ViewKey;
      if (VALID_VIEWS.includes(clean)) {
        setView(clean);
      }
    };
    syncFromHash();
    window.addEventListener("hashchange", syncFromHash);
    return () => window.removeEventListener("hashchange", syncFromHash);
  }, []);

  // Sync dialog open/close and fallback light-dismiss when closedby is absent
  useEffect(() => {
    const dialog = detailDialogRef.current;
    if (!dialog) return;
    if (selectedBrandId && !dialog.open) {
      dialog.showModal();
    } else if (!selectedBrandId && dialog.open) {
      dialog.close();
    }
  }, [selectedBrandId]);

  useEffect(() => {
    const dialog = lightboxDialogRef.current;
    if (!dialog) return;
    if (lightboxAsset && !dialog.open) {
      dialog.showModal();
    } else if (!lightboxAsset && dialog.open) {
      dialog.close();
    }
  }, [lightboxAsset]);

  useEffect(() => {
    if (typeof HTMLDialogElement === "undefined" || "closedBy" in HTMLDialogElement.prototype) {
      return;
    }
    const cleanups: (() => void)[] = [];
    for (const d of [detailDialogRef.current, lightboxDialogRef.current]) {
      if (!d) continue;
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = d.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) d.close();
      };
      d.addEventListener("pointerdown", onDown);
      d.addEventListener("pointerup", onUp);
      cleanups.push(() => {
        d.removeEventListener("pointerdown", onDown);
        d.removeEventListener("pointerup", onUp);
      });
    }
    return () => cleanups.forEach((fn) => fn());
  }, []);

  const updateWeights = (next: Record<string, number>) => {
    setWeights(next);
    setBrandPage(1);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  };

  const resetWeights = () => {
    const defaults = defaultWeightsFor(PLAN1_DIMENSIONS);
    updateWeights(defaults);
  };

  const updatePlan2Weights = (next: Record<string, number>) => {
    setPlan2Weights(next);
    setP2Page(1);
    try {
      window.localStorage.setItem(PLAN2_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  };

  const resetPlan2Weights = () => {
    updatePlan2Weights(defaultWeightsFor(PLAN2_DIMENSIONS));
  };

  const switchView = (next: ViewKey) => {
    setView(next);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `#/${next}`);
    }
  };

  const isCustomWeights = !weightsEqualDefault(weights, PLAN1_DIMENSIONS);
  const { effective: effectiveWeights } = useMemo(
    () => normalizeWeights(weights, PLAN1_DIMENSIONS),
    [weights],
  );

  const scoredBrands = useMemo(
    () => rankBrands(brands, weights, PLAN1_DIMENSIONS),
    [brands, weights],
  );

  const scoredById = useMemo(() => {
    const map = new Map<string, ScoredBrandResult>();
    for (const r of scoredBrands) map.set(r.brand.id, r);
    return map;
  }, [scoredBrands]);

  const skusByBrand = useMemo(() => {
    const map = new Map<string, typeof skus>();
    for (const s of skus) {
      const list = map.get(s.brandId) ?? [];
      list.push(s);
      map.set(s.brandId, list);
    }
    return map;
  }, [skus]);

  const sourcesById = useMemo(() => {
    const map = new Map<string, (typeof sources)[number]>();
    for (const s of sources) map.set(s.id, s);
    return map;
  }, [sources]);

  // Plan 2 memoized scoring & lookups
  const isCustomPlan2Weights = !weightsEqualDefault(plan2Weights, PLAN2_DIMENSIONS);
  const { effective: plan2EffectiveWeights } = useMemo(
    () => normalizeWeights(plan2Weights, PLAN2_DIMENSIONS),
    [plan2Weights],
  );
  const plan2ScoredBrands = useMemo(
    () => rankBrands(plan2Brands, plan2Weights, PLAN2_DIMENSIONS),
    [plan2Brands, plan2Weights],
  );
  const plan2ScoredById = useMemo(() => {
    const map = new Map<string, ScoredBrandResult>();
    for (const r of plan2ScoredBrands) map.set(r.brand.id, r);
    return map;
  }, [plan2ScoredBrands]);
  const plan2SkusByBrand = useMemo(() => {
    const map = new Map<string, typeof plan2Skus>();
    for (const s of plan2Skus) {
      const list = map.get(s.brandId) ?? [];
      list.push(s);
      map.set(s.brandId, list);
    }
    return map;
  }, [plan2Skus]);
  const plan2SourcesById = useMemo(() => {
    const map = new Map<string, (typeof plan2Sources)[number]>();
    for (const s of plan2Sources) map.set(s.id, s);
    return map;
  }, [plan2Sources]);

  const plan2TierACount = plan2ScoredBrands.filter((r) => r.tier === "A").length;
  const plan2L0Count = plan2Brands.filter((b) => b.whiteSpaceLevel === "L0").length;
  const plan2L1Count = plan2Brands.filter((b) => b.whiteSpaceLevel === "L1").length;
  const plan2L2Count = plan2Brands.filter((b) => b.whiteSpaceLevel === "L2").length;
  const plan2MohdCount = plan2Brands.filter((b) => b.mohdStocked).length;
  const plan2ExcludedL3 = meta.plan2ExcludedL3 ?? [];
  const plan2RunnersUp = meta.plan2RunnersUp ?? [];
  const plan2Trends = meta.plan2Trends ?? [];
  const plan2MuseAuditBullets = meta.plan2MuseAuditBullets ?? [];

  const plan2Filtered = useMemo(() => {
    const q = p2Search.trim().toLowerCase();
    const list = plan2ScoredBrands.filter((r) => {
      if (p2LevelFilter !== "ALL" && r.brand.whiteSpaceLevel !== p2LevelFilter) return false;
      if (p2TierFilter !== "ALL" && r.tier !== p2TierFilter) return false;
      if (p2SegmentFilter !== "ALL" && r.brand.segment !== p2SegmentFilter) return false;
      if (p2PowerFilter === "USB-C" && !r.brand.powerBadge.includes("USB-C")) return false;
      if (p2PowerFilter === "220–240V" && !r.brand.powerBadge.includes("220–240V")) return false;
      if (p2MohdFilter === "YES" && !r.brand.mohdStocked) return false;
      if (p2MohdFilter === "NO" && r.brand.mohdStocked) return false;
      if (q) {
        const hay = [
          r.brand.name,
          r.brand.origin,
          r.brand.whiteSpaceLevel ?? "",
          r.brand.tagline,
          r.brand.whyNotInHk ?? "",
          ...r.brand.hkStockists,
          ...(plan2SkusByBrand.get(r.brand.id)?.map((s) => `${s.name} ${s.designer}`) ?? []),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (p2Sort === "price-asc") {
      return [...list].sort((a, b) => a.brand.hkPriceBandMin - b.brand.hkPriceBandMin);
    }
    if (p2Sort === "price-desc") {
      return [...list].sort((a, b) => b.brand.hkPriceBandMax - a.brand.hkPriceBandMax);
    }
    if (p2Sort === "momentum") {
      return [...list].sort(
        (a, b) =>
          (b.brand.scores.overseasMomentum?.value ?? 0) -
            (a.brand.scores.overseasMomentum?.value ?? 0) || b.totalScore - a.totalScore,
      );
    }
    if (p2Sort === "name") {
      return [...list].sort((a, b) => a.brand.name.localeCompare(b.brand.name));
    }
    return list;
  }, [
    plan2ScoredBrands,
    p2Search,
    p2LevelFilter,
    p2TierFilter,
    p2SegmentFilter,
    p2PowerFilter,
    p2MohdFilter,
    p2Sort,
    plan2SkusByBrand,
  ]);

  const plan2Paged = paginate(plan2Filtered, p2Page, 6);

  const plan2BiggestMover = useMemo(() => {
    if (!isCustomPlan2Weights) return null;
    return [...plan2ScoredBrands].sort((a, b) => b.rankDelta - a.rankDelta)[0] ?? null;
  }, [plan2ScoredBrands, isCustomPlan2Weights]);

  // Derived KPI stats
  const tierACount = scoredBrands.filter((r) => r.tier === "A").length;
  const comparableSpreads = skus
    .map((s) => calcSpreadPct(s.hkPriceMin, s.selfImportPriceHkd))
    .filter((v): v is number => v !== null);
  const avgSpread =
    comparableSpreads.length > 0
      ? comparableSpreads.reduce((acc, v) => acc + v, 0) / comparableSpreads.length
      : 0;
  const tier1SourceCount = sources.filter((s) => s.tier === "tier1-hk").length;
  const museSourceCount = sources.filter((s) => s.tier === "meta-muse").length;

  // Filtered & sorted brands for Explorer
  const filteredBrands = useMemo(() => {
    const q = brandSearch.trim().toLowerCase();
    const list = scoredBrands.filter((r) => {
      if (tierFilter !== "ALL" && r.tier !== tierFilter) return false;
      if (segmentFilter !== "ALL" && r.brand.segment !== segmentFilter) return false;
      if (powerFilter === "USB-C" && !r.brand.powerBadge.includes("USB-C")) return false;
      if (powerFilter === "220–240V" && !r.brand.powerBadge.includes("220–240V")) return false;
      if (mohdFilter === "YES" && !r.brand.mohdStocked) return false;
      if (mohdFilter === "NO" && r.brand.mohdStocked) return false;
      if (q) {
        const hay = [
          r.brand.name,
          r.brand.origin,
          r.brand.tagline,
          ...r.brand.hkStockists,
          ...(skusByBrand.get(r.brand.id)?.map((s) => `${s.name} ${s.designer}`) ?? []),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (brandSort === "price-asc") {
      return [...list].sort((a, b) => a.brand.hkPriceBandMin - b.brand.hkPriceBandMin);
    }
    if (brandSort === "price-desc") {
      return [...list].sort((a, b) => b.brand.hkPriceBandMax - a.brand.hkPriceBandMax);
    }
    if (brandSort === "breadth") {
      return [...list].sort(
        (a, b) =>
          totalChannelBreadth(b.brand.channelSignals) - totalChannelBreadth(a.brand.channelSignals) ||
          b.totalScore - a.totalScore,
      );
    }
    if (brandSort === "name") {
      return [...list].sort((a, b) => a.brand.name.localeCompare(b.brand.name));
    }
    return list;
  }, [scoredBrands, brandSearch, tierFilter, segmentFilter, powerFilter, mohdFilter, brandSort, skusByBrand]);

  const brandPaged = paginate(filteredBrands, brandPage, 6);

  // Filtered sources for Registry (Plan 1 + Plan 2)
  const combinedSources = useMemo(() => {
    const p1 = sources.map((s) => ({ ...s, dataset: "plan1" as const }));
    const p2 = plan2Sources.map((s) => ({ ...s, dataset: "plan2" as const }));
    if (sourceDatasetFilter === "plan1") return p1;
    if (sourceDatasetFilter === "plan2") return p2;
    return [...p1, ...p2];
  }, [sources, plan2Sources, sourceDatasetFilter]);

  const filteredSources = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase();
    return combinedSources.filter((s) => {
      if (sourceTierFilter !== "ALL" && s.tier !== sourceTierFilter) return false;
      if (sourceStatusFilter !== "ALL" && s.status !== sourceStatusFilter) return false;
      if (q) {
        const hay = `${s.title} ${s.channel} ${s.url} ${s.note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [combinedSources, sourceSearch, sourceTierFilter, sourceStatusFilter]);

  const sourcePaged = paginate(filteredSources, sourcePage, 15);

  const plan1Hit = selectedBrandId ? scoredById.get(selectedBrandId) ?? null : null;
  const plan2Hit = !plan1Hit && selectedBrandId ? plan2ScoredById.get(selectedBrandId) ?? null : null;
  const selectedIsPlan2 = Boolean(plan2Hit);
  const selectedResult = plan1Hit ?? plan2Hit;
  const selectedDimensions = selectedIsPlan2 ? PLAN2_DIMENSIONS : PLAN1_DIMENSIONS;
  const selectedEffectiveWeights = selectedIsPlan2 ? plan2EffectiveWeights : effectiveWeights;
  const selectedSkus = selectedResult
    ? (selectedIsPlan2 ? plan2SkusByBrand : skusByBrand).get(selectedResult.brand.id) ?? []
    : [];
  const selectedSources = selectedResult
    ? selectedResult.brand.sourceIds
        .map((id) => (selectedIsPlan2 ? plan2SourcesById : sourcesById).get(id))
        .filter((s): s is (typeof sources)[number] => Boolean(s))
    : [];

  const comparedResults = useMemo(() => {
    const seen = new Set<string>();
    const out: ScoredBrandResult[] = [];
    for (const id of compareIds) {
      if (seen.has(id)) continue;
      const hit = scoredById.get(id);
      if (hit) {
        seen.add(id);
        out.push(hit);
      }
    }
    return out;
  }, [compareIds, scoredById]);

  const biggestMover = useMemo(() => {
    if (!isCustomWeights) return null;
    return [...scoredBrands].sort((a, b) => b.rankDelta - a.rankDelta)[0] ?? null;
  }, [scoredBrands, isCustomWeights]);

  return (
    <div className="space-y-6 pb-10">
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
        <div className="min-w-0">
          <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-[var(--color-glow)]">
            Internal Market Intelligence · Hong Kong
          </p>
          <h1 className="mt-1 font-serif text-2xl tracking-tight text-[var(--text-primary)] sm:text-3xl">
            Louis Poulsen–Adjacent Lighting Brands
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-[var(--text-secondary)]">
            Plan 1 ({brands.length} HK-adjacent)
            {plan2Brands.length > 0 ? ` + Plan 2 (${plan2Brands.length} overseas white-space)` : ""} ·
            220–240V / USB-C only · Updated {meta.plan2UpdatedAt ?? meta.plan1UpdatedAt} · FX{" "}
            <span className="tabular-nums">€1 = HK${meta.eurToHkd.toFixed(2)}</span> ({meta.fxBaseDate}).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 py-1.5 text-[var(--text-secondary)]">
            100V / 120V Excluded
          </span>
          <span className="border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 py-1.5 text-[var(--text-secondary)]">
            Muse Meta Integrated
          </span>
        </div>
      </header>

      {/* Single-row scrollable navigation tabs with edge scroll hint */}
      <div className="relative">
        <nav
          aria-label="Research report sections"
          className="flex gap-1 overflow-x-auto overscroll-x-contain border-b border-[var(--border-hairline)] pb-px pr-6"
        >
          {viewItems.map((item) => {
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => switchView(item.id)}
                className={`relative min-h-11 shrink-0 whitespace-nowrap px-4 text-xs uppercase tracking-[0.12em] transition-colors ${
                  active
                    ? "border-b-2 border-[var(--color-glow)] font-semibold text-[var(--text-primary)]"
                    : "border-b-2 border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[var(--surface-page)] to-transparent sm:hidden"
        />
      </div>

      {/* Persistent live adjustable weights panel — open by default so sliders are immediately interactive */}
      {view !== "whitespace" && view !== "sources" && (
        <AdminResearchWeights
          dimensions={PLAN1_DIMENSIONS}
          weights={weights}
          onChange={updateWeights}
          onReset={resetWeights}
          defaultOpen
        />
      )}

      {/* VIEW 1: OVERVIEW */}
      {view === "overview" && (
        <div className="space-y-6">
          {/* Dynamic KPI Strip */}
          <section aria-label="Key research metrics" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
              <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">Brands Scored</p>
              <p className="tabular-nums mt-1 font-serif text-2xl text-[var(--text-primary)]">{brands.length}</p>
              <p className="text-[11px] text-[var(--text-secondary)]">+ 7 runners-up logged</p>
            </div>
            <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
              <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">Tier A (≥ 75)</p>
              <p className="tabular-nums mt-1 font-serif text-2xl text-[var(--color-glow)]">{tierACount}</p>
              <p className="text-[11px] text-[var(--text-secondary)]">
                {isCustomWeights ? "Live under custom weights" : "Under default baseline"}
              </p>
            </div>
            <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
              <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">#1 Leader</p>
              <p className="mt-1 truncate font-serif text-xl text-[var(--text-primary)]">
                {scoredBrands[0]?.brand.name ?? "—"}
              </p>
              <p className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                {scoredBrands[0]?.totalScore.toFixed(1)} pts · Tier {scoredBrands[0]?.tier}
              </p>
            </div>
            <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
              <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">Avg HK vs EU Gap</p>
              <p className="tabular-nums mt-1 font-serif text-2xl text-[var(--text-primary)]">
                {avgSpread.toFixed(1)}%
              </p>
              <p className="text-[11px] text-[var(--text-secondary)]">
                {comparableSpreads.length} SKUs (ex-ship ref*)
              </p>
            </div>
            <div className="col-span-2 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:col-span-1">
              <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">Evidence Logged</p>
              <p className="tabular-nums mt-1 font-serif text-2xl text-[var(--text-primary)]">{sources.length}</p>
              <p className="text-[11px] text-[var(--text-secondary)]">
                {tier1SourceCount} HK primary · {museSourceCount} Muse
              </p>
            </div>
          </section>

          {biggestMover && biggestMover.rankDelta > 0 && (
            <div className="border border-[var(--color-glow)] bg-[var(--surface-elevated)] px-4 py-3 text-sm text-[var(--text-primary)]">
              <strong>Biggest climber under your custom weights:</strong> {biggestMover.brand.name} jumped{" "}
              <span className="tabular-nums font-semibold text-[#26633b]">
                ▲ +{biggestMover.rankDelta} places
              </span>{" "}
              to #{biggestMover.rank} ({biggestMover.totalScore.toFixed(1)} pts vs default {biggestMover.defaultScore.toFixed(1)}).
            </div>
          )}

          {/* Top 4 Live Recommendations with Real Product Photos */}
          <section aria-labelledby="top-picks-heading">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="top-picks-heading" className="font-serif text-xl text-[var(--text-primary)]">
                Live Top 4 Picks
              </h2>
              <button
                type="button"
                onClick={() => switchView("brands")}
                className="inline-flex min-h-11 items-center text-xs uppercase tracking-[0.12em] text-[var(--color-glow)] underline sm:min-h-8"
              >
                Explore all {brands.length} brands →
              </button>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {scoredBrands.slice(0, 4).map((r) => (
                <article
                  key={r.brand.id}
                  className="row-span-4 grid grid-rows-subgrid border border-[var(--border-hairline)] bg-[var(--surface-card)]"
                >
                  <button
                    type="button"
                    onClick={() => setSelectedBrandId(r.brand.id)}
                    className="block w-full text-left"
                  >
                    <ProductThumb file={r.brand.heroAssetFile} alt={`${r.brand.name} hero lamp`} />
                  </button>
                  <div className="px-4 pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="tabular-nums text-xs font-semibold text-[var(--text-secondary)]">
                        #{r.rank} · {r.brand.originCode}
                      </span>
                      <span
                        className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] ${TIER_BADGE_CLASSES[r.tier]}`}
                      >
                        Tier {r.tier}
                      </span>
                    </div>
                    <h3 className="mt-1 font-serif text-lg text-[var(--text-primary)]">
                      {r.brand.name}
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      {formatHkdRange(r.brand.hkPriceBandMin, r.brand.hkPriceBandMax)} · {r.brand.powerBadge}
                    </p>
                  </div>
                  <div className="px-4 pt-2">
                    <MiniScoreBar contributions={r.contributions} total={r.totalScore} />
                    {isCustomWeights && (
                      <div className="mt-1">
                        <DeltaPill rankDelta={r.rankDelta} scoreDelta={r.scoreDelta} />
                      </div>
                    )}
                  </div>
                  <div className="px-4 pb-4 pt-3">
                    <button
                      type="button"
                      onClick={() => setSelectedBrandId(r.brand.id)}
                      className="min-h-10 w-full border border-[var(--border-hairline)] text-xs uppercase tracking-[0.12em] text-[var(--text-primary)] transition-colors hover:border-[var(--text-primary)]"
                    >
                      Inspect SKUs →
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>

          {/* Charts Pair */}
          <section className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className="min-w-0 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
              <h2 className="font-serif text-lg text-[var(--text-primary)]">
                Price Band vs Live Score (Click a bubble)
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                Bubble size = channel presence count (max 8). Re-plots instantly as you drag sliders.
              </p>
              <div className="mt-2">
                <QuadrantBubbleChart scoredBrands={scoredBrands} onSelectBrand={setSelectedBrandId} />
              </div>
            </div>

            <div className="min-w-0 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
              <h2 className="font-serif text-lg text-[var(--text-primary)]">
                Evidence Strength by Tier (Top 12)
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                Counts match each brand’s cited Source Registry records 1-to-1.
              </p>
              <div className="mt-2">
                <EvidenceTierChart scoredBrands={scoredBrands} sourcesById={sourcesById} />
              </div>
            </div>
          </section>

          {/* Louis Poulsen Benchmark Strip */}
          <section aria-labelledby="lp-anchor-heading" className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
            <h2 id="lp-anchor-heading" className="font-serif text-lg text-[var(--text-primary)]">
              Anchor Benchmarks (Louis Poulsen Opening Lineup)
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              All 18 candidate brands are scored against these exact HK authorised retail price points.
            </p>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
              {meta.lpBenchmarks.map((lp) => (
                <div
                  key={lp.name}
                  className="flex items-center gap-4 border border-[var(--border-hairline)] bg-[var(--surface-page)] p-3"
                >
                  <div className="h-20 w-20 shrink-0 overflow-clip border border-[var(--border-hairline)] bg-[#f6f2e8]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={assetUrl(lp.assetFile) ?? ""}
                      alt={lp.name}
                      width={80}
                      height={80}
                      className="block h-full w-full object-contain p-1"
                    />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[10px] uppercase tracking-[0.12em] text-[var(--color-glow)]">
                      {lp.category}
                    </p>
                    <p className="font-serif text-sm text-[var(--text-primary)]">{lp.name}</p>
                    <p className="tabular-nums mt-0.5 text-xs font-medium text-[var(--text-primary)]">
                      HK list: {formatHkdRange(lp.hkRetailMin, lp.hkRetailMax)}
                    </p>
                    {lp.selfImportRef && (
                      <p className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                        Farfetch HK: {formatHkd(lp.selfImportRef)} (duties incl.)
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Muse Meta Social Highlights & Buyer Language */}
          <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#436352]">
                Muse Bot · Instagram / Facebook / Threads
              </p>
              <h2 className="mt-1 font-serif text-lg text-[var(--text-primary)]">
                Key HK Social Media Takeaways
              </h2>
              <ul className="mt-3 space-y-2 text-sm text-[var(--text-secondary)]">
                {meta.museSummaryBullets.map((b, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-glow)]" aria-hidden="true" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#436352]">
                Voice of HK Buyer (Exact Phrasing)
              </p>
              <h2 className="mt-1 font-serif text-lg text-[var(--text-primary)]">
                How Buyers Actually Talk
              </h2>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {meta.museBuyerLanguage.map((item, i) => {
                  const href = safeExternalUrl(item.sourceUrl);
                  return (
                    <a
                      key={i}
                      href={href ?? "#"}
                      target="_blank"
                      rel="noreferrer"
                      className="block border border-[var(--border-hairline)] bg-[var(--surface-page)] p-2.5 text-left transition-colors hover:border-[var(--text-primary)]"
                    >
                      <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--color-glow)]">
                        {item.theme}
                      </p>
                      <p className="mt-0.5 text-xs font-medium text-[var(--text-primary)]">
                        {item.phrase}
                      </p>
                      <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                        {item.context} ↗
                      </p>
                    </a>
                  );
                })}
              </div>
            </div>
          </section>
        </div>
      )}

      {/* VIEW 2: PAGINATED BRAND EXPLORER */}
      {view === "brands" && (
        <div className="space-y-4">
          {/* Filter bar */}
          <section
            aria-label="Filter and sort brands"
            className="grid grid-cols-1 gap-3 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:grid-cols-2 lg:grid-cols-6"
          >
            <div className="lg:col-span-2">
              <label htmlFor="brand-search" className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                Search brand, SKU, designer
              </label>
              <input
                id="brand-search"
                type="search"
                value={brandSearch}
                suppressHydrationWarning
                onChange={(e) => {
                  setBrandSearch(e.target.value);
                  setBrandPage(1);
                }}
                placeholder="e.g. Flowerpot, Flos, Panton…"
                className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3 text-base text-[var(--text-primary)] sm:min-h-10 sm:text-sm"
              />
            </div>

            <div>
              <label htmlFor="tier-filter" className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                Live Tier
              </label>
              <select
                id="tier-filter"
                value={tierFilter}
                suppressHydrationWarning
                onChange={(e) => {
                  setTierFilter(e.target.value as "ALL" | ResearchTier);
                  setBrandPage(1);
                }}
                className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 text-base sm:min-h-10 sm:text-sm"
              >
                <option value="ALL">All Tiers</option>
                <option value="A">Tier A (≥ 75)</option>
                <option value="B">Tier B (60–74.9)</option>
                <option value="C">Tier C (&lt; 60)</option>
              </select>
            </div>

            <div>
              <label htmlFor="segment-filter" className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                Segment
              </label>
              <select
                id="segment-filter"
                value={segmentFilter}
                suppressHydrationWarning
                onChange={(e) => {
                  setSegmentFilter(e.target.value as "ALL" | BuyerSegment);
                  setBrandPage(1);
                }}
                className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 text-base sm:min-h-10 sm:text-sm"
              >
                <option value="ALL">All Segments</option>
                <option value="bridge-ladder">Bridge (Both)</option>
                <option value="portable-entry">Entry Portable</option>
                <option value="investment-renovation">Investment</option>
              </select>
            </div>

            <div>
              <label htmlFor="power-filter" className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                Power / Mohd
              </label>
              <select
                id="power-filter"
                value={`${powerFilter}|${mohdFilter}`}
                suppressHydrationWarning
                onChange={(e) => {
                  const [pw, mh] = e.target.value.split("|");
                  setPowerFilter(pw as "ALL" | "USB-C" | "220–240V");
                  setMohdFilter(mh as "ALL" | "YES" | "NO");
                  setBrandPage(1);
                }}
                className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 text-base sm:min-h-10 sm:text-sm"
              >
                <option value="ALL|ALL">All (220V / USB-C)</option>
                <option value="USB-C|ALL">Has USB-C Portable</option>
                <option value="220–240V|ALL">Has 220–240V Corded</option>
                <option value="ALL|YES">Stocked on Mohd</option>
                <option value="ALL|NO">Not on Mohd</option>
              </select>
            </div>

            <div>
              <label htmlFor="brand-sort" className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                Sort by
              </label>
              <select
                id="brand-sort"
                value={brandSort}
                suppressHydrationWarning
                onChange={(e) => {
                  setBrandSort(e.target.value as typeof brandSort);
                  setBrandPage(1);
                }}
                className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 text-base sm:min-h-10 sm:text-sm"
              >
                <option value="score">Live Weighted Score</option>
                <option value="price-asc">HK Price (Low → High)</option>
                <option value="price-desc">HK Price (High → Low)</option>
                <option value="breadth">Channel Breadth</option>
                <option value="name">Brand Name (A–Z)</option>
              </select>
            </div>
          </section>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <p className="tabular-nums">
              Showing {brandPaged.start}–{brandPaged.end} of {brandPaged.totalItems} brands (page {brandPaged.page} / {brandPaged.totalPages})
            </p>
            {(brandSearch || tierFilter !== "ALL" || segmentFilter !== "ALL" || powerFilter !== "ALL" || mohdFilter !== "ALL") && (
              <button
                type="button"
                onClick={() => {
                  setBrandSearch("");
                  setTierFilter("ALL");
                  setSegmentFilter("ALL");
                  setPowerFilter("ALL");
                  setMohdFilter("ALL");
                  setBrandPage(1);
                }}
                className="inline-flex min-h-11 items-center underline hover:text-[var(--text-primary)] sm:min-h-8"
              >
                Clear filters
              </button>
            )}
          </div>

          {brandPaged.slice.length === 0 ? (
            <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-8 text-center text-sm text-[var(--text-secondary)]">
              No brands match those filters. Try widening your search or adjusting weights.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {brandPaged.slice.map((r) => (
                <article
                  key={r.brand.id}
                  className="row-span-5 grid grid-rows-subgrid border border-[var(--border-hairline)] bg-[var(--surface-card)] transition-colors hover:border-[var(--text-primary)]"
                >
                  <button
                    type="button"
                    onClick={() => setSelectedBrandId(r.brand.id)}
                    className="block w-full text-left"
                  >
                    <ProductThumb file={r.brand.heroAssetFile} alt={`${r.brand.name} hero lamp`} />
                  </button>

                  <div className="px-4 pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="tabular-nums text-xs text-[var(--text-secondary)]">
                        #{r.rank} · {r.brand.origin}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] ${TIER_BADGE_CLASSES[r.tier]}`}
                        >
                          Tier {r.tier}
                        </span>
                      </div>
                    </div>
                    <h3 className="mt-1 font-serif text-xl text-[var(--text-primary)]">
                      {r.brand.name}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {r.brand.tagline}
                    </p>
                  </div>

                  <div className="flex flex-wrap content-start gap-1.5 px-4 pt-2 text-[11px]">
                    <span className="border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 py-0.5">
                      {r.brand.powerBadge}
                    </span>
                    <span className="border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 py-0.5">
                      {SEGMENT_LABELS[r.brand.segment]}
                    </span>
                    <span className="border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 py-0.5">
                      {r.brand.mohdStocked ? "Mohd ✓" : "Non-Mohd"}
                    </span>
                    <span className="border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 py-0.5">
                      {totalChannelBreadth(r.brand.channelSignals)}/8 channels
                    </span>
                  </div>

                  <div className="px-4 pt-3">
                    <MiniScoreBar contributions={r.contributions} total={r.totalScore} />
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <span className="tabular-nums text-xs font-medium text-[var(--text-primary)]">
                        {formatHkdRange(r.brand.hkPriceBandMin, r.brand.hkPriceBandMax)}
                      </span>
                      <DeltaPill rankDelta={r.rankDelta} scoreDelta={r.scoreDelta} />
                    </div>
                  </div>

                  <div className="@container px-4 pb-4 pt-3">
                    <div className="flex flex-col gap-2 @[260px]:flex-row @[260px]:items-center @[260px]:justify-between">
                      <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--color-glow)]">
                        {r.brand.verdict}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedBrandId(r.brand.id)}
                        className="min-h-11 border border-[var(--border-strong)] px-3 text-xs uppercase tracking-[0.1em] text-[var(--text-primary)] transition-colors hover:bg-[var(--text-primary)] hover:text-[var(--surface-page)] sm:min-h-10"
                      >
                        Details & SKUs →
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}

          {/* Pagination Controls */}
          {brandPaged.totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2" role="navigation" aria-label="Brand pages">
              <button
                type="button"
                disabled={brandPaged.page <= 1}
                onClick={() => setBrandPage((p) => Math.max(1, p - 1))}
                className="min-h-11 border border-[var(--border-hairline)] px-4 text-xs uppercase tracking-[0.1em] disabled:opacity-40 sm:min-h-10"
              >
                ← Prev
              </button>
              {Array.from({ length: brandPaged.totalPages }, (_, i) => i + 1).map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-current={brandPaged.page === p ? "page" : undefined}
                  onClick={() => setBrandPage(p)}
                  className={`min-h-11 min-w-11 border text-xs tabular-nums sm:min-h-10 sm:min-w-10 ${
                    brandPaged.page === p
                      ? "border-[var(--text-primary)] bg-[var(--text-primary)] text-[var(--surface-page)]"
                      : "border-[var(--border-hairline)] text-[var(--text-primary)] hover:border-[var(--text-primary)]"
                  }`}
                >
                  {p}
                </button>
              ))}
              <button
                type="button"
                disabled={brandPaged.page >= brandPaged.totalPages}
                onClick={() => setBrandPage((p) => Math.min(brandPaged.totalPages, p + 1))}
                className="min-h-11 border border-[var(--border-hairline)] px-4 text-xs uppercase tracking-[0.1em] disabled:opacity-40 sm:min-h-10"
              >
                Next →
              </button>
            </div>
          )}
        </div>
      )}

      {/* VIEW 3: CHARTS & COMPARATOR */}
      {view === "charts" && (
        <div className="space-y-6">
          <section className="min-w-0 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
            <h2 className="font-serif text-xl text-[var(--text-primary)]">
              Live 100-Point Score Breakdown (All 18 Brands)
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              Click any legend chip to isolate pillars, or drag the sliders above to reorder live. Click any bar to inspect the brand.
            </p>
            <div className="mt-3">
              <StackedBreakdownChart
                scoredBrands={scoredBrands}
                dimensions={PLAN1_DIMENSIONS}
                onSelectBrand={setSelectedBrandId}
              />
            </div>
          </section>

          <section className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className="min-w-0 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
              <h2 className="font-serif text-lg text-[var(--text-primary)]">
                HK Retail vs EU / Cross-Border Price Gap
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                *Most EU figures are ex-shipping at live FX (€1 = HK${meta.eurToHkd.toFixed(2)}); Snoopy uses Farfetch HK duties-included.
              </p>
              <div className="mt-2">
                <PriceSpreadBarChart skus={skus} />
              </div>
            </div>

            <div className="min-w-0 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
              <h2 className="font-serif text-lg text-[var(--text-primary)]">
                Brand × HK Channel Co-Occurrence Heatmap
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                Click any cell to open that brand’s full dossier. Darkest squares indicate core stockists or multi-account hits.
              </p>
              <div className="mt-2">
                <ChannelHeatmapChart scoredBrands={scoredBrands} onSelectBrand={setSelectedBrandId} />
              </div>
            </div>
          </section>

          {/* Side-by-side Radar Comparator */}
          <section className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
            <h2 className="font-serif text-xl text-[var(--text-primary)]">
              Side-by-Side Brand Comparator
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              Pick up to 3 brands to compare their raw 0–10 pillars and commercial specs.
            </p>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              {[0, 1, 2].map((slot) => (
                <div key={slot}>
                  <label
                    htmlFor={`compare-slot-${slot}`}
                    className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]"
                  >
                    Brand {slot + 1}
                  </label>
                  <select
                    id={`compare-slot-${slot}`}
                    value={compareIds[slot]}
                    suppressHydrationWarning
                    onChange={(e) => {
                      const next: [string, string, string] = [...compareIds];
                      next[slot] = e.target.value;
                      setCompareIds(next);
                    }}
                    className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 text-base sm:min-h-10 sm:text-sm"
                  >
                    {scoredBrands.map((r) => (
                      <option key={r.brand.id} value={r.brand.id}>
                        #{r.rank} {r.brand.name} ({r.totalScore.toFixed(1)})
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="min-w-0">
                <BrandRadarChart brands={comparedResults} dimensions={PLAN1_DIMENSIONS} />
              </div>

              <div
                tabIndex={0}
                role="region"
                aria-label="Brand comparison specs table"
                className="overflow-x-auto overscroll-x-contain"
              >
                <table className="w-full min-w-[26rem] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-strong)]">
                      <th className="py-2 pr-3 font-medium uppercase tracking-[0.08em] text-[var(--text-secondary)]">Metric</th>
                      {comparedResults.map((r) => (
                        <th key={r.brand.id} className="py-2 pr-3 font-serif text-sm text-[var(--text-primary)]">
                          {r.brand.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    <tr>
                      <th className="py-2 pr-3 font-normal text-[var(--text-secondary)]">Live Score / Tier</th>
                      {comparedResults.map((r) => (
                        <td key={r.brand.id} className="tabular-nums py-2 pr-3 font-semibold">
                          {r.totalScore.toFixed(1)} (Tier {r.tier})
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th className="py-2 pr-3 font-normal text-[var(--text-secondary)]">Origin</th>
                      {comparedResults.map((r) => (
                        <td key={r.brand.id} className="py-2 pr-3">{r.brand.origin}</td>
                      ))}
                    </tr>
                    <tr>
                      <th className="py-2 pr-3 font-normal text-[var(--text-secondary)]">HK Price Band</th>
                      {comparedResults.map((r) => (
                        <td key={r.brand.id} className="tabular-nums py-2 pr-3">
                          {formatHkdRange(r.brand.hkPriceBandMin, r.brand.hkPriceBandMax)}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th className="py-2 pr-3 font-normal text-[var(--text-secondary)]">Power</th>
                      {comparedResults.map((r) => (
                        <td key={r.brand.id} className="py-2 pr-3">{r.brand.powerBadge}</td>
                      ))}
                    </tr>
                    <tr>
                      <th className="py-2 pr-3 font-normal text-[var(--text-secondary)]">Mohd Supplier</th>
                      {comparedResults.map((r) => (
                        <td key={r.brand.id} className="py-2 pr-3">{r.brand.mohdStocked ? "Yes ✓" : "No"}</td>
                      ))}
                    </tr>
                    <tr>
                      <th className="py-2 pr-3 font-normal text-[var(--text-secondary)]">HK Channels</th>
                      {comparedResults.map((r) => (
                        <td key={r.brand.id} className="tabular-nums py-2 pr-3">
                          {totalChannelBreadth(r.brand.channelSignals)} / 8
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th className="py-2 pr-3 font-normal text-[var(--text-secondary)]">Verdict</th>
                      {comparedResults.map((r) => (
                        <td key={r.brand.id} className="py-2 pr-3 text-[var(--color-glow)]">{r.brand.verdict}</td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* VIEW 4: CUSTOMER & BASKET MAP */}
      {view === "segments" && (
        <div className="space-y-6">
          {(["bridge-ladder", "portable-entry", "investment-renovation"] as BuyerSegment[]).map((seg) => {
            const members = scoredBrands.filter((r) => r.brand.segment === seg);
            const subtitle =
              seg === "bridge-ladder"
                ? "Highest LTV brands — span BOTH Panthella-tier acquisition (~HK$1.6–2.9k) and PH-tier heirloom spend (~HK$6k–13k+)."
                : seg === "portable-entry"
                  ? "Compact, giftable, cordless companions capturing renters, desk setups, and first-time buyers."
                  : "Dining pendants, reading icons, and statement tables monetising flat renovations alongside PH 2/1 & PH 3/2.";
            return (
              <section
                key={seg}
                className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
                  <div>
                    <h2 className="font-serif text-xl text-[var(--text-primary)]">{SEGMENT_LABELS[seg]}</h2>
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{subtitle}</p>
                  </div>
                  <span className="tabular-nums text-xs uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                    {members.length} brands
                  </span>
                </div>
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {members.map((r) => (
                    <button
                      key={r.brand.id}
                      type="button"
                      onClick={() => setSelectedBrandId(r.brand.id)}
                      className="flex items-center gap-3 border border-[var(--border-hairline)] bg-[var(--surface-page)] p-3 text-left transition-colors hover:border-[var(--text-primary)]"
                    >
                      <div className="h-16 w-16 shrink-0 overflow-clip border border-[var(--border-hairline)] bg-[#f6f2e8]">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={assetUrl(r.brand.heroAssetFile) ?? ""}
                          alt={r.brand.name}
                          width={64}
                          height={64}
                          className="block h-full w-full object-contain p-1"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-serif text-base text-[var(--text-primary)]">
                            {r.brand.name}
                          </span>
                          <span
                            className={`shrink-0 px-1.5 py-0.5 text-[10px] font-semibold ${TIER_BADGE_CLASSES[r.tier]}`}
                          >
                            {r.totalScore.toFixed(0)}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] uppercase tracking-[0.06em] text-[var(--color-glow)]">
                          <span>{r.brand.relationship.replace("-", " + ")}</span>{" "}
                          <span className="whitespace-nowrap">· {r.brand.powerBadge}</span>
                        </p>
                        <p className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                          {formatHkdRange(r.brand.hkPriceBandMin, r.brand.hkPriceBandMax)}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* VIEW 5: PLAN 2 WHITE-SPACE INTERACTIVE DASHBOARD */}
      {view === "whitespace" && (
        plan2Brands.length === 0 ? (
          <section className="space-y-4 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-6">
            <h2 className="font-serif text-2xl text-[var(--text-primary)]">
              Plan 2: Overseas White-Space Brands (Not Yet in HK)
            </h2>
            <p className="max-w-2xl text-sm text-[var(--text-secondary)]">{meta.plan2Message}</p>
          </section>
        ) : (
          <div className="space-y-6">
            {/* Plan 2 Header Banner */}
            <section className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 max-w-3xl">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--color-glow)]">
                    Plan 2 Complete · L0 + L1 + L2 · Gate A Verified
                  </p>
                  <h2 className="mt-1 font-serif text-2xl text-[var(--text-primary)]">
                    Overseas White-Space Brands (Not Yet in HK Retail)
                  </h2>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
                    {meta.plan2Message}
                  </p>
                  {meta.plan2FxNote && (
                    <p className="mt-1 text-[11px] text-[var(--text-secondary)]">{meta.plan2FxNote}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSourceDatasetFilter("plan2");
                    setSourcePage(1);
                    switchView("sources");
                  }}
                  className="min-h-11 shrink-0 border border-[var(--border-strong)] px-3 text-xs uppercase tracking-[0.1em] text-[var(--text-primary)] hover:bg-[var(--surface-elevated)] sm:min-h-9"
                >
                  View {plan2Sources.length} Plan 2 Sources →
                </button>
              </div>
            </section>

            {/* Adjustable White-Space Weights */}
            <AdminResearchWeights
              dimensions={PLAN2_DIMENSIONS}
              presets={PLAN2_PRESETS}
              weights={plan2Weights}
              onChange={updatePlan2Weights}
              onReset={resetPlan2Weights}
              heading="White-Space Scoring Weights"
              idPrefix="plan2-weight"
              defaultOpen
            />

            {/* Dynamic KPI Strip */}
            <section aria-label="Plan 2 white-space metrics" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
                <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">White-Space Cohort</p>
                <p className="tabular-nums mt-1 font-serif text-2xl text-[var(--text-primary)]">{plan2Brands.length}</p>
                <p className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                  {plan2L0Count} L0 · {plan2L1Count} L1 · {plan2L2Count} L2
                </p>
              </div>
              <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
                <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">Tier A (≥ 75)</p>
                <p className="tabular-nums mt-1 font-serif text-2xl text-[var(--color-glow)]">{plan2TierACount}</p>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  {isCustomPlan2Weights ? "Live custom weights" : "Under default 25/20/15…"}
                </p>
              </div>
              <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
                <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">#1 Leader</p>
                <p className="mt-1 truncate font-serif text-xl text-[var(--text-primary)]">
                  {plan2ScoredBrands[0]?.brand.name ?? "—"}
                </p>
                <p className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                  {plan2ScoredBrands[0]?.totalScore.toFixed(1)} pts · {plan2ScoredBrands[0]?.brand.whiteSpaceLevel}
                </p>
              </div>
              <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
                <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">On Mohd EU</p>
                <p className="tabular-nums mt-1 font-serif text-2xl text-[var(--text-primary)]">{plan2MohdCount}</p>
                <p className="text-[11px] text-[var(--text-secondary)]">Cleanest import route</p>
              </div>
              <div className="col-span-2 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:col-span-1">
                <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">Gate A Caught</p>
                <p className="tabular-nums mt-1 font-serif text-2xl text-[var(--text-primary)]">{plan2ExcludedL3.length}</p>
                <p className="text-[11px] text-[var(--text-secondary)]">L3 groups already in HK</p>
              </div>
            </section>

            {plan2BiggestMover && plan2BiggestMover.rankDelta > 0 && (
              <div className="border border-[var(--color-glow)] bg-[var(--surface-elevated)] px-4 py-3 text-sm text-[var(--text-primary)]">
                <strong>Biggest climber under your white-space weights:</strong>{" "}
                {plan2BiggestMover.brand.name} jumped{" "}
                <span className="tabular-nums font-semibold text-[#26633b]">
                  ▲ +{plan2BiggestMover.rankDelta} places
                </span>{" "}
                to #{plan2BiggestMover.rank} ({plan2BiggestMover.totalScore.toFixed(1)} pts vs default{" "}
                {plan2BiggestMover.defaultScore.toFixed(1)}).
              </div>
            )}

            {/* Charts Pair */}
            <section className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <div className="min-w-0 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
                <h3 className="font-serif text-lg text-[var(--text-primary)]">
                  Overseas Price vs White-Space Score
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Color = HK absence level (L0 pure absent · L1 trade-only · L2 cross-border). Bubble size = overseas buzz. Click to inspect.
                </p>
                <div className="mt-2">
                  <WhiteSpaceQuadrantChart
                    scoredBrands={plan2ScoredBrands}
                    onSelectBrand={setSelectedBrandId}
                  />
                </div>
              </div>

              <div className="min-w-0 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
                <h3 className="font-serif text-lg text-[var(--text-primary)]">
                  Live 100-Point Breakdown ({plan2Brands.length} Brands)
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Reorders instantaneously as you tweak weights or switch presets above. Click any bar to inspect.
                </p>
                <div className="mt-2">
                  <StackedBreakdownChart
                    scoredBrands={plan2ScoredBrands}
                    dimensions={PLAN2_DIMENSIONS}
                    onSelectBrand={setSelectedBrandId}
                    heightClass="h-[380px]"
                  />
                </div>
              </div>
            </section>

            {/* 2025-2026 Overseas Trends & Muse Prompt 3 Verification Audit */}
            {(plan2Trends.length > 0 || plan2MuseAuditBullets.length > 0) && (
              <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {plan2Trends.length > 0 && (
                  <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#436352]">
                      Muse Bot + Global Retail Signal · 2025–2026
                    </p>
                    <h3 className="mt-1 font-serif text-lg text-[var(--text-primary)]">
                      What’s Moving Overseas Before HK Catches On
                    </h3>
                    <ul className="mt-3 space-y-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {plan2Trends.map((trend, i) => (
                        <li
                          key={i}
                          className="flex gap-2 border border-[var(--border-hairline)] bg-[var(--surface-page)] p-2.5"
                        >
                          <span
                            className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-glow)]"
                            aria-hidden="true"
                          />
                          <span>{trend}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {plan2MuseAuditBullets.length > 0 && (
                  <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#3f5973]">
                      Muse Prompt 3 · 12-Brand IG / FB / Threads Audit
                    </p>
                    <h3 className="mt-1 font-serif text-lg text-[var(--text-primary)]">
                      Social Verification & Buzz-Quality Check
                    </h3>
                    <ul className="mt-3 space-y-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {plan2MuseAuditBullets.map((note, i) => (
                        <li
                          key={i}
                          className="flex gap-2 border border-[var(--border-hairline)] bg-[var(--surface-page)] p-2.5"
                        >
                          <span
                            className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#3f5973]"
                            aria-hidden="true"
                          />
                          <span>{note}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}

            {/* Plan 2 Filter & Sort Bar */}
            <section
              aria-label="Filter and sort Plan 2 white-space brands"
              className="grid grid-cols-1 gap-3 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:grid-cols-2 lg:grid-cols-6"
            >
              <div className="lg:col-span-2">
                <label
                  htmlFor="p2-search"
                  className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]"
                >
                  Search brand, origin, SKU
                </label>
                <input
                  id="p2-search"
                  type="search"
                  value={p2Search}
                  suppressHydrationWarning
                  onChange={(e) => {
                    setP2Search(e.target.value);
                    setP2Page(1);
                  }}
                  placeholder="e.g. GRAU, Vaarnii, L0, washi…"
                  className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3 text-base text-[var(--text-primary)] sm:min-h-10 sm:text-sm"
                />
              </div>

              <div>
                <label
                  htmlFor="p2-level-filter"
                  className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]"
                >
                  White-Space Level
                </label>
                <select
                  id="p2-level-filter"
                  value={p2LevelFilter}
                  suppressHydrationWarning
                  onChange={(e) => {
                    setP2LevelFilter(e.target.value as "ALL" | WhiteSpaceLevel);
                    setP2Page(1);
                  }}
                  className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 text-base sm:min-h-10 sm:text-sm"
                >
                  <option value="ALL">All (L0 + L1 + L2)</option>
                  <option value="L0">L0 · Pure Absent ({plan2L0Count})</option>
                  <option value="L1">L1 · Trade Only ({plan2L1Count})</option>
                  <option value="L2">L2 · Cross-Border ({plan2L2Count})</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="p2-tier-filter"
                  className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]"
                >
                  Live Tier
                </label>
                <select
                  id="p2-tier-filter"
                  value={p2TierFilter}
                  suppressHydrationWarning
                  onChange={(e) => {
                    setP2TierFilter(e.target.value as "ALL" | ResearchTier);
                    setP2Page(1);
                  }}
                  className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 text-base sm:min-h-10 sm:text-sm"
                >
                  <option value="ALL">All Tiers</option>
                  <option value="A">Tier A (≥ 75)</option>
                  <option value="B">Tier B (60–74.9)</option>
                  <option value="C">Tier C (&lt; 60)</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="p2-power-filter"
                  className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]"
                >
                  Power / Mohd / Seg
                </label>
                <select
                  id="p2-power-filter"
                  value={`${p2PowerFilter}|${p2MohdFilter}|${p2SegmentFilter}`}
                  suppressHydrationWarning
                  onChange={(e) => {
                    const [pw, mh, seg] = e.target.value.split("|");
                    setP2PowerFilter(pw as "ALL" | "USB-C" | "220–240V");
                    setP2MohdFilter(mh as "ALL" | "YES" | "NO");
                    setP2SegmentFilter(seg as "ALL" | BuyerSegment);
                    setP2Page(1);
                  }}
                  className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 text-base sm:min-h-10 sm:text-sm"
                >
                  <option value="ALL|ALL|ALL">All (220V / USB-C)</option>
                  <option value="USB-C|ALL|ALL">USB-C Portable</option>
                  <option value="220–240V|ALL|ALL">220–240V Corded</option>
                  <option value="ALL|YES|ALL">Stocked on Mohd ({plan2MohdCount})</option>
                  <option value="ALL|NO|ALL">Direct / Non-Mohd</option>
                  <option value="ALL|ALL|portable-entry">Entry Portable Seg</option>
                  <option value="ALL|ALL|investment-renovation">Investment Seg</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="p2-sort"
                  className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]"
                >
                  Sort by
                </label>
                <select
                  id="p2-sort"
                  value={p2Sort}
                  suppressHydrationWarning
                  onChange={(e) => {
                    setP2Sort(e.target.value as typeof p2Sort);
                    setP2Page(1);
                  }}
                  className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 text-base sm:min-h-10 sm:text-sm"
                >
                  <option value="score">Live Weighted Score</option>
                  <option value="price-asc">Overseas Price (Low → High)</option>
                  <option value="price-desc">Overseas Price (High → Low)</option>
                  <option value="momentum">Overseas Popularity</option>
                  <option value="name">Brand Name (A–Z)</option>
                </select>
              </div>
            </section>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
              <p className="tabular-nums">
                Showing {plan2Paged.start}–{plan2Paged.end} of {plan2Paged.totalItems} white-space brands (page{" "}
                {plan2Paged.page} / {plan2Paged.totalPages})
              </p>
              {(p2Search ||
                p2LevelFilter !== "ALL" ||
                p2TierFilter !== "ALL" ||
                p2SegmentFilter !== "ALL" ||
                p2PowerFilter !== "ALL" ||
                p2MohdFilter !== "ALL") && (
                <button
                  type="button"
                  onClick={() => {
                    setP2Search("");
                    setP2LevelFilter("ALL");
                    setP2TierFilter("ALL");
                    setP2SegmentFilter("ALL");
                    setP2PowerFilter("ALL");
                    setP2MohdFilter("ALL");
                    setP2Page(1);
                  }}
                  className="inline-flex min-h-11 items-center underline hover:text-[var(--text-primary)] sm:min-h-8"
                >
                  Clear filters
                </button>
              )}
            </div>

            {plan2Paged.slice.length === 0 ? (
              <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-8 text-center text-sm text-[var(--text-secondary)]">
                No white-space brands match those filters.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {plan2Paged.slice.map((r) => {
                  const ws = r.brand.whiteSpaceLevel ?? "L2";
                  return (
                    <article
                      key={r.brand.id}
                      className="row-span-5 grid grid-rows-subgrid border border-[var(--border-hairline)] bg-[var(--surface-card)] transition-colors hover:border-[var(--text-primary)]"
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedBrandId(r.brand.id)}
                        className="block w-full text-left"
                      >
                        <ProductThumb file={r.brand.heroAssetFile} alt={`${r.brand.name} hero lamp`} />
                      </button>

                      <div className="px-4 pt-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="tabular-nums text-xs text-[var(--text-secondary)]">
                            #{r.rank} · {r.brand.origin}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] ${WS_LEVEL_CLASSES[ws]}`}
                            >
                              {ws}
                            </span>
                            <span
                              className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] ${TIER_BADGE_CLASSES[r.tier]}`}
                            >
                              Tier {r.tier}
                            </span>
                          </div>
                        </div>
                        <h3 className="mt-1 font-serif text-xl text-[var(--text-primary)]">
                          {r.brand.name}
                        </h3>
                        <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                          {r.brand.tagline}
                        </p>
                      </div>

                      <div className="space-y-2 px-4 pt-2">
                        <div className="flex flex-wrap gap-1.5 text-[11px]">
                          <span className="border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 py-0.5">
                            {WS_LEVEL_LABELS[ws]}
                          </span>
                          <span className="border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 py-0.5">
                            {r.brand.powerBadge}
                          </span>
                          <span className="border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 py-0.5">
                            {r.brand.mohdStocked ? "Mohd ✓" : "Direct"}
                          </span>
                          {r.brand.socialAudit && (
                            <span className="tabular-nums border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-0.5 text-[var(--text-primary)]">
                              {r.brand.socialAudit.igHandle} · {formatFollowersCompact(r.brand.socialAudit.igFollowers)} IG · {r.brand.socialAudit.organicPresence}
                            </span>
                          )}
                        </div>
                        {r.brand.whyNotInHk && (
                          <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
                            <strong className="text-[var(--text-primary)]">Why missing:</strong>{" "}
                            {r.brand.whyNotInHk}
                          </p>
                        )}
                      </div>

                      <div className="px-4 pt-3">
                        <MiniScoreBar
                          contributions={r.contributions}
                          total={r.totalScore}
                          dimensions={PLAN2_DIMENSIONS}
                        />
                        <div className="mt-1.5 flex items-center justify-between gap-2">
                          <span className="tabular-nums text-xs font-medium text-[var(--text-primary)]">
                            {formatHkdRange(r.brand.hkPriceBandMin, r.brand.hkPriceBandMax)} eq*
                          </span>
                          <DeltaPill rankDelta={r.rankDelta} scoreDelta={r.scoreDelta} />
                        </div>
                      </div>

                      <div className="@container px-4 pb-4 pt-3">
                        <div className="flex flex-col gap-2 @[260px]:flex-row @[260px]:items-center @[260px]:justify-between">
                          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--color-glow)]">
                            {r.brand.verdict}
                          </span>
                          <button
                            type="button"
                            onClick={() => setSelectedBrandId(r.brand.id)}
                            className="min-h-11 border border-[var(--border-strong)] px-3 text-xs uppercase tracking-[0.1em] text-[var(--text-primary)] transition-colors hover:bg-[var(--text-primary)] hover:text-[var(--surface-page)] sm:min-h-10"
                          >
                            Details & SKUs →
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Plan 2 Pagination Controls */}
            {plan2Paged.totalPages > 1 && (
              <div
                className="flex flex-wrap items-center justify-center gap-2 pt-2"
                role="navigation"
                aria-label="Plan 2 brand pages"
              >
                <button
                  type="button"
                  disabled={plan2Paged.page <= 1}
                  onClick={() => setP2Page((p) => Math.max(1, p - 1))}
                  className="min-h-11 border border-[var(--border-hairline)] px-4 text-xs uppercase tracking-[0.1em] disabled:opacity-40 sm:min-h-10"
                >
                  ← Prev
                </button>
                {Array.from({ length: plan2Paged.totalPages }, (_, i) => i + 1).map((p) => (
                  <button
                    key={p}
                    type="button"
                    aria-current={plan2Paged.page === p ? "page" : undefined}
                    onClick={() => setP2Page(p)}
                    className={`min-h-11 min-w-11 border text-xs tabular-nums sm:min-h-10 sm:min-w-10 ${
                      plan2Paged.page === p
                        ? "border-[var(--text-primary)] bg-[var(--text-primary)] text-[var(--surface-page)]"
                        : "border-[var(--border-hairline)] text-[var(--text-primary)] hover:border-[var(--text-primary)]"
                    }`}
                  >
                    {p}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={plan2Paged.page >= plan2Paged.totalPages}
                  onClick={() => setP2Page((p) => Math.min(plan2Paged.totalPages, p + 1))}
                  className="min-h-11 border border-[var(--border-hairline)] px-4 text-xs uppercase tracking-[0.1em] disabled:opacity-40 sm:min-h-10"
                >
                  Next →
                </button>
              </div>
            )}

            {/* Gate A Exclusion Matrix (L3 Already in HK) */}
            {plan2ExcludedL3.length > 0 && (
              <section className="border border-[var(--border-hairline)] bg-[var(--surface-card)]">
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3">
                  <div>
                    <h2 id="l3-exclusion-caption" className="font-serif text-lg text-[var(--text-primary)]">
                      Filtered Out as L3 — Already in HK ({plan2ExcludedL3.length} rows)
                    </h2>
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      Brands hyped by Muse or global lists that Gate A caught inside HK retail showrooms.
                    </p>
                  </div>
                  <span className="text-[11px] uppercase tracking-[0.08em] text-[var(--text-secondary)] md:hidden">
                    Swipe table →
                  </span>
                </div>
                <div
                  tabIndex={0}
                  role="region"
                  aria-labelledby="l3-exclusion-caption"
                  className="overflow-x-auto overscroll-x-contain"
                >
                  <table className="w-full min-w-[40rem] border-collapse text-left text-xs">
                    <caption className="sr-only">
                      Brands excluded from Plan 2 white space because Gate A verified active Hong Kong retail stockists
                    </caption>
                    <thead className="bg-[var(--surface-elevated)]">
                      <tr className="border-b border-[var(--border-hairline)] text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                        <th scope="col" className="px-4 py-2.5">Brand</th>
                        <th scope="col" className="px-3 py-2.5">Origin</th>
                        <th scope="col" className="px-3 py-2.5">Verified HK Presence</th>
                        <th scope="col" className="px-4 py-2.5">Why Excluded</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)]">
                      {plan2ExcludedL3.map((row) => (
                        <tr key={row.name} className="align-top">
                          <th scope="row" className="px-4 py-2.5 font-medium text-[var(--text-primary)]">
                            {row.name}
                          </th>
                          <td className="whitespace-nowrap px-3 py-2.5 text-[var(--text-secondary)]">
                            {row.origin}
                          </td>
                          <td className="px-3 py-2.5 text-[var(--text-primary)]">{row.hkEvidence}</td>
                          <td className="px-4 py-2.5 text-[var(--text-secondary)]">{row.note}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* Plan 2 Runners-Up */}
            {plan2RunnersUp.length > 0 && (
              <section className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
                <h2 className="font-serif text-lg text-[var(--text-primary)]">
                  Plan 2 Reserves & Watchlist ({plan2RunnersUp.length})
                </h2>
                <ul className="mt-3 divide-y divide-[var(--border-hairline)] text-xs">
                  {plan2RunnersUp.map((item) => {
                    const href = safeExternalUrl(item.url);
                    return (
                      <li key={item.name} className="py-2.5">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          {href ? (
                            <a
                              href={href}
                              target="_blank"
                              rel="noreferrer"
                              className="font-semibold text-[var(--text-primary)] underline"
                            >
                              {item.name} ({item.origin}) ↗
                            </a>
                          ) : (
                            <span className="font-semibold text-[var(--text-primary)]">
                              {item.name} ({item.origin})
                            </span>
                          )}
                          <span className="tabular-nums text-[var(--text-secondary)]">
                            {item.hkPriceNote}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[var(--text-secondary)]">
                          {item.exampleSku} · {item.channel} — {item.whyOutsideCore}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </div>
        )
      )}

      {/* VIEW 6: SOURCES & METHODOLOGY */}
      {view === "sources" && (
        <div className="space-y-6">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filter sources by research plan">
            {[
              { id: "all" as const, label: `All Sources (${sources.length + plan2Sources.length})` },
              { id: "plan1" as const, label: `Plan 1 · HK-Adjacent (${sources.length})` },
              { id: "plan2" as const, label: `Plan 2 · White-Space (${plan2Sources.length})` },
            ].map((opt) => {
              const active = sourceDatasetFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setSourceDatasetFilter(opt.id);
                    setSourcePage(1);
                  }}
                  className={`min-h-11 border px-3 text-xs uppercase tracking-[0.08em] transition-colors sm:min-h-9 ${
                    active
                      ? "border-[var(--text-primary)] bg-[var(--text-primary)] text-[var(--surface-page)]"
                      : "border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--text-primary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <section className="grid grid-cols-1 gap-3 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:grid-cols-3">
            <div>
              <label htmlFor="source-search" className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                Search sources
              </label>
              <input
                id="source-search"
                type="search"
                value={sourceSearch}
                suppressHydrationWarning
                onChange={(e) => {
                  setSourceSearch(e.target.value);
                  setSourcePage(1);
                }}
                placeholder="Dealer, brand, URL, note…"
                className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3 text-base sm:min-h-10 sm:text-sm"
              />
            </div>
            <div>
              <label htmlFor="source-tier" className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                Evidence tier
              </label>
              <select
                id="source-tier"
                value={sourceTierFilter}
                suppressHydrationWarning
                onChange={(e) => {
                  setSourceTierFilter(e.target.value as "ALL" | EvidenceTier);
                  setSourcePage(1);
                }}
                className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 text-base sm:min-h-10 sm:text-sm"
              >
                <option value="ALL">All Tiers</option>
                <option value="tier1-hk">Tier 1 · HK Primary</option>
                <option value="tier2-crossborder">Tier 2 · Cross-Border</option>
                <option value="tier3-global">Tier 3 · Global Proxy</option>
                <option value="meta-muse">Meta · Muse Bot</option>
              </select>
            </div>
            <div>
              <label htmlFor="source-status" className="block text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                Verification status
              </label>
              <select
                id="source-status"
                value={sourceStatusFilter}
                suppressHydrationWarning
                onChange={(e) => {
                  setSourceStatusFilter(e.target.value as typeof sourceStatusFilter);
                  setSourcePage(1);
                }}
                className="mt-1 min-h-11 w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 text-base sm:min-h-10 sm:text-sm"
              >
                <option value="ALL">All Statuses</option>
                <option value="verified">Verified</option>
                <option value="secondary">Secondary</option>
                <option value="unverified">Unverified</option>
              </select>
            </div>
          </section>

          <section className="border border-[var(--border-hairline)] bg-[var(--surface-card)]">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3">
              <h2 id="sources-caption" className="font-serif text-lg text-[var(--text-primary)]">
                Source Registry ({sourcePaged.totalItems} entries · page {sourcePaged.page}/{sourcePaged.totalPages})
              </h2>
              <span className="text-[11px] uppercase tracking-[0.08em] text-[var(--text-secondary)] md:hidden">
                Swipe table →
              </span>
            </div>
            <div
              tabIndex={0}
              role="region"
              aria-labelledby="sources-caption"
              className="overflow-x-auto overscroll-x-contain"
            >
              <table className="w-full min-w-[44rem] border-collapse text-left text-xs">
                <caption className="sr-only">
                  Source registry listing URL, evidence tier, verification status, date observed, and notes
                </caption>
                <thead className="bg-[var(--surface-elevated)]">
                  <tr className="border-b border-[var(--border-hairline)] text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                    <th scope="col" className="px-4 py-2.5">Source</th>
                    <th scope="col" className="px-3 py-2.5">Tier</th>
                    <th scope="col" className="px-3 py-2.5">Status</th>
                    <th scope="col" className="px-3 py-2.5">Observed</th>
                    <th scope="col" className="px-4 py-2.5">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {sourcePaged.slice.map((s) => (
                    <tr key={s.id} className="align-top">
                      <th scope="row" className="px-4 py-3 font-medium text-[var(--text-primary)]">
                        <a
                          href={safeExternalUrl(s.url) ?? "#"}
                          target="_blank"
                          rel="noreferrer"
                          className="underline decoration-[var(--border-hairline)] hover:decoration-[var(--color-glow)]"
                        >
                          {s.title} ↗
                        </a>
                        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 font-normal text-[11px] text-[var(--text-secondary)]">
                          <span
                            className={`px-1.5 py-px text-[10px] font-medium uppercase tracking-[0.06em] ${
                              s.dataset === "plan2"
                                ? "bg-[#3f5973]/15 text-[#2c4257]"
                                : "bg-[#8a533b]/15 text-[#6d3f2b]"
                            }`}
                          >
                            {s.dataset === "plan2" ? "Plan 2" : "Plan 1"}
                          </span>
                          <span>{s.channel}</span>
                        </p>
                      </th>
                      <td className="whitespace-nowrap px-3 py-3 text-[var(--text-secondary)]">
                        {EVIDENCE_TIER_LABELS[s.tier]}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3">
                        <span
                          className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] ${
                            s.status === "verified"
                              ? "bg-[#26633b]/15 text-[#26633b]"
                              : s.status === "secondary"
                                ? "bg-[#a57d3e]/15 text-[#7a5820]"
                                : "bg-[#a3261c]/15 text-[#a3261c]"
                          }`}
                        >
                          {s.status}
                        </span>
                      </td>
                      <td className="tabular-nums whitespace-nowrap px-3 py-3 text-[var(--text-secondary)]">
                        {s.accessedDate}
                      </td>
                      <td className="px-4 py-3 text-[var(--text-secondary)]">{s.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {sourcePaged.totalPages > 1 && (
              <div className="flex items-center justify-center gap-2 border-t border-[var(--border-hairline)] p-3">
                <button
                  type="button"
                  disabled={sourcePaged.page <= 1}
                  onClick={() => setSourcePage((p) => Math.max(1, p - 1))}
                  className="min-h-11 border border-[var(--border-hairline)] px-3 text-xs uppercase tracking-[0.1em] disabled:opacity-40 sm:min-h-10"
                >
                  ← Prev
                </button>
                <span className="tabular-nums text-xs text-[var(--text-secondary)]">
                  Page {sourcePaged.page} of {sourcePaged.totalPages}
                </span>
                <button
                  type="button"
                  disabled={sourcePaged.page >= sourcePaged.totalPages}
                  onClick={() => setSourcePage((p) => Math.min(sourcePaged.totalPages, p + 1))}
                  className="min-h-11 border border-[var(--border-hairline)] px-3 text-xs uppercase tracking-[0.1em] disabled:opacity-40 sm:min-h-10"
                >
                  Next →
                </button>
              </div>
            )}
          </section>

          <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
              <h2 className="font-serif text-lg text-[var(--text-primary)]">
                Notable Benchmarks Outside Core 18
              </h2>
              <ul className="mt-3 divide-y divide-[var(--border-hairline)] text-xs">
                {meta.runnersUp.map((item) => (
                  <li key={item.name} className="py-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <a href={safeExternalUrl(item.url) ?? "#"} target="_blank" rel="noreferrer" className="font-semibold text-[var(--text-primary)] underline">
                        {item.name} ({item.origin}) ↗
                      </a>
                      <span className="tabular-nums text-[var(--text-secondary)]">{item.hkPriceNote}</span>
                    </div>
                    <p className="mt-0.5 text-[var(--text-secondary)]">
                      {item.exampleSku} — {item.whyOutsideCore}
                    </p>
                  </li>
                ))}
              </ul>
            </div>

            <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5">
              <h2 className="font-serif text-lg text-[var(--text-primary)]">
                Coverage Limits & Caveats
              </h2>
              <ul className="mt-3 space-y-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                {meta.coverageLimits.map((lim, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#a57d3e]" aria-hidden="true" />
                    <span>{lim}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </div>
      )}

      {/* NATIVE <dialog> BRAND DETAIL DRAWER */}
      <dialog
        ref={detailDialogRef}
        closedby="any"
        aria-labelledby="brand-dialog-title"
        onClose={() => setSelectedBrandId(null)}
        className="research-dialog m-auto max-h-[90dvh] w-[min(96vw,58rem)] overflow-y-auto border border-[var(--border-strong)] bg-[var(--surface-page)] p-0 text-[var(--text-primary)] shadow-2xl backdrop:bg-black/50"
      >
        {selectedResult && (
          <div className="p-5 sm:p-6">
            <div className="flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {selectedResult.brand.whiteSpaceLevel && (
                    <span
                      className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] ${WS_LEVEL_CLASSES[selectedResult.brand.whiteSpaceLevel]}`}
                    >
                      {WS_LEVEL_LABELS[selectedResult.brand.whiteSpaceLevel]}
                    </span>
                  )}
                  <span
                    className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] ${TIER_BADGE_CLASSES[selectedResult.tier]}`}
                  >
                    Tier {selectedResult.tier}
                  </span>
                  <span className="tabular-nums text-xs text-[var(--text-secondary)]">
                    Rank #{selectedResult.rank} · {selectedResult.brand.origin}
                    {selectedResult.brand.founded ? ` · Est. ${selectedResult.brand.founded}` : ""}
                  </span>
                  <span className="text-xs font-medium text-[var(--color-glow)]">
                    {selectedResult.brand.verdict}
                  </span>
                </div>
                <h1 id="brand-dialog-title" className="mt-1 font-serif text-2xl sm:text-3xl">
                  {selectedResult.brand.name}
                </h1>
                <p className="mt-1 text-sm text-[var(--text-secondary)]">
                  {selectedResult.brand.lpPairingNote}
                </p>
                {selectedResult.brand.whyNotInHk && (
                  <p className="mt-1 text-xs text-[var(--text-primary)]">
                    <strong className="uppercase tracking-[0.08em] text-[#3f5973]">Why not in HK yet:</strong>{" "}
                    {selectedResult.brand.whyNotInHk}
                  </p>
                )}
                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                  <strong className="uppercase tracking-[0.08em]">
                    {selectedIsPlan2 ? "HK Status / Channel:" : "HK Stockists:"}
                  </strong>{" "}
                  {selectedResult.brand.hkStockists.join(" · ")}
                </p>
              </div>
              <form method="dialog" className="shrink-0">
                <button
                  type="submit"
                  autoFocus
                  aria-label="Close brand details"
                  className="min-h-11 whitespace-nowrap shrink-0 border border-[var(--border-hairline)] px-3 text-xs uppercase tracking-[0.1em] hover:border-[var(--text-primary)] sm:min-h-10"
                >
                  Close ✕
                </button>
              </form>
            </div>

            {/* Direct-to-Customer HK Sales Pitch */}
            {selectedResult.brand.buyerPitch && (() => {
              const bp = selectedResult.brand.buyerPitch;
              const isZh = pitchLang === "zh";
              const hook = isZh ? bp.hookZh : bp.hookEn;
              const body = isZh ? bp.pitchZh : bp.pitchEn;
              const bestFor = isZh ? bp.bestForZh : bp.bestForEn;
              const objection = isZh ? bp.objectionZh : bp.objectionEn;
              const copyText = isZh
                ? `${selectedResult.brand.name}\n\n${hook}\n\n${body}\n\n最啱空間：${bestFor}\n\n如果客人猶豫：${objection}`
                : `${selectedResult.brand.name}\n\n${hook}\n\n${body}\n\nBest for: ${bestFor}\n\nIf they hesitate: ${objection}`;
              return (
                <section
                  aria-label="Customer-facing HK sales pitch"
                  className="mt-5 border border-[var(--color-glow)]/45 bg-[var(--surface-elevated)] p-4 sm:p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--color-glow)]">
                        Direct Customer Pitch · Ready for IG / WhatsApp / PDP
                      </p>
                      <h2 className="mt-0.5 font-serif text-lg text-[var(--text-primary)]">
                        How to Sell {selectedResult.brand.name} to an HK Buyer
                      </h2>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <div role="group" aria-label="Pitch language" className="inline-flex border border-[var(--border-hairline)] bg-[var(--surface-page)]">
                        <button
                          type="button"
                          aria-pressed={!isZh}
                          onClick={() => {
                            setPitchLang("en");
                            setPitchCopied(false);
                          }}
                          className={`min-h-11 px-3 text-[11px] font-medium uppercase tracking-[0.08em] sm:min-h-8 ${
                            !isZh
                              ? "bg-[var(--text-primary)] text-[var(--surface-page)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          EN
                        </button>
                        <button
                          type="button"
                          aria-pressed={isZh}
                          onClick={() => {
                            setPitchLang("zh");
                            setPitchCopied(false);
                          }}
                          className={`min-h-11 px-3 text-[11px] font-medium sm:min-h-8 ${
                            isZh
                              ? "bg-[var(--text-primary)] text-[var(--surface-page)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          繁中
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (typeof navigator !== "undefined" && navigator.clipboard) {
                            navigator.clipboard.writeText(copyText).then(() => {
                              setPitchCopied(true);
                              if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
                              copyTimerRef.current = window.setTimeout(() => {
                                setPitchCopied(false);
                                copyTimerRef.current = null;
                              }, 1800);
                            }).catch(() => {});
                          }
                        }}
                        className="min-h-11 border border-[var(--border-strong)] bg-[var(--surface-page)] px-3 text-[11px] uppercase tracking-[0.08em] text-[var(--text-primary)] hover:bg-[var(--text-primary)] hover:text-[var(--surface-page)] sm:min-h-8"
                      >
                        {pitchCopied ? "Copied ✓" : "Copy pitch"}
                      </button>
                    </div>
                  </div>
                  <p className="mt-3 font-serif text-base italic text-[var(--text-primary)]">
                    “{hook}”
                  </p>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--text-primary)]">
                    {body}
                  </p>
                  <div className="mt-3 grid grid-cols-1 gap-2 border-t border-[var(--border-hairline)] pt-3 text-xs sm:grid-cols-2">
                    <div>
                      <span className="font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                        {isZh ? "最啱空間：" : "Best for: "}
                      </span>
                      <span className="text-[var(--text-primary)]">{bestFor}</span>
                    </div>
                    <div>
                      <span className="font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                        {isZh ? "如果客人猶豫：" : "If they hesitate: "}
                      </span>
                      <span className="text-[var(--text-primary)]">{objection}</span>
                    </div>
                  </div>
                </section>
              );
            })()}

            {/* Live Score Breakdown */}
            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
                <div className="flex items-baseline justify-between">
                  <span className="text-xs uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                    Live Weighted Score
                  </span>
                  <span className="tabular-nums font-serif text-3xl text-[var(--text-primary)]">
                    {selectedResult.totalScore.toFixed(1)}
                  </span>
                </div>
                <div className="mt-1">
                  <DeltaPill rankDelta={selectedResult.rankDelta} scoreDelta={selectedResult.scoreDelta} />
                </div>
                <div className="mt-4 space-y-2.5">
                  {selectedDimensions.map((dim) => {
                    const detail = selectedResult.brand.scores[dim.id];
                    const wPct = (selectedEffectiveWeights[dim.id] ?? 0) * 100;
                    const contrib = selectedResult.contributions[dim.id] ?? 0;
                    return (
                      <div key={dim.id}>
                        <div className="flex items-baseline justify-between text-xs">
                          <span className="font-medium text-[var(--text-primary)]">
                            {dim.label}{" "}
                            <span className="tabular-nums text-[var(--text-secondary)]">({wPct.toFixed(1)}%)</span>
                          </span>
                          <span className="tabular-nums text-[var(--text-secondary)]">
                            {detail?.value.toFixed(1)}/10 → <strong>{contrib.toFixed(1)}</strong> pts
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 w-full overflow-clip bg-[var(--surface-elevated)]">
                          <div
                            style={{ width: `${(detail?.value ?? 0) * 10}%`, backgroundColor: dim.color }}
                            className="h-full"
                          />
                        </div>
                        <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">{detail?.reason}</p>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-4">
                {selectedResult.brand.socialAudit && (
                  <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#3f5973]">
                        Meta Social Audit ({selectedResult.brand.socialAudit.observedDate})
                      </h3>
                      <span className="tabular-nums text-[11px] font-medium text-[var(--text-primary)]">
                        {selectedResult.brand.socialAudit.igHandle} ·{" "}
                        {selectedResult.brand.socialAudit.igFollowers.toLocaleString("en-US")} IG
                      </span>
                    </div>
                    <dl className="mt-2 space-y-1 text-xs text-[var(--text-secondary)]">
                      <div>
                        <dt className="inline font-medium text-[var(--text-primary)]">Organic home-tour:</dt>{" "}
                        <dd className="inline">
                          {selectedResult.brand.socialAudit.organicPresence} —{" "}
                          {selectedResult.brand.socialAudit.organicNote}
                        </dd>
                      </div>
                      <div>
                        <dt className="inline font-medium text-[var(--text-primary)]">Top posted:</dt>{" "}
                        <dd className="inline">{selectedResult.brand.socialAudit.topPostedModels}</dd>
                      </div>
                      <div>
                        <dt className="inline font-medium text-[var(--text-primary)]">HK Meta check:</dt>{" "}
                        <dd className="inline">{selectedResult.brand.socialAudit.hkMetaPresence}</dd>
                      </div>
                    </dl>
                    {selectedResult.brand.socialAudit.buzzWarning && (
                      <p className="mt-2 border border-[#a57d3e]/40 bg-[#a57d3e]/10 px-2.5 py-1.5 text-[11px] text-[#6d4b16]">
                        <strong>Watch:</strong> {selectedResult.brand.socialAudit.buzzWarning}
                      </p>
                    )}
                    {safeExternalUrl(selectedResult.brand.socialAudit.samplePostUrl) && (
                      <a
                        href={safeExternalUrl(selectedResult.brand.socialAudit.samplePostUrl)!}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 inline-block text-[11px] text-[var(--color-glow)] underline"
                      >
                        Sample IG/Threads Post ↗
                      </a>
                    )}
                  </div>
                )}

                <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
                  <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#26633b]">
                    Strengths
                  </h3>
                  <ul className="mt-2 space-y-1.5 text-xs text-[var(--text-primary)]">
                    {selectedResult.brand.pros.map((p, i) => (
                      <li key={i} className="flex gap-2">
                        <span aria-hidden="true" className="text-[#26633b]">+</span>
                        <span>{p}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4">
                  <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#a3261c]">
                    Risks & Watchouts
                  </h3>
                  <ul className="mt-2 space-y-1.5 text-xs text-[var(--text-primary)]">
                    {selectedResult.brand.risks.map((rk, i) => (
                      <li key={i} className="flex gap-2">
                        <span aria-hidden="true" className="text-[#a3261c]">!</span>
                        <span>{rk}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {selectedSkus[0]?.assetFile && (
                  <button
                    type="button"
                    onClick={() =>
                      setLightboxAsset({
                        file: selectedSkus[0].assetFile as string,
                        caption: `${selectedResult.brand.name} — ${selectedSkus[0].name} (${selectedSkus[0].imageCredit})`,
                      })
                    }
                    className="block w-full border border-[var(--border-hairline)] bg-[var(--surface-card)] p-2 text-left transition-colors hover:border-[var(--text-primary)]"
                  >
                    <ProductThumb file={selectedSkus[0].assetFile} alt={selectedSkus[0].name} />
                    <p className="mt-1.5 px-1 text-[11px] text-[var(--text-secondary)]">
                      Hero SKU: {selectedSkus[0].name} (click to enlarge)
                    </p>
                  </button>
                )}
              </div>
            </div>

            {/* Hero SKUs Grid */}
            <h3 className="mt-6 font-serif text-lg text-[var(--text-primary)]">
              Hero SKUs & Live Pricing
            </h3>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
              {selectedSkus.map((sku) => {
                const spread = calcSpreadPct(sku.hkPriceMin, sku.selfImportPriceHkd);
                return (
                  <div
                    key={sku.id}
                    className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-3"
                  >
                    <button
                      type="button"
                      disabled={!sku.assetFile}
                      onClick={() =>
                        sku.assetFile &&
                        setLightboxAsset({
                          file: sku.assetFile,
                          caption: `${selectedResult.brand.name} — ${sku.name} (${sku.imageCredit})`,
                        })
                      }
                      className="block w-full disabled:cursor-default"
                    >
                      <ProductThumb file={sku.assetFile} alt={sku.name} />
                    </button>
                    <div className="mt-2 space-y-1 text-xs">
                      <p className="font-serif text-base text-[var(--text-primary)]">{sku.name}</p>
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        {sku.designer} · {sku.category} · {sku.fragility} fragility
                      </p>
                      {sku.hkPriceMin !== null ? (
                        <>
                          <p className="tabular-nums font-medium text-[var(--text-primary)]">
                            HK Retail: {formatHkdRange(sku.hkPriceMin, sku.hkPriceMax)}{" "}
                            <span className="font-normal text-[var(--text-secondary)]">({sku.hkDealer})</span>
                          </p>
                          {sku.selfImportPriceHkd !== null && (
                            <p className="tabular-nums text-[var(--text-secondary)]">
                              EU/Cross-Border Ref: {formatHkd(sku.selfImportPriceHkd)}
                              {spread !== null ? ` · Gap ${spread.toFixed(1)}%` : ""}
                            </p>
                          )}
                        </>
                      ) : sku.selfImportPriceHkd !== null ? (
                        <p className="tabular-nums font-medium text-[var(--text-primary)]">
                          Overseas Ref: {formatHkd(sku.selfImportPriceHkd)}{" "}
                          <span className="font-normal text-[var(--text-secondary)]">
                            ({sku.selfImportSource ?? sku.hkDealer})
                          </span>
                        </p>
                      ) : (
                        <p className="text-[var(--text-secondary)]">
                          Pricing: <span className="font-medium text-[var(--text-primary)]">POA / Trade only</span>{" "}
                          ({sku.hkDealer})
                        </p>
                      )}
                      {sku.selfImportNote && (
                        <p className="text-[11px] text-[var(--text-secondary)]">{sku.selfImportNote}</p>
                      )}
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        <strong>Power:</strong> {sku.powerSpec} — {sku.plugNote}
                      </p>
                      <div className="flex flex-wrap gap-3 pt-1 text-[11px]">
                        {sku.hkPriceUrl && safeExternalUrl(sku.hkPriceUrl) && (
                          <a href={safeExternalUrl(sku.hkPriceUrl)!} target="_blank" rel="noreferrer" className="text-[var(--color-glow)] underline">
                            HK Listing ↗
                          </a>
                        )}
                        {sku.selfImportUrl && selectedIsPlan2 && safeExternalUrl(sku.selfImportUrl) && (
                          <a href={safeExternalUrl(sku.selfImportUrl)!} target="_blank" rel="noreferrer" className="text-[var(--color-glow)] underline">
                            Overseas Listing ↗
                          </a>
                        )}
                        {sku.mohdUrl && safeExternalUrl(sku.mohdUrl) && (
                          <a href={safeExternalUrl(sku.mohdUrl)!} target="_blank" rel="noreferrer" className="text-[var(--text-primary)] underline">
                            Mohd ↗
                          </a>
                        )}
                        {sku.imageCreditUrl && safeExternalUrl(sku.imageCreditUrl) && (
                          <a href={safeExternalUrl(sku.imageCreditUrl)!} target="_blank" rel="noreferrer" className="text-[var(--text-secondary)] underline">
                            Img: {sku.imageCredit}
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Sources */}
            <h3 className="mt-6 font-serif text-lg text-[var(--text-primary)]">
              Cited Sources ({selectedSources.length})
            </h3>
            <ul className="mt-2 space-y-1.5 text-xs">
              {selectedSources.map((s) => (
                <li key={s.id} className="flex flex-wrap items-baseline gap-2">
                  <a href={safeExternalUrl(s.url) ?? "#"} target="_blank" rel="noreferrer" className="text-[var(--color-glow)] underline">
                    {s.title} ↗
                  </a>
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    ({EVIDENCE_TIER_LABELS[s.tier]} · {s.status} · {s.accessedDate})
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </dialog>

      {/* NATIVE <dialog> IMAGE LIGHTBOX */}
      <dialog
        ref={lightboxDialogRef}
        closedby="any"
        aria-label="Product photo preview"
        onClose={() => setLightboxAsset(null)}
        className="research-dialog m-auto max-h-[92dvh] w-[min(94vw,46rem)] overflow-auto border border-[var(--border-strong)] bg-white p-4 text-[var(--text-primary)] backdrop:bg-black/70"
      >
        {lightboxAsset && (
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs text-[var(--text-secondary)]">{lightboxAsset.caption}</p>
              <form method="dialog" className="shrink-0">
                <button
                  type="submit"
                  autoFocus
                  className="min-h-11 whitespace-nowrap border border-[var(--border-hairline)] px-3 text-xs uppercase tracking-[0.1em] sm:min-h-10"
                >
                  Close ✕
                </button>
              </form>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={assetUrl(lightboxAsset.file) ?? ""}
              alt={lightboxAsset.caption}
              className="mx-auto block max-h-[75dvh] w-auto object-contain"
            />
          </div>
        )}
      </dialog>
    </div>
  );
}
