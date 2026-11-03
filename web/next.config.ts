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

/**
 * OPS-01: a Caddy site address accepts several hostnames in one directive
 * (`dev.example.test, dev.1-2-3-4.sslip.io`), and operators copy that same
 * string into `DEV_SITE_DOMAIN`. Split on commas and whitespace and reduce each
 * token to its bare hostname so the multi-host preview admits every host, with
 * blank tokens simply dropped.
 */
function hostnamesOfSiteAddressList(value: string | undefined): string[] {
  const tokens = value?.split(/[,\s]+/) ?? [];
  return tokens
    .map((token) => hostnameOfSiteUrl(token))
    .filter((hostname): hostname is string => hostname !== null);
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
// and for local `next dev`. `DEV_SITE_DOMAIN` mirrors Caddy's site address, so
// it may hold a comma/space-separated list of hosts — every token is admitted.
const configuredDevOrigins = [
  ...hostnamesOfSiteAddressList(process.env.DEV_SITE_DOMAIN),
  ...hostnamesOfSiteAddressList(process.env.NEXT_PUBLIC_SITE_URL),
];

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
