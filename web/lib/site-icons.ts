import type { Metadata } from "next";

/**
 * Pure site-icon helpers for the browser tab icon (`brand.favicon_url`).
 *
 * Why this exists (favicon override bug): the fallback mark used to live at
 * `app/icon.svg` + `app/favicon.ico`, i.e. Next.js App Router file-based
 * metadata conventions. Next then unconditionally auto-injected
 * `<link rel="icon" href="/favicon.ico" type="image/x-icon" sizes="32x32"/>`
 * into `<head>` even when an operator had configured `brand.favicon_url` —
 * Chrome prefers that exact `sizes="32x32"` static `.ico` over the configured
 * URL (`sizes="any"`), and a direct request to `/favicon.ico` always returned
 * the old static mark. The fallback therefore now lives in `public/` as
 * `default-icon.svg` + `default-favicon.ico`, and `/favicon.ico` is a dynamic
 * route (`app/favicon.ico/route.ts`) that serves the configured upload, a
 * redirect for absolute http(s) URLs, or the brand-neutral fallback ICO —
 * never a 404.
 *
 * Pure and dependency-free (the `next` import is type-only) so `node:test`
 * can import this module directly with no Next runtime.
 */

const ICON_MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

/** Maps a favicon URL's file extension to an icon MIME type. */
export function inferIconMimeType(url: string): string | undefined {
  const clean = (url ?? "").split("?")[0]?.split("#")[0] ?? "";
  const lastSlash = clean.lastIndexOf("/");
  const filename = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean;
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return undefined;
  const ext = filename.slice(dot).toLowerCase();
  return ICON_MIME_BY_EXTENSION[ext];
}

/**
 * Strict allowlist for a local operator upload URL (`/uploads/{uuid}.{ext}`
 * or `/api/uploads/{uuid}.{ext}`) — mirrors the naming contract enforced by
 * `app/api/uploads/[filename]/route.ts`. Returns the safe filename or `null`,
 * so a value can never traverse outside `public/uploads/`.
 */
export function extractLocalUploadFilename(url: string): string | null {
  const clean = (url ?? "").trim().split("?")[0]?.split("#")[0] ?? "";
  const match = /^(?:\/api)?\/uploads\/([0-9a-f-]{36}\.(?:jpg|png|webp|avif))$/.exec(
    clean,
  );
  return match ? (match[1] ?? null) : null;
}

/** Decision of the dynamic `/favicon.ico` route for one configured value. */
export type FaviconAction =
  | { kind: "upload"; filename: string }
  | { kind: "redirect"; url: string }
  | { kind: "default" };

/**
 * Pure decision step of `app/favicon.ico/route.ts`: a blank favicon falls
 * back to the default ICO, a local upload filename is served from
 * `public/uploads/` (never traversed), an absolute `http(s)` URL is
 * redirected to (never fetched), and anything else falls back. Exported
 * here — not from the route file, which may not export non-route fields —
 * so `node:test` can pin the contract without a live API.
 */
export function resolveFaviconAction(
  brandFaviconUrl: string | null | undefined,
): FaviconAction {
  const trimmed = (brandFaviconUrl ?? "").trim();
  if (trimmed === "") return { kind: "default" };
  const uploadFilename = extractLocalUploadFilename(trimmed);
  if (uploadFilename) return { kind: "upload", filename: uploadFilename };
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.hostname !== "" &&
        !/[\r\n]/.test(trimmed)
      ) {
        return { kind: "redirect", url: parsed.toString() };
      }
    } catch {
      return { kind: "default" };
    }
  }
  return { kind: "default" };
}

/** `Metadata["icons"]` shape, kept structural so tests need no Next import. */
export type SiteIconsMetadata = NonNullable<Metadata["icons"]>;

/**
 * Resolves the `<head>` icon set for a configured favicon URL.
 *
 * Configured favicon: one image offered at 32×32, 192×192 and `any` (so a
 * full-size upload still gets a crisp favicon), plus shortcut + apple entries,
 * typed by extension when it is a known image type. Blank/null (white-label
 * fallback): the brand-neutral SVG mark plus the default ICO at
 * `sizes="32x32"` — `/favicon.ico` itself is the dynamic route that serves
 * the configured upload or this same fallback ICO, so it never 404s.
 */
export function buildSiteIconsMetadata(
  faviconUrl: string | null | undefined,
): SiteIconsMetadata {
  const trimmed = faviconUrl?.trim() ?? "";
  if (trimmed !== "") {
    const type = inferIconMimeType(trimmed);
    const typed = type ? { type } : {};
    return {
      icon: [
        { url: trimmed, sizes: "32x32", ...typed },
        { url: trimmed, sizes: "192x192", ...typed },
        { url: trimmed, sizes: "any", ...typed },
      ],
      shortcut: [{ url: trimmed, ...typed }],
      apple: [{ url: trimmed, ...typed }],
    };
  }
  return {
    icon: [
      { url: "/default-icon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", type: "image/x-icon", sizes: "32x32" },
    ],
    shortcut: [{ url: "/favicon.ico", type: "image/x-icon" }],
  };
}
