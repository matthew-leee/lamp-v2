"use client";

import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts";
import type { ECharts, EChartsOption } from "echarts";
import {
  type DimensionDef,
  type ResearchSku,
  type ResearchSource,
  type ScoredBrandResult,
  type WhiteSpaceLevel,
  calcSpreadPct,
  computeEvidenceTierCounts,
  totalChannelBreadth,
} from "@/lib/research-scoring";

const TIER_COLORS: Record<"A" | "B" | "C", string> = {
  A: "#8a533b",
  B: "#436352",
  C: "#7a7068",
};

const WS_COLORS: Record<WhiteSpaceLevel, string> = {
  L0: "#8a533b",
  L1: "#3f5973",
  L2: "#436352",
};

const WS_LABELS: Record<WhiteSpaceLevel, string> = {
  L0: "L0 · Pure Absent",
  L1: "L1 · Trade Only",
  L2: "L2 · Cross-Border",
};

const SHORT_BUBBLE_LABELS: Record<string, string> = {
  andtradition: "&Tradition",
  artemide: "Artemide",
  flos: "Flos",
  "audo-copenhagen": "Audo",
  oluce: "Oluce",
  gubi: "Gubi",
  ambientec: "Ambientec",
  verpan: "Verpan",
  "secto-design": "Secto",
  nuura: "Nuura",
  northern: "Northern",
  hay: "HAY",
  marset: "Marset",
  "vitra-akari": "Akari",
  foscarini: "Foscarini",
  ilkw: "ILKW",
  muuto: "Muuto",
  anglepoise: "Anglepoise",
  grau: "GRAU",
  vaarnii: "Vaarnii",
  "original-btc": "Original BTC",
  rubn: "RUBN",
  kimu: "KIMU",
  karman: "Karman",
  bover: "Bover",
  lumir: "LUMIR",
  neoz: "NEOZ",
  moongkle: "Moongkle",
  "helle-mardahl": "Helle Mardahl",
  "articolo-studios": "Articolo",
};

function escapeHtml(raw: string | null | undefined): string {
  if (!raw) return "";
  return String(raw)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function truncateWords(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const sliced = text.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  if (lastSpace > maxLen * 0.5) {
    return `${sliced.slice(0, lastSpace)}…`;
  }
  return `${sliced}…`;
}

function useChartEnvironment(nodeRef: React.RefObject<HTMLDivElement | null>) {
  const [width, setWidth] = useState(640);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const el = nodeRef.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width || 640);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [nodeRef]);

  return { width, reducedMotion };
}

function EChartBox({
  option,
  heightClass = "h-[340px]",
  ariaLabel,
  containerRef,
  onPointClick,
}: {
  option: EChartsOption;
  heightClass?: string;
  ariaLabel: string;
  containerRef: React.RefObject<HTMLDivElement | null>;
  onPointClick?: (params: unknown) => void;
}) {
  const chartRef = useRef<ECharts | null>(null);
  const clickHandlerRef = useRef(onPointClick);

  useEffect(() => {
    clickHandlerRef.current = onPointClick;
  }, [onPointClick]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const chart = echarts.init(node, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    chart.on("click", (params) => {
      clickHandlerRef.current?.(params);
    });

    const ro = new ResizeObserver(() => {
      chart.resize();
    });
    ro.observe(node);

    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, [containerRef]);

  useEffect(() => {
    chartRef.current?.setOption(option, { notMerge: true, lazyUpdate: false });
  }, [option]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel}
      className={`w-full min-w-0 ${heightClass}`}
    />
  );
}

