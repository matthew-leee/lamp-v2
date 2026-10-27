import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { loadStorefrontData } from "@/lib/api";
import {
  buildSocialProfileUrl,
  buildWhatsAppUrl,
  socialProfileHandle,
  type SocialPlatform,
} from "@/lib/format";
import { isValidEmailAddress } from "@/lib/settings-validation";
import { htmlLang, isLocale, t, ui, type BilingualText, type Locale } from "@/lib/i18n";

export const dynamic = "force-dynamic";

interface ContactChannel {
  key: string;
  label: string;
  /** Human-readable value shown on the card, or "" when unconfigured/unusable. */
  value: string;
  /** Clickable target; `null` renders the localized fallback copy instead. */
  href: string | null;
  /** Opens off-site (social / WhatsApp) — `mailto:` never does. */
  external: boolean;
  cta: BilingualText;
}

/**
 * CON-01 — Dedicated Contact page.
 *
 * Every channel is resolved from the live `SiteConfig`, so an operator saving
 * `contact.facebook` / `contact.instagram` / `contact.carousell` /
 * `contact.whatsapp` / `contact.email` in the settings studio appears here on
 * the next request with zero deploy. A channel that is not configured (or whose
 * stored value cannot be turned into a safe link) renders calm bilingual
 * fallback copy — never a blank card and never a dead or foreign-scheme href.
 *
 * LANG-01: the route renders EXACTLY one locale — every string below is
 * resolved through `t(...)` or a `lang`-selected branch, with no bilingual
 * cross-fallback.
 */
function resolveChannels(
  locale: Locale,
  config: {
    contactEmail: string | null;
    facebookUrl: string | null;
    instagramUrl: string | null;
    carousellUrl: string | null;
    whatsappNumber: string | null;
  },
): ContactChannel[] {
  const social = (
    key: SocialPlatform,
    label: BilingualText,
    raw: string | null,
  ): ContactChannel => {
    const href = buildSocialProfileUrl(key, raw);
    return {
      key,
      label: t(label, locale),
      // A value is only shown when it produced a real link: a stored value that
      // could not be turned into a safe URL falls back to the "not published"
      // copy instead of teasing a profile the visitor cannot open.
      value: href ? socialProfileHandle(raw) : "",
      href,
      external: true,
      cta: ui.contactOpenProfile,
    };
  };

  const email = (config.contactEmail ?? "").trim();
  const emailValid = isValidEmailAddress(email);
  const whatsappHref = buildWhatsAppUrl(
    config.whatsappNumber,
    t(ui.contactWhatsappMessage, locale),
  );

  return [
    social("facebook", ui.contactFacebook, config.facebookUrl),
    social("instagram", ui.contactInstagram, config.instagramUrl),
    social("carousell", ui.contactCarousell, config.carousellUrl),
    {
      key: "whatsapp",
      label: t(ui.contactWhatsapp, locale),
      value: whatsappHref ? (config.whatsappNumber ?? "").trim() : "",
      href: whatsappHref,
      external: true,
      cta: ui.contactOpenWhatsapp,
    },
    {
      key: "email",
      label: t(ui.contactEmail, locale),
      value: emailValid ? email : "",
      href: emailValid ? `mailto:${email}` : null,
      external: false,
      cta: ui.contactComposeEmail,
    },
  ];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ lang: string }>;
}): Promise<Metadata> {
  const { lang } = await params;
  const locale: Locale = isLocale(lang) ? lang : "en";
  const { config } = await loadStorefrontData();
  const displayBrand =
    config.brandName.trim() !== ""
      ? config.brandName
      : t(ui.defaultExhibitionTitle, locale);
  return {
    title: `${t(ui.navContact, locale)} | ${displayBrand}`,
    description: t(ui.contactIntro, locale),
    alternates: {
      canonical: `${config.siteUrl}/${locale}/contact`,
      languages: {
        en: `${config.siteUrl}/en/contact`,
        "zh-Hant-HK": `${config.siteUrl}/zh-HK/contact`,
        "x-default": `${config.siteUrl}/en/contact`,
      },
    },
  };
}

export default async function ContactPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  if (!isLocale(lang)) notFound();
  const locale: Locale = lang;

  const { config } = await loadStorefrontData();
  const channels = resolveChannels(locale, config);
  const unsetLabel = t(ui.contactUnset, locale);

  return (
    <div className="mx-auto max-w-5xl px-5 pb-24 pt-10 sm:px-10 sm:pt-14">
      <header className="border-b border-[var(--border-hairline)] pb-8">
        <p className="text-[11px] tracking-[0.22em] uppercase text-[var(--color-glow)]">
          {t(ui.contactEyebrow, locale)}
        </p>
        <h1
          lang={htmlLang[locale]}
          className="mt-2 font-display text-[clamp(1.85rem,3.4vw+0.85rem,2.9rem)] leading-[1.15] text-[var(--text-primary)]"
        >
          {t(ui.navContact, locale)}
        </h1>
        <p
          lang={htmlLang[locale]}
          className="mt-3 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]"
        >
          {t(ui.contactIntro, locale)}
        </p>
      </header>

      {/* Mobile-first: one column of full-width cards; two columns from `sm`.
          No fixed inline widths, so a 320px phone never scrolls sideways and
          every configured channel keeps a >= 44px action button. */}
      <ul className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2">
        {channels.map((channel) => (
          <li
            key={channel.key}
            className="card-exhibition flex min-w-0 flex-col justify-between gap-4 p-5 sm:p-6"
          >
            <div className="min-w-0">
              <p className="text-[11px] tracking-[0.2em] uppercase text-[var(--text-secondary)]">
                {channel.label}
              </p>
              <p
                lang={htmlLang[locale]}
                className={`mt-2 text-sm leading-relaxed break-words ${
                  channel.value === ""
                    ? "text-[var(--text-secondary)]"
                    : "text-[var(--text-primary)]"
                }`}
              >
                {channel.value === "" ? unsetLabel : channel.value}
              </p>
            </div>

            {channel.href !== null && (
              <a
                href={channel.href}
                // Three cards share the same visible CTA copy, so the channel
                // name is part of the accessible name.
                aria-label={`${channel.label}: ${t(channel.cta, locale)}`}
                {...(channel.external
                  ? { target: "_blank", rel: "noopener noreferrer" }
                  : {})}
                className="inline-flex min-h-11 w-full items-center justify-center border border-[var(--border-strong)] bg-[var(--text-primary)] px-4 py-3 text-center text-xs font-medium tracking-[0.16em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90"
              >
                {t(channel.cta, locale)}
                {channel.external ? " ↗" : ""}
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
