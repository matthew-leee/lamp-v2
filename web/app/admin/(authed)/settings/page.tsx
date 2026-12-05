import type { Metadata } from "next";
import { adminFetch, requireAdmin } from "@/lib/admin-auth";
import {
  DEFAULT_CARD_CHECKOUT_ENABLED,
  DEFAULT_LIT_CHROME_ENABLED,
  parseCardCheckoutEnabled,
  parseLitChromeEnabled,
} from "@/lib/format";
import AdminLogoUploadField from "@/components/admin-logo-upload-field";

export const metadata: Metadata = { title: "Company Settings" };
export const dynamic = "force-dynamic";

interface SettingDef {
  key: string;
  label: string;
  hint: string;
  envVar: string;
  required?: boolean;
  noOff?: boolean;
  uploadConfig?: {
    previewTone: "day" | "night" | "both";
    defaultTrimTransparent: boolean;
  };
}

const SETTING_DEFS: readonly SettingDef[] = [
  {
    key: "brand.name",
    label: "Brand Name (Latin Wordmark)",
    hint: "Primary brand name displayed in header, titles, and legal copy. Required.",
    envVar: "NEXT_PUBLIC_BRAND_NAME",
    required: true,
    noOff: true,
  },
  {
    key: "brand.name_native",
    label: "Brand Name (Native Chinese Wordmark)",
    hint: "Optional Traditional Chinese brand name shown on /zh-HK routes.",
    envVar: "NEXT_PUBLIC_BRAND_NAME_NATIVE",
  },
  {
    key: "brand.logo_url",
    label: "Header Logo — Daylight Mode",
    hint: "Dark/amber transparent PNG for the storefront header in Daylight mode. Paste an uploaded /uploads/... path or an absolute https:// URL, or upload directly below. Leave empty (or Turn OFF) to show the wordmark instead.",
    envVar: "NEXT_PUBLIC_BRAND_LOGO_URL",
    uploadConfig: { previewTone: "day", defaultTrimTransparent: true },
  },
  {
    key: "brand.logo_dark_url",
    label: "Header Logo — Nocturne Mode",
    hint: "Light/cream transparent PNG for the storefront header in Nocturne mode. Paste an uploaded /uploads/... path or an absolute https:// URL, or upload directly below. Leave empty to reuse the Daylight mark in both modes.",
    envVar: "NEXT_PUBLIC_BRAND_LOGO_DARK_URL",
    uploadConfig: { previewTone: "night", defaultTrimTransparent: true },
  },
  {
    key: "brand.footer_logo_url",
    label: "Footer Logo — Daylight Mode",
    hint: "Dark/amber transparent PNG for the storefront footer in Daylight mode. Paste an uploaded /uploads/... path or an absolute https:// URL, or upload directly below. Leave empty to keep the text lockup.",
    envVar: "NEXT_PUBLIC_BRAND_FOOTER_LOGO_URL",
    uploadConfig: { previewTone: "day", defaultTrimTransparent: true },
  },
  {
    key: "brand.footer_logo_dark_url",
    label: "Footer Logo — Nocturne Mode",
    hint: "Light/cream transparent PNG for the storefront footer in Nocturne mode. Paste an uploaded /uploads/... path or an absolute https:// URL, or upload directly below. Leave empty to reuse the Daylight footer mark in both modes.",
    envVar: "NEXT_PUBLIC_BRAND_FOOTER_LOGO_DARK_URL",
    uploadConfig: { previewTone: "night", defaultTrimTransparent: true },
  },
  {
    key: "brand.favicon_url",
    label: "Browser Tab Icon (Favicon)",
    hint: "Compact mini mark for the browser tab. Paste an uploaded /uploads/... path or an absolute https:// URL, or upload directly below. Leave empty to keep the built-in fallback icon.",
    envVar: "NEXT_PUBLIC_BRAND_FAVICON_URL",
    uploadConfig: { previewTone: "both", defaultTrimTransparent: false },
  },
  {
    key: "site.url",
    label: "Canonical Site URL",
    hint: "Absolute public URL without trailing slash (used for SEO canonicals & email receipts). Required.",
    envVar: "NEXT_PUBLIC_SITE_URL",
    required: true,
    noOff: true,
  },
  {
    key: "currency",
    label: "Storefront Currency (ISO 4217)",
    hint: "3-letter uppercase currency code (e.g. HKD, USD, EUR).",
    envVar: "NEXT_PUBLIC_CURRENCY",
    noOff: true,
  },
  {
    key: "contact.whatsapp",
    label: "WhatsApp Concierge Number",
    hint: "International digits (e.g. 85291234567). Toggle OFF to hide WhatsApp buttons.",
    envVar: "NEXT_PUBLIC_WHATSAPP_NUMBER",
  },
  {
    key: "contact.email",
    label: "Notification / Concierge Email",
    hint: "Used on the Contact page AND as the operator notification email for reservation requests (e.g. hello@example.com). Falls back to OPERATOR_NOTIFY_EMAIL then SMTP_USER when unset. Toggle OFF to hide it.",
    envVar: "NEXT_PUBLIC_CONTACT_EMAIL",
  },
  {
    key: "contact.facebook",
    label: "Facebook Profile",
    hint: "Facebook profile URL or a clean handle (e.g. yourpage). Toggle OFF to hide this channel.",
    envVar: "NEXT_PUBLIC_FACEBOOK_URL",
  },
  {
    key: "contact.instagram",
    label: "Instagram Profile",
    hint: "Instagram profile URL or a clean handle (e.g. your.studio). Toggle OFF to hide this channel.",
    envVar: "NEXT_PUBLIC_INSTAGRAM_URL",
  },
  {
    key: "contact.carousell",
    label: "Carousell Profile",
    hint: "Carousell profile URL or a clean handle (e.g. yourshop). Toggle OFF to hide this channel.",
    envVar: "NEXT_PUBLIC_CAROUSELL_URL",
  },
  {
    key: "payment.fps_id",
    label: "Hong Kong FPS Merchant ID / Proxy",
    hint: "FPS Identifier, mobile number, or email displayed on HK FPS checkout instructions. Toggle OFF to clear.",
    envVar: "NEXT_PUBLIC_FPS_ID",
  },
  {
    key: "payment.fps_account_name",
    label: "Hong Kong FPS Account Name",
    hint: "Beneficiary account name displayed on HK FPS checkout instructions (defaults to Brand Name when unset).",
    envVar: "NEXT_PUBLIC_FPS_ACCOUNT_NAME",
  },
  {
    key: "payment.fps_qr_url",
    label: "Hong Kong FPS QR Code Image URL",
    hint: "Optional FPS QR Code image URL (or /uploads/... path) rendered on FPS checkout instructions.",
    envVar: "NEXT_PUBLIC_FPS_QR_URL",
  },
  // CARD-TOGGLE-01: the operator-facing on/off switch for Credit / Debit Card
  // (Stripe). "Turn OFF" stores an EMPTY override, which the storefront reads
  // as "grey Card out and enforce FPS-only" — not as "fall back to the env
  // default", so a grey-out can never be undone by a restart.
  {
    key: "payment.card_enabled",
    label: "Card (Stripe) Checkout Enabled",
    hint: "Controls whether Credit / Debit Card (Stripe) is selectable at checkout (true = enabled, false or Turn OFF = greyed out / FPS-only).",
    envVar: "NEXT_PUBLIC_CARD_CHECKOUT_ENABLED",
  },
  {
    key: "payment.stripe_fee_percent",
    label: "Stripe Card Commission (%)",
    hint: "Stripe commission rate transferred to card orders via true gross-up and rounded up to the nearest whole dollar (0–50, up to 2 decimals, default 3.4%). Toggle OFF (or set 0) to waive; Revert restores the default.",
    envVar: "NEXT_PUBLIC_STRIPE_FEE_PERCENT",
  },
  {
    key: "payment.stripe_fee_fixed",
    label: "Stripe Fixed Per-Charge Fee (HK$)",
    hint: "Fixed per-charge Stripe fee in dollars included in the true gross-up calculation (0–10000, up to 2 decimals, default 2.35). Toggle OFF (or set 0) to waive; Revert restores the default.",
    envVar: "NEXT_PUBLIC_STRIPE_FEE_FIXED",
  },
  {
    key: "analytics.ga_measurement_id",
    label: "Google Analytics 4 ID",
    hint: "GA4 Measurement ID (e.g. G-XXXXXXXXXX). Toggle OFF to disable analytics.",
    envVar: "NEXT_PUBLIC_GA_MEASUREMENT_ID",
  },
  {
    key: "analytics.gsc_verification",
    label: "Google Search Console Verification Token",
    hint: "Verification meta token. Toggle OFF to omit.",
    envVar: "NEXT_PUBLIC_GSC_VERIFICATION",
  },
  {
    key: "stage.lit_chrome_enabled",
    label: "Dark Mode Warm Glow & Kelvin Overlay",
    hint: "Controls the 2700K radial halo, warm gradient overlay on Hero and thumbnail photos, and the Kelvin badge in dark mode. Unchecked = clean lit photos (Daylight ↔ Nocturne photo swap stays active).",
    envVar: "NEXT_PUBLIC_LIT_CHROME_ENABLED",
  },
];

