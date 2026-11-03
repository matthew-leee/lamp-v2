#!/usr/bin/env sh
# Automated Postgres (+ operator photo uploads) backup with SHA-256 checksums,
# optional Cloudflare R2 off-box sync and retention pruning (OPS-01).
#
# The same script runs in two environments, so it supports two connection
# modes for the database dump:
#
#   1. DIRECT   — `DATABASE_URL` is set in the environment: `pg_dump` connects
#                 to that URL directly (laptop / CI / a host with a client).
#   2. DOCKER   — `DATABASE_URL` is unset: `pg_dump` runs INSIDE the running
#                 database container (`DB_CONTAINER`, default
#                 `storefront-v2-db-1`) and uses that container's own
#                 `POSTGRES_USER` / `POSTGRES_DB`. This is the VPS mode: the
#                 database port is never published, so no client credentials
#                 are needed on the host.
#
# Operator photo uploads live on the `uploads_data` volume at
# `/app/public/uploads` inside the web container. They are archived from
#   * `UPLOADS_DIR`           when set (a host directory, e.g. a bind mount), or
#   * `WEB_CONTAINER`         (default `storefront-v2-web-1`) when it is running.
# A missing uploads directory is reported and skipped, never fatal.
#
# Environment:
#   BACKUP_DIR               destination directory (default `./backups`)
#   BACKUP_RETENTION_DAYS    prune dump/upload archives older than N days
#                            (default `14`; `0` disables pruning)
#   DATABASE_URL             optional direct dump URL (see mode 1 above)
#   DB_CONTAINER             database container name (mode 2)
#   WEB_CONTAINER            web container name (uploads source)
#   UPLOADS_DIR              host directory holding the uploads (uploads source)
#   UPLOADS_CONTAINER_PATH   in-container uploads path
#                            (default `/app/public/uploads`)
#   R2_BUCKET, R2_ENDPOINT_URL   optional off-box sync via `aws s3 cp`
#
# Exit codes: 0 ok, 1 backup failure, 2 invalid configuration.
set -eu

BACKUP_DIR="${BACKUP_DIR:-./backups}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
DB_CONTAINER="${DB_CONTAINER:-storefront-v2-db-1}"
WEB_CONTAINER="${WEB_CONTAINER:-storefront-v2-web-1}"
UPLOADS_CONTAINER_PATH="${UPLOADS_CONTAINER_PATH:-/app/public/uploads}"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP_FILE="${BACKUP_DIR}/storefront_${TIMESTAMP}.dump"
CHECKSUM_FILE="${DUMP_FILE}.sha256"
UPLOADS_ARCHIVE="${BACKUP_DIR}/uploads_${TIMESTAMP}.tar.gz"
UPLOADS_CHECKSUM_FILE="${UPLOADS_ARCHIVE}.sha256"

fail() {
  echo "backup: $*" >&2
  exit 1
}

case "${BACKUP_RETENTION_DAYS}" in
  '' | *[!0-9]*)
    echo "backup: BACKUP_RETENTION_DAYS must be a non-negative integer (got '${BACKUP_RETENTION_DAYS}')" >&2
    exit 2
    ;;
esac

mkdir -p "${BACKUP_DIR}"

# --- 1. Database dump -------------------------------------------------------
# `set -e` plus the shell redirection would leave a zero-byte dump behind if
# `docker exec` failed, so every failure path removes the partial file first.
remove_partial() {
  [ -f "$1" ] && rm -f "$1"
  return 0
}

if [ -n "${DATABASE_URL:-}" ]; then
  echo "backup: dumping database via DATABASE_URL..."
  if ! pg_dump --format=custom --no-owner --no-privileges --file="${DUMP_FILE}" "${DATABASE_URL}"; then
    remove_partial "${DUMP_FILE}"
    fail "pg_dump (DATABASE_URL mode) failed"
  fi
else
  echo "backup: dumping database from container ${DB_CONTAINER}..."
  # The payload is single-quoted on purpose: it is expanded INSIDE the
  # container, so it reads the container's own POSTGRES_USER / POSTGRES_DB
  # with the compose defaults as the fallback.
  if ! docker exec "${DB_CONTAINER}" sh -c 'pg_dump --format=custom --no-owner --no-privileges -U "${POSTGRES_USER:-storefront}" -d "${POSTGRES_DB:-storefront}"' > "${DUMP_FILE}"; then
    remove_partial "${DUMP_FILE}"
    fail "pg_dump inside ${DB_CONTAINER} failed (is the container running?)"
  fi
fi

[ -s "${DUMP_FILE}" ] || {
  remove_partial "${DUMP_FILE}"
  fail "pg_dump produced an empty dump (${DUMP_FILE})"
}
sha256sum "${DUMP_FILE}" > "${CHECKSUM_FILE}"
echo "backup: database dump written: ${DUMP_FILE}"

