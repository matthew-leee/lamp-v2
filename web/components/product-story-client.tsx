"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useStorefront } from "./storefront-context";
import LampStage from "./lamp-stage";
import type { CatalogueProduct } from "@/lib/api";
import {
  normalizeModelKey,
  type SeriesModelEntry,
} from "@/lib/catalogue-grouping";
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
  colourways: CatalogueProduct[];
  seriesModels: SeriesModelEntry<CatalogueProduct>[];
  currency: string;
  whatsappNumber: string | null;
  copy: {
    enquiryMessage: string;
  };
}

export default function ProductStoryClient({
  lang,
  product,
  colourways,
  seriesModels,
  currency,
  whatsappNumber,
  copy,
}: ProductStoryClientProps) {
  const {
    lit,
    stockMap,
    addToBag,
    refreshStock,
    siteContent,
    stripeFeeBps,
    stripeFeeFixedCents,
    cardEnabled,
  } = useStorefront();
  const router = useRouter();

  const [activePhotoIndex, setActivePhotoIndex] = useState<number>(0);
  const [mobileSlideIndex, setMobileSlideIndex] = useState<number>(0);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [quantity, setQuantity] = useState<number>(1);
  const [expressCheckoutOpen, setExpressCheckoutOpen] = useState<boolean>(false);
  // CARD-TOGGLE-01: the express panel opens on the method the operator offers.
  const [paymentMethod, setPaymentMethod] = useState<"card" | "fps">(
    cardEnabled ? "card" : "fps",
  );
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showMobileStickyBar, setShowMobileStickyBar] = useState(false);
  const purchasePanelRef = useRef<HTMLDivElement | null>(null);
  const buyNowBtnRef = useRef<HTMLElement | null>(null);
  const desktopGalleryRef = useRef<HTMLDivElement | null>(null);
  const mobileGalleryRef = useRef<HTMLDivElement | null>(null);
  const seriesRailRef = useRef<HTMLDivElement | null>(null);
  const mobileLoopTimerRef = useRef<number | null>(null);
  const mobileLoopWrappingRef = useRef<boolean>(false);
  const lightboxDialogRef = useRef<HTMLDivElement | null>(null);
  const lightboxCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const lightboxTriggerRef = useRef<HTMLElement | null>(null);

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

  // Normalised model key for highlighting the active model in the invariant
  // family series rail (even when viewing a non-representative colourway).
  const productModelKey = normalizeModelKey(product.model);

  // G01 recovery: a lost response on the LAST unit leaves the shopper's own
  // unpaid hold showing "sold out" while their pay attempt is still
  // replayable. Read the durable attempt store after mount (localStorage is
  // client-only — reading it during render would break hydration).
  const [hasPendingAttempt, setHasPendingAttempt] = useState(false);
  useEffect(() => {
    setHasPendingAttempt(hasPendingAttemptForSlug(product.slug));
  }, [product.slug]);

  // CARD-TOGGLE-01: never leave the express panel holding a Card selection the
  // operator has just greyed out — fall back to the only offered method.
  useEffect(() => {
    if (!cardEnabled && paymentMethod === "card") setPaymentMethod("fps");
  }, [cardEnabled, paymentMethod]);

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

  // Mohd-style multi-photo PDP gallery (`[image_day_url, image_lit_url, ...additional_images]`):
  // Deduplicates and filters out blanks so the Daylight cutout, 2700K Nocturne
  // shot, and any operator-uploaded additional gallery photos appear in order
  // with zero mode-switcher buttons or CAD blueprint clutter.
  const dedupedPhotoUrls = useMemo(() => {
    const rawGalleryUrls = [
      product.image_day_url,
      product.image_lit_url,
      ...(product.additional_images ?? []),
    ];
    const seenGalleryUrls = new Set<string>();
    const urls: string[] = [];
    for (const rawUrl of rawGalleryUrls) {
      const trimmed = (rawUrl ?? "").trim();
      if (!trimmed || seenGalleryUrls.has(trimmed)) continue;
      seenGalleryUrls.add(trimmed);
      urls.push(trimmed);
    }
    return urls;
  }, [product.image_day_url, product.image_lit_url, product.additional_images]);

  const galleryPlates: Array<{
    id: string;
    url: string;
  }> =
    dedupedPhotoUrls.length > 0
      ? dedupedPhotoUrls.map((url, idx) => ({
          id: `photo-${idx}`,
          url,
        }))
      : [
          {
            id: "fallback-stage",
            url: "",
          },
        ];

  const dayUrlTrimmed = (product.image_day_url ?? "").trim();
  const litUrlTrimmed = (product.image_lit_url ?? "").trim();
  const preferredAtmospherePhotoIndex = useMemo(() => {
    const preferredUrl = lit
      ? litUrlTrimmed || dayUrlTrimmed
      : dayUrlTrimmed || litUrlTrimmed;
    if (!preferredUrl) return 0;
    const idx = dedupedPhotoUrls.indexOf(preferredUrl);
    return idx >= 0 ? idx : 0;
  }, [lit, dayUrlTrimmed, litUrlTrimmed, dedupedPhotoUrls]);

  const resolvedActivePhotoIndex =
    activePhotoIndex >= 0 && activePhotoIndex < galleryPlates.length
      ? activePhotoIndex
      : 0;
  const activeHeroPlate =
    galleryPlates[resolvedActivePhotoIndex] ?? galleryPlates[0];
  const secondaryGalleryPlates = galleryPlates.filter(
    (_, idx) => idx !== resolvedActivePhotoIndex,
  );
  const hasMultipleMobilePlates = galleryPlates.length > 1;
  // Agentation 1793353537473: phone carousel loops infinitely — swiping right
  // past the last photo wraps back to the first photo, and swiping left past
  // the first photo wraps around to the last photo. We bracket the real slides
  // with head/tail clones `[lastClone, ...realSlides, firstClone]` so native
  // touch momentum snaps cleanly onto the clone and then teleports invisibly
  // (`behavior: "instant"`) to the matching canonical slide.
  const mobileLoopPlates: Array<{
    key: string;
    plate: { id: string; url: string };
    logicalIndex: number;
    isClone: boolean;
  }> = hasMultipleMobilePlates
    ? [
        {
          key: `clone-head-${galleryPlates[galleryPlates.length - 1].id}`,
          plate: galleryPlates[galleryPlates.length - 1],
          logicalIndex: galleryPlates.length - 1,
          isClone: true,
        },
        ...galleryPlates.map((plate, idx) => ({
          key: plate.id,
          plate,
          logicalIndex: idx,
          isClone: false,
        })),
        {
          key: `clone-tail-${galleryPlates[0].id}`,
          plate: galleryPlates[0],
          logicalIndex: 0,
          isClone: true,
        },
      ]
    : galleryPlates.map((plate, idx) => ({
        key: plate.id,
        plate,
        logicalIndex: idx,
        isClone: false,
      }));

  function openLightbox(index: number) {
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      lightboxTriggerRef.current = document.activeElement;
    }
    setLightboxIndex(index);
  }

  // Agentation 1793351817151: when Nocturne 2700K is active (either on entry or
  // when toggled in the header), the displayed photo automatically switches to
  // the Nocturne photo by default; when Daylight 5500K is active, it switches
  // to the Daylight photo by default.
  useEffect(() => {
    setActivePhotoIndex(preferredAtmospherePhotoIndex);
    setMobileSlideIndex(preferredAtmospherePhotoIndex);
    setLightboxIndex(null);
    const track = mobileGalleryRef.current;
    if (track && track.clientWidth > 0) {
      const targetSlot = hasMultipleMobilePlates
        ? preferredAtmospherePhotoIndex + 1
        : preferredAtmospherePhotoIndex;
      track.scrollTo({
        left: targetSlot * track.clientWidth,
        behavior: "instant" as ScrollBehavior,
      });
    }
  }, [product.slug, preferredAtmospherePhotoIndex, hasMultipleMobilePlates]);

  useEffect(
    () => () => {
      if (mobileLoopTimerRef.current !== null) {
        window.clearTimeout(mobileLoopTimerRef.current);
      }
    },
    [],
  );

  // Agentation 1793353250780: on desktop (`lg:`), sync the total height of the
  // left gallery box (main display stage + single-line thumbnail strip) so the
  // bottom edge of the thumbnail strip aligns cleanly with the bottom edge of
  // the right-hand "Buy Now" button.
  useEffect(() => {
    const galleryEl = desktopGalleryRef.current;
    const buyBtnEl = buyNowBtnRef.current;
    const panelEl = purchasePanelRef.current;
    if (!galleryEl || !buyBtnEl || !panelEl) return;

    let rafId: number | null = null;
    const syncDesktopGalleryHeight = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!window.matchMedia("(min-width: 1024px)").matches) {
          galleryEl.style.removeProperty("height");
          return;
        }
        const panelTop = panelEl.getBoundingClientRect().top;
        const buyBottom = buyBtnEl.getBoundingClientRect().bottom;
        const targetHeight = Math.round(buyBottom - panelTop);
        if (targetHeight > 280) {
          galleryEl.style.height = `${targetHeight}px`;
        }
      });
    };

    syncDesktopGalleryHeight();
    const ro = new ResizeObserver(syncDesktopGalleryHeight);
    ro.observe(panelEl);
    ro.observe(buyBtnEl);
    window.addEventListener("resize", syncDesktopGalleryHeight);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener("resize", syncDesktopGalleryHeight);
    };
  }, [product.slug, colourways.length, isSoldOut]);

  // Keep the active model chip centered inside the horizontal series rail on
  // navigation without ever altering vertical page scroll.
  useEffect(() => {
    const rail = seriesRailRef.current;
    if (!rail) return;
    const activeChip = rail.querySelector<HTMLElement>('[aria-current="page"]');
    if (!activeChip) return;
    const targetLeft =
      activeChip.offsetLeft - (rail.clientWidth - activeChip.offsetWidth) / 2;
    rail.scrollTo({
      left: Math.max(0, targetLeft),
      behavior: "auto",
    });
  }, [product.slug]);

  const lightboxOpen = lightboxIndex !== null;

  useEffect(() => {
    if (!lightboxOpen) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    lightboxCloseBtnRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setLightboxIndex(null);
      } else if (event.key === "ArrowRight" && galleryPlates.length > 1) {
        event.preventDefault();
        setLightboxIndex((prev) =>
          prev === null ? 0 : (prev + 1) % galleryPlates.length,
        );
      } else if (event.key === "ArrowLeft" && galleryPlates.length > 1) {
        event.preventDefault();
        setLightboxIndex((prev) =>
          prev === null
            ? 0
            : (prev - 1 + galleryPlates.length) % galleryPlates.length,
        );
      } else if (event.key === "Tab") {
        const dialog = lightboxDialogRef.current;
        if (!dialog) return;
        const focusables = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey) {
          if (!active || active === first || !dialog.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !dialog.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevOverflow;
      const trigger = lightboxTriggerRef.current;
      lightboxTriggerRef.current = null;
      if (trigger && typeof trigger.focus === "function") {
        trigger.focus();
      }
    };
  }, [lightboxOpen, galleryPlates.length]);

  function handleMobileGalleryScroll() {
    const track = mobileGalleryRef.current;
    if (!track || track.clientWidth <= 0 || mobileLoopWrappingRef.current) return;
    const width = track.clientWidth;
    const rawSlot = Math.round(track.scrollLeft / width);

    if (!hasMultipleMobilePlates) {
      if (mobileSlideIndex !== 0) setMobileSlideIndex(0);
      return;
    }

    const count = galleryPlates.length;
    const logicalIdx =
      rawSlot <= 0
        ? count - 1
        : rawSlot >= count + 1
          ? 0
          : rawSlot - 1;

    if (logicalIdx !== mobileSlideIndex) {
      setMobileSlideIndex(logicalIdx);
    }

    if (mobileLoopTimerRef.current !== null) {
      window.clearTimeout(mobileLoopTimerRef.current);
    }

    // When the scroll settles on the head clone (slot 0) or tail clone (slot
    // count + 1), jump invisibly to the matching real slide so the user can
    // keep swiping in a continuous loop in either direction.
    if (rawSlot === 0 || rawSlot === count + 1) {
      mobileLoopTimerRef.current = window.setTimeout(() => {
        const currentTrack = mobileGalleryRef.current;
        if (!currentTrack || currentTrack.clientWidth <= 0) return;
        const currentWidth = currentTrack.clientWidth;
        const settledSlot = Math.round(currentTrack.scrollLeft / currentWidth);
        if (settledSlot === 0) {
          mobileLoopWrappingRef.current = true;
          currentTrack.scrollTo({
            left: count * currentWidth,
            behavior: "instant" as ScrollBehavior,
          });
          window.requestAnimationFrame(() => {
            mobileLoopWrappingRef.current = false;
          });
        } else if (settledSlot === count + 1) {
          mobileLoopWrappingRef.current = true;
          currentTrack.scrollTo({
            left: 1 * currentWidth,
            behavior: "instant" as ScrollBehavior,
          });
          window.requestAnimationFrame(() => {
            mobileLoopWrappingRef.current = false;
          });
        }
      }, 90);
    }
  }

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
      <div
        inert={lightboxOpen || undefined}
        aria-hidden={lightboxOpen || undefined}
      >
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
        {/* 1. Left Column Top: Mohd-Style Frameless Multi-Photo Gallery */}
        <div className="lg:col-span-7 lg:col-start-1 lg:self-stretch">
          {/* Mobile & Tablet (< lg): Full-bleed infinite-loop horizontal touch-swipeable snap carousel + 2px progress bar */}
          <div className="lg:hidden">
            <div
              ref={mobileGalleryRef}
              onScroll={handleMobileGalleryScroll}
              aria-label={lang === "zh-HK" ? `${title} 作品相集` : `${title} photo gallery`}
              className="reel-x -mx-5 sm:mx-0"
            >
              {mobileLoopPlates.map((slot) => {
                const { key, plate, logicalIndex, isClone } = slot;
                return (
                  <div
                    key={key}
                    aria-hidden={isClone || undefined}
                    className="w-full shrink-0 basis-full snap-center"
                  >
                    <button
                      type="button"
                      tabIndex={isClone ? -1 : undefined}
                      onClick={() => plate.url && openLightbox(logicalIndex)}
                      aria-label={
                        lang === "zh-HK"
                          ? `放大檢視 ${title} 圖片 ${logicalIndex + 1} / ${galleryPlates.length}`
                          : `Zoom ${title} photo ${logicalIndex + 1} of ${galleryPlates.length}`
                      }
                      className="relative block min-h-11 w-full overflow-clip bg-[var(--surface-stage)] text-left"
                    >
                      <LampStage
                        hue={product.art_hue}
                        variant={product.art_variant}
                        lit={plate.url ? false : lit}
                        imageDayUrl={plate.url}
                        imageLitUrl=""
                        aspectClass="aspect-[4/3]"
                        altText={
                          logicalIndex === 0
                            ? title
                            : `${title} (${logicalIndex + 1})`
                        }
                        fit="contain"
                        borderless
                        priority={!isClone && logicalIndex === 0}
                      />
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Mohd-signature minimalist 2px horizontal scroll progress bar + quiet counter */}
            <div className="mt-3 flex items-center gap-3">
              <div
                aria-hidden="true"
                className="relative h-[2px] flex-1 overflow-clip bg-[var(--border-hairline)]"
              >
                <div
                  className="h-full bg-[var(--text-primary)] transition-transform duration-150 ease-out"
                  style={{
                    width: `${100 / galleryPlates.length}%`,
                    transform: `translateX(${mobileSlideIndex * 100}%)`,
                  }}
                />
              </div>
              <span className="tabular-nums text-[10px] tracking-[0.18em] uppercase text-[var(--text-secondary)]">
                {String(mobileSlideIndex + 1).padStart(2, "0")} /{" "}
                {String(galleryPlates.length).padStart(2, "0")}
              </span>
            </div>
          </div>

          {/* Desktop (lg+): Main display stage on top + single-line horizontal
              thumbnail strip below whose bottom edge aligns with the right-hand
              Buy Now button (Agentation 1793351732222 & 1793353250780) */}
          <div
            ref={desktopGalleryRef}
            className="hidden lg:flex lg:flex-col lg:justify-between lg:gap-3"
          >
            <button
              type="button"
              onClick={() =>
                activeHeroPlate?.url && openLightbox(resolvedActivePhotoIndex)
              }
              aria-label={
                lang === "zh-HK"
                  ? `放大檢視 ${title} 圖片 ${resolvedActivePhotoIndex + 1} / ${galleryPlates.length}`
                  : `Zoom ${title} photo ${resolvedActivePhotoIndex + 1} of ${galleryPlates.length}`
              }
              className="group relative block min-h-0 w-full flex-1 overflow-clip bg-[var(--surface-stage)] text-left cursor-zoom-in"
            >
              <LampStage
                hue={product.art_hue}
                variant={product.art_variant}
                lit={activeHeroPlate?.url ? false : lit}
                imageDayUrl={activeHeroPlate?.url ?? ""}
                imageLitUrl=""
                aspectClass="h-full w-full min-h-[18rem]"
                altText={title}
                fit="contain"
                borderless
                priority
              />
            </button>

            {secondaryGalleryPlates.length > 0 && (
              <div
                aria-label={
                  lang === "zh-HK" ? "作品縮圖預覽列" : "Product thumbnail strip"
                }
                className="reel-x shrink-0 flex-nowrap items-stretch gap-3"
              >
                {galleryPlates.map((plate, plateIndex) => {
                  const isCurrentDisplay =
                    plateIndex === resolvedActivePhotoIndex;
                  return (
                    <button
                      key={plate.id}
                      type="button"
                      aria-pressed={isCurrentDisplay}
                      onClick={() => setActivePhotoIndex(plateIndex)}
                      aria-label={
                        lang === "zh-HK"
                          ? `切換主圖預覽 ${title} 圖片 ${plateIndex + 1} / ${galleryPlates.length}`
                          : `Preview ${title} photo ${plateIndex + 1} of ${galleryPlates.length}`
                      }
                      className={`group relative block h-20 w-28 shrink-0 overflow-clip bg-[var(--surface-stage)] text-left transition-opacity xl:h-24 xl:w-32 ${
                        isCurrentDisplay
                          ? "ring-2 ring-[var(--color-glow)] ring-inset opacity-100"
                          : "opacity-75 hover:opacity-100"
                      }`}
                    >
                      <LampStage
                        hue={product.art_hue}
                        variant={product.art_variant}
                        lit={false}
                        imageDayUrl={plate.url}
                        imageLitUrl=""
                        aspectClass="h-full w-full"
                        fit="contain"
                        compact
                        borderless
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* 2. Right Column (Sticky on Desktop, Second on Mobile): Collector Decision & Purchase Panel */}
        <div
          ref={purchasePanelRef}
          className="min-w-0 lg:col-span-5 lg:col-start-8 lg:row-span-3 lg:sticky lg:top-[calc(var(--header-height)+1.5rem)] lg:self-start"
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

          {/* Finish & Colourway Switcher (orthogonal axis 1): shown above Price/CTA
              whenever this model has >1 finish so all colourways stay reachable. */}
          {colourways.length > 1 && (
            <div className="mt-6">
              <p className="text-[11px] tracking-[0.18em] uppercase text-[var(--text-secondary)]">
                {resolveLocaleSiteCopy(
                  siteContent,
                  "product.colourwaysHeading",
                  ui.colourwaysHeading,
                  lang,
                )}{" "}
                ({colourways.length})
              </p>
              <div className="reel-x mt-2.5 gap-2 sm:flex-wrap sm:overflow-visible">
                {colourways.map((sib) => {
                  const sibCopy = sib.content[lang] ?? {};
                  const sibLabel = sibCopy.colourway || sib.model;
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
                      : "border border-[var(--color-glow-ember)] bg-[var(--color-linen)]"
                }`}
              />
              <span>
                {avail === null
                  ? t(ui.stockLoading, lang)
                  : avail > 0
                    ? t(ui.stockAvailable(avail), lang)
                    : t(ui.stockReservation, lang)}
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

            {isSoldOut && !canRecoverPending ? (
              <Link
                ref={(el) => {
                  buyNowBtnRef.current = el;
                }}
                href={`/${lang}/reserve/${product.slug}`}
                className="min-h-12 w-full bg-[var(--text-primary)] py-4 text-xs font-semibold tracking-[0.22em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90 inline-flex items-center justify-center text-center"
              >
                <IntrinsicBilingualSpan text={ui.reservePieceCta} lang={lang} />
              </Link>
            ) : (
              <button
                ref={(el) => {
                  buyNowBtnRef.current = el;
                }}
                type="button"
                disabled={!canOpenCheckout}
                onClick={() => setExpressCheckoutOpen((o) => !o)}
                className="min-h-12 w-full bg-[var(--text-primary)] py-4 text-xs font-semibold tracking-[0.22em] uppercase text-[var(--surface-page)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
              >
                {canRecoverPending
                  ? lang === "zh-HK"
                    ? "恢復未完成訂單"
                    : "Recover pending order"
                  : `${t(ui.buyNow, lang)} · ${formatMoney(product.price_cents * quantity, currency)}`}
              </button>
            )}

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

              <div className="grid grid-cols-1 gap-2.5">
                {/* CARD-TOGGLE-01: a greyed-out Card stays visible (never a
                    mystery missing option) with the reason attached. */}
                <button
                  type="button"
                  onClick={() => setPaymentMethod("card")}
                  disabled={!cardEnabled}
                  aria-disabled={!cardEnabled}
                  className={`min-h-11 w-full border px-3 py-2.5 text-xs tracking-[0.12em] uppercase ${
                    !cardEnabled
                      ? "cursor-not-allowed border-[var(--border-hairline)] text-[var(--text-secondary)] opacity-65"
                      : paymentMethod === "card"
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
                  {!cardEnabled && (
                    <span className="mt-1 block text-xs font-normal tracking-normal normal-case text-[var(--text-secondary)]">
                      {t(ui.checkoutMethodCardDisabledNote, lang)}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMethod("fps")}
                  className={`min-h-11 w-full border px-3 py-2.5 text-xs tracking-[0.12em] uppercase ${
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

              <div className="flex flex-col gap-3">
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

              {/* PAY-FEE-01: disclosed only when Card is offered AND the
                  configured card fee is non-zero, so the notice can never
                  contradict an HK$0 row or a greyed-out FPS-only checkout. */}
              {cardEnabled && cardFeePreviewCents > 0 && (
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

          {/* Other Models in This Series (orthogonal axis 2): invariant family
              rail placed below Delivery Note so it never pushes Price/Buy Now
              down or inflates syncDesktopGalleryHeight. Clicking any model
              always renders the exact same set of family models in order. */}
          {seriesModels.length > 1 && (
            <div
              data-pdp-region="series-models"
              className="mt-6 border-t border-[var(--border-hairline)] pt-5"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] tracking-[0.18em] uppercase text-[var(--text-secondary)]">
                  {resolveLocaleSiteCopy(
                    siteContent,
                    "product.seriesModelsHeading",
                    ui.seriesModelsHeading,
                    lang,
                  )}{" "}
                  ({seriesModels.length})
                </p>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      seriesRailRef.current?.scrollBy({
                        left: -260,
                        behavior: window.matchMedia(
                          "(prefers-reduced-motion: reduce)",
                        ).matches
                          ? "auto"
                          : "smooth",
                      })
                    }
                    aria-label={
                      lang === "zh-HK"
                        ? "向左捲動同系列型號"
                        : "Scroll series models left"
                    }
                    className="inline-flex min-h-11 min-w-11 items-center justify-center border border-[var(--border-hairline)] bg-[var(--surface-card)] text-xs text-[var(--text-primary)] transition-colors hover:border-[var(--color-glow)]"
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      seriesRailRef.current?.scrollBy({
                        left: 260,
                        behavior: window.matchMedia(
                          "(prefers-reduced-motion: reduce)",
                        ).matches
                          ? "auto"
                          : "smooth",
                      })
                    }
                    aria-label={
                      lang === "zh-HK"
                        ? "向右捲動同系列型號"
                        : "Scroll series models right"
                    }
                    className="inline-flex min-h-11 min-w-11 items-center justify-center border border-[var(--border-hairline)] bg-[var(--surface-card)] text-xs text-[var(--text-primary)] transition-colors hover:border-[var(--color-glow)]"
                  >
                    →
                  </button>
                </div>
              </div>
              <div
                ref={seriesRailRef}
                aria-label={resolveLocaleSiteCopy(
                  siteContent,
                  "product.seriesModelsHeading",
                  ui.seriesModelsHeading,
                  lang,
                )}
                className="reel-x relative mt-2.5 gap-2 pb-1"
              >
                {seriesModels.map((entry) => {
                  const rep = entry.representative;
                  const repCopy = rep.content[lang] ?? {};
                  const isCurrentModel = entry.modelKey === productModelKey;
                  const modelLabel = formatProductTitle(
                    rep.model,
                    repCopy.model_alt,
                    entry.variantCount > 1 ? undefined : repCopy.colourway,
                    lang,
                  );
                  const repThumb =
                    (lit ? rep.image_lit_url : rep.image_day_url) ||
                    rep.image_day_url ||
                    rep.image_lit_url;
                  const href = isCurrentModel
                    ? `/${lang}/products/${product.slug}`
                    : `/${lang}/products/${rep.slug}`;
                  return (
                    <Link
                      key={entry.modelKey}
                      href={href}
                      aria-current={isCurrentModel ? "page" : undefined}
                      className={`flex min-h-11 items-center gap-2.5 border px-3 py-1.5 text-xs transition-all ${
                        isCurrentModel
                          ? "border-[var(--color-glow)] bg-[var(--text-primary)] text-[var(--surface-page)] font-medium"
                          : "border-[var(--border-hairline)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:border-[var(--color-glow)]"
                      }`}
                    >
                      {repThumb ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={repThumb}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          className="size-7 shrink-0 bg-[var(--surface-stage)] object-contain p-0.5"
                        />
                      ) : (
                        <span
                          className="inline-block size-2.5 shrink-0 rounded-full border border-black/20"
                          style={{
                            backgroundColor: `hsl(${rep.art_hue} 65% 65%)`,
                          }}
                        />
                      )}
                      <span className="whitespace-nowrap">{modelLabel}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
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
      {((showMobileStickyBar && canOpenCheckout) || (showMobileStickyBar && isSoldOut && !canRecoverPending)) && (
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
            {isSoldOut && !canRecoverPending ? (
              <Link
                href={`/${lang}/reserve/${product.slug}`}
                className="min-h-11 shrink-0 bg-[var(--text-primary)] px-5 py-2.5 text-xs font-semibold tracking-[0.18em] uppercase text-[var(--surface-page)] inline-flex items-center justify-center"
              >
                {t(ui.reserveCta, lang)}
              </Link>
            ) : (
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
            )}
          </div>
        </div>
      )}
      </div>

      {/* Full-Screen PhotoSwipe-Style Lightbox Modal */}
      {lightboxIndex !== null && galleryPlates[lightboxIndex]?.url && (
        <div
          ref={lightboxDialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="fixed inset-0 z-50 flex flex-col justify-between bg-black/95 p-4 text-white sm:p-8 backdrop-blur-md"
        >
          <div className="flex items-center justify-between gap-4">
            <span className="tabular-nums text-xs tracking-[0.2em] uppercase text-white/80">
              {String(lightboxIndex + 1).padStart(2, "0")} /{" "}
              {String(galleryPlates.length).padStart(2, "0")}
            </span>
            <button
              ref={lightboxCloseBtnRef}
              type="button"
              onClick={() => setLightboxIndex(null)}
              aria-label={lang === "zh-HK" ? "關閉放大檢視" : "Close gallery zoom"}
              className="inline-flex min-h-11 min-w-11 items-center justify-center border border-white/25 px-3.5 py-2 text-xs tracking-[0.16em] uppercase text-white transition-colors hover:border-white"
            >
              ✕ {lang === "zh-HK" ? "關閉" : "Close"}
            </button>
          </div>

          <div className="relative my-4 flex min-h-0 flex-1 items-center justify-center">
            {galleryPlates.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setLightboxIndex(
                    (lightboxIndex - 1 + galleryPlates.length) %
                      galleryPlates.length,
                  )
                }
                aria-label={lang === "zh-HK" ? "上一張圖片" : "Previous photo"}
                className="absolute left-0 z-10 inline-flex min-h-11 min-w-11 items-center justify-center border border-white/25 bg-black/60 px-3 text-sm text-white transition-colors hover:border-white"
              >
                ←
              </button>
            )}

            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={galleryPlates[lightboxIndex].url}
              alt={`${title} — ${lightboxIndex + 1} / ${galleryPlates.length}`}
              className="max-h-[78dvh] max-w-full object-contain"
            />

            {galleryPlates.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setLightboxIndex((lightboxIndex + 1) % galleryPlates.length)
                }
                aria-label={lang === "zh-HK" ? "下一張圖片" : "Next photo"}
                className="absolute right-0 z-10 inline-flex min-h-11 min-w-11 items-center justify-center border border-white/25 bg-black/60 px-3 text-sm text-white transition-colors hover:border-white"
              >
                →
              </button>
            )}
          </div>

          <div className="text-center text-xs tracking-[0.16em] uppercase text-white/70">
            {title}
          </div>
        </div>
      )}
    </div>
  );
}
