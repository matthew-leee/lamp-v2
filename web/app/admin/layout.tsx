import type { Metadata } from "next";
import type { ReactNode } from "react";
import "../globals.css";
import { loadPublicSiteConfig } from "@/lib/api";
import { buildSiteIconsMetadata } from "@/lib/site-icons";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const config = await loadPublicSiteConfig();
  return {
    title: { default: "Operator Studio", template: "%s · Operator Studio" },
    robots: { index: false, follow: false },
    icons: buildSiteIconsMetadata(config.brandFaviconUrl),
  };
}

/**
 * Operator-studio document shell.
 *
 * HYDRATION-MISMATCH (founder report 2026-10-30, `/admin/site-content`):
 * Chromium's built-in Autofill agent stamps `__gcrremoteframetoken` onto frames
 * and `__gcruniqueid` onto every form element and its text-like controls BEFORE
 * React hydrates the server HTML, so React 19 reports
 * "A tree hydrated but some attributes of the server rendered HTML didn't match
 * the client properties. This won't be patched up."
 *
 * Those attributes are the BROWSER's, never ours: the server-rendered HTML
 * contains none (verified against `/admin/login` output), headless Chromium
 * without the desktop autofill agent injects none, and nothing in the app reads
 * them. `suppressHydrationWarning` is React's documented escape hatch for
 * script/browser-mutated DOM and is exactly ONE level deep, so a genuine
 * mismatch in a descendant subtree is still reported. It is applied on every
 * admin form control (the studio is the one surface where an operator's Chrome
 * autofill is always active), and on the root shell here for the frame token.
 */
export default function AdminRootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-atmosphere="day" suppressHydrationWarning>
      <body
        className="min-h-dvh bg-[var(--surface-page)] font-sans text-[var(--text-primary)] antialiased"
        suppressHydrationWarning
      >
        {children}
      </body>
    </html>
  );
}
