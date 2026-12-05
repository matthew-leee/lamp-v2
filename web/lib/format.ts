import { isCjk, t, ui, type Locale } from "./i18n.ts";

const CURRENCY_PREFIX: Record<string, string> = {
  HKD: "HK$",
  USD: "$",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
  CNY: "¥",
  TWD: "NT$",
  SGD: "S$",
};

/**
 * Formats integer minor units (cents) into a clean display price.
 * Never uses floating-point division for currency math.
 */
export function formatMoney(cents: number, currency = "HKD"): string {
  const safeCents = Number.isFinite(cents) ? Math.max(0, Math.trunc(cents)) : 0;
  const code = currency.trim().toUpperCase() || "HKD";
  const prefix = CURRENCY_PREFIX[code] ?? `${code} `;
  const whole = Math.floor(safeCents / 100);
  const minor = safeCents % 100;
  const formattedWhole = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (minor === 0) {
    return `${prefix}${formattedWhole}`;
  }
  return `${prefix}${formattedWhole}.${String(minor).padStart(2, "0")}`;
}

/**
 * Converts a human dollar string (e.g. "1615" or "1615.50") to integer cents.
 * Returns null if the input is not a valid non-negative amount.
 */
export function parseDollarsToCents(input: string): number | null {
  const cleaned = input.replace(/[,\s$HKD]/gi, "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [wholePart = "0", fracPart = ""] = cleaned.split(".");
  const whole = Number.parseInt(wholePart, 10);
  const frac = Number.parseInt(fracPart.padEnd(2, "0"), 10);
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) return null;
  return whole * 100 + frac;
}

/**
 * Formats integer cents as a clean human dollar input string (e.g. 161500 -> "1615").
 */
export function formatCentsToDollarsInput(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.max(0, Math.trunc(cents)) : 0;
  const whole = Math.floor(safe / 100);
  const minor = safe % 100;
  return minor === 0 ? String(whole) : `${whole}.${String(minor).padStart(2, "0")}`;
}

/**
 * Stripe standard HK card processing commission (3.40%) and fixed per-charge
 * fee (HK$2.35), expressed in basis points and integer cents respectively so
 * every computation stays in exact integer arithmetic.
 */
export const DEFAULT_STRIPE_FEE_BPS = 340;
export const DEFAULT_STRIPE_FEE_FIXED_CENTS = 235;

/**
 * Parses an operator-entered Stripe commission percentage (`3.4`, `3.40`,
 * `0`) into integer basis points without floating-point drift.
 *
 * Layering contract (payment.stripe_fee_percent):
 *  - `null` / `undefined` (key absent) -> the caller's env fallback;
 *  - `""` (explicitly cleared / OFF) -> `0`;
 *  - a value outside `0..=5000` bps or a malformed value -> the fallback.
 */
export function parseStripeFeeBps(
  raw: string | null | undefined,
  fallbackBps = DEFAULT_STRIPE_FEE_BPS,
): number {
  if (raw === null || raw === undefined) return fallbackBps;
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return fallbackBps;
  const [wholePart = "0", fracPart = ""] = trimmed.split(".");
  const whole = Number.parseInt(wholePart, 10);
  const frac = Number.parseInt(fracPart.padEnd(2, "0") || "0", 10);
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) {
    return fallbackBps;
  }
  const bps = whole * 100 + frac;
  return bps >= 0 && bps <= 5000 ? bps : fallbackBps;
}

/**
 * CARD-TOGGLE-01: whether Credit / Debit Card (Stripe) checkout is offered.
 *
 * The shipped default is ON (a white-label install with a Stripe key should
 * accept cards out of the box). The operator greys Card out from
 * `/admin/settings` (`payment.card_enabled`) or by setting
 * `NEXT_PUBLIC_CARD_CHECKOUT_ENABLED=false`.
 */
export const DEFAULT_CARD_CHECKOUT_ENABLED = true;

const CARD_ENABLED_TRUE_TOKENS = ["true", "1", "yes", "on"];
const CARD_ENABLED_FALSE_TOKENS = ["false", "0", "no", "off"];

