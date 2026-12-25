"use client";

import { useState } from "react";
import {
  PLAN1_PRESETS,
  type DimensionDef,
  type WeightPreset,
  normalizeWeights,
  weightsEqualDefault,
} from "@/lib/research-scoring";

interface AdminResearchWeightsProps {
  dimensions: DimensionDef[];
  presets?: WeightPreset[];
  weights: Record<string, number>;
  onChange: (next: Record<string, number>) => void;
  onReset: () => void;
  defaultOpen?: boolean;
  heading?: string;
  idPrefix?: string;
}

export default function AdminResearchWeights({
  dimensions,
  presets = PLAN1_PRESETS,
  weights,
  onChange,
  onReset,
  defaultOpen = true,
  heading = "Scoring Weights",
  idPrefix = "weight-slider",
}: AdminResearchWeightsProps) {
  const [open, setOpen] = useState(defaultOpen);
  const { effective, allZero } = normalizeWeights(weights, dimensions);
  const isDefault = weightsEqualDefault(weights, dimensions);

  const activePreset =
    presets.find((preset) =>
      dimensions.every((d) => (weights[d.id] ?? 0) === (preset.weights[d.id] ?? 0)),
    ) ?? null;
  const activePresetId = activePreset?.id ?? null;

  return (
    <section
      aria-label={`Adjustable ${heading.toLowerCase()}`}
      className="border border-[var(--border-hairline)] bg-[var(--surface-card)] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h2 className="font-serif text-lg tracking-wide text-[var(--text-primary)]">
            {heading}
          </h2>
          <span
            className={`inline-flex items-center px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-[0.1em] ${
              isDefault
                ? "border border-[var(--border-hairline)] text-[var(--text-secondary)]"
                : "bg-[var(--color-glow)] text-[var(--text-on-glow)]"
            }`}
          >
            {isDefault ? "Default baseline" : "Custom scenario active"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onReset}
            disabled={isDefault}
            className="min-h-11 border border-[var(--border-hairline)] px-3 text-xs uppercase tracking-[0.1em] text-[var(--text-primary)] transition-colors hover:border-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-9"
          >
            Reset
          </button>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((prev) => !prev)}
            className="min-h-11 border border-[var(--border-strong)] px-3 text-xs uppercase tracking-[0.1em] text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-elevated)] sm:min-h-9"
          >
            {open ? "Hide sliders" : "Adjust sliders"}
          </button>
        </div>
      </div>

      {/* Preset strip always visible for instant 1-click strategy switching */}
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Weight presets">
        {presets.map((preset) => {
          const isActive = activePresetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={isActive}
              onClick={() => onChange({ ...preset.weights })}
              className={`min-h-11 border px-3 text-xs tracking-[0.04em] transition-colors sm:min-h-9 ${
                isActive
                  ? "border-[var(--text-primary)] bg-[var(--text-primary)] text-[var(--surface-page)]"
                  : "border-[var(--border-hairline)] bg-[var(--surface-page)] text-[var(--text-secondary)] hover:border-[var(--text-primary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
      {activePreset && (
        <p className="mt-2 text-xs text-[var(--text-secondary)]">{activePreset.description}</p>
      )}

      {open && (
        <div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
          {allZero && (
            <p
              role="status"
              className="mb-3 border border-[var(--color-glow)] bg-[var(--surface-elevated)] px-3 py-2 text-xs text-[var(--text-primary)]"
            >
              All sliders are at 0 — displaying equal weights ({(100 / dimensions.length).toFixed(1)}% each) so scores stay comparable.
            </p>
          )}

          <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
            {dimensions.map((dim) => {
              const rawVal = weights[dim.id] ?? 0;
              const pct = Math.round((effective[dim.id] ?? 0) * 1000) / 10;
              const inputId = `${idPrefix}-${dim.id}`;
              return (
                <div key={dim.id} className="min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <label
                      htmlFor={inputId}
                      className="flex min-w-0 items-center gap-2 text-xs font-medium uppercase tracking-[0.08em] text-[var(--text-primary)]"
                    >
                      <span
                        aria-hidden="true"
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: dim.color }}
                      />
                      <span className="truncate">{dim.label}</span>
                    </label>
                    <span className="tabular-nums text-xs font-semibold text-[var(--text-primary)]">
                      {pct.toFixed(1)}%
                    </span>
                  </div>
                  <input
                    id={inputId}
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={rawVal}
                    aria-valuetext={`${pct.toFixed(1)} percent effective weight`}
                    suppressHydrationWarning
                    onChange={(e) => {
                      const num = Number(e.target.value);
                      onChange({ ...weights, [dim.id]: Number.isFinite(num) ? num : 0 });
                    }}
                    className="mt-1 h-11 w-full cursor-pointer sm:h-9"
                    style={{ accentColor: dim.color }}
                  />
                  <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
                    {dim.description}
                  </p>
                </div>
              );
            })}
          </div>

          {/* Visual proportion bar */}
          <div className="mt-4" aria-hidden="true">
            <div className="flex h-2 w-full overflow-clip rounded-sm border border-[var(--border-hairline)]">
              {dimensions.map((dim) => {
                const widthPct = (effective[dim.id] ?? 0) * 100;
                if (widthPct <= 0) return null;
                return (
                  <div
                    key={dim.id}
                    style={{ width: `${widthPct}%`, backgroundColor: dim.color }}
                  />
                );
              })}
            </div>
          </div>
          <p className="mt-2 text-[11px] text-[var(--text-secondary)]">
            Sliders auto-normalise to 100% and recalculate rankings, tiers (A ≥ 75 · B ≥ 60 · C &lt; 60), charts, and rank-change badges live. Saved in this browser.
          </p>
        </div>
      )}
    </section>
  );
}
