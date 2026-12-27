#!/bin/bash
# Invoked by crm-local-backup.service on the production Compose host only.
set -euo pipefail
umask 077
cd /usr/local/lib/crm-local-backup
store=/var/backups/crm-local
key=/var/backups/crm-recovery-keys/scheduled-v1/archive.key
export BACKUP_DIR=/run/crm-backup-stage
test "$(findmnt -no FSTYPE -T "$BACKUP_DIR")" = tmpfs
test "$(stat -c %u:%a "$store")" = 0:700
test -s "$key" && test "$(stat -c %u:%a "$key")" = 0:600 || exit 1
exec 9< /home/ubuntu/crm-internal-test/backups/.app-deploy.lock
flock -w 180 9
# Leave headroom for the live database. Never prune on capture failure.
if (( $(df -Pm "$store" | awk 'NR==2 {print $4}') < 11264 )); then
  echo "Insufficient free space for local recovery point" >&2
  exit 1
fi

# Use the server's own version of psql and pg_dump through its Unix socket.
# No connection secrets, host port or Docker socket in application containers.
export ATTACHMENTS_STORAGE_DIR=/var/lib/docker/volumes/crm-production_attachments_data/_data
export AVATARS_STORAGE_DIR=/var/lib/docker/volumes/crm-production_avatars_data/_data
export DATABASE_BACKUP_URL='postgresql:///crm?user=crm_owner'
export GNUPGHOME="$BACKUP_DIR/gnupg"
mkdir -m700 "$GNUPGHOME" "$BACKUP_DIR/bin"
cat > "$BACKUP_DIR/bin/psql" <<'CLIENT'
#!/bin/sh
exec /usr/bin/docker exec -i -e 'PGOPTIONS=-c default_transaction_read_only=on -c lock_timeout=5000' crm-production-postgres-1 "${0##*/}" "$@"
CLIENT
chmod 700 "$BACKUP_DIR/bin/psql"
ln -s psql "$BACKUP_DIR/bin/pg_dump"
export PATH="$BACKUP_DIR/bin:/usr/bin:/bin"

name="auto-$(date -u +%Y%m%dT%H%M%SZ).tar.gpg"
point=$(node --input-type=module -e 'import { capture } from "./local-backup.mjs"; await capture()')
docker exec -i crm-production-postgres-1 pg_restore --list < "$point/database.dump" >/dev/null
pending=$(mktemp "$store/.pending.XXXXXXXX")
trap 'rm -f -- "$pending"' EXIT
gpg_opts=(--batch --pinentry-mode loopback --passphrase-file "$key" --no-symkey-cache)
archive() { tar --sort=name -cf - -C "$point" .; }
archive | gpg "${gpg_opts[@]}" --cipher-algo AES256 --compress-algo none --symmetric > "$pending"
gpg "${gpg_opts[@]}" --decrypt "$pending" | cmp - <(archive)
sync -f "$pending"
ln "$pending" "$store/$name"
echo "Published and verified $name"
node --input-type=module -e 'import { prune } from "./local-backup.mjs"; await prune(process.argv[1], process.argv[2])' "$store" "$name"