/**
 * Parses a card-checkout toggle value with the same layering contract as the
 * Stripe fee settings:
 *  - `null` / `undefined` (key absent, env unset) -> the caller's fallback;
 *  - `""` (explicitly cleared / Turn OFF) -> `false`, i.e. Card greyed out;
 *  - `true/1/yes/on` (any case) -> `true`;
 *  - `false/0/no/off` (any case) -> `false`;
 *  - anything else -> the fallback, never a guessed state.
 */
export function parseCardCheckoutEnabled(
  raw: string | null | undefined,
  fallback = DEFAULT_CARD_CHECKOUT_ENABLED,
): boolean {
  if (raw === null || raw === undefined) return fallback;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "") return false;
  if (CARD_ENABLED_TRUE_TOKENS.includes(trimmed)) return true;
  if (CARD_ENABLED_FALSE_TOKENS.includes(trimmed)) return false;
  return fallback;
}

/**
 * Dark-mode warm glow & Kelvin overlay switch (`stage.lit_chrome_enabled`).
 *
 * Defaults to OFF (`false`) so Hero and thumbnail stages display clean lit
 * photographs in Nocturne mode while keeping the real Daylight ↔ Nocturne
 * photo cross-fade active. Operators can enable it live from `/admin/settings`
 * or via `NEXT_PUBLIC_LIT_CHROME_ENABLED=true`.
 */
export const DEFAULT_LIT_CHROME_ENABLED = false;

export function parseLitChromeEnabled(
  raw: string | null | undefined,
  fallback = DEFAULT_LIT_CHROME_ENABLED,
): boolean {
  return parseCardCheckoutEnabled(raw, fallback);
}

/**
 * Parses an operator-entered fixed Stripe fee in dollars (`2.35`, `0`) into
 * integer cents. Same layering contract as {@link parseStripeFeeBps}:
 * `null`/`undefined` -> env fallback, `""` -> `0` (explicitly OFF), and an
 * out-of-range or malformed value -> the fallback.
 */
export function parseStripeFeeFixedCents(
  raw: string | null | undefined,
  fallbackCents = DEFAULT_STRIPE_FEE_FIXED_CENTS,
): number {
  if (raw === null || raw === undefined) return fallbackCents;
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return fallbackCents;
  const cents = parseDollarsToCents(trimmed);
  if (cents !== null && cents >= 0 && cents <= 1_000_000) return cents;
  return fallbackCents;
}

/**
 * Commission pass-through fee for a card settlement.
 *
 * Matches the Rust payment authority byte-for-byte (Option A True Gross-Up +
 * Round Up to Nearest Whole Dollar). The buyer is charged `subtotal + fee` so
 * the merchant nets the exact subtotal after Stripe deducts its commission.
 * Everything is BigInt integer math: no floating-point rounding drift.
 *
 * HK FPS transfers (`paymentMethod !== "card"`) and zero/disabled fee config
 * always yield `0`, because no card gateway commission is incurred.
 */
export function computeStripeFeeCents(
  subtotalCents: number,
  paymentMethod: string,
  feeBps = DEFAULT_STRIPE_FEE_BPS,
  feeFixedCents = DEFAULT_STRIPE_FEE_FIXED_CENTS,
): number {
  const sub = Math.max(0, Math.trunc(subtotalCents));
  const bps = Math.max(0, Math.trunc(feeBps));
  const fixed = Math.max(0, Math.trunc(feeFixedCents));
  if (
    paymentMethod !== "card" ||
    sub <= 0 ||
    (bps <= 0 && fixed <= 0) ||
    bps >= 10000
  ) {
    return 0;
  }
  const subBig = BigInt(sub);
  const fixedBig = BigInt(fixed);
  const bpsBig = BigInt(bps);
  const denom = 10000n - bpsBig;
  const numer = (subBig + fixedBig) * 10000n;
  const grossCents = (numer + denom - 1n) / denom;
  const rawFeeCents = grossCents - subBig;
  const roundedFeeCents = ((rawFeeCents + 99n) / 100n) * 100n;
  return Number(roundedFeeCents);
}