# --- 2. Operator photo uploads ----------------------------------------------
UPLOADS_BACKED_UP=0
if [ -n "${UPLOADS_DIR:-}" ]; then
  if [ -d "${UPLOADS_DIR}" ]; then
    if tar -czf "${UPLOADS_ARCHIVE}" -C "${UPLOADS_DIR}" .; then
      UPLOADS_BACKED_UP=1
    else
      remove_partial "${UPLOADS_ARCHIVE}"
      fail "tar of UPLOADS_DIR=${UPLOADS_DIR} failed"
    fi
  else
    echo "backup: UPLOADS_DIR=${UPLOADS_DIR} does not exist; skipping uploads archive" >&2
  fi
else
  WEB_RUNNING="false"
  if docker inspect -f '{{.State.Running}}' "${WEB_CONTAINER}" >/dev/null 2>&1; then
    WEB_RUNNING="$(docker inspect -f '{{.State.Running}}' "${WEB_CONTAINER}" 2>/dev/null || echo false)"
  fi
  if [ "${WEB_RUNNING}" = "true" ]; then
    # The container path is passed as a positional argument (never embedded in
    # the single-quoted sh -c payload), so no quote or shell metacharacter in
    # UPLOADS_CONTAINER_PATH can break or inject into the test.
    if docker exec "${WEB_CONTAINER}" sh -c 'test -d "$1"' -- "${UPLOADS_CONTAINER_PATH}"; then
      # Streamed as a tar to stdout so nothing has to be written inside the
      # web container (it runs as a non-root user with a read-only app tree).
      if docker exec "${WEB_CONTAINER}" tar -czf - -C "${UPLOADS_CONTAINER_PATH}" . > "${UPLOADS_ARCHIVE}"; then
        UPLOADS_BACKED_UP=1
      else
        remove_partial "${UPLOADS_ARCHIVE}"
        fail "tar of ${UPLOADS_CONTAINER_PATH} inside ${WEB_CONTAINER} failed"
      fi
    else
      echo "backup: ${WEB_CONTAINER}:${UPLOADS_CONTAINER_PATH} does not exist; skipping uploads archive" >&2
    fi
  else
    echo "backup: container ${WEB_CONTAINER} is not running and UPLOADS_DIR is unset; skipping uploads archive" >&2
  fi
fi

if [ "${UPLOADS_BACKED_UP}" = "1" ]; then
  sha256sum "${UPLOADS_ARCHIVE}" > "${UPLOADS_CHECKSUM_FILE}"
  echo "backup: uploads archive written: ${UPLOADS_ARCHIVE}"
fi

# --- 3. Optional off-box sync (Cloudflare R2) -------------------------------
if [ -n "${R2_BUCKET:-}" ] && [ -n "${R2_ENDPOINT_URL:-}" ]; then
  aws s3 cp "${DUMP_FILE}" "s3://${R2_BUCKET}/$(basename "${DUMP_FILE}")" --endpoint-url "${R2_ENDPOINT_URL}"
  aws s3 cp "${CHECKSUM_FILE}" "s3://${R2_BUCKET}/$(basename "${CHECKSUM_FILE}")" --endpoint-url "${R2_ENDPOINT_URL}"
  if [ "${UPLOADS_BACKED_UP}" = "1" ]; then
    aws s3 cp "${UPLOADS_ARCHIVE}" "s3://${R2_BUCKET}/$(basename "${UPLOADS_ARCHIVE}")" --endpoint-url "${R2_ENDPOINT_URL}"
    aws s3 cp "${UPLOADS_CHECKSUM_FILE}" "s3://${R2_BUCKET}/$(basename "${UPLOADS_CHECKSUM_FILE}")" --endpoint-url "${R2_ENDPOINT_URL}"
  fi
  echo "backup: off-box sync to s3://${R2_BUCKET} complete"
fi

# --- 4. Retention pruning ---------------------------------------------------
# Runs LAST so a failed backup never deletes older good archives. Only archive
# files (storefront_*.dump / uploads_*.tar.gz) are matched, never checksums on
# their own; each matched archive is pruned together with its .sha256 sibling so
# the directory never keeps a dangling checksum or an unverified archive.
# `BACKUP_RETENTION_DAYS=0` disables pruning (a fresh backup is always kept
# either way, because `-mtime +0` means "older than 24 hours").
if [ "${BACKUP_RETENTION_DAYS}" != "0" ]; then
  PRUNE_AGE_DAYS=$((BACKUP_RETENTION_DAYS - 1))
  PRUNED="$(find "${BACKUP_DIR}" -maxdepth 1 -type f -mtime "+${PRUNE_AGE_DAYS}" \
    \( -name 'storefront_*.dump' -o -name 'uploads_*.tar.gz' \) -print 2>/dev/null | sort || true)"
  if [ -n "${PRUNED}" ]; then
    echo "${PRUNED}" | while IFS= read -r stale; do
      [ -n "${stale}" ] || continue
      rm -f "${stale}" "${stale}.sha256"
      echo "backup: pruned ${stale} and ${stale}.sha256 (older than ${BACKUP_RETENTION_DAYS} days)"
    done
  fi
fi

echo "backup: complete (checksum: ${CHECKSUM_FILE})"
