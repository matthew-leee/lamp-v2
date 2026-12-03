export type Locale = "en" | "zh-HK";

export const locales: readonly Locale[] = ["en", "zh-HK"] as const;
export const defaultLocale: Locale = "en";

export const htmlLang: Record<Locale, string> = {
  en: "en",
  "zh-HK": "zh-Hant-HK",
};

export const languageEndonyms: Record<Locale, string> = {
  en: "EN",
  "zh-HK": "中文",
};

export function isLocale(value: string): value is Locale {
  return value === "en" || value === "zh-HK";
}

export function isCjk(locale: Locale): boolean {
  return locale === "zh-HK";
}

export type BilingualText = Record<Locale, string>;

export function t(map: BilingualText, locale: Locale): string {
  return map[locale] ?? map.en;
}

export const ui = {
  navCollection: { en: "Collection", "zh-HK": "典藏系列" },
  navOrderLookup: { en: "Order Lookup", "zh-HK": "訂單查詢" },
  // Founder decision (Agentation round): the header carries a real Contact
  // page in place of the old Provenance anchor.
  navContact: { en: "Contact", "zh-HK": "聯絡我們" },
  contactEyebrow: { en: "Concierge & Enquiries", "zh-HK": "專人聯絡與查詢" },
  contactIntro: {
    en: "Reach our Hong Kong concierge on any of these channels.",
    "zh-HK": "歡迎透過以下任何渠道聯絡香港專員。",
  },
  contactFacebook: { en: "Facebook", "zh-HK": "Facebook" },
  contactInstagram: { en: "Instagram", "zh-HK": "Instagram" },
  contactCarousell: { en: "Carousell", "zh-HK": "Carousell" },
  contactWhatsapp: { en: "WhatsApp", "zh-HK": "WhatsApp" },
  contactEmail: { en: "Email", "zh-HK": "電郵" },
  contactUnset: {
    en: "Not published yet — please reach us on any other channel.",
    "zh-HK": "暫未提供，歡迎透過其他渠道與我們聯絡。",
  },
  contactOpenProfile: { en: "Open Profile", "zh-HK": "開啟專頁" },
  contactOpenWhatsapp: { en: "WhatsApp Us", "zh-HK": "WhatsApp 查詢" },
  contactComposeEmail: { en: "Send Email", "zh-HK": "發送電郵" },
  contactWhatsappMessage: {
    en: "Hello, I would like to enquire about a piece in the collection.",
    "zh-HK": "你好，我想查詢典藏系列中的一件燈飾作品。",
  },
  navBag: { en: "Shopping Cart", "zh-HK": "購物車" },
  heroCta: { en: "Explore Collection ↓", "zh-HK": "瀏覽典藏系列 ↓" },
  galleryPhHeading: {
    en: "GALLERY I · POUL HENNINGSEN FLAGSHIP TABLE SERIES",
    "zh-HK": "第一展區 · Poul Henningsen 經典檯燈系列",
  },
  galleryPanthellaHeading: {
    en: "GALLERY II · VERNER PANTON PANTHELLA 160 V3 PORTABLE SERIES",
    "zh-HK": "第二展區 · Verner Panton Panthella 160 V3 便攜檯燈全色系長廊",
  },
  atmosphereDay: { en: "Daylight 5500K", "zh-HK": "日光 5500K" },
  atmosphereNight: { en: "Nocturne 2700K", "zh-HK": "夜覽 2700K" },
  atmosphereDayShort: { en: "5500K", "zh-HK": "5500K" },
  atmosphereNightShort: { en: "2700K", "zh-HK": "2700K" },
  defaultExhibitionTitle: { en: "LIGHTING EXHIBITION", "zh-HK": "建築燈飾典藏展" },
  viewCanvas: { en: "Exhibition Grid", "zh-HK": "展廳陳列" },
  viewIndex: { en: "Archival Index", "zh-HK": "典藏目錄" },
  filterAll: { en: "All Pieces", "zh-HK": "全部作品" },
  stockAvailable: (n: number) => ({
    en: `${n} available in HK vault`,
    "zh-HK": `香港存倉尚餘 ${n} 件`,
  }),
  stockReservation: { en: "Available by Reservation", "zh-HK": "預訂留貨" },
  reserveCta: { en: "Reserve", "zh-HK": "預訂留貨" },
  reservePieceCta: { en: "Reserve This Piece", "zh-HK": "預訂此作品" },
  reservePieceLabel: { en: "Piece", "zh-HK": "作品" },
  reserveEyebrow: { en: "Reservation Request", "zh-HK": "預訂留貨申請" },
  reserveHeading: { en: "Reserve This Piece", "zh-HK": "預訂此作品" },
  reserveIntro: {
    en: "This piece is currently available by reservation. Leave your contact details and our concierge will confirm availability and next steps.",
    "zh-HK":
      "此作品現正接受預訂留貨。留下閣下聯絡資料，專員將盡快確認貨況及下一步安排。",
  },
  reserveBackToPiece: { en: "Back to Piece", "zh-HK": "返回作品" },
  reserveBackToCollection: { en: "Back to Exhibition", "zh-HK": "返回首發典藏" },
  reserveFieldName: { en: "Full Name *", "zh-HK": "姓名 *" },
  reserveFieldEmail: { en: "Email (Optional)", "zh-HK": "電郵（選填）" },
  reserveFieldPhone: { en: "Phone / WhatsApp (Optional)", "zh-HK": "電話 / WhatsApp（選填）" },
  reserveFieldNote: { en: "At least one of Email or Phone / WhatsApp is required so we can contact you.", "zh-HK": "電郵與電話 / WhatsApp 須至少填寫其一，以便專員聯絡閣下。" },
  reservePreferredContact: { en: "Preferred Contact Method (Optional)", "zh-HK": "偏好聯絡方式（選填）" },
  reserveContactWhatsApp: { en: "WhatsApp", "zh-HK": "WhatsApp" },
  reserveContactEmail: { en: "Email", "zh-HK": "電郵" },
  reserveContactPhone: { en: "Phone", "zh-HK": "電話" },
  reserveQuantity: { en: "Desired Quantity", "zh-HK": "期望數量" },
  reserveNotesLabel: { en: "Notes (Optional)", "zh-HK": "備註（選填）" },
  reserveNotesPlaceholder: {
    en: "Renovation timeline, project enquiry, preferred delivery window…",
    "zh-HK": "裝修時間表、項目查詢、期望送遞時段…",
  },
  reserveSubmit: { en: "Submit Reservation Request", "zh-HK": "提交預訂申請" },
  reserveSubmitting: { en: "Submitting…", "zh-HK": "提交中…" },
  reserveConfirmHeading: { en: "Reservation Request Received", "zh-HK": "已收到預訂申請" },
  reserveConfirmCopy: {
    en: "Our concierge will contact you shortly to confirm availability and arrangements.",
    "zh-HK": "專員將盡快與閣下聯絡，確認貨況及交收安排。",
  },
  reserveReferenceCode: { en: "Reference Code", "zh-HK": "參考編號" },
  reserveEmailSent: {
    en: "A confirmation email has been sent to the email address you provided.",
    "zh-HK": "確認電郵已寄往閣下提供的電郵地址。",
  },
  reserveConciergeCta: { en: "WhatsApp Concierge", "zh-HK": "WhatsApp 專員" },
  reserveErrorName: { en: "Please enter your full name.", "zh-HK": "請輸入閣下姓名。" },
  reserveErrorContact: {
    en: "Please provide at least an email address or a phone number.",
    "zh-HK": "請提供電郵地址或電話號碼其中至少一項。",
  },
  reserveErrorEmail: {
    en: "That email address looks incomplete. Please enter a full address such as collector@example.com.",
    "zh-HK": "電郵地址格式不正確，請輸入完整的電郵地址（例如 collector@example.com）。",
  },
  reserveErrorPhone: {
    en: "That phone number looks incomplete. Please enter a number with at least 6 digits.",
    "zh-HK": "電話號碼格式不正確，請輸入至少 6 位數字的電話號碼。",
  },
  reserveErrorServer: {
    en: "Could not submit your reservation request. Please try again.",
    "zh-HK": "未能提交預訂申請，請稍後再試。",
  },
  reserveErrorRateLimited: {
    en: "Too many reservation requests. Please try again in a few minutes.",
    "zh-HK": "預訂請求過於頻繁，請稍後再試。",
  },
  reserveErrorNotFound: {
    en: "This piece is no longer available for reservation.",
    "zh-HK": "此作品目前無法提交預訂。",
  },
  reserveErrorInvalid: {
    en: "Please review your details and try again.",
    "zh-HK": "請檢查輸入資料後再試。",
  },
  stockLoading: { en: "Checking vault...", "zh-HK": "核實存倉中..." },
  addToBag: { en: "Add to Cart", "zh-HK": "加入購物車" },
  addedToBag: { en: "Added to Cart", "zh-HK": "已加入購物車" },
  buyNow: { en: "Buy Now", "zh-HK": "立即選購" },
  viewDetails: { en: "Inspect Piece", "zh-HK": "細賞作品" },
  backToCollection: { en: "Back to Exhibition", "zh-HK": "返回首發典藏" },
  stageModeDay: { en: "Daylight Cutout", "zh-HK": "日光實物" },
  stageModeNight: { en: "2700K Lit", "zh-HK": "2700K 點亮" },
  stageModeScale: { en: "Scale & Blueprint", "zh-HK": "比例與藍圖" },
  colourwaysHeading: { en: "Finish & Colourway", "zh-HK": "色調及表面處理" },
  seriesModelsHeading: {
    en: "Other Models in This Series",
    "zh-HK": "同系列其他燈飾型號",
  },
  specDesigner: { en: "Designer", "zh-HK": "設計師" },
  specYear: { en: "Year", "zh-HK": "設計年份" },
  specDimensions: { en: "Dimensions", "zh-HK": "尺寸規格" },
  specLightSource: { en: "Light Source", "zh-HK": "光源規格" },
  specElectrical: { en: "HK Electrical & Plug", "zh-HK": "香港電壓與插頭規格" },
  specHeritage: { en: "Architectural Heritage", "zh-HK": "建築與光學傳承" },
  conciergeCta: { en: "WhatsApp Private Concierge", "zh-HK": "WhatsApp 私人專員查詢" },
  deliveryNote: {
    en: "Complimentary Hong Kong courier or personal hand-delivery arranged upon settlement.",
    "zh-HK": "完成付款後，由專人安排香港免費速遞或親自送遞交收。",
  },
  bagTitle: { en: "Shopping Cart", "zh-HK": "購物車" },
  bagEmptyTitle: { en: "Your shopping cart is currently empty.", "zh-HK": "你的購物車目前沒有作品。" },
  bagEmptySubtitle: {
    en: "Explore highlighted pieces from the opening drop below:",
    "zh-HK": "瀏覽以下首發企劃精選編號作品：",
  },
  bagSubtotal: { en: "Subtotal", "zh-HK": "小計" },
  bagProceedCheckout: { en: "Proceed to Checkout & Settlement", "zh-HK": "前往結帳及付款" },
  bagClear: { en: "Clear Cart", "zh-HK": "清空購物車" },
  checkoutTitle: { en: "Checkout & Payment Settlement", "zh-HK": "結帳及付款交收" },
  checkoutMethodCard: {
    en: "Credit Card via Stripe (Instant Settlement · 30m Hold)",
    "zh-HK": "信用卡即時付款（Stripe · 30 分鐘留貨保障）",
  },
  checkoutMethodFps: {
    en: "Hong Kong FPS Faster Payment (24h Hold · Zero Fee)",
    "zh-HK": "香港轉數快 FPS（24 小時留貨 · 免手續費）",
  },
  // CARD-TOGGLE-01: the operator can grey Card out; the method stays visible
  // (never a mystery third option) and points the buyer at HK FPS instead.
  checkoutMethodCardDisabledNote: {
    en: "Temporarily unavailable — use FPS",
    "zh-HK": "暫未開放 — 請選用轉數快",
  },
  // CARD-TOGGLE-01 banner shown on a pre-existing card hold while the operator
  // has turned Card checkout off.
  checkoutCardDisabledBannerTitle: {
    en: "Card checkout is currently unavailable",
    "zh-HK": "信用卡結帳暫未開放",
  },
  checkoutCardDisabledBannerBody: {
    en: "Card settlement is temporarily turned off. Please cancel this hold below and place your order via HK FPS (0% fee).",
    "zh-HK":
      "信用卡付款功能暫時關閉。請於下方取消此留貨訂單，並改用香港轉數快 (FPS，HK$0 手續費) 重新下單。",
  },
  checkoutFieldName: { en: "Collector Full Name *", "zh-HK": "藏家姓名 *" },
  checkoutFieldEmail: {
    en: "Email Address (for Order Pass & Receipt) *",
    "zh-HK": "電郵地址（接收訂單確認書及收據）*",
  },
  checkoutFieldPhone: {
    en: "WhatsApp / Mobile Number *",
    "zh-HK": "WhatsApp / 聯絡電話 *",
  },
  checkoutFieldAddress: {
    en: "Hong Kong Delivery Address (Optional)",
    "zh-HK": "香港送遞地址（選填）",
  },
  checkoutHoldTitle: {
    en: "Vault Stock Atomically Locked for Your Order",
    "zh-HK": "存倉已為閣下原子鎖定（防止超賣）",
  },
  checkoutHoldSubtitle: {
    en: "Complete settlement before the hold timer expires to secure your pieces.",
    "zh-HK": "請於倒數結束前完成付款，逾時配額將自動釋放予其他藏家。",
  },
  // PAY-FEE-01: Stripe commission pass-through breakdown. These five keys are
  // rendered before payment (cart + PDP), while waiting for payment, on the
  // settled Collector Certificate and in every transactional receipt.
  checkoutSummarySubtotal: {
    en: "Subtotal (Excl. Stripe Fee)",
    "zh-HK": "作品小計（未含手續費）",
  },
  checkoutSummaryStripeFee: {
    en: "Stripe Card Processing Fee",
    "zh-HK": "Stripe 信用卡手續費",
  },
  checkoutSummaryStripeFeeWaived: {
    en: "Waived (HK$0 via FPS)",
    "zh-HK": "免手續費（轉數快 HK$0）",
  },
  checkoutSummaryTotal: {
    en: "Total Payable",
    "zh-HK": "應付總額",
  },
  checkoutFeeNotice: {
    en: "Paying by Stripe Credit Card transfers the gateway commission to the order total (rounded up to the nearest dollar). Choose HK FPS for zero fee.",
    "zh-HK": "選擇 Stripe 信用卡付款將由買家承擔平台手續費（進位至整數港元）；選擇香港轉數快 (FPS) 則免收手續費。",
  },
  orderStatusMap: {
    reserved: { en: "Reserved · Awaiting Payment", "zh-HK": "已留貨 · 待完成付款" },
    paid: { en: "Paid · Confirmed", "zh-HK": "已付款 · 訂單已確認" },
    fulfilled: { en: "Fulfilled · Dispatched", "zh-HK": "已完成 · 已安排派遞" },
    expired: { en: "Hold Expired", "zh-HK": "留貨時限已過" },
    cancelled: { en: "Cancelled", "zh-HK": "已取消" },
    late_payment_review: { en: "Payment Under Concierge Review", "zh-HK": "款項正由專員核實中" },
    returned_quarantined: { en: "Returned · In Inspection", "zh-HK": "已退回 · 檢驗中" },
  } as Record<string, BilingualText>,

  // Single source of truth for the Site Copy Studio defaults. The studio's
  // `defaultValue` is what `/admin/site-content` shows when a `site_content`
  // row is absent (or was cleared to fall back), and it matches the shipped
  // storefront fallback, so a studio preview can never drift from the live
  // page. Keep these literals here rather than duplicating them in the page.
  heroLeadFallback: {
    en: "Sculptural Danish light, in Hong Kong.",
    "zh-HK": "丹麥建築光影 · 香港現貨典藏",
  },
  dropFramingFallback: {
    en: "Authentic European lighting icons, curated in Hong Kong for direct local delivery.",
    "zh-HK": "精選歐洲經典建築燈飾，香港現貨典藏，專人預約直送府上。",
  },
  enquiryMessageTemplateFallback: {
    en: "Hello {brand}, I would like to enquire about {subject}.",
    "zh-HK": "你好 {brand}，我想查詢關於 {subject} 的詳情。",
  },
  footerLocationFallback: { en: "Hong Kong", "zh-HK": "香港" },
  metaHomeTitleFallback: {
    en: "{brand} | Curated Architectural Lighting",
    "zh-HK": "{brand} | 典藏建築燈飾展",
  },
  metaHomeDescriptionFallback: {
    en: "{brand} curated design exhibition, Hong Kong.",
    "zh-HK": "{brand} 香港限量典藏設計展。",
  },
  metaProductDescriptionTemplateFallback: {
    en: "{subject} · {brand}",
    "zh-HK": "{subject} · {brand}",
  },
};

/**
 * Resolves one operator-editable site-copy row as a bilingual pair.
 *
 * The DB value wins per locale, independently: an operator can translate only
 * one language and the other keeps the shipped `ui.*` default. A blank (or
 * whitespace-only) row is treated as unset, so clearing a field in the Site
 * Copy Studio can never blank a control on the storefront.
 */
export function resolveBilingualSiteCopy(
  siteContent: Record<string, Record<string, string>> | null | undefined,
  key: string,
  fallback: BilingualText,
): BilingualText {
  return {
    en: (siteContent?.[key]?.en ?? "").trim() || fallback.en,
    "zh-HK": (siteContent?.[key]?.["zh-HK"] ?? "").trim() || fallback["zh-HK"],
  };
}

/** Locale convenience wrapper around {@link resolveBilingualSiteCopy}. */
export function resolveLocaleSiteCopy(
  siteContent: Record<string, Record<string, string>> | null | undefined,
  key: string,
  fallback: BilingualText,
  locale: Locale,
): string {
  return resolveBilingualSiteCopy(siteContent, key, fallback)[locale];
}