export default async function AdminSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  await requireAdmin();
  const { saved, error } = await searchParams;

  const { data } = await adminFetch("/api/settings");
  const overrides =
    typeof data === "object" && data !== null && !Array.isArray(data)
      ? (data as Record<string, string>)
      : {};

  return (
    <div className="max-w-4xl space-y-6">
      <div className="border-b border-[var(--border-hairline)] pb-5">
        <p className="text-[11px] tracking-[0.22em] uppercase text-[var(--color-glow)]">
          LIVE WHITE-LABEL CONFIGURATION (0-SECOND STOREFRONT SYNC)
        </p>
        <h1 className="mt-1 font-serif text-3xl">Company Settings</h1>
        <p className="mt-2 text-xs text-[var(--text-secondary)]">
          Every save immediately revalidates the storefront layout and pages
          with zero wait time.
        </p>
      </div>

      {saved && (
        <div
          role="status"
          className="border-l-4 border-[var(--color-glow)] bg-[var(--surface-card)] p-4 text-sm"
        >
          {saved}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="border-l-4 border-[var(--color-error)] bg-[var(--surface-card)] p-4 text-sm text-[var(--color-error)] font-medium"
        >
          {error}
        </div>
      )}

      <div className="space-y-4">
        {SETTING_DEFS.map((def) => {
          const hasOverride = def.key in overrides;
          const overrideVal = overrides[def.key] ?? "";
          const envVal = process.env[def.envVar]?.trim() ?? "";
          const isExplicitOff = hasOverride && overrideVal === "" && !def.noOff;
          const isCardToggle = def.key === "payment.card_enabled";
          const isLitChromeCheckbox = def.key === "stage.lit_chrome_enabled";
          // CARD-TOGGLE-01: the card switch is a boolean, so the effective
          // column speaks plainly ("true (Card Enabled)" / "OFF (Greyed Out —
          // FPS Only)") instead of echoing a raw `1`/`yes`/empty override.
          // An unset key means "shipped default" = enabled.
          const cardEnabledEffective = parseCardCheckoutEnabled(
            hasOverride ? overrideVal : envVal === "" ? null : envVal,
            DEFAULT_CARD_CHECKOUT_ENABLED,
          );
          const litChromeEnabledEffective = parseLitChromeEnabled(
            hasOverride ? overrideVal : envVal === "" ? null : envVal,
            DEFAULT_LIT_CHROME_ENABLED,
          );
          const currentEffective = isCardToggle
            ? cardEnabledEffective
              ? "true (Card Enabled)"
              : "OFF (Greyed Out — FPS Only)"
            : isLitChromeCheckbox
              ? litChromeEnabledEffective
                ? "ON (Warm Glow & Kelvin Overlay Enabled)"
                : "OFF (Clean Photo Stage — Lit Photo Swap Active)"
              : hasOverride
                ? isExplicitOff
                  ? "OFF (Explicitly Disabled)"
                  : overrideVal
                : envVal || (def.key === "currency" ? "HKD" : "(unset)");

          return (
            <form
              key={def.key}
              method="post"
              action={`/admin/api/settings/${def.key}`}
              suppressHydrationWarning
              className="card-exhibition space-y-3 p-5"
            >
              {/* Autofill (Chromium) stamps `__gcruniqueid` onto this form and
                  its input before hydration — see app/admin/layout.tsx. */}
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <label
                  htmlFor={`setting-${def.key}`}
                  className="font-serif text-lg"
                >
                  {def.label}{" "}
                  <code className="ml-1 font-mono text-xs text-[var(--text-secondary)]">
                    ({def.key})
                  </code>
                </label>
                {isCardToggle ? (
                  <span
                    className="inline-flex items-center border border-[var(--color-error)] bg-[var(--surface-elevated)] px-3 py-1 font-mono text-xs font-semibold text-[var(--text-primary)]"
                    role="status"
                  >
                    {cardEnabledEffective
                      ? "STATUS: ON (Card & FPS Enabled)"
                      : "STATUS: OFF (FPS-Only Mode — Card Greyed Out)"}
                  </span>
                ) : isLitChromeCheckbox ? (
                  <span
                    className="inline-flex items-center border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-1 font-mono text-xs font-semibold text-[var(--text-primary)]"
                    role="status"
                  >
                    {litChromeEnabledEffective
                      ? "STATUS: ON (Warm Glow & Kelvin Overlay Enabled)"
                      : "STATUS: OFF (Clean Photo Stage — Lit Photo Swap Active)"}
                  </span>
                ) : (
                  <span className="font-mono text-xs text-[var(--color-glow)]">
                    Effective: {currentEffective}
                  </span>
                )}
              </div>

              <p className="text-xs text-[var(--text-secondary)]">{def.hint}</p>

              {def.uploadConfig ? (
                <AdminLogoUploadField
                  id={`setting-${def.key}`}
                  settingKey={def.key}
                  label={def.label}
                  defaultValue={
                    hasOverride ? overrideVal : envVal ?? ""
                  }
                  previewTone={def.uploadConfig.previewTone}
                  defaultTrimTransparent={def.uploadConfig.defaultTrimTransparent}
                />
              ) : isLitChromeCheckbox ? (
                <label
                  htmlFor={`setting-${def.key}`}
                  className="flex min-h-11 cursor-pointer items-center gap-3 border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3.5 py-2.5 text-base sm:text-sm"
                >
                  <input
                    id={`setting-${def.key}`}
                    name="value"
                    type="checkbox"
                    value="true"
                    suppressHydrationWarning
                    defaultChecked={litChromeEnabledEffective}
                    className="size-5 shrink-0 text-base accent-[var(--color-glow)] sm:text-sm"
                  />
                  <span>
                    Enable warm glow halo, photo gradient overlay &amp; Kelvin
                    badge in dark mode
                  </span>
                </label>
              ) : (
                <input
                  id={`setting-${def.key}`}
                  name="value"
                  type="text"
                  suppressHydrationWarning
                  defaultValue={
                    hasOverride
                      ? overrideVal
                      : envVal ||
                        (def.key === "currency"
                          ? "HKD"
                          : isCardToggle
                            ? "true"
                            : "")
                  }
                  className="w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3.5 py-2 text-base sm:text-sm"
                />
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="submit"
                  name="action"
                  value="save"
                  className="min-h-11 bg-[var(--text-primary)] px-5 py-2 text-xs font-medium tracking-[0.16em] uppercase text-[var(--surface-page)]"
                >
                  Save Live Override
                </button>
                {isCardToggle ? (
                  cardEnabledEffective ? (
                    <button
                      type="submit"
                      name="action"
                      value="off"
                      className="min-h-11 border border-[var(--color-error)] bg-[var(--surface-elevated)] px-5 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-[var(--text-primary)]"
                    >
                      Turn OFF (FPS-Only Mode)
                    </button>
                  ) : (
                    <button
                      type="submit"
                      name="action"
                      value="on"
                      className="min-h-11 bg-[var(--color-glow)] px-5 py-2 text-xs font-semibold tracking-[0.16em] uppercase text-[var(--text-on-glow)]"
                    >
                      Turn ON (Enable Card Checkout)
                    </button>
                  )
                ) : (
                  !def.noOff &&
                  !isLitChromeCheckbox && (
                    <button
                      type="submit"
                      name="action"
                      value="off"
                      className="min-h-11 border border-[var(--border-hairline)] px-4 py-2 text-xs uppercase tracking-[0.14em] hover:border-[var(--color-error)]"
                    >
                      Turn OFF
                    </button>
                  )
                )}
                {hasOverride && (
                  <button
                    type="submit"
                    name="action"
                    value="revert"
                    className="min-h-11 border border-[var(--border-hairline)] px-4 py-2 text-xs uppercase tracking-[0.14em] text-[var(--text-secondary)]"
                  >
                    Revert to Env Default ({envVal || "unset"})
                  </button>
                )}
              </div>
            </form>
          );
        })}
      </div>
    </div>
  );
}
