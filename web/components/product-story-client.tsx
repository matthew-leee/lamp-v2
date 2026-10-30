"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useStorefront } from "./storefront-context";
import LampStage from "./lamp-stage";
import type { CatalogueProduct } from "@/lib/api";
import {
  buildWhatsAppUrl,
  computeStripeFeeCents,
  formatDesignYear,
  formatLightSource,
  formatMoney,
  formatProductTitle,
  stripParallelImportMentions,
} from "@/lib/format";
import {
  isValidEmailAddress,
  isValidHkPhoneNumber,
} from "@/lib/settings-validation";
import {
  clearPendingAttemptKey,
  getOrCreatePendingAttemptKey,
  hasPendingAttemptForSlug,
  pendingAttemptFingerprint,
  saveRecentOrder,
} from "@/lib/recent-order";
import {
  htmlLang,
  resolveLocaleSiteCopy,
  t,
  ui,
  type BilingualText,
  type Locale,
} from "@/lib/i18n";

function IntrinsicBilingualSpan({
  text,
  lang,
}: {
  text: BilingualText;
  lang: Locale;
}) {
  const otherLocale: Locale = lang === "en" ? "zh-HK" : "en";
  return (
    <span className="intrinsic-stack">
      <span>{t(text, lang)}</span>
      <span aria-hidden="true" className="intrinsic-ghost">
        {t(text, otherLocale)}
      </span>
    </span>
  );
}

interface ProductStoryClientProps {
  lang: Locale;
  product: CatalogueProduct;
  siblings: CatalogueProduct[];
  currency: string;
  whatsappNumber: string | null;
  copy: {
    enquiryMessage: string;
  };
}