export function QuadrantBubbleChart({
  scoredBrands,
  onSelectBrand,
}: {
  scoredBrands: ScoredBrandResult[];
  onSelectBrand: (brandId: string) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { width, reducedMotion } = useChartEnvironment(ref);
  const compact = width < 480;

  const option: EChartsOption = {
    animation: !reducedMotion,
    animationDuration: reducedMotion ? 0 : 350,
    grid: { left: compact ? 44 : 56, right: compact ? 18 : 28, top: 44, bottom: 50 },
    tooltip: {
      trigger: "item",
      confine: true,
      formatter: (params: unknown) => {
        const p = params as { data?: { brand?: ScoredBrandResult; breadth?: number } };
        const d = p.data;
        if (!d?.brand) return "";
        const r = d.brand;
        return [
          `<strong>${escapeHtml(r.brand.name)}</strong> (${escapeHtml(r.brand.originCode)})`,
          `Live Score: <strong>${r.totalScore.toFixed(1)}</strong> (Tier ${escapeHtml(r.tier)})`,
          `HK Band: HK$${r.brand.hkPriceBandMin.toLocaleString("en-US")}–$${r.brand.hkPriceBandMax.toLocaleString("en-US")}`,
          `Channels present: ${d.breadth ?? 0}/8`,
          `<em>Tap / click to inspect SKUs & sources</em>`,
        ].join("<br/>");
      },
    },
    legend: {
      top: 0,
      right: 0,
      textStyle: { color: "#6b574c", fontSize: 11 },
    },
    xAxis: {
      type: "log",
      name: compact ? "Median HK$ (log)" : "Median HK Price (HK$, log)",
      nameLocation: "middle",
      nameGap: 30,
      min: 1000,
      max: 20000,
      axisLabel: {
        color: "#6b574c",
        fontSize: 10,
        formatter: (v: number) => `$${v >= 1000 ? `${Math.round(v / 1000)}k` : v}`,
      },
      splitLine: { lineStyle: { color: "#e6dccb", type: "dashed" } },
      nameTextStyle: { color: "#6b574c", fontSize: 11 },
    },
    yAxis: {
      type: "value",
      name: "Score",
      min: 55,
      max: 95,
      axisLabel: { color: "#6b574c", fontSize: 10 },
      splitLine: { lineStyle: { color: "#e6dccb", type: "dashed" } },
      nameTextStyle: { color: "#6b574c", fontSize: 11 },
    },
    series: (["A", "B", "C"] as const).map((tier) => ({
      name: `Tier ${tier}`,
      type: "scatter",
      symbolSize: (val: number[]) =>
        Math.max(compact ? 11 : 14, (val[2] ?? 2) * (compact ? 3.4 : 4.2)),
      itemStyle: {
        color: TIER_COLORS[tier],
        opacity: 0.84,
        borderColor: "#fcf9ef",
        borderWidth: 1.5,
      },
      label: {
        show: compact ? tier === "A" : true,
        position: "top",
        distance: 5,
        fontSize: compact ? 9 : 10,
        color: "#2b1f1a",
        backgroundColor: "rgba(255,253,248,0.82)",
        padding: [1, 3],
        borderRadius: 2,
        formatter: (p: unknown) => {
          const d = (p as { data?: { shortName?: string } }).data;
          return d?.shortName ?? "";
        },
      },
      labelLayout: {
        hideOverlap: true,
        moveOverlap: "shiftY",
      },
      emphasis: {
        focus: "self",
        label: { show: true, fontWeight: 600 },
      },
      markLine:
        tier === "A"
          ? {
              silent: true,
              symbol: "none",
              lineStyle: { color: "#8a533b", type: "dotted", width: 1.5 },
              label: {
                formatter: "Tier A (75)",
                position: "insideStartTop",
                color: "#8a533b",
                backgroundColor: "rgba(255,253,248,0.9)",
                padding: [1, 4],
                fontSize: 10,
              },
              data: [{ yAxis: 75 }],
            }
          : undefined,
      data: scoredBrands
        .filter((s) => s.tier === tier)
        .map((s) => {
          const midPrice = Math.max(1100, Math.round((s.brand.hkPriceBandMin + s.brand.hkPriceBandMax) / 2));
          const breadth = totalChannelBreadth(s.brand.channelSignals);
          return {
            value: [midPrice, s.totalScore, breadth],
            shortName: SHORT_BUBBLE_LABELS[s.brand.id] ?? truncateWords(s.brand.name, 12),
            brand: s,
            breadth,
          };
        }),
    })),
  };

  return (
    <EChartBox
      containerRef={ref}
      option={option}
      heightClass="h-[380px]"
      ariaLabel="Quadrant scatter chart plotting median HK price against live weighted score"
      onPointClick={(params) => {
        const id = (params as { data?: { brand?: ScoredBrandResult } })?.data?.brand?.brand.id;
        if (id) onSelectBrand(id);
      }}
    />
  );
}

export function EvidenceTierChart({
  scoredBrands,
  sourcesById,
}: {
  scoredBrands: ScoredBrandResult[];
  sourcesById: Map<string, ResearchSource>;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { width, reducedMotion } = useChartEnvironment(ref);
  const compact = width < 440;
  const top12 = scoredBrands.slice(0, 12).reverse();
  const countsList = top12.map((r) => computeEvidenceTierCounts(r.brand.sourceIds, sourcesById));

  const option: EChartsOption = {
    animation: !reducedMotion,
    animationDuration: reducedMotion ? 0 : 300,
    grid: { left: compact ? 92 : 126, right: 16, top: compact ? 48 : 36, bottom: 26 },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, confine: true },
    legend: { top: 0, textStyle: { color: "#6b574c", fontSize: 10 } },
    xAxis: {
      type: "value",
      minInterval: 1,
      axisLabel: { color: "#6b574c", fontSize: 10 },
      splitLine: { lineStyle: { color: "#e6dccb", type: "dashed" } },
    },
    yAxis: {
      type: "category",
      data: top12.map((r) => (compact ? SHORT_BUBBLE_LABELS[r.brand.id] ?? r.brand.name : r.brand.name)),
      axisLabel: { color: "#2b1f1a", fontSize: compact ? 10 : 11 },
    },
    series: [
      {
        name: "Tier 1 HK",
        type: "bar",
        stack: "ev",
        itemStyle: { color: "#8a533b" },
        data: countsList.map((c) => c.tier1Hk),
      },
      {
        name: "Tier 2 Cross-Border",
        type: "bar",
        stack: "ev",
        itemStyle: { color: "#3f5973" },
        data: countsList.map((c) => c.tier2CrossBorder),
      },
      {
        name: "Tier 3 Global",
        type: "bar",
        stack: "ev",
        itemStyle: { color: "#a57d3e" },
        data: countsList.map((c) => c.tier3Global),
      },
      {
        name: "Muse Meta",
        type: "bar",
        stack: "ev",
        itemStyle: { color: "#436352" },
        data: countsList.map((c) => c.metaMuse),
      },
    ],
  };

  return (
    <EChartBox
      containerRef={ref}
      option={option}
      heightClass="h-[380px]"
      ariaLabel="Stacked horizontal bar chart showing cited Source Registry tier counts for top 12 brands"
    />
  );
}

export function WhiteSpaceQuadrantChart({
  scoredBrands,
  onSelectBrand,
}: {
  scoredBrands: ScoredBrandResult[];
  onSelectBrand: (brandId: string) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { width, reducedMotion } = useChartEnvironment(ref);
  const compact = width < 480;

  const option: EChartsOption = {
    animation: !reducedMotion,
    animationDuration: reducedMotion ? 0 : 350,
    grid: { left: compact ? 44 : 56, right: compact ? 18 : 28, top: compact ? 64 : 48, bottom: 50 },
    tooltip: {
      trigger: "item",
      confine: true,
      formatter: (params: unknown) => {
        const p = params as { data?: { brand?: ScoredBrandResult; momentum?: number } };
        const d = p.data;
        if (!d?.brand) return "";
        const r = d.brand;
        const ws = r.brand.whiteSpaceLevel ?? "L2";
        return [
          `<strong>${escapeHtml(r.brand.name)}</strong> (${escapeHtml(r.brand.originCode)})`,
          `Status: <strong>${escapeHtml(WS_LABELS[ws])}</strong> · ${escapeHtml(r.brand.mohdStocked ? "Mohd ✓" : "Direct")}`,
          `Live Score: <strong>${r.totalScore.toFixed(1)}</strong> (Tier ${escapeHtml(r.tier)})`,
          `Overseas Ref: HK$${r.brand.hkPriceBandMin.toLocaleString("en-US")}–$${r.brand.hkPriceBandMax.toLocaleString("en-US")}`,
          `Overseas Momentum: ${typeof d.momentum === "number" ? d.momentum.toFixed(1) : "—"}/10`,
          `<em>Tap / click to inspect SKUs & sources</em>`,
        ].join("<br/>");
      },
    },
    legend: {
      top: 0,
      right: 0,
      textStyle: { color: "#6b574c", fontSize: compact ? 10 : 11 },
    },
    xAxis: {
      type: "log",
      name: compact ? "Overseas HK$ eq (log)" : "Overseas Ref Price (HK$ eq, log)",
      nameLocation: "middle",
      nameGap: 30,
      min: 350,
      max: 30000,
      axisLabel: {
        color: "#6b574c",
        fontSize: 10,
        formatter: (v: number) => `$${v >= 1000 ? `${Math.round(v / 1000)}k` : v}`,
      },
      splitLine: { lineStyle: { color: "#e6dccb", type: "dashed" } },
      nameTextStyle: { color: "#6b574c", fontSize: 11 },
    },
    yAxis: {
      type: "value",
      name: "Score",
      min: 58,
      max: 92,
      axisLabel: { color: "#6b574c", fontSize: 10 },
      splitLine: { lineStyle: { color: "#e6dccb", type: "dashed" } },
      nameTextStyle: { color: "#6b574c", fontSize: 11 },
    },
    series: (["L0", "L1", "L2"] as const).map((lvl) => ({
      name: WS_LABELS[lvl],
      type: "scatter",
      symbolSize: (val: number[]) =>
        Math.max(compact ? 14 : 18, ((val[2] ?? 6) - 4) * (compact ? 4.2 : 5.4)),
      itemStyle: {
        color: WS_COLORS[lvl],
        opacity: 0.88,
        borderColor: "#fcf9ef",
        borderWidth: 1.5,
      },
      label: {
        show: true,
        position: "top",
        distance: 5,
        fontSize: compact ? 9 : 10,
        color: "#2b1f1a",
        backgroundColor: "rgba(255,253,248,0.85)",
        padding: [1, 3],
        borderRadius: 2,
        formatter: (p: unknown) => {
          const d = (p as { data?: { shortName?: string } }).data;
          return d?.shortName ?? "";
        },
      },
      labelLayout: {
        hideOverlap: true,
        moveOverlap: "shiftY",
      },
      emphasis: {
        focus: "self",
        label: { show: true, fontWeight: 600 },
      },
      markLine:
        lvl === "L0"
          ? {
              silent: true,
              symbol: "none",
              lineStyle: { color: "#8a533b", type: "dotted", width: 1.5 },
              label: {
                formatter: "Tier A (75)",
                position: "insideStartTop",
                color: "#8a533b",
                backgroundColor: "rgba(255,253,248,0.9)",
                padding: [1, 4],
                fontSize: 10,
              },
              data: [{ yAxis: 75 }],
            }
          : undefined,
      data: scoredBrands
        .filter((s) => (s.brand.whiteSpaceLevel ?? "L2") === lvl)
        .map((s) => {
          const midPrice = Math.max(400, Math.round((s.brand.hkPriceBandMin + s.brand.hkPriceBandMax) / 2));
          const momentum = s.brand.scores.overseasMomentum?.value ?? 7;
          return {
            value: [midPrice, s.totalScore, momentum],
            shortName: SHORT_BUBBLE_LABELS[s.brand.id] ?? truncateWords(s.brand.name, 12),
            brand: s,
            momentum,
          };
        }),
    })),
  };

  return (
    <EChartBox
      containerRef={ref}
      option={option}
      heightClass="h-[380px]"
      ariaLabel="White-space scatter chart plotting overseas price equivalent against live weighted score, grouped by L0, L1, and L2 HK absence"
      onPointClick={(params) => {
        const id = (params as { data?: { brand?: ScoredBrandResult } })?.data?.brand?.brand.id;
        if (id) onSelectBrand(id);
      }}
    />
  );
}

export function StackedBreakdownChart({
  scoredBrands,
  dimensions,
  onSelectBrand,
  heightClass = "h-[490px]",
}: {
  scoredBrands: ScoredBrandResult[];
  dimensions: DimensionDef[];
  onSelectBrand: (brandId: string) => void;
  heightClass?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { width, reducedMotion } = useChartEnvironment(ref);
  const compact = width < 480;
  const ordered = [...scoredBrands].reverse();

  const option: EChartsOption = {
    animation: !reducedMotion,
    animationDuration: reducedMotion ? 0 : 350,
    grid: { left: compact ? 92 : 138, right: 42, top: compact ? 52 : 42, bottom: 26 },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      confine: true,
      valueFormatter: (v) => `${Number(v).toFixed(1)} pts`,
    },
    legend: { top: 0, textStyle: { color: "#6b574c", fontSize: compact ? 10 : 11 } },
    xAxis: {
      type: "value",
      max: 100,
      axisLabel: { color: "#6b574c", fontSize: 10 },
      splitLine: { lineStyle: { color: "#e6dccb", type: "dashed" } },
    },
    yAxis: {
      type: "category",
      data: ordered.map((r) => (compact ? SHORT_BUBBLE_LABELS[r.brand.id] ?? r.brand.name : r.brand.name)),
      axisLabel: { color: "#2b1f1a", fontSize: compact ? 10 : 11 },
    },
    series: dimensions.map((dim, idx) => ({
      name: dim.shortLabel,
      type: "bar",
      stack: "total",
      itemStyle: { color: dim.color },
      label:
        idx === dimensions.length - 1
          ? {
              show: true,
              position: "right",
              color: "#2b1f1a",
              fontSize: 10,
              fontWeight: 600,
              formatter: (p: unknown) => {
                const i = (p as { dataIndex?: number }).dataIndex ?? 0;
                return ordered[i] ? ordered[i].totalScore.toFixed(1) : "";
              },
            }
          : undefined,
      data: ordered.map((r) => ({
        value: r.contributions[dim.id] ?? 0,
        brandId: r.brand.id,
      })),
    })),
  };

  return (
    <EChartBox
      containerRef={ref}
      option={option}
      heightClass={heightClass}
      ariaLabel={`Stacked horizontal bar chart breaking down live 100-point scores for all ${scoredBrands.length} brands`}
      onPointClick={(params) => {
        const id = (params as { data?: { brandId?: string } })?.data?.brandId;
        if (id) onSelectBrand(id);
      }}
    />
  );
}

export function PriceSpreadBarChart({ skus }: { skus: ResearchSku[] }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { width, reducedMotion } = useChartEnvironment(ref);
  const compact = width < 480;

  const comparable = skus
    .filter((s) => s.hkPriceMin !== null && s.selfImportPriceHkd !== null)
    .map((s) => ({
      sku: s,
      spread: calcSpreadPct(s.hkPriceMin, s.selfImportPriceHkd) ?? 0,
    }))
    .sort((a, b) => a.spread - b.spread);

  const option: EChartsOption = {
    animation: !reducedMotion,
    animationDuration: reducedMotion ? 0 : 300,
    grid: { left: compact ? 128 : 196, right: 20, top: 40, bottom: 30 },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      confine: true,
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [];
        const idx = (list[0] as { dataIndex?: number } | undefined)?.dataIndex ?? 0;
        const row = comparable[idx];
        if (!row) return "";
        return [
          `<strong>${escapeHtml(row.sku.name)}</strong>`,
          `HK Retail Min: <strong>HK$${row.sku.hkPriceMin?.toLocaleString("en-US")}</strong> (${escapeHtml(row.sku.hkDealer)})`,
          `Cross-Border Ref: <strong>HK$${row.sku.selfImportPriceHkd?.toLocaleString("en-US")}</strong>`,
          `Gross Gap: <strong>${row.spread.toFixed(1)}%</strong>`,
          `<span style="font-size:11px;color:#6b574c">${escapeHtml(row.sku.selfImportNote)}</span>`,
        ].join("<br/>");
      },
    },
    legend: { top: 0, textStyle: { color: "#6b574c", fontSize: 11 } },
    xAxis: {
      type: "value",
      axisLabel: {
        color: "#6b574c",
        fontSize: 10,
        formatter: (v: number) => `$${(v / 1000).toFixed(0)}k`,
      },
      splitLine: { lineStyle: { color: "#e6dccb", type: "dashed" } },
    },
    yAxis: {
      type: "category",
      data: comparable.map((c) => `${truncateWords(c.sku.name, compact ? 16 : 24)} (${c.spread.toFixed(0)}%)`),
      axisLabel: { color: "#2b1f1a", fontSize: 10 },
    },
    series: [
      {
        name: "HK Dealer Min",
        type: "bar",
        itemStyle: { color: "#2b1f1a" },
        data: comparable.map((c) => c.sku.hkPriceMin),
      },
      {
        name: "EU / Self-Import Ref*",
        type: "bar",
        itemStyle: { color: "#c99768" },
        data: comparable.map((c) => c.sku.selfImportPriceHkd),
      },
    ],
  };

  return (
    <EChartBox
      containerRef={ref}
      option={option}
      heightClass="h-[460px]"
      ariaLabel="Grouped horizontal bar chart comparing HK dealer minimum price against EU or cross-border reference prices"
    />
  );
}

