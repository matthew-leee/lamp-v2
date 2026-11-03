#!/usr/bin/env sh
# Backup restore verification against an ephemeral scratch database (OPS-01).
#
# Restores a `pg_dump --format=custom` archive produced by `scripts/backup.sh`
# into a throwaway `restore_verify_<pid>` database, asserts the restored schema
# and data invariants, then drops the scratch database. A backup is only
# "verified" when this script exits 0 — presence of a file proves nothing.
#
# Connection modes (same two-mode contract as `scripts/backup.sh`):
#
#   1. DIRECT  — `VERIFY_POSTGRES_URL` is set: `psql` / `pg_restore` run on the
#                host against that URL (superuser/maintenance connection).
#   2. DOCKER  — `VERIFY_POSTGRES_URL` is unset: `psql` / `pg_restore` run
#                INSIDE `DB_CONTAINER` (default `storefront-v2-db-1`) as the
#                container's own `POSTGRES_USER` (default `storefront`), using
#                an ephemeral `restore_verify_$$` database. The dump is streamed
#                to the container over stdin, so nothing is copied onto the
#                container filesystem.
#
# Verifications (all must pass):
#   1. SHA-256 checksum of the dump matches its `.sha256` sibling.
#   2. All 11 authoritative schema tables exist after the restore.
#   3. STOCK-01: no product row has negative counters or
#      stock_reserved + stock_quarantined > stock_total.
#   4. PAY-FEE-01 (when `orders.subtotal_cents` / `payment_fee_cents` exist):
#      no order row violates `total_cents = subtotal_cents + payment_fee_cents`.
#
# Environment:
#   DB_CONTAINER         database container name (docker mode)
#   VERIFY_POSTGRES_URL  direct maintenance connection URL
#   VERIFY_KEEP_SCRATCH  `1` keeps the scratch database for manual inspection
#
# Usage: sh scripts/restore-verify.sh <dump-file>
set -eu

DUMP_FILE="${1:-}"
if [ -z "${DUMP_FILE}" ]; then
  echo "Usage: sh scripts/restore-verify.sh <dump-file>" >&2
  exit 2
fi

DB_CONTAINER="${DB_CONTAINER:-storefront-v2-db-1}"
SCRATCH_DB="${VERIFY_SCRATCH_DB:-restore_verify_$$}"

fail() {
  echo "restore-verify: $*" >&2
  exit 1
}

[ -f "${DUMP_FILE}" ] || fail "dump file not found: ${DUMP_FILE}"
[ -s "${DUMP_FILE}" ] || fail "dump file is empty: ${DUMP_FILE}"

# --- 1. Checksum ------------------------------------------------------------
CHECKSUM_FILE="${DUMP_FILE}.sha256"
[ -f "${CHECKSUM_FILE}" ] || fail "checksum file not found: ${CHECKSUM_FILE} (a backup without a checksum cannot be verified)"

EXPECTED_SHA="$(awk 'NR==1{print $1}' "${CHECKSUM_FILE}")"
ACTUAL_SHA="$(sha256sum "${DUMP_FILE}" | awk '{print $1}')"
[ -n "${EXPECTED_SHA}" ] || fail "checksum file ${CHECKSUM_FILE} is empty"
if [ "${EXPECTED_SHA}" != "${ACTUAL_SHA}" ]; then
  fail "checksum mismatch for ${DUMP_FILE} (expected ${EXPECTED_SHA}, actual ${ACTUAL_SHA})"
fi
echo "restore-verify: checksum OK (${ACTUAL_SHA})"

# --- Connection helpers -----------------------------------------------------
# `run_sql <database> <<'SQL'` prints the tab-separated, untitled result.
if [ -n "${VERIFY_POSTGRES_URL:-}" ]; then
  ADMIN_URL="${VERIFY_POSTGRES_URL}"
  TARGET_URL="${VERIFY_POSTGRES_URL%/*}/${SCRATCH_DB}"

  admin_sql() {
    psql "${ADMIN_URL}" -v ON_ERROR_STOP=1 -q -tA
  }
  target_sql() {
    psql "${TARGET_URL}" -v ON_ERROR_STOP=1 -q -tA
  }
  restore_dump() {
    pg_restore --no-owner --no-privileges --dbname="${TARGET_URL}" "${DUMP_FILE}"
  }
