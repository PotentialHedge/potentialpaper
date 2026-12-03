#!/usr/bin/env bash
# Off-site backup of the production database to R2, encrypted, changes only (DEPLOY.md, "Backups"). Runs on the host
# every six hours from Windmill (`~/ops/windmill/host-run backup-potentialpaper`), and from `deploy-prod.sh` before it
# migrates.
#
#   scripts/backup-r2.sh
#
# Each run streams an uncompressed `pg_dump -Fc` to restic, which encrypts it on the host (key from RESTIC_PASSWORD)
# and uploads only the chunks the repository doesn't have yet: a compressed dump changes throughout when one row does
# and would go up whole every time. restic compresses what it uploads. `.env.production` goes along whenever it
# changed, so a restore on a new host needs nothing from this one.
#
# Kept: the newest 4 snapshots, one a day for 30 days and one a month for 12 months. The first run of a day also
# prunes and checks a tenth of the stored data; the first of a week reads the newest dump back through pg_restore.
#
# Env: BACKUP_ENV, default ~/.config/potentialpaper/db-backup.env (mode 600):
#   RESTIC_REPOSITORY, RESTIC_PASSWORD, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY.
# WAIT=1 waits for a run already going instead of skipping (the deploy wants a snapshot from before its migration).
set -euo pipefail
umask 077
PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin # restic, under a bare PATH

CONTAINER=${CONTAINER:-potentialpaper-postgres-1}
DUMP_NAME=potentialpaper-prod.dump
BACKUP_ENV=${BACKUP_ENV:-$HOME/.config/potentialpaper/db-backup.env}
STATE_DIR=${STATE_DIR:-$HOME/.cache/potentialpaper-db-backup}
ENV_FILE=${ENV_FILE:-$HOME/projects/papertrail/.env.production}

log() { echo "$(date -u +%FT%TZ) backup-r2: $*"; }

mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
if [[ -n "${WAIT:-}" ]]; then
  flock 9
else
  flock -n 9 || { log "previous run still going, skipping"; exit 0; }
fi

set -a
# shellcheck disable=SC1090
source "$BACKUP_ENV"
set +a
: "${RESTIC_REPOSITORY:?not set in $BACKUP_ENV}" "${RESTIC_PASSWORD:?not set in $BACKUP_ENV}"

# A run that died (OOM, reboot) leaves its repository lock behind. The flock above means no other run is going;
# unlock removes only stale locks anyway.
restic unlock --quiet

# restic fails the snapshot (and keeps nothing) if pg_dump exits non-zero.
restic backup --quiet --tag db --stdin-filename "$DUMP_NAME" --stdin-from-command -- \
  docker exec "$CONTAINER" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -Z0'
log "database sent"

if [[ -f $ENV_FILE ]]; then
  restic backup --quiet --tag env --skip-if-unchanged "$ENV_FILE"
fi

restic forget --quiet --group-by host,tags --keep-last 4 --keep-daily 30 --keep-monthly 12

today=$(date -u +%F)
if [[ $(cat "$STATE_DIR/last-daily" 2>/dev/null) != "$today" ]]; then
  # Pruning rewrites packs in the bucket, and the check downloads data: once a day.
  restic prune --quiet
  restic check --quiet --read-data-subset=1/10
  echo "$today" >"$STATE_DIR/last-daily"
  log "daily: pruned and checked"
fi
week=$(date -u +%G-W%V)
if [[ $(cat "$STATE_DIR/last-weekly" 2>/dev/null) != "$week" ]]; then
  # -f /dev/null: turn the whole archive into SQL and throw it away, so every table's data is read (--list would stop
  # after the table of contents). It downloads the whole dump, so once a week.
  restic dump --tag db latest "/$DUMP_NAME" | docker exec -i "$CONTAINER" pg_restore -f /dev/null ||
    { log "newest dump does not read back" >&2; exit 1; }
  echo "$week" >"$STATE_DIR/last-weekly"
  log "weekly: newest dump reads back"
fi
log "done"
