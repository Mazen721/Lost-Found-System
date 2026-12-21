#!/usr/bin/env bash
# =============================================================================
# CampusCare Lost & Found — nightly backup script
#
# Produces /var/backups/campuscare/YYYY-MM-DD/ containing:
#   - mongodb.gz     mongodump --gzip --archive (restore with mongorestore --gzip --archive)
#   - uploads.tar.gz tar.gz of /var/lib/campuscare/uploads (when the directory exists)
#   - SHA256SUMS     checksums for the archives above
#   - MANIFEST.txt   date, hostname, file sizes
#
# Keeps RETENTION_DAYS (default 14) daily backups. Optional off-VPS mirror:
# set BACKUP_RSYNC_TARGET (e.g. backup@offsite.example.edu:/srv/backups/campuscare/).
# Optional env: BACKUP_RSYNC_SSH_KEY, BACKUP_RSYNC_KNOWN_HOSTS.
#
# Run via campuscare-backup.service (root) or manually:
#   sudo systemctl start campuscare-backup.service
# =============================================================================
set -Eeuo pipefail

log() {
  printf '[%s] %s\n' "$(date -Is)" "$*"
}

fail() {
  printf '[%s] ERROR: %s\n' "$(date -Is)" "$*" >&2
  exit 1
}

trap 'printf "[%s] ERROR: backup failed at line %s (exit %s)\n" "$(date -Is)" "$LINENO" "$?" >&2' ERR

BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/campuscare}"
UPLOADS_DIR="${UPLOADS_DIR:-/var/lib/campuscare/uploads}"
ENV_FILE="${ENV_FILE:-/opt/campuscare/server/.env}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

[[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || fail "RETENTION_DAYS must be an integer (got: $RETENTION_DAYS)"
[[ "$RETENTION_DAYS" -ge 1 ]] || fail "RETENTION_DAYS must be at least 1"

# systemd injects MONGODB_URI via EnvironmentFile; manual runs fall back to
# reading it from server/.env without executing the file.
if [[ -z "${MONGODB_URI:-}" ]]; then
  [[ -r "$ENV_FILE" ]] || fail "MONGODB_URI is not set and $ENV_FILE is not readable"
  MONGODB_URI="$(grep -E '^[[:space:]]*MONGODB_URI=' "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true)"
  MONGODB_URI="${MONGODB_URI%$'\r'}"
  MONGODB_URI="${MONGODB_URI#\"}"
  MONGODB_URI="${MONGODB_URI%\"}"
  MONGODB_URI="${MONGODB_URI#\'}"
  MONGODB_URI="${MONGODB_URI%\'}"
fi
[[ -n "${MONGODB_URI:-}" ]] || fail "MONGODB_URI is empty"

command -v mongodump >/dev/null 2>&1 || fail "mongodump not found in PATH"
command -v tar >/dev/null 2>&1 || fail "tar not found in PATH"

umask 077
install -d -m 0700 "$BACKUP_ROOT" || fail "cannot create backup root $BACKUP_ROOT"

TODAY="$(date +%F)"
DAY_DIR="$BACKUP_ROOT/$TODAY"
TMP_DIR=""

cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf -- "$TMP_DIR"
  fi
}
trap cleanup EXIT

TMP_DIR="$(mktemp -d "$BACKUP_ROOT/.tmp-${TODAY}-XXXXXX")"
log "Starting CampusCare backup for $TODAY -> $DAY_DIR"

# 1) MongoDB logical dump (gzipped archive).
log "Dumping MongoDB..."
mongodump --uri="$MONGODB_URI" --gzip --archive="$TMP_DIR/mongodb.gz"

# 2) Uploads tarball (present for local storage; skipped cleanly otherwise).
ARCHIVE_FILES=(mongodb.gz)
if [[ -d "$UPLOADS_DIR" ]]; then
  log "Archiving uploads from $UPLOADS_DIR..."
  UPLOADS_PARENT="$(dirname "$UPLOADS_DIR")"
  UPLOADS_BASENAME="$(basename "$UPLOADS_DIR")"
  tar -C "$UPLOADS_PARENT" -czf "$TMP_DIR/uploads.tar.gz" "$UPLOADS_BASENAME"
  ARCHIVE_FILES+=(uploads.tar.gz)
else
  log "Uploads directory $UPLOADS_DIR not present — skipping uploads archive"
fi

# 3) Checksums + manifest.
(
  cd "$TMP_DIR"
  sha256sum "${ARCHIVE_FILES[@]}" > SHA256SUMS
)
{
  printf 'backup_date=%s\n' "$TODAY"
  printf 'hostname=%s\n' "$(hostname)"
  printf 'generated_at=%s\n' "$(date -Is)"
  for file in "${ARCHIVE_FILES[@]}"; do
    printf 'file=%s size_bytes=%s\n' "$file" "$(stat -c %s "$TMP_DIR/$file")"
  done
} > "$TMP_DIR/MANIFEST.txt"

# 4) Publish completed backup into YYYY-MM-DD (replacing a same-day rerun).
if [[ -e "$DAY_DIR" ]]; then
  log "Replacing existing backup directory $DAY_DIR"
  rm -rf -- "$DAY_DIR"
fi
mv -- "$TMP_DIR" "$DAY_DIR"
TMP_DIR=""
chmod 0700 "$DAY_DIR"
log "Backup written: $(du -sh "$DAY_DIR" | cut -f1) in $DAY_DIR"

# 5) Prune dated backup directories older than RETENTION_DAYS (default 14).
while IFS= read -r old_dir; do
  [[ -n "$old_dir" ]] || continue
  log "Pruning expired backup: $old_dir"
  rm -rf -- "$old_dir"
done < <(
  find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d \
    -name '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' \
    -mtime +"$RETENTION_DAYS" -print | sort
)

# 6) Optional off-VPS mirror via rsync.
if [[ -n "${BACKUP_RSYNC_TARGET:-}" ]]; then
  command -v rsync >/dev/null 2>&1 || fail "BACKUP_RSYNC_TARGET is set but rsync is not installed"
  RSYNC_ARGS=(-aH --delete --exclude='.tmp-*')
  if [[ -n "${BACKUP_RSYNC_SSH_KEY:-}" ]]; then
    RSYNC_SSH="ssh -i ${BACKUP_RSYNC_SSH_KEY} -o BatchMode=yes -o IdentitiesOnly=yes"
    if [[ -n "${BACKUP_RSYNC_KNOWN_HOSTS:-}" ]]; then
      RSYNC_SSH+=" -o UserKnownHostsFile=${BACKUP_RSYNC_KNOWN_HOSTS}"
    fi
    RSYNC_ARGS+=(-e "$RSYNC_SSH")
  fi
  log "Mirroring $BACKUP_ROOT/ -> $BACKUP_RSYNC_TARGET"
  rsync "${RSYNC_ARGS[@]}" "$BACKUP_ROOT/" "$BACKUP_RSYNC_TARGET"
fi

log "Backup completed successfully"