/**
 * TRUST-03 (founder decision): the storefront never presents the goods as
 * parallel imports, and legacy CMS/CSV copy still sometimes carries the old
 * phrasing. This strips any `parallel import` / `平行進口…` mention (plus the
 * punctuation scaffolding it leaves behind) BEFORE rendering, so no operator
 * copy can put a provenance disclaimer back on a PDP.
 */
export function stripParallelImportMentions(raw: string): string {
  const stripped = raw
    .replace(/parallel[\s-]*import(?:s|ed|ing)?/gi, " ")
    .replace(/平行進口(?:貨品|貨)?/g, " ")
    // An emptied parenthetical (`( )`) is debris from the removal above.
    .replace(/\(\s*\)/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:，。；：、])/g, "$1")
    .replace(/^[\s,;:，。；：、/·\-–—]+/, "")
    // Keep sentence terminators (`.`, 。, !, ？) — only separator debris goes.
    .replace(/[\s,;:、/·\-–—]+$/, "")
    .trim();
  // A string that WAS only the disclaimer leaves no readable content, so the
  // caller can skip the block entirely instead of rendering stray punctuation.
  return /[\p{L}\p{N}]/u.test(stripped) ? stripped : "";
}

/**
 * DROP-01 (founder decision 2026-10-23/27): the storefront never headlines a
 * piece COUNT or a serial RANGE — "16 numbered pieces", "edition of 16",
 * "pieces 01-16", "編號 03", "共 16 件". The count still exists in the DB
 * (`catalogue.total_pieces`) and in the operator studio, but it is not public
 * copy. Both patterns below are single-sourced so the render-time sanitizer and
 * the metadata sanitizer can never drift apart.
 */
const PIECE_COUNTER_PATTERNS: RegExp[] = [
  // EN: "16 individually numbered pieces", "12 hand-numbered lamps" — the
  // adjective sits between the count and the participle, so these must be
  // matched FIRST and must swallow the noun too (otherwise "16 individually"
  // is left behind).
  /\b\d+\s+[A-Za-z]+-numbered(?:\s+(?:pieces?|units?|items?|edition|lamps?|lights?))?\b/gi,
  /\b\d+\s+(?:[A-Za-z]+\s+){0,2}numbered(?:\s+(?:pieces?|units?|items?|edition|lamps?|lights?))?\b/gi,
  // EN: "16 numbered pieces", "one numbered unit", "A numbered piece of …"
  /(?:\b(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+)?\bnumbered\s+(?:pieces?|units?|items?|edition)\b/gi,
  // EN: "16 pieces", "3 units", "12 pcs"
  /\b\d+\s+(?:pieces?|units?|items?|pcs|count)\b/gi,
  // EN: "16-piece collection", "12-piece set", "16-pieces" (hyphenated form)
  /\b\d+-(?:pieces?|units?|items?)\b/gi,
  // EN: "pieces 01-04", "Piece 03", "edition of 16", "no. 7", "number 12"
  /\b(?:pieces?|edition\s+of|set\s+of|drop\s+of)\s*(?:0?\d+)(?:\s*[-–—~]\s*0?\d+)?\b/gi,
  /\b(?:no|number|numbered)\.?\s*0?\d+\b/gi,
  // zh-HK: "16 件編號作品", "共 16 件", "編號 03", "編號 01 至 16"
  /共?\s*\d+\s*件編號(?:作品|單品|燈飾|典藏)?/g,
  /共\s*\d+\s*件/g,
  /編號\s*0?\d+(?:\s*(?:[-–—~]|至|到)\s*0?\d+)?/g,
  /\d+\s*件(?:編號)?(?:作品|單品|燈飾|典藏)?/g,
];

/** True when `raw` still carries a piece-count / serial-range framing. */
export function hasPieceCounterMentions(raw: string): boolean {
  return PIECE_COUNTER_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(raw);
  });
}

