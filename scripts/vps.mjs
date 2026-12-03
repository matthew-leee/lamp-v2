#!/usr/bin/env node
/**
 * One-line Hetzner CX33 VPS operations & Git auto-deploy CLI (`OPS-01`, `DEPLOY-01`).
 *
 * Reads `HETZNER_VPS_PASSPHRASE` (and optional `HETZNER_VPS_HOST`, `HETZNER_VPS_KEY`)
 * from `.env` automatically so no inline SSH/passphrase boilerplate is ever needed.
 *
 * Two execution modes, chosen automatically:
 *   1. REMOTE (laptop / CI): every command is run over SSH with an askpass helper
 *      feeding `HETZNER_VPS_PASSPHRASE` (POSIX `sh` helper on Linux/macOS, a
 *      `.bat` helper on Windows).
 *   2. LOCAL (already on the target Linux host): when `/opt/storefront-v2/.git`
 *      or `/opt/storefront-v2/docker-compose.yml` exists and the platform is not
 *      Windows, the same command text is executed directly with `sh -c` — no
 *      SSH, no passphrase prompt, no key mounting. `deploy` in this mode pushes
 *      HEAD into the local bare repo (`/opt/storefront-v2.git`) instead of
 *      `root@host:/opt/storefront-v2.git`; a plain filesystem `git push` needs
 *      no SSH and still fires `hooks/post-receive`, which checks the commit out
 *      into `/opt/storefront-v2` and rebuilds the containers.
 *
 * Usage:
 *   node scripts/vps.mjs deploy            # Push current Git HEAD to VPS (or the local bare repo) & auto-rebuild containers
 *   node scripts/vps.mjs logs [service]    # Tail container logs (default: web api) without manual SSH
 *   node scripts/vps.mjs status            # Show container status, health & Cloudflare Tunnel URL
 *   node scripts/vps.mjs reset-db          # Reset orders/reservations to pristine 8 SKUs / 16 units
 *   node scripts/vps.mjs backup            # Dump + verify the newest dump + install the daily 03:15 UTC cron
 *   node scripts/vps.mjs set-admin <user> <pass>
 *                                          # Write ADMIN_USERNAME/ADMIN_PASSWORD to the VPS `.env`
 *                                          # and recreate the api container (boot-time admin upsert)
 *   node scripts/vps.mjs exec "<cmd>"      # Run an arbitrary shell command on the VPS
 *   node scripts/vps.mjs help              # Usage summary + detected execution mode
 *
 * `VPS_DRY_RUN=1` prints the command text instead of executing it (nothing is
 * pushed, migrated, dumped or written — useful to review the deploy / backup /
 * set-admin scripts first).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = path.join(repoRoot, ".env");

// Absolute VPS layout (DEPLOY-01). Deliberately constants: the post-receive
// hook, the cron entry and the local-execution detection all have to agree.
const REMOTE_DIR = "/opt/storefront-v2";
const REMOTE_GIT_DIR = "/opt/storefront-v2.git";
const REMOTE_BRANCH = "v2-clean-room";
const REMOTE_BACKUP_DIR = "/var/backups/storefront-v2";
const REMOTE_CRON_FILE = "/etc/cron.d/storefront-v2-backup";

function loadEnv(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (m) {
      vars[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  }
  return vars;
}

/**
 * True when this script is already running on the target Linux host, so the
 * remote command text can be executed locally instead of over SSH.
 */
function detectRunningLocally() {
  if (process.platform === "win32") return false;
  return (
    fs.existsSync(path.join(REMOTE_DIR, ".git")) ||
    fs.existsSync(path.join(REMOTE_DIR, "docker-compose.yml"))
  );
}

const runningLocally = detectRunningLocally();

const envVars = loadEnv(envPath);
const vpsHost = process.env.HETZNER_VPS_HOST || envVars.HETZNER_VPS_HOST || "root@89.167.15.159";
const vpsKey =
  process.env.HETZNER_VPS_KEY ||
  envVars.HETZNER_VPS_KEY ||
  path.join(os.homedir(), ".ssh", "hetznerUbuntu", "id_ed25519").replace(/\\/g, "/");
const passphrase = process.env.HETZNER_VPS_PASSPHRASE || envVars.HETZNER_VPS_PASSPHRASE || "";

