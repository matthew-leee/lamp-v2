import { revalidatePath } from "next/cache";
import { getApiBaseUrl } from "@/lib/api";
import {
  closeCardHoldBeforeRelease,
  type CardHoldCloseFailure,
} from "@/lib/card-hold-release";

export const dynamic = "force-dynamic";

const MESSAGES: Record<CardHoldCloseFailure["code"], { en: string; zh: string }> = {
  not_found: {
    en: "Order not found.",
    zh: "找不到此訂單。",
  },
  not_reserved: {
    en: "This order is no longer reserved.",
    zh: "此訂單已不在留貨狀態。",
  },
  lock_failed: {
    en: "Could not start the cancellation. Please try again.",
    zh: "暫時未能取消留貨，請稍後再試。",
  },
  gateway_unavailable: {
    en: "Card gateway is unavailable, so the payment link cannot be closed yet. Please try again later.",
    zh: "信用卡付款閘道暫時無法使用，未能關閉付款連結，請稍後再試。",
  },
  already_paid: {
    en: "This order has already been paid on Stripe.",
    zh: "此訂單已於 Stripe 完成付款，無法取消。",
  },
  stripe_unconfirmed: {
    en: "Could not confirm the payment link is closed. Your hold is unchanged — please try again.",
    zh: "未能確認付款連結已關閉，留貨維持不變，請再試一次。",
  },
  mark_closed_failed: {
    en: "Could not start the cancellation. Please try again.",
    zh: "暫時未能取消留貨，請稍後再試。",
  },
};

/**
 * Customer self-service cancellation of a reserved hold (STOCK-01 /
 * STRIPE-01). Stock is released ONLY once no payable Stripe link can exist:
 * the shared pre-release protocol (`closeCardHoldBeforeRelease`: lock ->
 * every Stripe session of the order confirmed closed -> mark-closed) runs
 * first, and the Rust `/cancel` itself refuses a card hold without it.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  const { code } = await params;
  const requested = (await request.json().catch(() => ({}))) as { locale?: unknown };
  const isZh = requested.locale === "zh-HK";
  const apiBase = getApiBaseUrl();

  const closed = await closeCardHoldBeforeRelease({
    apiBase,
    orderCode: code,
    env: process.env,
  });
  if (!closed.ok) {
    const message = MESSAGES[closed.code];
    return Response.json(
      { error: isZh ? message.zh : message.en, code: closed.code },
      { status: closed.status },
    );
  }

  const res = await fetch(
    `${apiBase}/api/orders/${encodeURIComponent(code)}/cancel`,
    { method: "POST", cache: "no-store" },
  );
  const data = await res.json().catch(() => ({}));
  if (res.ok) {
    revalidatePath("/", "layout");
  }
  return Response.json(data, { status: res.status });
}
