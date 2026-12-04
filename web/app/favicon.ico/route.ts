import fs from "node:fs/promises";
import path from "node:path";
import { loadPublicSiteConfig } from "@/lib/api";
import { resolveFaviconAction } from "@/lib/site-icons";

export const dynamic = "force-dynamic";

/**
 * Dynamic `/favicon.ico` (favicon override bug fix).
 *
 * The fallback mark used to live at `app/favicon.ico`, which made Next.js
 * auto-inject a static `<link rel="icon" href="/favicon.ico" sizes="32x32"/>`
 * that outranked `brand.favicon_url` in Chrome — and a direct request to
 * `/favicon.ico` always returned the static mark. This route instead:
 *
 * - serves a configured local upload (`/uploads/{uuid}.{ext}` or
 *   `/api/uploads/{uuid}.{ext}`) from `public/uploads/` under the same strict
 *   allowlist (`extractLocalUploadFilename`) and media MIME map as
 *   `app/api/uploads/[filename]/route.ts` — zero path traversal;
 * - redirects absolute `http(s)` favicon URLs to themselves (`307`, never
 *   fetching an arbitrary external URL server-side, so there is no SSRF);
 * - otherwise — no favicon configured, or a read failure — falls through to
 *   the brand-neutral `public/default-favicon.ico`, so `/favicon.ico` NEVER
 *   404s (preserving G-01).
 */

const UPLOAD_CONTENT_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
};

const DEFAULT_ICON_PATH = path.join(process.cwd(), "public", "default-favicon.ico");

function iconResponse(bytes: Buffer, contentType: string): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=60, must-revalidate",
    },
  });
}

async function defaultIconResponse(): Promise<Response> {
  const bytes = await fs.readFile(DEFAULT_ICON_PATH);
  return iconResponse(bytes, "image/x-icon");
}

export async function GET(): Promise<Response> {
  const config = await loadPublicSiteConfig();
  // `resolveFaviconAction` (lib/site-icons.ts) applies the strict local
  // upload allowlist (`extractLocalUploadFilename`) to the configured
  // favicon, so the decision here is the unit-tested one.
  const action = resolveFaviconAction(config.brandFaviconUrl);

  if (action.kind === "upload") {
    const ext = action.filename.slice(action.filename.lastIndexOf(".") + 1);
    const contentType = UPLOAD_CONTENT_TYPES[ext];
    try {
      const bytes = await fs.readFile(
        path.join(process.cwd(), "public", "uploads", action.filename),
      );
      if (contentType) return iconResponse(bytes, contentType);
    } catch {
      // Fall through to the default ICO so `/favicon.ico` NEVER 404s.
    }
  } else if (action.kind === "redirect") {
    return new Response(null, {
      status: 307,
      headers: {
        Location: action.url,
        "Cache-Control": "no-store",
      },
    });
  }

  return defaultIconResponse();
}