/**
 * Removes every piece-count / serial-range framing (see
 * [`PIECE_COUNTER_PATTERNS`]) and the punctuation scaffolding the removal
 * leaves behind, so the remaining sentence stays readable — or `""` when the
 * string was nothing but a counter and the caller must fall back.
 */
export function stripPieceCounterMentions(raw: string): string {
  let stripped = raw;
  for (const pattern of PIECE_COUNTER_PATTERNS) {
    pattern.lastIndex = 0;
    stripped = stripped.replace(pattern, " ");
  }
  stripped = stripped
    // An emptied parenthetical (`( )`) / list pair (`16, `) is removal debris.
    .replace(/\(\s*\)/g, " ")
    .replace(/([,;:，；：])\s*(?=[,;:，。；：、])/g, "")
    .replace(/\s+([,.;:，。；：、])/g, "$1")
    // "Hong Kong.." — the removed clause carried its own full stop.
    .replace(/([.。])\1+/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^[\s,;:，。；：、/·\-–—]+/, "")
    .replace(/[\s,;:、/·\-–—]+$/, "")
    .trim();
  return /[\p{L}\p{N}]/u.test(stripped) ? stripped : "";
}

/**
 * A sentence edge a surgical strip can leave behind ("…lighting: 16 numbered
 * pieces" -> ": ", "A numbered piece of …" -> "of …"). A metadata string may
 * never begin or end on one of these connectives: it reads as mangled copy, so
 * the caller's clean fallback is used instead.
 */
const DANGLING_EDGE_CONNECTOR =
  /^(?:(?:a|an|the)\s+)?(?:of|and|or|for|to|in|at|on|with|by|from|as)\b|\.\s+(?:(?:a|an|the)\s+)?(?:of|and|or|for|to|in|at|on|with|by|from|as)\b|\b(?:of|and|or|for|to|with|by|from|as)$/i;

/**
 * Metadata/SEO copy gate (TRUST-03 / DROP-01). A legacy `meta.home.description`
 * can still hold "16 numbered pieces" or a "parallel-import" provenance line,
 * which must never reach Google, a social card or the browser tab. The copy is
 * sanitized surgically when that produces readable text, and replaced wholesale
 * by the caller's clean fallback when it does not — never left part-cleaned.
 */
export function sanitizeMetadataCopy(raw: string, fallback: string): string {
  const sanitized = stripPieceCounterMentions(stripParallelImportMentions(raw));
  if (sanitized === "") return fallback;
  // Belt and braces: a construct the strip above could not resolve (nested
  // spelling, unusual separators) still sends the whole value to the fallback.
  if (hasPieceCounterMentions(sanitized)) return fallback;
  if (/parallel[\s-]*import|平行進口/i.test(sanitized)) return fallback;
  // If the removed framing weighed more than what survived, the copy WAS the
  // counter ("Edition of 16, pieces 01-04 available." -> "available.") and the
  // clean fallback is the honest description.
  if (raw.trim().length - sanitized.length >= sanitized.length) return fallback;
  if (DANGLING_EDGE_CONNECTOR.test(sanitized)) return fallback;
  return sanitized;
}

/**
 * TRUST-02 / TRUST-03 / DROP-01 (founder decisions 2026-10-23 and 2026-10-27):
 * the storefront never quotes a competitor / showroom price comparison, never
 * presents the goods as parallel imports, and never headlines a piece count.
 * Operator copy is free-form, so a legacy default saved before those decisions
 * is REPLACED by clean, numbering-free framing instead of being rendered — and
 * because this runs on the server before the values are serialized into the
 * client component's props, the raw text never even reaches the browser
 * payload (a page-source grep finds no "16 numbered pieces" / "15% under
 * showroom retail").
 */
/**
 * TRUST-02: a public storefront string may never quote a competitor / showroom
 * price comparison. Single-sourced so the Hero headline and the drop paragraph
 * cannot disagree about what is unsafe.
 */
export function hasCompetitorComparison(raw: string): boolean {
  return /showroom|15%|\d+\s*%|save\b|saving|off\s+list|under\s+list|dealer|retail|competitor|陳列室|專門店|折|優惠/i.test(
    raw,
  );
}

