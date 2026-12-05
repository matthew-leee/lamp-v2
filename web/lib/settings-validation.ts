/**
 * Save-time format validation for admin settings (findings G23).
 *
 * Pure, dependency-free rules shared by the `/admin/api/settings/[key]` route
 * and the unit tests. An EMPTY value always passes: it means "clear this
 * setting" (the `off` action / `revert` path); only NON-EMPTY values are
 * format-checked, so a malformed analytics ID, phone number or URL can never
 * reach the live storefront configuration.
 */

import { isCleanSocialHandle } from "./format.ts";

export interface SettingValueRule {
  hint: string;
  /** Format check for ONE non-empty, trimmed value. */
  isValid: (value: string) => boolean;
}

/**
 * Human phone formatting (spaces, dashes) is free-form; the DIGITS are not:
 * after stripping spaces/dashes the value must be 7–15 actual digits with an
 * optional `+` prefix (E.164-ish). Parentheses, letters and 6- or 16-digit
 * strings never pass.
 */
function isValidWhatsAppNumber(value: string): boolean {
  return /^\+?[0-9]{7,15}$/.test(value.replace(/[\s-]/g, ""));
}

/**
 * A real, absolute web URL: `new URL` must parse the value AND it must speak
 * `http:`/`https:` with a non-empty hostname — `javascript:`, `data:`,
 * schemeless text and host-less strings never pass.
 */
function isValidSiteUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname !== ""
    );
  } catch {
    return false;
  }
}

/**
 * Brand logo (ENV-01): either an UPLOADED asset under the site's own public
 * tree (`/uploads/brand-logo.png`, as produced by `/admin/api/upload`) or an
 * absolute http(s) URL. Protocol-relative (`//evil.example/x.png`), `data:`,
 * `javascript:` and bare filenames are all refused so the header `<img src>`
 * can never be pointed at a foreign scheme.
 */
function isValidBrandLogoUrl(value: string): boolean {
  if (value.startsWith("/")) {
    if (value.startsWith("//")) return false;
    // Whitespace, angle brackets and quotes would break out of the attribute
    // (or the surrounding markup) once the URL is rendered.
    return !/[\s<>"'`\\]/.test(value);
  }
  // An absolute http(s) URL with an EXPLICIT authority: the WHATWG parser turns
  // the typo `http:///logo.png` into host `logo.png`, which is not what the
  // operator meant, so the authority is checked on the raw string as well.
  if (!/^https?:\/\//i.test(value)) return false;
  if (value.replace(/^https?:\/\//i, "").startsWith("/")) return false;
  return isValidSiteUrl(value);
}

/**
 * Email format check shared by the settings form and both checkout forms.
 *
 * Deliberately stricter than the HTML `type="email"` algorithm, which accepts a
 * dotless domain (`a@com`) and would happily let a typo through to the receipt
 * address. The rules are:
 *  - one `@`, a non-empty local part that neither starts nor ends with `.` and
 *    contains no `..`;
 *  - a dotted domain with no empty label and no label starting/ending with `-`;
 *  - a final TLD of at least two ASCII letters.
 */
export function isValidEmailAddress(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "" || /\s/.test(trimmed)) return false;

  const at = trimmed.indexOf("@");
  if (at <= 0 || at !== trimmed.lastIndexOf("@")) return false;

  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return false;
  }

  if (domain.includes("..")) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (label === "") return false;
    if (label.startsWith("-") || label.endsWith("-")) return false;
    if (!/^[A-Za-z0-9-]+$/.test(label)) return false;
  }

  const tld = labels[labels.length - 1] ?? "";
  return /^[A-Za-z]{2,}$/.test(tld);
}

/**
 * Hong Kong mobile/landline format check shared by the settings form and both
 * checkout forms.
 *
 * Human formatting (spaces, dashes, parentheses) is free-form; the NUMBERS are
 * not. After stripping that formatting and an optional `+852` / `852` country
 * prefix, exactly 8 digits remain and the first one is 2–9 (Hong Kong numbers
 * never start with 0 or 1). `a`, `12345`, `12345678` and `01234567` all fail.
 */
export function isValidHkPhoneNumber(value: string): boolean {
  const compact = value.trim().replace(/[\s\-()]/g, "");
  if (compact === "") return false;

  let local = compact;
  if (local.startsWith("+852")) {
    local = local.slice(4);
  } else if (/^852\d{8}$/.test(local)) {
    // Only strip a bare `852` when doing so leaves exactly eight digits, so a
    // genuine `8523 4567` landline keeps its leading 8.
    local = local.slice(3);
  }

  return /^[2-9]\d{7}$/.test(local);
}

/**
 * Social channels accept EITHER a full http(s) profile URL or a clean handle —
 * the contact page turns a handle into the canonical profile link. The handle
 * rule itself lives in `format.ts` so the save-time check and the rendered link
 * can never drift apart.
 */
function isValidSocialChannelValue(value: string): boolean {
  return isValidSiteUrl(value) || isCleanSocialHandle(value);
}

/**
 * Stripe commission percentage (PAY-FEE-01): a non-negative decimal with at
 * most two decimal places, between 0 and 50 inclusive. `3.4`, `3.40` and `0`
 * pass; `-1`, `3.456`, `abc` and `51` do not.
 */
function isValidStripeFeePercent(value: string): boolean {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return false;
  const [wholePart = "0", fracPart = ""] = value.split(".");
  const whole = Number.parseInt(wholePart, 10);
  const frac = Number.parseInt(fracPart.padEnd(2, "0") || "0", 10);
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) return false;
  const hundredths = whole * 100 + frac;
  return hundredths >= 0 && hundredths <= 5000;
}

