/**
 * OPS-01 — dev-preview origin allow-list contracts.
 *
 * The persistent dev preview is served through Caddy under a hostname that is
 * NOT the release domain, and Next 15.5 refuses cross-origin dev-server
 * requests whose `Host`/`Origin` is missing from `allowedDevOrigins`
 * (HMR websocket, `/_next/*` chunks and the Agentation asset all 403 without
 * it). The deployed hostname therefore must not be a hand-maintained literal
 * that silently disagrees with `DEV_SITE_DOMAIN` / `NEXT_PUBLIC_SITE_URL`;
 * `next.config.ts` derives it from the environment while keeping the VPS
 * sslip.io defaults and `localhost` for plain `next dev`.
 *
 * Each case re-imports the config through a cache-busting query so the module
 * is re-evaluated with the case's environment, exactly as a fresh `next dev`
 * boot would.
 *
 * PRE-01: origins only, never a URL — an entry carrying `https://` or a path
 * never matches Next's Host header comparison, so the parser must reduce
 * `NEXT_PUBLIC_SITE_URL` to its bare hostname (port dropped) and must drop
 * blank/unparsable values instead of failing the server boot.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const webRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const configUrl = pathToFileURL(path.join(webRoot, "next.config.ts")).href;

const DEFAULT_ORIGINS = ["dev.89-167-15-159.sslip.io", "89-167-15-159.sslip.io", "localhost"];

let loadCounter = 0;

/**
 * Evaluate `next.config.ts` with the given dev-preview environment. `null`
 * deletes the variable so the case sees the "unset on this host" behaviour
 * rather than inheriting the developer's shell.
 */
async function loadOrigins(env) {
  const previous = {
    DEV_SITE_DOMAIN: process.env.DEV_SITE_DOMAIN,
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  };
  const restore = () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  for (const [key, value] of Object.entries(env)) {
    if (value === null) delete process.env[key];
    else process.env[key] = value;
  }

  try {
    loadCounter += 1;
    const { default: nextConfig } = await import(`${configUrl}?case=${loadCounter}`);
    return nextConfig.allowedDevOrigins;
  } finally {
    restore();
  }
}

test("allowedDevOrigins keeps the VPS sslip.io defaults and localhost when no env is set (OPS-01)", async () => {
  assert.deepEqual(await loadOrigins({ DEV_SITE_DOMAIN: null, NEXT_PUBLIC_SITE_URL: null }), DEFAULT_ORIGINS);
});

test("allowedDevOrigins admits DEV_SITE_DOMAIN so a renamed preview host needs no source edit (OPS-01)", async () => {
  const origins = await loadOrigins({
    DEV_SITE_DOMAIN: "preview.example.test",
    NEXT_PUBLIC_SITE_URL: null,
  });

  assert.ok(origins.includes("preview.example.test"), "DEV_SITE_DOMAIN must be allowed");
  for (const origin of DEFAULT_ORIGINS) assert.ok(origins.includes(origin), `${origin} must stay allowed`);
});

test("allowedDevOrigins admits the bare hostname of NEXT_PUBLIC_SITE_URL, never the URL (PRE-01)", async () => {
  const origins = await loadOrigins({
    DEV_SITE_DOMAIN: null,
    NEXT_PUBLIC_SITE_URL: "https://shop.example.test/en/collection?ref=dev",
  });

  assert.ok(origins.includes("shop.example.test"), "the site hostname must be allowed");
  for (const origin of origins) {
    assert.ok(!origin.includes("://"), `origin "${origin}" must not carry a scheme`);
    assert.ok(!origin.includes("/"), `origin "${origin}" must not carry a path`);
  }
});

test("a bare host:port NEXT_PUBLIC_SITE_URL contributes only its hostname (PRE-01)", async () => {
  const origins = await loadOrigins({
    DEV_SITE_DOMAIN: null,
    NEXT_PUBLIC_SITE_URL: "shop.example.test:3003",
  });

  assert.ok(origins.includes("shop.example.test"));
  assert.ok(!origins.includes("shop.example.test:3003"), "the port must not leak into the allow-list");
});

test("a comma-separated DEV_SITE_DOMAIN admits every host in the list (OPS-01)", async () => {
  const origins = await loadOrigins({
    DEV_SITE_DOMAIN: "dev.example.test, preview.example.test",
    NEXT_PUBLIC_SITE_URL: null,
  });

  assert.ok(origins.includes("dev.example.test"), "the first host of the list must be allowed");
  assert.ok(origins.includes("preview.example.test"), "the second host of the list must be allowed");
  assert.ok(
    !origins.some((origin) => origin.includes(",")),
    "the list must be split, never admitted as one comma-joined origin",
  );
  for (const origin of origins) assert.ok(origin.trim() === origin && origin.length > 0);
  for (const origin of DEFAULT_ORIGINS) assert.ok(origins.includes(origin), `${origin} must stay allowed`);

  // A space-separated site address (also valid Caddy syntax) behaves the same.
  const spaced = await loadOrigins({
    DEV_SITE_DOMAIN: "dev.example.test   preview.example.test",
    NEXT_PUBLIC_SITE_URL: null,
  });
  assert.ok(spaced.includes("dev.example.test"));
  assert.ok(spaced.includes("preview.example.test"));
  assert.ok(!spaced.some((origin) => /\s/.test(origin)), "whitespace must not leak into an origin");
});

test("allowedDevOrigins de-duplicates and drops blank or unparsable values instead of failing boot (OPS-01)", async () => {
  const duplicated = await loadOrigins({
    DEV_SITE_DOMAIN: "dev.89-167-15-159.sslip.io",
    NEXT_PUBLIC_SITE_URL: "https://89-167-15-159.sslip.io",
  });
  assert.equal(duplicated.length, new Set(duplicated).size, "origins must be unique");
  assert.deepEqual(duplicated, DEFAULT_ORIGINS, "env values matching a default must not duplicate it");

  const blanked = await loadOrigins({ DEV_SITE_DOMAIN: "   ", NEXT_PUBLIC_SITE_URL: "" });
  assert.deepEqual(blanked, DEFAULT_ORIGINS, "blank env values must be ignored");

  const garbage = await loadOrigins({ DEV_SITE_DOMAIN: null, NEXT_PUBLIC_SITE_URL: "http://" });
  assert.deepEqual(garbage, DEFAULT_ORIGINS, "an unparsable URL must be dropped, not thrown");
  for (const origin of garbage) assert.ok(origin.trim() === origin && origin.length > 0);
});