export function sanitizeFramingCopy(raw: string, locale: Locale): string {
  const trimmed = stripParallelImportMentions(raw.trim());
  if (!trimmed || hasCompetitorComparison(trimmed) || hasPieceCounterMentions(trimmed)) {
    return t(ui.dropFramingFallback, locale);
  }
  // "Parallel import, inspected in Hong Kong." loses its opening clause above
  // and would otherwise start mid-sentence on a public page.
  return /^[a-z]/.test(trimmed)
    ? trimmed[0]!.toUpperCase() + trimmed.slice(1)
    : trimmed;
}

export type SocialPlatform = "facebook" | "instagram" | "carousell";

/** Canonical public profile base for each social channel. */
const SOCIAL_PROFILE_BASE: Record<SocialPlatform, string> = {
  facebook: "https://www.facebook.com/",
  instagram: "https://www.instagram.com/",
  carousell: "https://www.carousell.com.hk/u/",
};

/**
 * Human display handle for a configured social channel.
 * A stored value may be a full profile URL (`https://instagram.com/foo/`) or a
 * bare handle (`foo`, `@foo`); both render as `foo`. Returns `""` when nothing
 * usable is configured.
 */
export function socialProfileHandle(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return "";
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const segments = url.pathname.split("/").filter(Boolean);
      const last = segments[segments.length - 1] ?? "";
      return decodeURIComponent(last).replace(/^@+/, "");
    } catch {
      return "";
    }
  }
  return trimmed.replace(/^@+/, "");
}

/**
 * A clean social handle (`lamp.studio`, `@lamp_studio`) — never a scheme, a
 * path or a half-pasted URL. Single-sourced here so the admin settings rule
 * and the rendered profile link can never disagree about what a handle is.
 */
export function isCleanSocialHandle(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed === "" || /\s/.test(trimmed)) return false;
  if (/[\\/?:#]/.test(trimmed)) return false;
  const handle = trimmed.replace(/^@+/, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(handle)) return false;
  return !handle.includes("..") && !handle.endsWith(".");
}

/**
 * Clickable profile URL for a configured social channel: an absolute http(s)
 * URL is passed through (after protocol validation), a bare handle is expanded
 * against the platform's canonical base. Returns `null` when unconfigured or
 * unusable, so the contact page renders its fallback copy instead of a dead or
 * foreign-scheme link.
 */
export function buildSocialProfileUrl(
  platform: SocialPlatform,
  raw: string | null | undefined,
): string | null {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      return url.toString();
    } catch {
      return null;
    }
  }
  if (!isCleanSocialHandle(trimmed)) return null;
  const handle = socialProfileHandle(trimmed);
  if (handle === "") return null;
  return `${SOCIAL_PROFILE_BASE[platform]}${encodeURIComponent(handle)}`;
}

/**
 * Computes percentage saved vs. verified reference price range.
 */
export function computeSavingsPercent(
  priceCents: number,
  minRefCents: number,
  maxRefCents: number,
): { minPct: number; maxPct: number } | null {
  if (priceCents <= 0 || minRefCents <= priceCents) return null;
  const minPct = Math.round(((minRefCents - priceCents) / minRefCents) * 100);
  const maxPct = Math.round(((maxRefCents - priceCents) / maxRefCents) * 100);
  return { minPct: Math.max(1, minPct), maxPct: Math.max(minPct, maxPct) };
}

/**
 * Single-sourced default (`ui.heroLeadFallback`), so the Site Copy Studio's
 * preview and the live Hero can never drift apart.
 *
 * ADMIN-01 (founder report 2026-10-30): this used to ALSO reject any slogan
 * over 8 words (EN) / 16 characters (zh-HK) and silently render the shipped
 * line instead. That made `hero.lead` look configurable in the studio while an
 * operator's saved copy never reached the storefront — a dead-end control. The
 * length gate is gone: whatever the operator saves renders VERBATIM (wrapped
 * or line-broken by the layout), and only UNSAFE copy is replaced:
 * a blank value, a piece-count/serial-range framing (DROP-01) or a
 * parallel-import provenance line (TRUST-03).
 *
 * Pure and locale-typed, so the behaviour is unit-testable without rendering
 * React (see `test/stage5-regressions.test.mjs`).
 */
