import { notFound } from "next/navigation";
import {
  catalogueProductFromOrderItem,
  getApiBaseUrl,
  loadStorefrontData,
} from "@/lib/api";
import {
  buildOrderEmailHtml,
  type EmailOrderItemSummary,
} from "@/lib/email-receipt";
import { formatProductTitle } from "@/lib/format";
import { isLocale, type Locale } from "@/lib/i18n";
import {
  allowSimulatedCardCheckout,
  isHostedStripeCheckoutReadyLive,
} from "@/lib/stripe-checkout";
import CheckoutSettlementClient, {
  type PublicOrderData,
} from "@/components/checkout-settlement-client";

export const dynamic = "force-dynamic";

export default async function CheckoutSettlementPage({
  params,
  searchParams,
}: {
  params: Promise<{ lang: string; code: string }>;
  searchParams: Promise<{ session_id?: string }>;
}) {
  const { lang, code } = await params;
  const { session_id: sessionId } = await searchParams;
  if (!isLocale(lang)) notFound();
  const locale: Locale = lang;

  const [orderRes, storefront] = await Promise.all([
    fetch(`${getApiBaseUrl()}/api/orders/${encodeURIComponent(code)}`, {
      cache: "no-store",
    }),
    loadStorefrontData(),
  ]);

  if (!orderRes.ok) {
    notFound();
  }

  const order = (await orderRes.json()) as PublicOrderData;
  const { catalogue, config, siteContent } = storefront;

  // DATA-01 / CART-01: an SKU deactivated after the sale is no longer in the
  // public catalogue, so fall back to the enriched snapshot carried by the
  // order itself — the Collector's Pass must still show the real product.
  const orderItemsForDisplay = order.items ?? [];
  const primaryItemSnapshot =
    orderItemsForDisplay.find((it) => it.product_slug === order.product_slug) ??
    orderItemsForDisplay[0];
  const product =
    catalogue.products.find((p) => p.slug === order.product_slug) ??
    catalogueProductFromOrderItem(primaryItemSnapshot);

  // PAY-FEE-01: the DB-authoritative subtotal and Stripe commission. Legacy
  // orders omit `subtotal_cents`, so it is derived from total minus fee.
  const paymentFeeCents = Number(order.payment_fee_cents ?? 0);
  const subtotalCents = Number(
    order.subtotal_cents ?? order.total_cents - paymentFeeCents,
  );

  const rawItems =
    order.items && order.items.length > 0
      ? order.items
      : [
          {
            product_id: 0,
            product_slug: order.product_slug,
            quantity: order.quantity,
            unit_price_cents: order.unit_price_cents,
            line_total_cents: subtotalCents,
          },
        ];

  const itemSummaries: EmailOrderItemSummary[] = rawItems.map((it) => {
    const p =
      catalogue.products.find((cp) => cp.slug === it.product_slug) ??
      catalogueProductFromOrderItem(it);
    const copy = p?.content[locale] ?? {};
    const title = p
      ? formatProductTitle(p.model, copy.model_alt, copy.colourway, locale)
      : it.product_slug;
    return {
      productTitle: title,
      productSlug: it.product_slug,
      quantity: it.quantity,
      unitPriceCents: it.unit_price_cents,
      lineTotalCents: it.line_total_cents,
    };
  });

  const copy = product?.content[locale] ?? {};
  const productTitle = product
    ? formatProductTitle(product.model, copy.model_alt, copy.colourway, locale)
    : order.product_slug;

  const emailReceipt = buildOrderEmailHtml({
    orderCode: order.order_code,
    status: order.status,
    paymentMethod: order.payment_method,
    productTitle,
    productSlug: order.product_slug,
    quantity: order.quantity,
    unitPriceCents: order.unit_price_cents,
    subtotalCents,
    paymentFeeCents,
    totalCents: order.total_cents,
    currency: order.currency,
    siteContent,
    items: itemSummaries,
    fpsReference: order.fps_reference,
    expiresAt: order.expires_at,
    createdAt: order.created_at,
    brandName: config.brandName,
    siteUrl: config.siteUrl,
    locale,
  });

  const stripePublishableKey =
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim() || null;
  // STRIPE-01: the hosted Stripe button only appears when a session could
  // actually be settled and returned from (key + signing secret + canonical
  // HTTPS site URL, and in production the Rust API confirming it can verify
  // the webhook) — never a button that ends in a 503.
  const stripeRedirectConfigured = await isHostedStripeCheckoutReadyLive(
    process.env,
    config.siteUrl,
    getApiBaseUrl(),
  );

  // VAL-02 / LANG-01: `delivery_address` is optional end to end. Normalizing it
  // to a trimmed string here keeps the settlement client's rendering honest —
  // an order placed without an address (or a public payload that omits the
  // field) renders the localized "concierge will confirm" note instead of an
  // empty line, in the customer's own language.
  const initialOrder: PublicOrderData = {
    ...order,
    delivery_address: (order.delivery_address ?? "").trim(),
    email_receipt: emailReceipt,
  };

  return (
    <CheckoutSettlementClient
      lang={locale}
      initialOrder={initialOrder}
      product={product}
      allProducts={catalogue.products}
      totalPieces={catalogue.total_pieces}
      brandName={config.brandName}
      whatsappNumber={config.whatsappNumber}
      fpsId={config.fpsId}
      fpsAccountName={config.fpsAccountName}
      fpsQrUrl={config.fpsQrUrl}
      stripePublishableKey={stripePublishableKey}
      stripeRedirectConfigured={stripeRedirectConfigured}
      allowSimulatedCard={allowSimulatedCardCheckout(process.env)}
      cardEnabled={config.cardEnabled}
      returnSessionId={sessionId ?? null}
    />
  );
}