else
  # The single-quoted payload is expanded INSIDE the container, so it uses the
  # container's own POSTGRES_USER with the compose default as fallback.
  admin_sql() {
    docker exec -i "${DB_CONTAINER}" sh -c 'psql -U "${POSTGRES_USER:-storefront}" -d postgres -v ON_ERROR_STOP=1 -q -tA'
  }
  target_sql() {
    docker exec -i "${DB_CONTAINER}" sh -c "psql -U \"\${POSTGRES_USER:-storefront}\" -d '${SCRATCH_DB}' -v ON_ERROR_STOP=1 -q -tA"
  }
  restore_dump() {
    docker exec -i "${DB_CONTAINER}" sh -c "pg_restore --no-owner --no-privileges -U \"\${POSTGRES_USER:-storefront}\" -d '${SCRATCH_DB}'" < "${DUMP_FILE}"
  }
fi

# --- 2. Restore into an ephemeral scratch database ---------------------------
cleanup() {
  if [ "${VERIFY_KEEP_SCRATCH:-0}" = "1" ]; then
    echo "restore-verify: VERIFY_KEEP_SCRATCH=1, keeping database ${SCRATCH_DB}" >&2
    return 0
  fi
  echo "DROP DATABASE IF EXISTS ${SCRATCH_DB};" | admin_sql >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM

echo "DROP DATABASE IF EXISTS ${SCRATCH_DB};" | admin_sql >/dev/null
echo "CREATE DATABASE ${SCRATCH_DB};" | admin_sql >/dev/null
echo "restore-verify: restoring ${DUMP_FILE} into ${SCRATCH_DB}..."

if ! restore_dump; then
  fail "pg_restore into ${SCRATCH_DB} failed"
fi

# --- 3. All 11 authoritative schema tables exist -----------------------------
MISSING=""
for table in \
  products \
  product_content \
  reference_prices \
  pieces \
  site_content \
  settings \
  audit_log \
  admin_users \
  orders \
  order_items \
  payment_events; do
  EXISTS="$(printf "SELECT to_regclass('public.%s') IS NOT NULL;\n" "${table}" | target_sql)"
  if [ "${EXISTS}" != "t" ]; then
    MISSING="${MISSING} public.${table}"
  fi
done
if [ -n "${MISSING}" ]; then
  fail "missing table(s) after restore:${MISSING}"
fi
echo "restore-verify: 11 schema tables present"

# --- 4. STOCK-01 invariant ---------------------------------------------------
STOCK_VIOLATIONS="$(target_sql <<'SQL'
SELECT COUNT(*) FROM products
 WHERE stock_reserved < 0
    OR stock_quarantined < 0
    OR stock_total < 0
    OR stock_reserved + stock_quarantined > stock_total;
SQL
)"
if [ "${STOCK_VIOLATIONS}" != "0" ]; then
  fail "${STOCK_VIOLATIONS} product row(s) violate the STOCK-01 invariant"
fi
echo "restore-verify: STOCK-01 invariant OK"

# --- 5. PAY-FEE-01 split invariant (only when the columns exist) -------------
FEE_COLUMNS="$(target_sql <<'SQL'
SELECT COUNT(*) FROM information_schema.columns
 WHERE table_schema = 'public'
   AND table_name = 'orders'
   AND column_name IN ('subtotal_cents', 'payment_fee_cents');
SQL
)"
if [ "${FEE_COLUMNS}" = "2" ]; then
  FEE_VIOLATIONS="$(target_sql <<'SQL'
SELECT COUNT(*) FROM orders
 WHERE total_cents <> subtotal_cents + payment_fee_cents;
SQL
)"
  if [ "${FEE_VIOLATIONS}" != "0" ]; then
    fail "${FEE_VIOLATIONS} order row(s) violate total_cents = subtotal_cents + payment_fee_cents"
  fi
  echo "restore-verify: order total = subtotal + payment fee OK"
else
  echo "restore-verify: orders has no subtotal_cents/payment_fee_cents columns, fee split check skipped"
fi

echo "restore-verify: PASSED (${SCRATCH_DB}: 11 tables + STOCK-01 + checksum verified)"