export function sanitizeHeroLeadCopy(raw: string, locale: Locale): string {
  const fallback = t(ui.heroLeadFallback, locale);
  const trimmed = stripPieceCounterMentions(
    stripParallelImportMentions(raw),
  ).trim();
  if (trimmed === "") return fallback;
  // Same gates as `sanitizeFramingCopy`, pointed at the HEADLINE fallback:
  //  - a competitor / showroom price comparison (TRUST-02),
  //  - a residual piece counter, or provenance wording the surgical strip
  //    could not resolve (DROP-01 / TRUST-03),
  //  - a sentence edge left dangling by that strip ("of 16", "and").
  if (hasCompetitorComparison(trimmed)) return fallback;
  if (hasPieceCounterMentions(trimmed)) return fallback;
  if (/parallel[\s-]*import|平行進口/i.test(trimmed)) return fallback;
  if (DANGLING_EDGE_CONNECTOR.test(trimmed)) return fallback;
  if (!/[\p{L}\p{N}]/u.test(trimmed)) return fallback;
  return trimmed;
}

/**
 * The Hero headline resolved for rendering.
 *
 * ADMIN-01: operator copy renders VERBATIM (no word/character cap — that cap
 * made the Site Copy Studio a dead-end control), after the shared safety gate
 * above. `app/[lang]/page.tsx` already sanitises + interpolates the value, so
 * this is the belt-and-braces second pass for any caller that hands us raw copy.
 */
export function conciseHeroSlogan(raw: string, locale: Locale): string {
  return sanitizeHeroLeadCopy(raw, locale);
}

/**
 * zh-HK line-break contract: the shipped headline is two editorial clauses
 * joined by a middot (`丹麥建築光影 · 香港現貨典藏`). A CJK run offers a
 * line-break opportunity between EVERY ideograph, so at 390x844 the browser
 * happily split `現貨` into `現` / `貨典藏` — a broken word, not a wrapped
 * clause. Splitting on the separator and rendering each clause as its own
 * `inline-block` makes the clause the smallest breakable unit, so the browser
 * may only break at the ` · ` seam and each clause stays whole from 320px up
 * to the laptop fold.
 *
 * Returns a single-element array when there is no separator (the EN headline
 * has none), so the shipped English markup is left byte-identical.
 */
export function heroSloganClauses(slogan: string): string[] {
  const clauses = slogan
    // An operator can force an editorial line break with a newline in the
    // studio textarea, and the shipped zh-HK default uses the ` · ` seam.
    .split(/\r?\n/)
    .flatMap((line) => line.split(/\s*·\s*/))
    .map((clause) => clause.trim())
    .filter(Boolean);
  return clauses.length > 0 ? clauses : [slogan];
}

/**
 * Formats product display title in the chosen locale.
 */
export function formatProductTitle(
  model: string,
  modelAlt: string | undefined,
  colourway: string | undefined,
  locale: Locale,
): string {
  const base = isCjk(locale) && modelAlt ? modelAlt : model;
  if (!colourway || colourway.trim() === "") return base;
  return isCjk(locale) ? `${base}（${colourway}）` : `${base} (${colourway})`;
}

/**
 * LANG-01 spec localisation: `products.design_year` is free text the operator
 * types in English (`1931 / 2026 Collector Issue`). A zh-HK visitor must not
 * read an English sentence fragment in the middle of a Chinese spec grid, so
 * the descriptive part is translated at RENDER time — the stored value is never
 * rewritten, so the operator studio and the CSV export keep one source of
 * truth (DATA-02).
 *
 * Pure and deterministic: same input + locale always yields the same output.
 */
