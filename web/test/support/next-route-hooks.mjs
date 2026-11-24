/**
 * Module-resolution hooks that let `node:test` import real Next.js route
 * handlers (`app/**\/route.ts`) without a Next build:
 *
 * - `@/x` (the tsconfig path alias) resolves to `<web>/x(.ts|.tsx)`, and
 *   extensionless relative imports inside the app (`./api`) to `.ts`/`.tsx`;
 * - `next/cache` resolves to a stub whose `revalidatePath` records its
 *   calls on `globalThis.__revalidatePathCalls` instead of touching a cache;
 * - `next/headers` (`cookies()`) reads `globalThis.__adminCookie`, and
 *   `next/navigation` (`redirect`) throws like Next does.
 *
 * Registered per test file via `module.register` (see
 * `stripe-production-hardening.test.mjs`); never used by the app itself.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`;

const STUBS = {
  "next/cache": stub(
    "export function revalidatePath(...args) { (globalThis.__revalidatePathCalls ??= []).push(args); }",
  ),
  // Admin routes read the session cookie; tests set `globalThis.__adminCookie`.
  "next/headers": stub(
    "export async function cookies() { return { get: (name) => (globalThis.__adminCookie ? { name, value: globalThis.__adminCookie } : undefined) }; }",
  ),
  "next/navigation": stub(
    "export function redirect(location) { throw Object.assign(new Error(`NEXT_REDIRECT ${location}`), { location }); }",
  ),
};

export async function resolve(specifier, context, nextResolve) {
  if (Object.hasOwn(STUBS, specifier)) {
    return { url: STUBS[specifier], shortCircuit: true };
  }
  if (specifier.startsWith("@/")) {
    const base = path.join(webRoot, specifier.slice(2));
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
  }
  // Extensionless relative imports inside the app (Next's bundler resolves
  // them; plain Node does not), e.g. `./api` -> `./api.ts`.
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    !path.extname(specifier) &&
    context.parentURL?.startsWith(pathToFileURL(webRoot).href)
  ) {
    const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
    for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
      if (fs.existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
  }
  return nextResolve(specifier, context);
}
