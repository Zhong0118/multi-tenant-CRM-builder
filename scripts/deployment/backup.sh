#!/usr/bin/env bash
set -Eeuo pipefail

: "${DATABASE_BACKUP_URL:?Set DATABASE_BACKUP_URL to an owner/backup connection covering all RLS-protected data (never commit it).}"
BACKUP_DIR="${BACKUP_DIR:-./var/backups}"
umask 077
mkdir -p "$BACKUP_DIR"
command -v pg_dump >/dev/null || { echo 'pg_dump is required' >&2; exit 127; }

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
# A failed dump must never be mistaken for a usable recovery point.
partial="$(mktemp "$BACKUP_DIR/.crm-$stamp.XXXXXXXX")"
trap 'rm -f -- "$partial"' EXIT
out="$BACKUP_DIR/${partial##*/.}.dump"
pg_dump --format=custom --file="$partial" "$DATABASE_BACKUP_URL"
# Only publish the completed inode. ln refuses to replace an existing backup.
ln "$partial" "$out"
printf 'backup written: %s\n' "$out"
