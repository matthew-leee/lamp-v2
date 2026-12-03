"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useStorefront } from "./storefront-context";
import LampStage from "./lamp-stage";
import type { CatalogueProduct } from "@/lib/api";
import { buildWhatsAppUrl, formatDesignYear, formatMoney, formatProductTitle } from "@/lib/format";
import { isValidEmailAddress } from "@/lib/settings-validation";
import { htmlLang, t, ui, type Locale } from "@/lib/i18n";

interface ReservationFormClientProps {
  lang: Locale;
  product: CatalogueProduct;
  currency: string;
  whatsappNumber: string | null;
}

type PreferredContact = "whatsapp" | "email" | "phone";
type ConfirmedReservation = {
  request_code: string;
  product_title: string;
  quantity: number;
  client_email_sent?: boolean;
  customer_email?: string;
};

function isPhoneSafe(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "") return true;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 6) return false;
  return /^[\d\s\-+().]+$/.test(trimmed);
}

export default function ReservationFormClient({
  lang,
  product,
  currency,
  whatsappNumber,
}: ReservationFormClientProps) {
  const { lit } = useStorefront();
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [preferredContact, setPreferredContact] = useState<PreferredContact | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState("");
  const [website, setWebsite] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<ConfirmedReservation | null>(null);
  const confirmHeadingRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    if (!confirmed) return;
    window.scrollTo({ top: 0, behavior: "auto" });
    confirmHeadingRef.current?.focus({ preventScroll: true });
  }, [confirmed]);

  const localeCopy = product.content[lang] ?? {};
  const title = formatProductTitle(
    product.model,
    localeCopy.model_alt,
    localeCopy.colourway,
    lang,
  );
  const creditLine = [product.brand, product.designer, formatDesignYear(product.design_year, lang)]
    .filter(Boolean)
    .join(" · ");

  const togglePreferred = (value: PreferredContact) => {
    setPreferredContact((prev) => (prev === value ? null : value));
  };

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);

    if (customerName.trim() === "") {
      setErrorMsg(t(ui.reserveErrorName, lang));
      return;
    }
    const emailTrimmed = customerEmail.trim();
    const phoneTrimmed = customerPhone.trim();
    if (emailTrimmed === "" && phoneTrimmed === "") {
      setErrorMsg(t(ui.reserveErrorContact, lang));
      return;
    }
    if (emailTrimmed !== "" && !isValidEmailAddress(emailTrimmed)) {
      setErrorMsg(t(ui.reserveErrorEmail, lang));
      return;
    }
    if (phoneTrimmed !== "" && !isPhoneSafe(phoneTrimmed)) {
      setErrorMsg(t(ui.reserveErrorPhone, lang));
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/reservations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          product_slug: product.slug,
          quantity,
          locale: lang,
          customer_name: customerName.trim(),
          customer_email: emailTrimmed,
          customer_phone: phoneTrimmed,
          preferred_contact: preferredContact ?? "",
          notes: notes.trim(),
          website,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        request_code?: string;
        product_title?: string;
        quantity?: number;
        client_email_sent?: boolean;
      };
      if (!res.ok || !data.request_code) {
        // LANG-01: never render the English-only server `error` string.
        // Map HTTP status to the localized UI copy instead.
        if (res.status === 429) {
          setErrorMsg(t(ui.reserveErrorRateLimited, lang));
        } else if (res.status === 404) {
          setErrorMsg(t(ui.reserveErrorNotFound, lang));
        } else if (res.status === 400) {
          setErrorMsg(t(ui.reserveErrorInvalid, lang));
        } else {
          setErrorMsg(t(ui.reserveErrorServer, lang));
        }
        return;
      }
      setConfirmed({
        request_code: String(data.request_code),
        product_title: String(data.product_title ?? title),
        quantity: Number(data.quantity ?? quantity),
        client_email_sent: data.client_email_sent === true,
        customer_email: emailTrimmed,
      });
    } catch {
      setErrorMsg(t(ui.reserveErrorServer, lang));
    } finally {
      setSubmitting(false);
    }
  }

  if (confirmed) {
    const conciergeMessage =
      lang === "zh-HK"
        ? `你好，我剛提交了預訂申請 ${confirmed.request_code}（${confirmed.product_title} × ${confirmed.quantity}）。`
        : `Hello, I just submitted reservation request ${confirmed.request_code} for ${confirmed.product_title} × ${confirmed.quantity}.`;
    const conciergeHref = buildWhatsAppUrl(whatsappNumber, conciergeMessage);
    return (
      <div className="mx-auto max-w-3xl px-5 pb-24 pt-10 sm:px-10 sm:pt-14">
        <div className="card-exhibition min-w-0 p-6 sm:p-8">
          <p className="text-[11px] tracking-[0.22em] uppercase text-[var(--color-glow)]">
            {t(ui.reserveEyebrow, lang)}
          </p>
          <h1 ref={confirmHeadingRef} tabIndex={-1} lang={htmlLang[lang]} className="mt-2 font-display text-3xl text-[var(--text-primary)] focus:outline-none">
            {t(ui.reserveConfirmHeading, lang)}
          </h1>
          <p lang={htmlLang[lang]} className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">
            {t(ui.reserveConfirmCopy, lang)}
          </p>

          <div className="mt-6 border border-[var(--border-hairline)] bg-[var(--surface-card)] p-5">
            <p className="text-[11px] tracking-[0.22em] uppercase text-[var(--text-secondary)]">
              {t(ui.reserveReferenceCode, lang)}
            </p>
            <p className="mt-2 font-mono tabular-nums break-all text-2xl text-[var(--text-primary)]">
              {confirmed.request_code}
            </p>
            <dl className="mt-4 space-y-2 text-sm">
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-[var(--text-secondary)]">{t(ui.reserveQuantity, lang)}</dt>
                <dd className="tabular-nums font-medium">{confirmed.quantity}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-[var(--text-secondary)]">{t(ui.reservePieceLabel, lang)}</dt>
                <dd lang={htmlLang[lang]} className="font-medium break-words text-right">{confirmed.product_title}</dd>
              </div>
            </dl>
          </div>

          {confirmed.client_email_sent && (
            <p lang={htmlLang[lang]} className="mt-4 text-xs leading-relaxed text-[var(--text-secondary)]">
              {t(ui.reserveEmailSent, lang)}
            </p>
          )}

          <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            {conciergeHref && (
              <a
                href={conciergeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center justify-center bg-[var(--text-primary)] px-4 py-2.5 text-xs font-medium tracking-[0.18em] uppercase whitespace-nowrap text-[var(--surface-page)]"
              >
                {t(ui.reserveConciergeCta, lang)}
              </a>
            )}
            <Link
              href={`/${lang}/products/${product.slug}`}
              className="inline-flex min-h-11 items-center justify-center border border-[var(--border-hairline)] px-4 py-2.5 text-xs tracking-[0.18em] uppercase whitespace-nowrap text-[var(--text-primary)]"
            >
              {t(ui.reserveBackToPiece, lang)}
            </Link>
            <Link
              href={`/${lang}#collection`}
              className="inline-flex min-h-11 items-center justify-center border border-[var(--border-hairline)] px-4 py-2.5 text-xs tracking-[0.18em] uppercase whitespace-nowrap text-[var(--text-primary)]"
            >
              {t(ui.reserveBackToCollection, lang)}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-5 pb-24 pt-10 sm:px-10 sm:pt-14">
      <header className="border-b border-[var(--border-hairline)] pb-8">
        <p className="text-[11px] tracking-[0.22em] uppercase text-[var(--color-glow)]">
          {t(ui.reserveEyebrow, lang)}
        </p>
        <h1 lang={htmlLang[lang]} className="mt-2 font-display text-3xl text-[var(--text-primary)] sm:text-4xl">
          {t(ui.reserveHeading, lang)}
        </h1>
        <p lang={htmlLang[lang]} className="mt-3 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">
          {t(ui.reserveIntro, lang)}
        </p>
        <Link
          href={`/${lang}/products/${product.slug}`}
          className="mt-4 inline-flex min-h-11 items-center text-xs tracking-[0.16em] uppercase text-[var(--text-secondary)] underline underline-offset-4"
        >
          ← {t(ui.reserveBackToPiece, lang)}
        </Link>
      </header>

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <aside className="card-exhibition min-w-0 p-5 sm:p-6 lg:self-start">
          <LampStage
            hue={product.art_hue}
            variant={product.art_variant}
            lit={lit}
            imageDayUrl={product.image_day_url}
            imageLitUrl={product.image_lit_url}
            aspectClass="aspect-[4/3]"
            altText={title}
          />
          <span className="mt-4 inline-flex items-center gap-2 border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 py-1.5 text-xs">
            <span className="inline-block size-2 rounded-full border border-[var(--color-glow-ember)] bg-[var(--color-linen)]" />
            <span>{t(ui.stockReservation, lang)}</span>
          </span>
          {creditLine && (
            <p className="mt-3 text-[11px] tracking-[0.16em] uppercase text-[var(--text-secondary)]">{creditLine}</p>
          )}
          <h2 lang={htmlLang[lang]} className="mt-2 font-display text-xl leading-snug text-[var(--text-primary)]">
            {title}
          </h2>
          {product.dimensions && (
            <p lang={htmlLang[lang]} className="mt-2 text-sm text-[var(--text-secondary)] break-words">
              {product.dimensions}
            </p>
          )}
          <p className="tabular-nums mt-3 text-2xl font-semibold text-[var(--text-primary)]">
            {formatMoney(product.price_cents, currency)}
          </p>
        </aside>

        <form onSubmit={handleSubmit} className="min-w-0 space-y-5">
          {errorMsg && (
            <div role="alert" className="border-l-4 border-[var(--color-error)] bg-[var(--surface-card)] p-4 text-sm text-[var(--text-primary)]">
              {errorMsg}
            </div>
          )}

          <div className="flex flex-col gap-1">
            <label htmlFor="reserve-cust-name" className="text-xs text-[var(--text-secondary)]">
              {t(ui.reserveFieldName, lang)}
            </label>
            <input
              id="reserve-cust-name"
              type="text"
              required
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              className="min-h-11 border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 py-2 text-base sm:text-sm"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor="reserve-cust-email" className="text-xs text-[var(--text-secondary)]">
                {t(ui.reserveFieldEmail, lang)}
              </label>
              <input
                id="reserve-cust-email"
                type="email"
                value={customerEmail}
                onChange={(e) => setCustomerEmail(e.target.value)}
                className="min-h-11 border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 py-2 text-base sm:text-sm"
              />
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor="reserve-cust-phone" className="text-xs text-[var(--text-secondary)]">
                {t(ui.reserveFieldPhone, lang)}
              </label>
              <input
                id="reserve-cust-phone"
                type="tel"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                className="min-h-11 border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 py-2 text-base sm:text-sm"
              />
            </div>
          </div>
          <p lang={htmlLang[lang]} className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {t(ui.reserveFieldNote, lang)}
          </p>

          <fieldset>
            <legend className="text-xs text-[var(--text-secondary)]">
              {t(ui.reservePreferredContact, lang)}
            </legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {(
                [
                  ["whatsapp", ui.reserveContactWhatsApp],
                  ["email", ui.reserveContactEmail],
                  ["phone", ui.reserveContactPhone],
                ] as Array<[PreferredContact, typeof ui.reserveContactWhatsApp]>
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={preferredContact === value}
                  onClick={() => togglePreferred(value)}
                  className={`inline-flex min-h-11 items-center border px-4 py-2 text-xs tracking-[0.12em] uppercase ${
                    preferredContact === value
                      ? "border-[var(--color-glow)] bg-[var(--text-primary)] text-[var(--surface-page)]"
                      : "border-[var(--border-hairline)] text-[var(--text-secondary)]"
                  }`}
                >
                  {t(label, lang)}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="flex flex-col gap-1">
            <label htmlFor="reserve-quantity" className="text-xs text-[var(--text-secondary)]">
              {t(ui.reserveQuantity, lang)}
            </label>
            <div className="flex items-center border border-[var(--border-hairline)] bg-[var(--surface-card)] w-max">
              <button
                type="button"
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                className="min-h-11 min-w-11 px-3.5 py-3 text-sm hover:bg-[var(--surface-elevated)]"
                aria-label={lang === "zh-HK" ? "減少數量" : "Decrease quantity"}
              >
                −
              </button>
              <input
                id="reserve-quantity"
                type="number"
                min={1}
                max={20}
                value={quantity}
                onChange={(e) => {
                  const next = Number.parseInt(e.target.value, 10);
                  if (Number.isFinite(next)) setQuantity(Math.min(20, Math.max(1, next)));
                }}
                className="tabular-nums min-h-11 w-16 border-x border-[var(--border-hairline)] bg-[var(--surface-page)] px-2 py-2 text-center text-base sm:text-sm"
              />
              <button
                type="button"
                onClick={() => setQuantity((q) => Math.min(20, q + 1))}
                className="min-h-11 min-w-11 px-3.5 py-3 text-sm hover:bg-[var(--surface-elevated)]"
                aria-label={lang === "zh-HK" ? "增加數量" : "Increase quantity"}
              >
                +
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="reserve-notes" className="text-xs text-[var(--text-secondary)]">
              {t(ui.reserveNotesLabel, lang)}
            </label>
            <textarea
              id="reserve-notes"
              rows={4}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t(ui.reserveNotesPlaceholder, lang)}
              className="border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 py-2 text-base sm:text-sm"
            />
          </div>

          <input
            name="website"
            type="text"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
            aria-hidden="true"
            tabIndex={-1}
            autoComplete="off"
            className="sr-only"
          />

          <button
            type="submit"
            disabled={submitting}
            className="min-h-12 w-full bg-[var(--text-primary)] py-4 text-xs font-semibold tracking-[0.22em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {submitting ? t(ui.reserveSubmitting, lang) : t(ui.reserveSubmit, lang)}
          </button>
        </form>
      </div>
    </div>
  );
}