/**
 * Stripe fixed per-charge fee expressed in dollars (PAY-FEE-01): a
 * non-negative decimal with at most two decimal places, between 0 and 10,000
 * inclusive. `2.35`, `2.3` and `0` pass; `-1`, `2.345` and `10000.01` do not.
 */
function isValidStripeFeeFixed(value: string): boolean {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return false;
  const [wholePart = "0", fracPart = ""] = value.split(".");
  const whole = Number.parseInt(wholePart, 10);
  const frac = Number.parseInt(fracPart.padEnd(2, "0") || "0", 10);
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) return false;
  const cents = whole * 100 + frac;
  return cents >= 0 && cents <= 1_000_000;
}

export const SETTING_VALUE_RULES: Record<string, SettingValueRule> = {
  "brand.logo_url": {
    hint: "must be an uploaded /path/to/logo.png or an absolute http(s) URL",
    isValid: isValidBrandLogoUrl,
  },
  "brand.logo_dark_url": {
    hint: "must be an uploaded /path/to/logo.png or an absolute http(s) URL",
    isValid: isValidBrandLogoUrl,
  },
  "brand.footer_logo_url": {
    hint: "must be an uploaded /path/to/logo.png or an absolute http(s) URL",
    isValid: isValidBrandLogoUrl,
  },
  "brand.footer_logo_dark_url": {
    hint: "must be an uploaded /path/to/logo.png or an absolute http(s) URL",
    isValid: isValidBrandLogoUrl,
  },
  "brand.favicon_url": {
    hint: "must be an uploaded /path/to/logo.png or an absolute http(s) URL",
    isValid: isValidBrandLogoUrl,
  },
  "analytics.ga_measurement_id": {
    hint: "must be a GA4 Measurement ID like G-XXXXXXXXXX",
    isValid: (value) => /^G-[A-Z0-9]{4,12}$/.test(value),
  },
  "contact.whatsapp": {
    hint: "must contain 7–15 digits (spaces and dashes allowed), optionally starting with +",
    isValid: isValidWhatsAppNumber,
  },
  "contact.email": {
    hint: "must be an email address like hello@example.com",
    isValid: isValidEmailAddress,
  },
  "contact.facebook": {
    hint: "must be a facebook.com profile URL or a clean handle",
    isValid: isValidSocialChannelValue,
  },
  "contact.instagram": {
    hint: "must be an instagram.com profile URL or a clean handle",
    isValid: isValidSocialChannelValue,
  },
  "contact.carousell": {
    hint: "must be a carousell.com profile URL or a clean handle",
    isValid: isValidSocialChannelValue,
  },
  "site.url": {
    hint: "must be an absolute http(s) URL like https://shop.example.com",
    isValid: isValidSiteUrl,
  },
  "payment.stripe_fee_percent": {
    hint: "must be a non-negative percentage between 0 and 50 with at most two decimal places (e.g. 3.4)",
    isValid: isValidStripeFeePercent,
  },
  "payment.stripe_fee_fixed": {
    hint: "must be a non-negative amount between 0 and 10000 with at most two decimal places (e.g. 2.35)",
    isValid: isValidStripeFeeFixed,
  },
  // CARD-TOGGLE-01: the operator-facing Card (Stripe) on/off switch. An EMPTY
  // value is the documented "Turn OFF" state (Card greyed out, FPS only), so
  // only a non-empty value is format-checked here. Strict boolean only: `1`,
  // `0`, `yes`, `no`, `on`, `off` would otherwise be ambiguous to the Rust
  // config parser and could silently re-enable Card checkout.
  "payment.card_enabled": {
    hint: "must be true or false (or empty to disable)",
    isValid: (value) => /^(true|false)$/i.test(value),
  },
  "stage.lit_chrome_enabled": {
    hint: "must be true or false (or empty to disable)",
    isValid: (value) => /^(true|false)$/i.test(value),
  },
};

export type SettingValueVerdict = { ok: true } | { ok: false; error: string };

export function validateSettingValue(
  key: string,
  value: string,
): SettingValueVerdict {
  const rule = SETTING_VALUE_RULES[key];
  if (!rule) return { ok: true };
  const trimmed = value.trim();
  // Empty = "clear the override"; never block reverting to the default.
  if (trimmed === "") return { ok: true };
  if (!rule.isValid(trimmed)) {
    return {
      ok: false,
      error: `Invalid format for ${key}: value ${rule.hint}.`,
    };
  }
  return { ok: true };
}