export function ChannelHeatmapChart({
  scoredBrands,
  onSelectBrand,
}: {
  scoredBrands: ScoredBrandResult[];
  onSelectBrand: (brandId: string) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { width, reducedMotion } = useChartEnvironment(ref);
  const compact = width < 480;

  const channels = [
    { key: "dealerMyConcept", label: "MyConcept" },
    { key: "dealerManks", label: "Manks" },
    { key: "dealerHomeless", label: "HOMELESS" },
    { key: "dealerColourLiving", label: "ColourLiv." },
    { key: "dealerLaneCrawford", label: "Lane Cr." },
    { key: "crossBorderFdsMohd", label: "FDS / Mohd" },
    { key: "hkMedia", label: "HK Media" },
    { key: "hkForumsAndSocial", label: "Forum/Muse" },
  ] as const;

  const yLabels = [...scoredBrands]
    .reverse()
    .map((r) => (compact ? SHORT_BUBBLE_LABELS[r.brand.id] ?? r.brand.name : r.brand.name));
  const yIds = [...scoredBrands].reverse().map((r) => r.brand.id);
  const matrixData: [number, number, number][] = [];

  [...scoredBrands].reverse().forEach((r, yi) => {
    channels.forEach((ch, xi) => {
      matrixData.push([xi, yi, r.brand.channelSignals[ch.key]]);
    });
  });

  const option: EChartsOption = {
    animation: !reducedMotion,
    grid: { left: compact ? 86 : 132, right: 16, top: 16, bottom: 92 },
    tooltip: {
      position: "top",
      confine: true,
      formatter: (p: unknown) => {
        const d = (p as { data?: [number, number, number] }).data;
        if (!d) return "";
        const valLabel = d[2] === 2 ? "Core / Multiple hits" : d[2] === 1 ? "Listed / Single hit" : "Not seen";
        return `<strong>${escapeHtml(yLabels[d[1]])}</strong><br/>${escapeHtml(channels[d[0]].label)}: <strong>${escapeHtml(valLabel)}</strong>`;
      },
    },
    xAxis: {
      type: "category",
      data: channels.map((c) => c.label),
      axisLabel: { rotate: 34, color: "#2b1f1a", fontSize: 10 },
      splitArea: { show: true },
    },
    yAxis: {
      type: "category",
      data: yLabels,
      axisLabel: { color: "#2b1f1a", fontSize: 10 },
      splitArea: { show: true },
    },
    visualMap: {
      min: 0,
      max: 2,
      show: true,
      orient: "horizontal",
      left: "center",
      bottom: 6,
      pieces: [
        { value: 0, label: "Absent", color: "#f5efe2" },
        { value: 1, label: "Listed / Single", color: "#d3a884" },
        { value: 2, label: "Core / Strong", color: "#8a533b" },
      ],
      textStyle: { color: "#6b574c", fontSize: 10 },
    },
    series: [
      {
        name: "Channel Presence",
        type: "heatmap",
        data: matrixData,
        itemStyle: { borderColor: "#fcf9ef", borderWidth: 2 },
      },
    ],
  };

  return (
    <EChartBox
      containerRef={ref}
      option={option}
      heightClass="h-[540px]"
      ariaLabel="Heatmap showing 18 brands across 8 Hong Kong dealer, cross-border, media, and social channels"
      onPointClick={(params) => {
        const yi = (params as { data?: [number, number, number] })?.data?.[1];
        if (typeof yi === "number" && yIds[yi]) onSelectBrand(yIds[yi]);
      }}
    />
  );
}

export function BrandRadarChart({
  brands,
  dimensions,
}: {
  brands: ScoredBrandResult[];
  dimensions: DimensionDef[];
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { reducedMotion } = useChartEnvironment(ref);
  const palette = ["#8a533b", "#3f5973", "#436352"];

  const option: EChartsOption = {
    animation: !reducedMotion,
    tooltip: { trigger: "item", confine: true },
    legend: {
      bottom: 0,
      textStyle: { color: "#2b1f1a", fontSize: 11 },
    },
    radar: {
      radius: "66%",
      center: ["50%", "46%"],
      indicator: dimensions.map((d) => ({ name: d.shortLabel, max: 10 })),
      axisName: { color: "#2b1f1a", fontSize: 11 },
      splitArea: { areaStyle: { color: ["#fffdf8", "#f5efe2"] } },
      splitLine: { lineStyle: { color: "#d3c5b1" } },
    },
    series: [
      {
        type: "radar",
        data: brands.map((r, i) => ({
          name: `${r.brand.name} (${r.totalScore.toFixed(1)})`,
          value: dimensions.map((d) => r.brand.scores[d.id]?.value ?? 0),
          lineStyle: { color: palette[i % palette.length], width: 2 },
          itemStyle: { color: palette[i % palette.length] },
          areaStyle: { color: palette[i % palette.length], opacity: 0.14 },
        })),
      },
    ],
  };

  return (
    <EChartBox
      containerRef={ref}
      option={option}
      heightClass="h-[340px]"
      ariaLabel="Radar chart comparing raw 0 to 10 scores across up to three selected brands"
    />
  );
}
