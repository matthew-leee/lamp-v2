import type { NextConfig } from "next";

/**
 * OPS-01: extract the bare hostname from a site URL so it can be matched
 * against a developer-origin request. Accepts both full URLs
 * (`https://example.test`) and bare hostnames (`example.test:3003`); anything
 * unparsable is dropped rather than crashing the build.
 */
function hostnameOfSiteUrl(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`).hostname || null;
  } catch {
    return null;
  }
}

// OPS-01: the persistent dev preview is served through Caddy on the sslip.io
// hostnames below, so Next must accept dev-server requests whose Host/Origin
// is one of them (otherwise Next 15.5 blocks cross-origin dev requests and
// the HMR/Agentation asset requests fail). Production builds ignore this
// list entirely.
//
// The deployed hostnames are read from the environment (`DEV_SITE_DOMAIN` and
// the hostname of `NEXT_PUBLIC_SITE_URL`) so a redeploy behind a different
// domain needs no source edit; the sslip.io defaults stay for the current VPS
// and for local `next dev`.
const configuredDevOrigins = [
  process.env.DEV_SITE_DOMAIN,
  hostnameOfSiteUrl(process.env.NEXT_PUBLIC_SITE_URL),
].flatMap((origin) => {
  const trimmed = origin?.trim();
  return trimmed ? [trimmed] : [];
});

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  allowedDevOrigins: [
    ...new Set([
      ...configuredDevOrigins,
      "dev.89-167-15-159.sslip.io",
      "89-167-15-159.sslip.io",
      "localhost",
    ]),
  ],
};

export default nextConfig;