const DESIGN_YEAR_ZH_PHRASES: Array<[RegExp, string]> = [
  [/collector'?s?\s+(?:issue|edition)/gi, "限量珍藏版"],
  [/limited\s+(?:issue|edition)/gi, "限量版"],
  [/anniversary\s+issue/gi, "週年紀念版"],
  [/[\s-]+edition/gi, "版本"],
];

export function formatDesignYear(raw: string, locale: Locale): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "" || !isCjk(locale)) return trimmed;
  let out = trimmed;
  for (const [pattern, replacement] of DESIGN_YEAR_ZH_PHRASES) {
    out = out.replace(pattern, replacement);
  }
  return out
    .replace(/\s*\/\s*/g, " / ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * LANG-01 spec localisation for `products.light_source`, the same render-time
 * rule as [`formatDesignYear`]. Operator-entered English descriptors
 * (`Integrated Warm LED`, `Stepless / 3-Step Dimmer`, `Hand-Blown Triple Opal
 * Glass`) are translated for zh-HK while the numeric/factual parts (Kelvin
 * temperature, wattage, lamp cap `E14`) pass through untouched.
 *
 * Phrase order matters: the longest descriptor must be replaced before its
 * shorter prefix (`Integrated Warm LED` before `Integrated LED`, `Triple Opal
 * Glass` before `Opal Glass`).
 */
const LIGHT_SOURCE_ZH_PHRASES: Array<[RegExp, string]> = [
  [/integrated\s+warm\s+led/gi, "內置暖白光 LED"],
  [/integrated\s+led/gi, "內置暖白光 LED"],
  [/four-layer\s+dusty\s+terracotta\s+opal\s+glass/gi, "四層手工吹製赤陶色蛋白石玻璃"],
  [/hand-blown\s+triple\s+opal\s+glass/gi, "三層手工吹製蛋白石玻璃"],
  [/hand-blown\s+opal\s+glass/gi, "手工吹製蛋白石玻璃"],
  [/warm\s+white/gi, "暖白光"],
  [/stepless\s*\/\s*3-step\s+(?:touch\s+)?dimmer/gi, "無段 / 三段式觸控調光"],
  [/stepless\s+dimmer/gi, "無段調光"],
  [/3-step\s+(?:touch\s+)?dimmer/gi, "三段式觸控調光"],
  [/opal\s+glass/gi, "蛋白石玻璃"],
  [/[a-z]+\s+finish/gi, "表面處理"],
];

/** A standalone colour-temperature segment (`2700K`, `5500 K`). */
const KELVIN_SEGMENT = /^\d{4}\s*K$/i;

export function formatLightSource(raw: string, locale: Locale): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "" || !isCjk(locale)) return trimmed;

  let translated = trimmed;
  for (const [pattern, replacement] of LIGHT_SOURCE_ZH_PHRASES) {
    translated = translated.replace(pattern, replacement);
  }

  const segments = translated
    .split(/\s*·\s*/u)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "");

  // `Integrated Warm LED · 2700K · …` reads as one clause in Chinese: the
  // Kelvin temperature leads and the emitter follows it (`2700K 內置暖白光 LED`).
  if (
    segments.length >= 2 &&
    KELVIN_SEGMENT.test(segments[1]!) &&
    /LED$/.test(segments[0]!)
  ) {
    segments.splice(0, 2, `${segments[1]} ${segments[0]}`);
  }

  return segments.join(" · ");
}

/**
 * Interpolates {brand}, {pieces}, and {subject} placeholders in site copy.
 */
export function interpolateCopy(
  template: string,
  vars: { brand: string; pieces?: number | string; subject?: string },
): string {
  let out = template.split("{brand}").join(vars.brand);
  if (vars.pieces !== undefined) {
    out = out.split("{pieces}").join(String(vars.pieces));
  }
  if (vars.subject !== undefined) {
    out = out.split("{subject}").join(vars.subject);
  }
  return out;
}

/**
 * Builds a validated WhatsApp wa.me link, or null if no valid number is configured.
 */
export function buildWhatsAppUrl(
  rawNumber: string | null | undefined,
  message: string,
): string | null {
  if (!rawNumber) return null;
  const digits = rawNumber.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}