/** POSIX single-quote escaping for values interpolated into a shell script. */
function sq(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * Writes the SSH askpass helper used to answer the key passphrase prompt.
 * POSIX hosts get a `#!/usr/bin/env sh` script (no `.bat` on Linux, where the
 * batch file silently does nothing); Windows keeps the `.bat` variant.
 */
function writeAskPass() {
  if (process.platform === "win32") {
    const askpass = path.join(os.tmpdir(), `vps_askpass_${process.pid}.bat`);
    fs.writeFileSync(askpass, "@echo off\r\necho %HETZNER_VPS_PASSPHRASE%\r\n", {
      mode: 0o700,
    });
    return askpass;
  }
  const askpass = path.join(os.tmpdir(), `vps_askpass_${process.pid}.sh`);
  fs.writeFileSync(
    askpass,
    '#!/usr/bin/env sh\nprintf \'%s\\n\' "$HETZNER_VPS_PASSPHRASE"\n',
    { mode: 0o700 },
  );
  return askpass;
}

function withAskPass(fn) {
  if (runningLocally) {
    // No SSH at all: nothing to answer, nothing written to disk.
    return fn({ ...process.env });
  }
  const askpass = writeAskPass();
  const childEnv = {
    ...process.env,
    HETZNER_VPS_PASSPHRASE: passphrase,
    SSH_ASKPASS: askpass,
    SSH_ASKPASS_REQUIRE: "force",
    DISPLAY: "1",
    GIT_SSH_COMMAND: `ssh -o StrictHostKeyChecking=accept-new -i "${vpsKey}"`,
  };
  try {
    return fn(childEnv);
  } finally {
    try {
      fs.unlinkSync(askpass);
    } catch {
      // ignore
    }
  }
}

function runSsh(remoteCmd, childEnv, timeout = 180000) {
  if (process.env.VPS_DRY_RUN === "1") {
    // Print the exact command text that would run (locally or over SSH)
    // so an operator can review a migration / cron install before it lands.
    console.log(remoteCmd);
    return;
  }
  const res = runningLocally
    ? // Already on the target host: run the exact same command text locally.
      spawnSync("sh", ["-c", remoteCmd], {
        env: childEnv,
        encoding: "utf8",
        stdio: "inherit",
        timeout,
      })
    : spawnSync(
        "ssh",
        ["-o", "StrictHostKeyChecking=accept-new", "-i", vpsKey, vpsHost, remoteCmd],
        { env: childEnv, encoding: "utf8", stdio: "inherit", timeout },
      );
  if (res.error) {
    console.error(`[vps] command failed to start: ${res.error.message}`);
    process.exit(1);
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

// ---------------------------------------------------------------------------
// deploy: the auto-deploy steps run (a) inside the post-receive hook after the
// checkout, or (b) directly on this host in local mode.
// ---------------------------------------------------------------------------
function buildDeploySteps() {
  return [
    `cd ${REMOTE_DIR}`,
    // 1. Database FIRST: the migration below needs it running, and the api
    //    healthcheck gates the rest of the stack anyway. Wait for Postgres
    //    to actually accept queries (`pg_isready`) — `up -d db` returning
    //    does NOT mean the server is ready, and a migration dropped on a
    //    booting server would fail the deploy.
    "echo '[vps-hook] Starting the database...'",
    "docker compose up -d db",
    "echo '[vps-hook] Waiting for Postgres readiness...'",
    "until docker compose exec -T db sh -c 'pg_isready -U \"${POSTGRES_USER:-storefront}\" -d \"${POSTGRES_DB:-storefront}\"' >/dev/null 2>&1; do sleep 1; done",
    // 1b. Pre-build the new api + web images while the OLD stack still
    //     serves, so the cutover window below is just stop -> migrate ->
    //     start (no compile inside the downtime).
    "echo '[vps-hook] Pre-building the new api and web images...'",
    "docker compose build api web",
    // 1c. Stop every writer BEFORE the migrations. 0014's one-time
    //     `stripe_checkout_legacy_untracked` snapshot flags the card holds
    //     that exist at that instant; with the old api/web stopped, no new
    //     untracked hold can be created between that snapshot and the new
    //     code starting. (Stopped containers keep their filesystem, so the
    //     uploads copy in step 3 still works.)
    "echo '[vps-hook] Stopping web and api for the schema cutover...'",
    "docker compose stop web api",
    // 2. Idempotent schema hardening (G01/G02/G17 — 0008 uses IF NOT EXISTS /
    //    additive columns only): converge an existing production database on
    //    the new schema BEFORE any code that requires it starts.
    "echo '[vps-hook] Applying idempotent migration 0008 (payment / email / session hardening)...'",
    "docker compose exec -T db sh -c 'psql -U \"${POSTGRES_USER:-storefront}\" -d \"${POSTGRES_DB:-storefront}\" -v ON_ERROR_STOP=1' < api/migrations/0008_payment_email_session_hardening.sql",
    // 2b. Storefront copy cleanup (TRUST-01/03, 0009): the seeded zh-HK
    //     electrical spec and the drop-framing / independence disclosure
    //     still carried "parallel import" and a showroom price comparison.
    //     0009 rewrites only the verbatim seeded phrases (guarded by LIKE,
    //     idempotent, row counts untouched), so an operator's edited copy is
    //     never clobbered. Applied on EVERY deploy, exactly like 0008.
    "echo '[vps-hook] Applying idempotent migration 0009 (storefront copy cleanup)...'",
    "docker compose exec -T db sh -c 'psql -U \"${POSTGRES_USER:-storefront}\" -d \"${POSTGRES_DB:-storefront}\" -v ON_ERROR_STOP=1' < api/migrations/0009_clean_parallel_import_copy.sql",
    // 2c. Configurable storefront/checkout UI copy (0010): 18 keys x 2
    //     locales seeded as plain INSERT ... ON CONFLICT (key, locale) DO
    //     NOTHING. Applied on EVERY deploy, exactly like 0008/0009: a
    //     converged database gains zero rows and an operator-edited value
    //     wins over the seed.
    "echo '[vps-hook] Applying idempotent migration 0010 (configurable UI copy seed)...'",
    "docker compose exec -T db sh -c 'psql -U \"${POSTGRES_USER:-storefront}\" -d \"${POSTGRES_DB:-storefront}\" -v ON_ERROR_STOP=1' < api/migrations/0010_seed_configurable_ui_copy.sql",
    // 2d. Stripe commission pass-through (0011): adds `subtotal_cents` /
    //     `payment_fee_cents` to `orders`, back-fills legacy rows with
    //     fee = 0 (never invent a fee the buyer was not charged), installs
    //     the `total = subtotal + fee` CHECK and seeds the 5 new checkout
    //     fee copy keys. Idempotent: `ADD COLUMN IF NOT EXISTS`, a guarded
    //     back-fill, a drop-then-add constraint and an `ON CONFLICT DO
    //     NOTHING` seed. Applied on EVERY deploy, exactly like 0008..0010.
    "echo '[vps-hook] Applying idempotent migration 0011 (stripe fee pass-through)...'",
    "docker compose exec -T db sh -c 'psql -U \"${POSTGRES_USER:-storefront}\" -d \"${POSTGRES_DB:-storefront}\" -v ON_ERROR_STOP=1' < api/migrations/0011_stripe_fee_passthrough.sql",
    // 2e. Hero copy refresh (0012): the seeded `hero.lead` / `drop.framing`
    //     sentences are rewritten to the short, two-line Mohd-aesthetic
    //     defaults so a converged database and the Site Copy Studio agree.
    //     Verbatim-phrase `replace()` guarded by `LIKE`, so it is idempotent
    //     and an operator's edited copy is never clobbered.
    "echo '[vps-hook] Applying idempotent migration 0012 (hero copy refresh)...'",
    "docker compose exec -T db sh -c 'psql -U \"${POSTGRES_USER:-storefront}\" -d \"${POSTGRES_DB:-storefront}\" -v ON_ERROR_STOP=1' < api/migrations/0012_hero_copy_mohd_aesthetic.sql",
    // 2f. Additional PDP gallery photos (0013): adds `additional_images TEXT[]`
    //     to `products` idempotently (`ADD COLUMN IF NOT EXISTS`).
    "echo '[vps-hook] Applying idempotent migration 0013 (product additional images)...'",
    "docker compose exec -T db sh -c 'psql -U \"${POSTGRES_USER:-storefront}\" -d \"${POSTGRES_DB:-storefront}\" -v ON_ERROR_STOP=1' < api/migrations/0013_product_additional_images.sql",
    // 2g. One hosted Stripe Checkout Session per card order (0014): adds
    //     the session binding / creation body / cancel-lock / gateway-closed
    //     columns idempotently (`ADD COLUMN IF NOT EXISTS`) and, on its FIRST
    //     run only, flags the card holds already reserved as
    //     `stripe_checkout_legacy_untracked` (api/web are stopped: step 1c).
    "echo '[vps-hook] Applying idempotent migration 0014 (stripe checkout session binding)...'",
    "docker compose exec -T db sh -c 'psql -U \"${POSTGRES_USER:-storefront}\" -d \"${POSTGRES_DB:-storefront}\" -v ON_ERROR_STOP=1' < api/migrations/0014_stripe_checkout_session.sql",
    // 2h. Zero-stock reservation inquiries (0015): adds the
    //     `reservation_request_code_seq` sequence, the `reservation_requests`
    //     table and its two indexes — all `IF NOT EXISTS`, so replaying is a
    //     no-op. The inquiry table starts empty (runtime rows only).
    "echo '[vps-hook] Applying idempotent migration 0015 (zero-stock reservation requests)...'",
    "docker compose exec -T db sh -c 'psql -U \"${POSTGRES_USER:-storefront}\" -d \"${POSTGRES_DB:-storefront}\" -v ON_ERROR_STOP=1' < api/migrations/0015_reservation_requests.sql",
    // 3. Preserve operator photo uploads (G18): pull whatever the existing
    //    web container has at /app/public/uploads (container filesystem on a
    //    pre-volume deployment, the volume itself otherwise) into a staging
    //    dir BEFORE the rebuild replaces that container, then seed the
    //    uploads_data volume through a throwaway web container mounting it.
    //    Skipped entirely when there is nothing to migrate (first deploy).
    //    A FAILED copy FAILS the deploy (no `|| true`): losing operator
    //    photos silently is worse than a red hook. The seeded files are
    //    re-owned to the web container user (1000:1000) so it can still
    //    write NEW uploads into the volume afterwards.
    "echo '[vps-hook] Preserving operator uploads into the uploads_data volume...'",
    "mkdir -p /tmp/storefront_v2_uploads_staging",
    "if docker container inspect storefront-v2-web-1 >/dev/null 2>&1; then",
    "  docker cp storefront-v2-web-1:/app/public/uploads/. /tmp/storefront_v2_uploads_staging/",
    "fi",
    "if [ -n \"$(ls -A /tmp/storefront_v2_uploads_staging 2>/dev/null)\" ]; then",
    "  docker compose run --rm --no-deps -T --user root --entrypoint sh -v /tmp/storefront_v2_uploads_staging:/from:ro web -c 'cp -a /from/. /app/public/uploads/ && chown -R 1000:1000 /app/public/uploads'",
    "fi",
    "rm -rf /tmp/storefront_v2_uploads_staging",
    // 4. Only now start the full stack on the images pre-built in step 1b
    //    (web serves uploads from the volume via /api/uploads/{filename}).
    //    Caddy bind-mounts ops/Caddyfile, so it must be RESTARTED to pick up
    //    routing changes — `up -d` alone leaves the old config loaded.
    "echo '[vps-hook] Starting the new Docker Compose services...'",
    "docker compose up -d",
    "docker compose restart caddy",
    "docker compose ps",
    "echo '[vps-hook] Deployment complete!'",
  ];
}

function buildHookScript() {
  return [
    "#!/usr/bin/env sh",
    "set -eu",
    `echo '[vps-hook] Checking out latest commit into ${REMOTE_DIR}...'`,
    `git --work-tree=${REMOTE_DIR} --git-dir=${REMOTE_GIT_DIR} checkout -f ${REMOTE_BRANCH}`,
    ...buildDeploySteps(),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// backup: dump + verify + install the daily cron entry.
// ---------------------------------------------------------------------------
function buildBackupScript() {
  const backupDir = sq(REMOTE_BACKUP_DIR);
  const backupScriptPath = sq(`${REMOTE_DIR}/scripts/backup.sh`);
  const verifyScriptPath = sq(`${REMOTE_DIR}/scripts/restore-verify.sh`);
  const cronLine = `15 3 * * * root BACKUP_DIR=${REMOTE_BACKUP_DIR} sh ${REMOTE_DIR}/scripts/backup.sh && LATEST=$(ls -1t ${REMOTE_BACKUP_DIR}/storefront_*.dump | head -n 1) && [ -n "$LATEST" ] && sh ${REMOTE_DIR}/scripts/restore-verify.sh "$LATEST"`;
  return [
    "set -eu",
    `BACKUP_DIR=${backupDir}`,
    'mkdir -p "$BACKUP_DIR"',
    'chmod 700 "$BACKUP_DIR"',
    "echo '[vps-backup] Creating database dump + uploads archive...'",
    `BACKUP_DIR="$BACKUP_DIR" sh ${backupScriptPath}`,
    'LATEST_DUMP="$(ls -1t "$BACKUP_DIR"/storefront_*.dump 2>/dev/null | head -n 1)"',
    'if [ -z "$LATEST_DUMP" ]; then echo "[vps-backup] ERROR: no dump found in $BACKUP_DIR" >&2; exit 1; fi',
    'echo "[vps-backup] Verifying the newest dump: $LATEST_DUMP"',
    `BACKUP_DIR="$BACKUP_DIR" sh ${verifyScriptPath} "$LATEST_DUMP"`,
    '# Install the daily backup schedule (idempotent: the file is rewritten).',
    'if [ "$(id -u)" -eq 0 ]; then',
    `  cat > ${REMOTE_CRON_FILE} <<'CRON_EOF'`,
    "# Daily 03:15 UTC database + uploads backup with immediate restore verification (OPS-01).",
    "# Installed by `node scripts/vps.mjs backup`; edit there, not here.",
    "SHELL=/bin/sh",
    "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    cronLine,
    "CRON_EOF",
    `  chmod 644 ${REMOTE_CRON_FILE}`,
    `  echo '[vps-backup] Installed ${REMOTE_CRON_FILE} (daily 03:15 UTC).'`,
    "else",
    `  echo '[vps-backup] WARNING: not running as root, so ${REMOTE_CRON_FILE} was NOT installed.' >&2`,
    `  echo '${cronLine}' >&2`,
    "fi",
    "echo '[vps-backup] Backup + restore verification complete.'",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// set-admin: persist ADMIN_USERNAME/ADMIN_PASSWORD in the VPS `.env` and
// recreate the api container, which upserts the admin row on boot.
// ---------------------------------------------------------------------------
function buildSetAdminScript() {
  const envFile = sq(`${REMOTE_DIR}/.env`);
  return [
    "set -eu",
    'ADMIN_USER="$1"',
    'ADMIN_PASS="$2"',
    'if [ -z "$ADMIN_USER" ] || [ -z "$ADMIN_PASS" ]; then',
    "  echo 'usage: node scripts/vps.mjs set-admin <username> <password>' >&2",
    "  exit 2",
    "fi",
    'case "$ADMIN_USER" in',
    "  *[!A-Za-z0-9_-]*) echo \"[vps-set-admin] username must match [A-Za-z0-9_-]{1,64}\" >&2; exit 2 ;;",
    "esac",
    `ENV_FILE=${envFile}`,
    'if [ ! -f "$ENV_FILE" ]; then',
    '  echo "[vps-set-admin] $ENV_FILE not found: create it from .env.example first" >&2',
    "  exit 1",
    "fi",
    'BACKUP_COPY="$ENV_FILE.bak-$(date -u +%Y%m%dT%H%M%SZ)"',
    'cp "$ENV_FILE" "$BACKUP_COPY"',
    'chmod 600 "$BACKUP_COPY"',
    'TMP_FILE="$(mktemp)"',
    "awk -v user=\"$ADMIN_USER\" -v pass=\"$ADMIN_PASS\" '",
    "  BEGIN { seen_user = 0; seen_pass = 0 }",
    '  /^ADMIN_USERNAME=/ { if (!seen_user) { print "ADMIN_USERNAME=" user; seen_user = 1 } next }',
    '  /^ADMIN_PASSWORD=/ { if (!seen_pass) { print "ADMIN_PASSWORD=" pass; seen_pass = 1 } next }',
    "  { print }",
    '  END { if (!seen_user) print "ADMIN_USERNAME=" user; if (!seen_pass) print "ADMIN_PASSWORD=" pass }',
    "' \"$ENV_FILE\" > \"$TMP_FILE\"",
    'cat "$TMP_FILE" > "$ENV_FILE"',
    'rm -f "$TMP_FILE"',
    'chmod 600 "$ENV_FILE"',
    "echo \"[vps-set-admin] ADMIN_USERNAME written to $ENV_FILE (backup: $BACKUP_COPY)\"",
    `cd ${REMOTE_DIR}`,
    "docker compose up -d --force-recreate api",
    "sleep 2",
    "docker compose ps api",
    "echo '[vps-set-admin] The api container was recreated; it upserts admin_users from ADMIN_USERNAME/ADMIN_PASSWORD on boot.'",
    "echo '[vps-set-admin] Sign in at /en/admin/login (or /zh-HK/admin/login) with those credentials.'",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// reset-db: apply the repo-shipped idempotent migrations, then reseed stock.
// ---------------------------------------------------------------------------
function buildResetDbSql() {
  // The copy-cleanup migration ships with the repo, not with the database
  // image, so it is read here and piped into the same psql session as the
  // reset (below) — a reset therefore always leaves the storefront copy in
  // its founder-approved, parallel-import-free state. The file is idempotent
  // (verbatim-phrase `replace()` guarded by `LIKE`), so re-running is a no-op.
  const copyCleanupMigration = fs.readFileSync(
    path.join(repoRoot, "api/migrations/0009_clean_parallel_import_copy.sql"),
    "utf8",
  );
  // The configurable UI copy seed (0010) also ships with the repo and is
  // applied in the SAME session, restoring any missing Site Copy Studio keys.
  // It is a plain INSERT ... ON CONFLICT (key, locale) DO NOTHING, so rows
  // the operator has already edited are never overwritten and re-running is
  // a no-op once every seeded key exists.
  const uiCopySeedMigration = fs.readFileSync(
    path.join(repoRoot, "api/migrations/0010_seed_configurable_ui_copy.sql"),
    "utf8",
  );
  // The Stripe commission pass-through split (0011) is applied in the SAME
  // session so a reset database carries `subtotal_cents` /
  // `payment_fee_cents` / the `total = subtotal + fee` CHECK and the 5 new
  // checkout fee copy keys (10 rows). It is idempotent column DDL + an
  // `ON CONFLICT DO NOTHING` seed, so re-running is a no-op.
  const stripeFeeMigration = fs.readFileSync(
    path.join(repoRoot, "api/migrations/0011_stripe_fee_passthrough.sql"),
    "utf8",
  );
  // The Hero copy refresh (0012) is applied in the SAME session so a reset
  // database seeds the short, Mohd-aesthetic `hero.lead` / `drop.framing`
  // defaults the Site Copy Studio shows instead of the legacy `{pieces}`
  // sentences. It is a verbatim-phrase `replace()` guarded by `LIKE`, so
  // re-running is a no-op and operator-edited copy is never clobbered.
  const heroCopyMigration = fs.readFileSync(
    path.join(repoRoot, "api/migrations/0012_hero_copy_mohd_aesthetic.sql"),
    "utf8",
  );
  // Additional gallery photos column (0013): idempotent `ADD COLUMN IF NOT
  // EXISTS additional_images TEXT[] NOT NULL DEFAULT '{}'::TEXT[]`.
  const additionalImagesMigration = fs.readFileSync(
    path.join(repoRoot, "api/migrations/0013_product_additional_images.sql"),
    "utf8",
  );
  // Stripe Checkout Session binding (0014): idempotent `ADD COLUMN IF NOT
  // EXISTS` for `orders.stripe_checkout_session_id` / `stripe_checkout_url`.
  const stripeCheckoutSessionMigration = fs.readFileSync(
    path.join(repoRoot, "api/migrations/0014_stripe_checkout_session.sql"),
    "utf8",
  );
  // Zero-stock reservation inquiries (0015): the `reservation_requests`
  // table + code sequence + indexes, all `IF NOT EXISTS` — a reset
  // converges it and starts the inquiry queue empty.
  const reservationRequestsMigration = fs.readFileSync(
    path.join(repoRoot, "api/migrations/0015_reservation_requests.sql"),
    "utf8",
  );
  // One SQL session: every repo-shipped idempotent migration first, then the
  // stock ledger reset itself.
  const sql = [
    copyCleanupMigration,
    uiCopySeedMigration,
    stripeFeeMigration,
    heroCopyMigration,
    additionalImagesMigration,
    stripeCheckoutSessionMigration,
    reservationRequestsMigration,
    "TRUNCATE TABLE reservation_requests, payment_events, order_items, orders RESTART IDENTITY CASCADE;",
    "DELETE FROM products WHERE id > 8;",
    "UPDATE products SET stock_total = 2, stock_reserved = 0, stock_quarantined = 0, active = TRUE, additional_images = '{}'::TEXT[] WHERE slug = 'panthella-160-v3-beige';",
    "UPDATE products SET stock_total = 5, stock_reserved = 0, stock_quarantined = 0, active = TRUE, additional_images = '{}'::TEXT[] WHERE slug = 'panthella-160-v3-white-opal';",
    "UPDATE products SET stock_total = 2, stock_reserved = 0, stock_quarantined = 0, active = TRUE, additional_images = '{}'::TEXT[] WHERE slug = 'panthella-160-v3-opal-beige-chrome';",
    "UPDATE products SET stock_total = 1, stock_reserved = 0, stock_quarantined = 0, active = TRUE, additional_images = '{}'::TEXT[] WHERE slug = 'panthella-160-v3-opal-pale-blue';",
    "UPDATE products SET stock_total = 1, stock_reserved = 0, stock_quarantined = 0, active = TRUE, additional_images = '{}'::TEXT[] WHERE slug = 'panthella-160-v3-opal-pale-rose';",
    "UPDATE products SET stock_total = 3, stock_reserved = 0, stock_quarantined = 0, active = TRUE, additional_images = '{}'::TEXT[] WHERE slug = 'ph-2-1-table-chrome';",
    "UPDATE products SET stock_total = 1, stock_reserved = 0, stock_quarantined = 0, active = TRUE, additional_images = '{}'::TEXT[] WHERE slug = 'ph-3-2-table-chrome';",
    "UPDATE products SET stock_total = 1, stock_reserved = 0, stock_quarantined = 0, active = TRUE, additional_images = '{}'::TEXT[] WHERE slug = 'ph-1-1-piano-table-limited';",
    "SELECT COUNT(*) AS orders_count FROM orders;",
    "SELECT SUM(stock_total) AS total_units, SUM(stock_reserved) AS reserved_units FROM products WHERE active;",
  ].join("\n");
  return sql;
}

const [subcmd = "status", ...rest] = process.argv.slice(2);

withAskPass((childEnv) => {
  if (subcmd === "status") {
    runSsh(
      [
        `cd ${REMOTE_DIR}`,
        "docker compose ps",
        "echo '--- CLOUDFLARE TUNNEL ---'",
        "docker compose logs cloudflared 2>&1 | grep -E 'trycloudflare\\.com' | tail -n 2 || true",
        "echo '--- HEALTH ---'",
        "curl -sS https://89-167-15-159.sslip.io/health && echo ''",
      ].join(" && "),
      childEnv,
      30000,
    );
  } else if (subcmd === "logs") {
    const services = rest.length > 0 ? rest.join(" ") : "web api";
    runSsh(`cd ${REMOTE_DIR} && docker compose logs --tail=80 ${services}`, childEnv, 30000);
  } else if (subcmd === "reset-db") {
    runSsh(
      `docker exec -i storefront-v2-db-1 psql -U storefront -d storefront << 'EOF'\n${buildResetDbSql()}\nEOF`,
      childEnv,
      30000,
    );
  } else if (subcmd === "backup") {
    runSsh(buildBackupScript(), childEnv, 900000);
  } else if (subcmd === "set-admin") {
    const [usernameArg, passwordArg] = rest;
    const username = usernameArg ?? "";
    const password =
      passwordArg ??
      process.env.VPS_ADMIN_PASSWORD ??
      envVars.VPS_ADMIN_PASSWORD ??
      envVars.ADMIN_PASSWORD ??
      "";
    if (!username || !password) {
      console.error(
        [
          "Usage: node scripts/vps.mjs set-admin <username> <password>",
          "",
          "Writes ADMIN_USERNAME/ADMIN_PASSWORD into",
          `${REMOTE_DIR}/.env (a timestamped .bak copy is kept, mode 600) and recreates`,
          "the api container, which upserts the admin row on boot.",
          "",
          "You can omit <password> when VPS_ADMIN_PASSWORD or ADMIN_PASSWORD is set",
          "in the environment or in this repo's .env.",
          "",
          "Manual alternative on the VPS:",
          `  1. edit ${REMOTE_DIR}/.env and set ADMIN_USERNAME / ADMIN_PASSWORD`,
          `  2. cd ${REMOTE_DIR} && docker compose up -d --force-recreate api`,
          "  3. sign in at /en/admin/login",
        ].join("\n"),
      );
      process.exit(2);
    }
    runSsh(
      `sh -s -- ${sq(username)} ${sq(password)} <<'VPS_SET_ADMIN_SCRIPT'\n${buildSetAdminScript()}\nVPS_SET_ADMIN_SCRIPT`,
      childEnv,
      120000,
    );
  } else if (subcmd === "deploy") {
    // Ensure the bare repo + post-receive auto-deploy hook exist (in local mode
    // this runs with `sh -c` on this very host; in remote mode over SSH), then
    // push HEAD so the hook checks out into ${REMOTE_DIR} and rebuilds.
    const hookScript = buildHookScript();
    if (runningLocally && repoRoot !== REMOTE_DIR) {
      console.warn(
        `[vps] Local mode: pushing ${repoRoot} -> ${REMOTE_GIT_DIR} (the post-receive hook rebuilds ${REMOTE_DIR}).`,
      );
    }
    runSsh(
      `mkdir -p ${REMOTE_GIT_DIR} && cd ${REMOTE_GIT_DIR} && git init --bare -q && cat > hooks/post-receive << 'EOF'\n${hookScript}\nEOF\nchmod +x hooks/post-receive`,
      childEnv,
      30000,
    );

    // Local mode pushes to the bare repo through the filesystem: no SSH, no
    // passphrase, and `hooks/post-receive` still fires. Remote mode keeps the
    // `user@host:/path` scp-style destination.
    const pushTarget = runningLocally ? REMOTE_GIT_DIR : `${vpsHost}:${REMOTE_GIT_DIR}`;
    const pushArgs = ["push", pushTarget, `HEAD:refs/heads/${REMOTE_BRANCH}`, "--force"];
    if (process.env.VPS_DRY_RUN === "1") {
      console.log(`git ${pushArgs.join(" ")}`);
      return;
    }
    const pushRes = spawnSync("git", pushArgs, {
      cwd: repoRoot,
      env: childEnv,
      stdio: "inherit",
      timeout: 300000,
    });
    if (pushRes.status !== 0) {
      process.exit(pushRes.status ?? 1);
    }
  } else if (subcmd === "exec") {
    const cmd = rest.join(" ");
    if (!cmd) {
      console.error('Usage: node scripts/vps.mjs exec "<command>"');
      process.exit(1);
    }
    runSsh(cmd, childEnv, 120000);
  } else if (subcmd === "help" || subcmd === "--help" || subcmd === "-h") {
    console.log(
      [
        "Usage: node scripts/vps.mjs <command>",
        "",
        "  deploy                     Push HEAD to the VPS bare repo and auto-rebuild (local mode: push to the local bare repo)",
        "  logs [service...]          Tail container logs (default: web api)",
        "  status                     Container status, health and tunnel URL",
        "  reset-db                   Reseed the catalogue / orders to the pristine vault",
        "  backup                     Dump + verify the newest dump + install the daily 03:15 UTC cron",
        "  set-admin <user> <pass>     Write ADMIN_USERNAME/ADMIN_PASSWORD to the VPS .env and recreate api",
        "  exec \"<command>\"           Run an arbitrary shell command",
        "",
        runningLocally
          ? "[vps] Detected the target host locally: commands run with `sh -c`, no SSH."
          : `[vps] Remote mode: commands run over SSH to ${vpsHost}.`,
      ].join("\n"),
    );
  } else {
    console.error(
      "Unknown command. Use: deploy | logs [service] | status | reset-db | backup | set-admin <user> <pass> | exec \"<cmd>\" | help",
    );
    process.exit(1);
  }
});