export default function ProductStoryClient({
  lang,
  product,
  siblings,
  currency,
  whatsappNumber,
  copy,
}: ProductStoryClientProps) {
  const {
    lit,
    setLit,
    stockMap,
    addToBag,
    refreshStock,
    siteContent,
    stripeFeeBps,
    stripeFeeFixedCents,
  } = useStorefront();
  const router = useRouter();

  const [stageMode, setStageMode] = useState<"photo" | "scale">("photo");
  const [quantity, setQuantity] = useState<number>(1);
  const [expressCheckoutOpen, setExpressCheckoutOpen] = useState<boolean>(false);
  const [paymentMethod, setPaymentMethod] = useState<"card" | "fps">("card");
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showMobileStickyBar, setShowMobileStickyBar] = useState(false);
  const purchasePanelRef = useRef<HTMLDivElement | null>(null);

  // LANG-01: strictly locale-specific copy — a `zh-HK` route must NEVER
  // fall back to English product copy (a missing translation shows the
  // neutral model name instead of an English-only string).
  const localeCopy = product.content[lang] ?? {};
  const title = formatProductTitle(
    product.model,
    localeCopy.model_alt,
    localeCopy.colourway,
    lang,
  );
  // TRUST-03: legacy operator copy may still describe the goods as a parallel
  // import; that sentence is stripped before it can reach the page.
  const electricalCopy = stripParallelImportMentions(localeCopy.electrical ?? "");

  const stockInfo = stockMap?.[product.slug];
  const avail = stockInfo ? stockInfo.available : null;
  const isSoldOut = avail !== null && avail <= 0;
  const maxSelectable = avail !== null && avail > 0 ? avail : 1;
  // PAY-FEE-01: inline express checkout shows the same commission pass-through
  // breakdown as the cart drawer, so the buyer sees the exact payable total
  // before the order hold is created.
  const subtotalCents = product.price_cents * quantity;
  const stripeFeeCents = computeStripeFeeCents(
    subtotalCents,
    paymentMethod,
    stripeFeeBps,
    stripeFeeFixedCents,
  );
  const payableTotalCents = subtotalCents + stripeFeeCents;
  // PAY-FEE-01: the card commission as configured right now, independent of the
  // selected method. A fee-off studio setting yields 0, and in that case the
  // PDP must not claim a commission is being added.
  const cardFeePreviewCents = computeStripeFeeCents(
    subtotalCents,
    "card",
    stripeFeeBps,
    stripeFeeFixedCents,
  );

  // PDP-01: distinct lamp models (PH 2/1, PH 3/2, PH 1/1 Piano) are NOT
  // colourways of one another — only render colour swatches for true
  // multi-colourway families (e.g. Panthella 160).
  const allSameModel = siblings.every((sib) => sib.model === product.model);

  // G01 recovery: a lost response on the LAST unit leaves the shopper's own
  // unpaid hold showing "sold out" while their pay attempt is still
  // replayable. Read the durable attempt store after mount (localStorage is
  // client-only — reading it during render would break hydration).
  const [hasPendingAttempt, setHasPendingAttempt] = useState(false);
  useEffect(() => {
    setHasPendingAttempt(hasPendingAttemptForSlug(product.slug));
  }, [product.slug]);

  // Observe when the primary purchase panel scrolls above the mobile viewport
  // so a compact sticky bottom bar keeps the buy action reachable while the
  // collector reads the Heritage story and Technical Specifications below.
  useEffect(() => {
    const updateSticky = () => {
      const el = purchasePanelRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setShowMobileStickyBar(rect.bottom < 64);
    };
    updateSticky();
    window.addEventListener("scroll", updateSticky, { passive: true });
    window.addEventListener("resize", updateSticky);
    return () => {
      window.removeEventListener("scroll", updateSticky);
      window.removeEventListener("resize", updateSticky);
    };
  }, []);

  const canRecoverPending = isSoldOut && hasPendingAttempt;
  // The express checkout must open and submit when the product is available
  // OR when a pending attempt exists to replay and recover.
  const canOpenCheckout = !isSoldOut || canRecoverPending;

  const whatsappHref = buildWhatsAppUrl(whatsappNumber, copy.enquiryMessage);

  const designerCreditLine = [
    product.brand,
    product.designer,
    formatDesignYear(product.design_year, lang),
  ]
    .filter(Boolean)
    .join(" · ");

  const designerBadgeLine = [
    product.designer,
    formatDesignYear(product.design_year, lang),
  ]
    .filter(Boolean)
    .join(" · ");

  // Multi-plate gallery model (future-proofed for N uploaded product photos):
  // Builds an ordered array of visual plates so the desktop 2-up Bento collage
  // and mobile horizontal filmstrip scale seamlessly from 2–3 views today to
  // an arbitrary N-photo gallery array next session.
  const hasLitPhoto =
    product.image_lit_url.trim() !== "" ||
    (product.image_day_url.trim() === "" && product.art_variant !== "none");
  const hasScaleTab = product.art_variant !== "none";

  const galleryPlates: Array<{
    id: string;
    mode: "photo" | "scale";
    lit: boolean;
    code: string;
    label: BilingualText;
  }> = [
    {
      id: "day",
      mode: "photo",
      lit: false,
      code: "5500K",
      label: ui.stageModeDay,
    },
    ...(hasLitPhoto
      ? [
          {
            id: "night",
            mode: "photo" as const,
            lit: true,
            code: "2700K",
            label: ui.stageModeNight,
          },
        ]
      : []),
    ...(hasScaleTab
      ? [
          {
            id: "scale",
            mode: "scale" as const,
            lit,
            code: "1:10 CAD",
            label: ui.stageModeScale,
          },
        ]
      : []),
  ];

  const activePlateIndex = Math.max(
    0,
    galleryPlates.findIndex((p) =>
      p.mode === "scale"
        ? stageMode === "scale"
        : stageMode === "photo" &&
          (hasLitPhoto ? p.lit === lit : p.id === "day"),
    ),
  );
  const secondaryGalleryPlates = galleryPlates
    .map((plate, index) => ({ ...plate, index }))
    .filter((plate) => plate.index !== activePlateIndex);

  // LANG-01: the operator types `design_year` / `light_source` in English; a
  // zh-HK visitor reads them translated (the stored value is untouched).
  const specRows = [
    { label: t(ui.specDesigner, lang), value: product.designer },
    {
      label: t(ui.specYear, lang),
      value: formatDesignYear(product.design_year, lang),
    },
    { label: t(ui.specDimensions, lang), value: product.dimensions },
    {
      label: t(ui.specLightSource, lang),
      value: formatLightSource(product.light_source, lang),
    },
  ].filter((r) => r.value && r.value.trim() !== "");

  async function handleExpressCheckout(e: FormEvent) {
    e.preventDefault();
    if (submitting || !canOpenCheckout) return;

    // VALID-01: the browser's `type="email"` accepts `a@com` and any string for
    // `type="tel"`, so both formats are checked here. The message is bilingual
    // and NOTHING is cleared: the collector keeps every field they typed and
    // only fixes the one value that failed.
    if (!isValidEmailAddress(customerEmail)) {
      setErrorMsg(
        lang === "zh-HK"
          ? "電郵地址格式不正確，請輸入完整的電郵地址（例如 collector@example.com）。已填寫的資料不會被清除。"
          : "That email address looks incomplete. Please enter a full address such as collector@example.com — your details have been kept.",
      );
      return;
    }
    if (!isValidHkPhoneNumber(customerPhone)) {
      setErrorMsg(
        lang === "zh-HK"
          ? "電話號碼格式不正確，請輸入 8 位香港電話號碼（可加 +852，例如 9123 4567）。已填寫的資料不會被清除。"
          : "That phone number looks incomplete. Please enter an 8-digit Hong Kong number (an optional +852 prefix is fine), e.g. 9123 4567 — your details have been kept.",
      );
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);

    // One order per pay tap (findings G01): the DURABLE identity of THIS pay
    // attempt — the same selection + payment method + email keeps the same
    // `idempotency_key` across a refresh, a lost-response retry and even a
    // second browser tab, so a retry can never create a second ghost order
    // holding stock.
    const attemptFingerprint = pendingAttemptFingerprint(
      [{ slug: product.slug, quantity }],
      paymentMethod,
      customerEmail,
    );
    const idempotencyKey = getOrCreatePendingAttemptKey(attemptFingerprint);
    setHasPendingAttempt(true);

    try {
      const res = await fetch("/api/orders/reserve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: product.slug,
          quantity,
          payment_method: paymentMethod,
          customer_name: customerName.trim(),
          customer_email: customerEmail.trim(),
          customer_phone: customerPhone.trim(),
          delivery_address: deliveryAddress.trim(),
          locale: lang,
          idempotency_key: idempotencyKey,
          // CART-01 price-change detection: the total the collector actually
          // SAW on this PDP INCLUDING the Stripe pass-through fee. If an admin
          // changed a price or the fee config in the meantime the API answers
          // 409 instead of charging a different amount.
          expected_total_cents: payableTotalCents,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        order_code?: string;
        created_at?: string;
        error?: string;
      };
      if (!res.ok || !data.order_code) {
        setErrorMsg(
          data.error ??
            (lang === "zh-HK"
              ? "未能建立訂單，請檢查輸入資料及存倉狀態。"
              : "Could not create order hold. Please check your details and stock."),
        );
        await refreshStock();
        return;
      }
      // Remember the order for one-click recovery and retire THIS
      // pay-attempt identity (the next tap is a new order).
      saveRecentOrder(data.order_code, data.created_at ?? "");
      clearPendingAttemptKey(attemptFingerprint);
      setHasPendingAttempt(hasPendingAttemptForSlug(product.slug));
      await refreshStock();
      router.push(`/${lang}/checkout/${encodeURIComponent(data.order_code)}`);
    } catch {
      setErrorMsg(
        lang === "zh-HK"
          ? "連線異常，請稍後再試。"
          : "Network error. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-7xl px-5 pb-32 pt-4 sm:px-10 sm:pt-8">
      {/* Compact Breadcrumb Bar */}
      <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-3 text-xs tracking-[0.16em] uppercase text-[var(--text-secondary)]">
        <Link
          href={`/${lang}#collection`}
          className="inline-flex min-h-9 items-center transition-colors hover:text-[var(--text-primary)]"
        >
          ← {resolveLocaleSiteCopy(siteContent, "nav.backToCollection", ui.backToCollection, lang)}
        </Link>
        <span className="hidden text-[11px] tracking-[0.18em] text-[var(--text-secondary)] sm:inline">
          {designerCreditLine}
        </span>
      </div>

      {/* Mohd-Inspired Editorial Grid:
          - Mobile (< lg): single column ordered for thumb conversion:
            1. Full-bleed Frameless Gallery + Filmstrip
            2. Collector Decision & Purchase Panel (Title, Teaser, Swatches, Price, Buy CTA)
            3. Architectural Heritage Story (#product-story)
            4. Technical Specifications & Concierge (#product-specs)
          - Desktop (lg:grid-cols-12):
            - Left Column (7/12): Scrolling visual & editorial river (Gallery Collage -> Story -> Tech Specs)
            - Right Column (5/12): Sticky Collector Decision & Purchase Panel (`lg:row-span-3 lg:sticky`) */}
      <div className="mt-5 grid grid-cols-1 items-start gap-y-10 sm:mt-8 lg:grid-cols-12 lg:gap-x-14 lg:gap-y-14">
        {/* 1. Left Column Top: Frameless Multi-Plate Gallery & Light Studio */}
        <div className="lg:col-span-7 lg:col-start-1">
          {/* Primary Hero Stage: edge-to-edge on mobile (-mx-5), frameless on all viewports */}
          <div className="relative -mx-5 sm:mx-0">
            <LampStage
              hue={product.art_hue}
              variant={product.art_variant}
              lit={lit}
              imageDayUrl={product.image_day_url}
              imageLitUrl={product.image_lit_url}
              dimensionsText={product.dimensions}
              mode={stageMode}
              aspectClass="aspect-[4/3]"
              altText={title}
              fit="contain"
              borderless
              priority
            />

            {/* Quiet archival plate counter (scales naturally from 2-3 views today to N photos) */}
            {galleryPlates.length > 1 && (
              <div className="pointer-events-none absolute bottom-3 left-4 z-10 flex items-center gap-2 bg-[var(--surface-glass)] px-2.5 py-1 text-[10px] tracking-[0.18em] uppercase text-[var(--text-secondary)] backdrop-blur-md">
                <span className="tabular-nums font-medium text-[var(--text-primary)]">
                  {String(activePlateIndex + 1).padStart(2, "0")} /{" "}
                  {String(galleryPlates.length).padStart(2, "0")}
                </span>
                <span aria-hidden="true">·</span>
                <span>{t(galleryPlates[activePlateIndex]?.label ?? ui.stageModeDay, lang)}</span>
              </div>
            )}
          </div>

          {/* Light Studio Switcher (hides 2700K when single-photo only, hides Scale when art_variant === "none") */}
          {(() => {
            if (!hasLitPhoto && !hasScaleTab) return null;
            return (
              <div
                className={`mt-3 grid gap-2 ${
                  hasLitPhoto && hasScaleTab
                    ? "grid-cols-1 min-[380px]:grid-cols-3"
                    : "grid-cols-1 min-[340px]:grid-cols-2"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setStageMode("photo");
                    setLit(false);
                  }}
                  aria-pressed={stageMode === "photo" && (!lit || !hasLitPhoto)}
                  className={`min-h-11 border px-1 py-2 text-[10px] leading-tight tracking-[0.02em] uppercase transition-colors sm:px-2 sm:py-2.5 sm:text-xs sm:tracking-[0.12em] ${
                    stageMode === "photo" && (!lit || !hasLitPhoto)
                      ? "border-[var(--text-primary)] bg-[var(--text-primary)] font-medium text-[var(--surface-page)]"
                      : "border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <IntrinsicBilingualSpan text={ui.stageModeDay} lang={lang} />
                </button>

                {hasLitPhoto && (
                  <button
                    type="button"
                    onClick={() => {
                      setStageMode("photo");
                      setLit(true);
                    }}
                    aria-pressed={stageMode === "photo" && lit}
                    className={`min-h-11 border px-1 py-2 text-[10px] leading-tight tracking-[0.02em] uppercase transition-colors sm:px-2 sm:py-2.5 sm:text-xs sm:tracking-[0.12em] ${
                      stageMode === "photo" && lit
                        ? "border-[var(--color-glow)] bg-[var(--color-glow)] font-semibold text-[var(--text-on-glow)]"
                        : "border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <IntrinsicBilingualSpan text={ui.stageModeNight} lang={lang} />
                  </button>
                )}

                {hasScaleTab && (
                  <button
                    type="button"
                    onClick={() => setStageMode("scale")}
                    aria-pressed={stageMode === "scale"}
                    className={`min-h-11 border px-1 py-2 text-[10px] leading-tight tracking-[0.02em] uppercase transition-colors sm:px-2 sm:py-2.5 sm:text-xs sm:tracking-[0.12em] ${
                      stageMode === "scale"
                        ? "border-[var(--text-primary)] bg-[var(--text-primary)] font-medium text-[var(--surface-page)]"
                        : "border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <IntrinsicBilingualSpan text={ui.stageModeScale} lang={lang} />
                  </button>
                )}
              </div>
            );
          })()}

          {/* Multi-Plate Gallery Collage:
              - Mobile/Tablet (< lg): when extra gallery photos (> 3 plates) exist,
                renders a horizontal swipeable filmstrip (`.reel-x`) so N photos
                never push the Purchase Panel down on a 1-column screen.
              - Desktop (lg+): Mohd-inspired 1 + 2 Bento collage — the main stage
                displays the active plate full-width above, while the remaining
                plates sit in a frameless 2-column diptych/mosaic below. */}
          {galleryPlates.length > 3 && (
            <div
              className="reel-x mt-3 gap-2.5 lg:hidden"
              aria-label={lang === "zh-HK" ? "作品影像縮圖" : "Gallery thumbnails"}
            >
              {galleryPlates.map((plate, idx) => {
                const isActive = idx === activePlateIndex;
                return (
                  <button
                    key={plate.id}
                    type="button"
                    onClick={() => {
                      setStageMode(plate.mode);
                      if (plate.mode === "photo") setLit(plate.lit);
                    }}
                    aria-pressed={isActive}
                    className={`group relative min-h-14 min-w-24 overflow-clip border p-1 text-left transition-colors ${
                      isActive
                        ? "border-[var(--text-primary)] bg-[var(--surface-card)]"
                        : "border-[var(--border-hairline)] bg-[var(--surface-page)] opacity-75 hover:opacity-100"
                    }`}
                  >
                    <LampStage
                      hue={product.art_hue}
                      variant={product.art_variant}
                      lit={plate.lit}
                      imageDayUrl={product.image_day_url}
                      imageLitUrl={product.image_lit_url}
                      dimensionsText={product.dimensions}
                      mode={plate.mode}
                      aspectClass="aspect-[4/3]"
                      fit="contain"
                      compact
                      borderless
                    />
                    <span className="tabular-nums mt-1 block text-[10px] tracking-[0.12em] uppercase text-[var(--text-secondary)]">
                      {String(idx + 1).padStart(2, "0")} · {plate.code}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {secondaryGalleryPlates.length > 0 && (
            <div className="mt-4 hidden lg:grid lg:grid-cols-2 lg:gap-4">
              {secondaryGalleryPlates.map((plate) => (
                <button
                  key={plate.id}
                  type="button"
                  onClick={() => {
                    setStageMode(plate.mode);
                    if (plate.mode === "photo") setLit(plate.lit);
                  }}
                  className="group relative min-h-11 overflow-clip text-left opacity-90 transition-opacity hover:opacity-100"
                >
                  <LampStage
                    hue={product.art_hue}
                    variant={product.art_variant}
                    lit={plate.lit}
                    imageDayUrl={product.image_day_url}
                    imageLitUrl={product.image_lit_url}
                    dimensionsText={product.dimensions}
                    mode={plate.mode}
                    aspectClass="aspect-[4/3]"
                    fit="contain"
                    compact
                    borderless
                  />
                  <div className="flex items-center justify-between bg-[var(--surface-card)] px-3.5 py-2.5 text-[11px] tracking-[0.14em] uppercase text-[var(--text-secondary)] transition-colors group-hover:text-[var(--text-primary)]">
                    <span>{t(plate.label, lang)}</span>
                    <span className="tabular-nums text-[10px]">
                      {String(plate.index + 1).padStart(2, "0")} · {plate.code}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 2. Right Column (Sticky on Desktop, Second on Mobile): Collector Decision & Purchase Panel */}
        <div
          ref={purchasePanelRef}
          className="lg:col-span-5 lg:col-start-8 lg:row-span-3 lg:sticky lg:top-[calc(var(--header-height)+1.5rem)] lg:self-start"
        >
          {/* Brand Eyebrow above H1 (Mohd hierarchy) */}
          <p className="text-xs font-medium tracking-[0.22em] uppercase text-[var(--text-secondary)]">
            {product.brand}
          </p>

          <h1
            lang={htmlLang[lang]}
            className="mt-1.5 font-display text-3xl leading-snug text-[var(--text-primary)] sm:text-4xl"
          >
            {title}
          </h1>

          {/* Designer + Year Architectural Pill below H1 */}
          {designerBadgeLine !== "" && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 bg-[var(--surface-elevated)] px-3 py-1 text-xs text-[var(--text-secondary)]">
                <span>{t(ui.specDesigner, lang)}:</span>
                <strong className="font-medium text-[var(--text-primary)]">
                  {designerBadgeLine}
                </strong>
              </span>
            </div>
          )}

          {/* Editorial Teaser + Smooth-Scroll Jump Links ("Read story ↓" / "Tech specs ↓") */}
          {(localeCopy.heritage || specRows.length > 0) && (
            <div className="mt-4 border-l-2 border-[var(--border-hairline)] pl-3.5">
              {localeCopy.heritage && (
                <p
                  lang={htmlLang[lang]}
                  className="line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)] sm:text-sm"
                >
                  {localeCopy.heritage}
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-4 text-xs tracking-[0.14em] uppercase">
                {localeCopy.heritage && (
                  <a
                    href="#product-story"
                    className="inline-flex min-h-9 items-center font-medium text-[var(--text-primary)] underline underline-offset-4 transition-colors hover:text-[var(--color-glow)]"
                  >
                    {lang === "zh-HK" ? "閱讀完整介紹 ↓" : "Read full story ↓"}
                  </a>
                )}
                {specRows.length > 0 && (
                  <a
                    href="#product-specs"
                    className="inline-flex min-h-9 items-center text-[var(--text-secondary)] underline underline-offset-4 transition-colors hover:text-[var(--text-primary)]"
                  >
                    {lang === "zh-HK" ? "尺寸及規格 ↓" : "Technical specs ↓"}
                  </a>
                )}
              </div>
            </div>
          )}

          {/* Sibling Switcher: Horizontal swipeable visual swatch rail on mobile, wrap on desktop */}
          {siblings.length > 1 && (
            <div className="mt-6">
              <p className="text-[11px] tracking-[0.18em] uppercase text-[var(--text-secondary)]">
                {allSameModel
                  ? resolveLocaleSiteCopy(
                      siteContent,
                      "product.colourwaysHeading",
                      ui.colourwaysHeading,
                      lang,
                    )
                  : resolveLocaleSiteCopy(
                      siteContent,
                      "product.seriesModelsHeading",
                      ui.seriesModelsHeading,
                      lang,
                    )}{" "}
                ({siblings.length})
              </p>
              <div className="reel-x mt-2.5 gap-2 sm:flex-wrap sm:overflow-visible">
                {siblings.map((sib) => {
                  const sibCopy = sib.content[lang] ?? {};
                  const sibLabel = allSameModel
                    ? sibCopy.colourway || sib.model
                    : formatProductTitle(
                        sib.model,
                        sibCopy.model_alt,
                        sibCopy.colourway,
                        lang,
                      );
                  const isCurrent = sib.slug === product.slug;
                  const sibThumb =
                    (lit ? sib.image_lit_url : sib.image_day_url) ||
                    sib.image_day_url ||
                    sib.image_lit_url;
                  return (
                    <Link
                      key={sib.slug}
                      href={`/${lang}/products/${sib.slug}`}
                      aria-current={isCurrent ? "page" : undefined}
                      className={`flex min-h-11 items-center gap-2.5 border px-3 py-1.5 text-xs transition-all ${
                        isCurrent
                          ? "border-[var(--color-glow)] bg-[var(--text-primary)] text-[var(--surface-page)] font-medium"
                          : "border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-[var(--color-glow)]"
                      }`}
                    >
                      {sibThumb ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={sibThumb}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          className="size-7 shrink-0 bg-[var(--surface-stage)] object-contain p-0.5"
                        />
                      ) : (
                        <span
                          className="inline-block size-2.5 shrink-0 rounded-full border border-black/20"
                          style={{
                            backgroundColor: `hsl(${sib.art_hue} 65% 65%)`,
                          }}
                        />
                      )}
                      <span className="whitespace-nowrap sm:whitespace-normal">
                        {sibLabel}
                      </span>
                    </Link>
                  );
                })}
              </div>
            </div>
          )}

          {/* Price & Live Stock Header (Placed directly above CTA like Mohd) */}
          <div className="mt-6 flex flex-wrap items-baseline justify-between gap-4 border-y border-[var(--border-hairline)] py-4">
            <div>
              <p className="tabular-nums font-sans text-3xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-4xl">
                {formatMoney(product.price_cents, currency)}
              </p>
            </div>

            <div className="flex items-center gap-2 border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 py-1.5 text-xs">
              <span
                className={`inline-block size-2 rounded-full ${
                  avail === null
                    ? "animate-pulse bg-[var(--color-glow)]"
                    : avail > 0
                      ? "bg-[var(--color-glow)]"
                      : "bg-[var(--color-error)]"
                }`}
              />
              <span>
                {avail === null
                  ? t(ui.stockLoading, lang)
                  : avail > 0
                    ? t(ui.stockAvailable(avail), lang)
                    : t(ui.stockSoldOut, lang)}
              </span>
            </div>
          </div>

          {/* Purchase & Instant Checkout Controls */}
          {/* `@container`: the quantity stepper and Add to Cart stack or sit
              side-by-side based on THIS panel's own inline width (the PDP grid
              column), not the viewport, so the same markup works in the wide
              7/12 story column and any narrower host layout. */}
          <div className="@container mt-6 flex flex-col gap-3">
            {!isSoldOut && (
              <div className="flex flex-col gap-3 @[18rem]:flex-row @[18rem]:items-center">
                <div className="flex items-center justify-between border border-[var(--border-hairline)] bg-[var(--surface-card)]">
                  <button
                    type="button"
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    className="min-h-11 min-w-11 px-3.5 py-3 text-sm hover:bg-[var(--surface-elevated)]"
                    aria-label="Decrease quantity"
                  >
                    −
                  </button>
                  <span className="tabular-nums px-4 text-sm font-medium">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    disabled={quantity >= maxSelectable}
                    onClick={() =>
                      setQuantity((q) => Math.min(maxSelectable, q + 1))
                    }
                    className="min-h-11 min-w-11 px-3.5 py-3 text-sm hover:bg-[var(--surface-elevated)] disabled:opacity-30"
                    aria-label="Increase quantity"
                  >
                    +
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => addToBag(product.slug, quantity, true)}
                  className="min-h-11 flex-1 border border-[var(--border-strong)] bg-[var(--surface-card)] py-3.5 text-xs font-medium tracking-[0.18em] uppercase text-[var(--text-primary)] transition-colors hover:border-[var(--color-glow)]"
                >
                  <IntrinsicBilingualSpan text={ui.addToBag} lang={lang} />
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={!canOpenCheckout}
              onClick={() => setExpressCheckoutOpen((o) => !o)}
              className="min-h-12 w-full bg-[var(--text-primary)] py-4 text-xs font-semibold tracking-[0.22em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
            >
              {isSoldOut
                ? canRecoverPending
                  ? lang === "zh-HK"
                    ? "恢復未完成訂單"
                    : "Recover pending order"
                  : t(ui.stockSoldOut, lang)
                : `${t(ui.buyNow, lang)} · ${formatMoney(product.price_cents * quantity, currency)}`}
            </button>

            <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {resolveLocaleSiteCopy(siteContent, "delivery.note", ui.deliveryNote, lang)}
            </p>
          </div>

          {/* Inline Express Checkout Panel (When "Buy Now" is clicked) */}
          {expressCheckoutOpen && canOpenCheckout && (
            <form
              onSubmit={handleExpressCheckout}
              className="mt-5 flex flex-col gap-4 border border-[var(--color-glow)] bg-[var(--surface-card)] p-5"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-3">
                <h2 className="font-display text-lg">
                  {t(ui.checkoutTitle, lang)}
                </h2>
                <button
                  type="button"
                  onClick={() => setExpressCheckoutOpen(false)}
                  className="min-h-9 px-2 text-xs text-[var(--text-secondary)] underline"
                >
                  {lang === "zh-HK" ? "收起" : "Close"}
                </button>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="border-l-4 border-[var(--color-error)] p-3 text-xs text-[var(--text-primary)]"
                >
                  {errorMsg}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentMethod("card")}
                  className={`min-h-11 border px-2 py-2.5 text-xs tracking-[0.12em] uppercase ${
                    paymentMethod === "card"
                      ? "border-[var(--color-glow)] bg-[var(--text-primary)] text-[var(--surface-page)]"
                      : "border-[var(--border-hairline)] text-[var(--text-secondary)]"
                  }`}
                >
                  {resolveLocaleSiteCopy(
                    siteContent,
                    "checkout.method.card",
                    ui.checkoutMethodCard,
                    lang,
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMethod("fps")}
                  className={`min-h-11 border px-2 py-2.5 text-xs tracking-[0.12em] uppercase ${
                    paymentMethod === "fps"
                      ? "border-[var(--color-glow)] bg-[var(--text-primary)] text-[var(--surface-page)]"
                      : "border-[var(--border-hairline)] text-[var(--text-secondary)]"
                  }`}
                >
                  {resolveLocaleSiteCopy(
                    siteContent,
                    "checkout.method.fps",
                    ui.checkoutMethodFps,
                    lang,
                  )}
                </button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="pdp-cust-name" className="text-xs text-[var(--text-secondary)]">
                    {resolveLocaleSiteCopy(
                      siteContent,
                      "checkout.field.name",
                      ui.checkoutFieldName,
                      lang,
                    )}
                  </label>
                  <input
                    id="pdp-cust-name"
                    type="text"
                    required
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className="border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3 py-2 text-base sm:text-sm"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="pdp-cust-email" className="text-xs text-[var(--text-secondary)]">
                    {resolveLocaleSiteCopy(
                      siteContent,
                      "checkout.field.email",
                      ui.checkoutFieldEmail,
                      lang,
                    )}
                  </label>
                  <input
                    id="pdp-cust-email"
                    type="email"
                    required
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    className="border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3 py-2 text-base sm:text-sm"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="pdp-cust-phone" className="text-xs text-[var(--text-secondary)]">
                    {resolveLocaleSiteCopy(
                      siteContent,
                      "checkout.field.phone",
                      ui.checkoutFieldPhone,
                      lang,
                    )}
                  </label>
                  <input
                    id="pdp-cust-phone"
                    type="tel"
                    required
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    className="border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3 py-2 text-base sm:text-sm"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="pdp-cust-addr" className="text-xs text-[var(--text-secondary)]">
                    {resolveLocaleSiteCopy(
                      siteContent,
                      "checkout.field.address",
                      ui.checkoutFieldAddress,
                      lang,
                    )}
                  </label>
                  <input
                    id="pdp-cust-addr"
                    type="text"
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    className="border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3 py-2 text-base sm:text-sm"
                  />
                </div>
              </div>

              {/* PAY-FEE-01: disclosed only when the configured card fee is
                  non-zero, so the notice can never contradict an HK$0 row. */}
              {cardFeePreviewCents > 0 && (
                <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {resolveLocaleSiteCopy(
                    siteContent,
                    "checkout.fee.notice",
                    ui.checkoutFeeNotice,
                    lang,
                  )}
                </p>
              )}

              {/* PAY-FEE-01: explicit three-row breakdown before the submit
                  button so the gateway commission is disclosed up front. */}
              <dl className="space-y-2 border border-[var(--border-hairline)] bg-[var(--surface-page)] p-3.5 text-xs">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-[var(--text-secondary)]">
                    {resolveLocaleSiteCopy(
                      siteContent,
                      "checkout.summary.subtotal",
                      ui.checkoutSummarySubtotal,
                      lang,
                    )}
                  </dt>
                  <dd className="tabular-nums">
                    {formatMoney(subtotalCents, currency)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-[var(--text-secondary)]">
                    {resolveLocaleSiteCopy(
                      siteContent,
                      "checkout.summary.stripeFee",
                      ui.checkoutSummaryStripeFee,
                      lang,
                    )}
                  </dt>
                  <dd className="tabular-nums">
                    {/* FPS is genuinely waived; a card order with the fee
                        configured to 0 shows an honest HK$0, never the
                        FPS-specific "Waived" copy. */}
                    {paymentMethod === "fps"
                      ? resolveLocaleSiteCopy(
                          siteContent,
                          "checkout.summary.stripeFeeWaived",
                          ui.checkoutSummaryStripeFeeWaived,
                          lang,
                        )
                      : stripeFeeCents > 0
                        ? `+${formatMoney(stripeFeeCents, currency)}`
                        : formatMoney(0, currency)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 border-t border-[var(--border-hairline)] pt-2">
                  <dt className="text-xs font-medium tracking-[0.14em] uppercase text-[var(--text-primary)]">
                    {resolveLocaleSiteCopy(
                      siteContent,
                      "checkout.summary.total",
                      ui.checkoutSummaryTotal,
                      lang,
                    )}
                  </dt>
                  <dd className="tabular-nums text-base font-semibold">
                    {formatMoney(payableTotalCents, currency)}
                  </dd>
                </div>
              </dl>

              <button
                type="submit"
                disabled={submitting}
                className="min-h-11 w-full bg-[var(--color-glow)] py-3.5 text-xs font-semibold tracking-[0.2em] uppercase text-[var(--text-on-glow)] disabled:opacity-50"
              >
                {submitting
                  ? lang === "zh-HK"
                    ? "正在鎖定存倉及開啟付款頁..."
                    : "Locking Stock & Opening Payment Gateway..."
                  : canRecoverPending
                    ? lang === "zh-HK"
                      ? "恢復訂單並進入付款頁 →"
                      : "Recover Order & Open Payment →"
                    : lang === "zh-HK"
                      ? "確認留貨並進入付款頁 →"
                      : "Continue to Payment Settlement →"}
              </button>
            </form>
          )}
        </div>

        {/* 3. Left Column Editorial River: Architectural Heritage Story */}
        {localeCopy.heritage && (
          <section
            id="product-story"
            className="scroll-mt-[calc(var(--header-height)+1.5rem)] border-t border-[var(--border-hairline)] pt-10 lg:col-span-7 lg:col-start-1"
          >
            <p className="text-xs tracking-[0.22em] uppercase text-[var(--color-glow)]">
              {resolveLocaleSiteCopy(
                siteContent,
                "product.heritageHeading",
                ui.specHeritage,
                lang,
              )}
            </p>
            <h2
              lang={htmlLang[lang]}
              className="mt-3 font-display text-2xl leading-snug text-[var(--text-primary)] sm:text-3xl"
            >
              {title}
            </h2>
            <p
              lang={htmlLang[lang]}
              className="mt-4 max-w-3xl text-base leading-relaxed text-[var(--text-primary)] sm:text-lg"
            >
              {localeCopy.heritage}
            </p>
          </section>
        )}

        {/* 4. Left Column Editorial River: Technical Specifications, Scale Sheet & Concierge */}
        <section
          id="product-specs"
          className="scroll-mt-[calc(var(--header-height)+1.5rem)] border-t border-[var(--border-hairline)] pt-10 lg:col-span-7 lg:col-start-1"
        >
          <p className="text-xs tracking-[0.22em] uppercase text-[var(--text-secondary)]">
            {lang === "zh-HK" ? "尺寸、光源與技術規格" : "Dimensions & Technical Details"}
          </p>

          {/* Swiss-Grid Architectural Specifications */}
          {specRows.length > 0 && (
            <dl className="mt-6 grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2">
              {specRows.map((row) => (
                <div
                  key={row.label}
                  className="border-b border-[var(--border-hairline)] pb-4"
                >
                  <dt className="text-[11px] tracking-[0.16em] uppercase text-[var(--text-secondary)]">
                    {row.label}
                  </dt>
                  <dd
                    lang="en"
                    className="tabular-nums mt-1.5 text-sm font-medium text-[var(--text-primary)]"
                  >
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {/* Electrical specification block. The house-warranty section was
              removed site-wide (Agentation annotation 1793197570677), so the
              `<dl>` only exists when there is electrical copy to show. */}
          {electricalCopy !== "" && (
            <dl className="mt-6 space-y-6 border-b border-[var(--border-hairline)] pb-6 text-sm">
              <div>
                <dt className="text-[11px] tracking-[0.16em] uppercase text-[var(--text-secondary)]">
                  {t(ui.specElectrical, lang)}
                </dt>
                <dd
                  lang={htmlLang[lang]}
                  className="mt-1.5 leading-relaxed text-[var(--text-primary)]"
                >
                  {electricalCopy}
                </dd>
              </div>
            </dl>
          )}

          {whatsappHref && (
            <div className="mt-8 flex flex-col items-start justify-between gap-4 bg-[var(--surface-card)] p-5 sm:flex-row sm:items-center">
              <div>
                <p className="text-xs font-medium tracking-[0.16em] uppercase text-[var(--text-primary)]">
                  {t(ui.contactEyebrow, lang)}
                </p>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                  {t(ui.contactIntro, lang)}
                </p>
              </div>
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 shrink-0 items-center border border-[var(--border-hairline)] bg-[var(--surface-page)] px-5 py-3 text-xs tracking-[0.16em] uppercase text-[var(--text-primary)] transition-colors hover:border-[var(--color-glow)]"
              >
                {t(ui.conciergeCta, lang)} ↗
              </a>
            </div>
          )}
        </section>
      </div>

      {/* Mobile Sticky Bottom Purchase Bar:
          Appears on phones/tablets (< lg) once the primary Purchase Panel has
          scrolled above the viewport, keeping Price + Buy CTA pinned while the
          collector reads the Heritage story and Technical Specifications. */}
      {showMobileStickyBar && canOpenCheckout && (
        <div
          role="region"
          aria-label={title}
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border-hairline)] bg-[var(--surface-glass)] px-4 py-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] backdrop-blur-[20px] lg:hidden"
        >
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate font-display text-sm text-[var(--text-primary)]">
                {title}
              </p>
              <p className="tabular-nums text-xs font-semibold text-[var(--text-primary)]">
                {formatMoney(product.price_cents, currency)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setExpressCheckoutOpen(true);
                purchasePanelRef.current?.scrollIntoView({
                  behavior: "smooth",
                  block: "center",
                });
              }}
              className="min-h-11 shrink-0 bg-[var(--text-primary)] px-5 py-2.5 text-xs font-semibold tracking-[0.18em] uppercase text-[var(--surface-page)]"
            >
              {t(ui.buyNow, lang)}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
