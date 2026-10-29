import { revalidatePath } from "next/cache";
import {
  adminFetch,
  verifyAdminSession,
  verifySameOriginRequest,
} from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  // G17: second-layer CSRF guard for the web tier's own mutation endpoints.
  if (!verifySameOriginRequest(request)) {
    return Response.json(
      { error: "Cross-origin request rejected" },
      { status: 403 },
    );
  }
  const session = await verifyAdminSession();
  if (!session) {
    return new Response(null, { status: 303, headers: { Location: "/admin/login" } });
  }
  const form = await request.formData();
  const action = String(form.get("action") ?? "save");
  const key = String(form.get("key") ?? "").trim();

  if (action === "save_pair") {
    const valEn = String(form.get("value_en") ?? "").trim();
    const valZh = String(form.get("value_zh") ?? "").trim();
    for (const [locale, value] of [
      ["en", valEn],
      ["zh-HK", valZh],
    ] as const) {
      if (value !== "") {
        const { ok, data } = await adminFetch("/api/admin/site-content", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key, locale, value }),
        });
        if (!ok) {
          const err = (data as { error?: string } | null)?.error ?? "Save failed";
          return new Response(null, {
            status: 303,
            headers: {
              Location: `/admin/site-content?error=${encodeURIComponent(err)}`,
            },
          });
        }
      } else {
        // Clearing a box means "fall back to the shipped default", so the
        // override row is deleted rather than stored as an empty string. A
        // 404 is success here: the row was already absent, which is exactly
        // the requested end state.
        const { ok, status, data } = await adminFetch(
          `/api/admin/site-content/${encodeURIComponent(key)}/${encodeURIComponent(locale)}`,
          { method: "DELETE" },
        );
        if (!ok && status !== 404) {
          const err =
            (data as { error?: string } | null)?.error ?? "Delete failed";
          return new Response(null, {
            status: 303,
            headers: {
              Location: `/admin/site-content?error=${encodeURIComponent(err)}`,
            },
          });
        }
      }
    }
    revalidatePath("/", "layout");
    return new Response(null, {
      status: 303,
      headers: {
        Location: `/admin/site-content?saved=${encodeURIComponent(`${key} (EN + 繁體中文)`)}`,
      },
    });
  }

  const locale = String(form.get("locale") ?? "en").trim();
  const value = String(form.get("value") ?? "").trim();

  if (action === "delete") {
    const { ok, data } = await adminFetch(
      `/api/admin/site-content/${encodeURIComponent(key)}/${encodeURIComponent(locale)}`,
      { method: "DELETE" },
    );
    revalidatePath("/", "layout");
    if (!ok) {
      const err = (data as { error?: string } | null)?.error ?? "Delete failed";
      return new Response(null, {
        status: 303,
        headers: {
          Location: `/admin/site-content?error=${encodeURIComponent(err)}`,
        },
      });
    }
    return new Response(null, {
      status: 303,
      headers: {
        Location: `/admin/site-content?saved=${encodeURIComponent(`Deleted ${key} (${locale})`)}`,
      },
    });
  }

  const { ok, data } = await adminFetch("/api/admin/site-content", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, locale, value }),
  });
  revalidatePath("/", "layout");
  if (!ok) {
    const err = (data as { error?: string } | null)?.error ?? "Save failed";
    return new Response(null, {
      status: 303,
      headers: { Location: `/admin/site-content?error=${encodeURIComponent(err)}` },
    });
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: `/admin/site-content?saved=${encodeURIComponent(`${key} (${locale})`)}`,
    },
  });
}
