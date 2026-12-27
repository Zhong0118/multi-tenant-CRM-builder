#!/usr/bin/env bash
# Disposable offline exercise. Supply no database, repository or provider credentials.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ $# == 0 ]]; then
  exec env -i LC_ALL=C HOME="$HOME" PATH="$PATH" DRILL_ROWS="${DRILL_ROWS:-200000}" \
    pnpm_config_verify_deps_before_run=false bash scripts/deployment/local-recovery-drill.sh --isolated
fi
[[ $# == 1 && $1 == --isolated && $(id -u) != 0 ]]
for tool in node pnpm initdb pg_ctl createdb psql pg_dump pg_restore restic rest-server; do
  command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }
done
umask 077
server=
d=$(mktemp -d /tmp/crm-recovery.XXXXXXXX)
cleanup() {
  if [[ -n ${server:-} ]]; then
    kill "$server" 2>/dev/null || true
    wait "$server" || true
  fi
  for cluster in source target; do
    if [[ -f "$d/$cluster/postmaster.pid" ]]; then
      pg_ctl -D "$d/$cluster" -m fast -w stop >/dev/null || return 1
    fi
  done
  rm -rf -- "$d"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
port() { node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
token() { node -p 'require("crypto").randomBytes(24).toString("hex")'; }
ms() { node -p 'Date.now()'; }
export NODE_ENV=test PGHOST="$d" PGUSER=crm
cluster() {
  local owner
  owner=$(token)
  echo "$owner" > "$d/owner"
  DRILL_APP_PASSWORD=$(token)
  PGPORT=$(port)
  export PGPORT DRILL_APP_PASSWORD
  initdb -D "$d/$1" -U crm --no-locale --encoding=UTF8 --auth-local=trust \
    --auth-host=scram-sha-256 --pwfile="$d/owner" > /dev/null
  pg_ctl -D "$d/$1" -l "$d/$1.log" -o "-k $d -h 127.0.0.1 -p $PGPORT" -w start >/dev/null || { tail -10 "$d/$1.log" >&2; exit 1; }
  createdb "$2"
  export DATABASE_ADMIN_URL="postgresql://crm:$owner@127.0.0.1:$PGPORT/$2"
  export DATABASE_URL="postgresql://crm_app:$DRILL_APP_PASSWORD@127.0.0.1:$PGPORT/$2"
  export TEST_DATABASE_ADMIN_URL="$DATABASE_ADMIN_URL" TEST_DATABASE_URL="$DATABASE_URL"
}
fixture() {
  pnpm --filter @crm/api exec ts-node --transpile-only test/helpers/recovery-drill.ts "$1" \
    >"$d/$1.out" 2>"$d/$1.err" || { tail -24 "$d/$1.err" >&2; exit 1; }
  grep '^{"mode":' "$d/$1.out"
}
mkdir "$d"/{attachments,avatars,state,vault,escrow}
export BACKUP_STATE_DIR="$d/state" DRILL_KEYRING_FILE="$d/escrow/keyring"
export ATTACHMENTS_STORAGE_DIR="$d/attachments" AVATARS_STORAGE_DIR="$d/avatars"
export RESTIC_PASSWORD_FILE="$d/escrow/password" RESTIC_REPOSITORY_FILE="$d/escrow/repo"
export BACKUP_LOCAL_DRILL=1 BACKUP_RELEASE_ID=local-test BACKUP_ESCROW_ID=local-test-v1
rest_port=$(port)
token > "$RESTIC_PASSWORD_FILE"
echo "rest:http://127.0.0.1:$rest_port/$(token)/" > "$RESTIC_REPOSITORY_FILE"
rest-server --listen "127.0.0.1:$rest_port" --path "$d/vault" --no-auth --append-only >"$d/rest.log" 2>&1 &
server=$!
cluster source crm_test_source
kill -0 "$server"
restic --no-cache init >/dev/null
pg_dump --version
restic version
psql -Xq -v ON_ERROR_STOP=1 -d crm_test_source <<'SQL'
\getenv password DRILL_APP_PASSWORD
CREATE ROLE crm_app LOGIN NOBYPASSRLS PASSWORD :'password';
\i infrastructure/postgres/init/001-create-app-role.sql
SQL
pnpm --filter @crm/database prisma:migrate:deploy > "$d/migrate.log"
fixture seed
psql -XAt -d crm_test_source -c "SELECT 'database_bytes=' || pg_database_size(current_database())"
export DATABASE_BACKUP_URL="$DATABASE_ADMIN_URL"
node scripts/deployment/backup.mjs run > "$d/capture.json"
# Place a known, committed change just beyond the recovery point.
psql -Xq -v ON_ERROR_STOP=1 -d crm_test_source <<'SQL'
DO $$ BEGIN
  UPDATE records SET data=jsonb_set(data, '{name}', '"after-snapshot"') WHERE title='Recovery A 4';
  IF NOT FOUND THEN RAISE EXCEPTION 'missing witness'; END IF;
END $$;
SQL
failure=$(ms)
pg_ctl -D "$d/source" -m fast -w stop >/dev/null
mv "$d/attachments" "$d/offline-attachments"
mv "$d/avatars" "$d/offline-avatars"
mv "$d/state" "$d/offline-state"
unset DATABASE_BACKUP_URL DATABASE_ADMIN_URL DATABASE_URL TEST_DATABASE_ADMIN_URL TEST_DATABASE_URL
unset ATTACHMENTS_STORAGE_DIR AVATARS_STORAGE_DIR BACKUP_STATE_DIR
# Discover the sole verified receipt in this fresh repository. No sender state or latest alias.
receipt=$(restic --no-cache snapshots --tag crm-verified --json | node -e '
  const all=JSON.parse(require("fs").readFileSync(0)); if(all.length!==1)process.exit(1); console.log(all[0].id)')
export BACKUP_RECEIPT_ID="$receipt" BACKUP_RESTORE_DIR="$d/point"
node scripts/deployment/backup.mjs fetch > "$d/fetched.json"
cluster target drill_crm_test
digest=$(node -p 'require(process.argv[1]).digest' "$d/fetched.json")
export RECOVERY_POINT="$d/point" RECOVERY_SHA256="$digest" DRILL_DATABASE_URL="$DATABASE_ADMIN_URL"
export DRILL_STORAGE_DIR="$d/restored"
# An incorrect target must be rejected before creating any cluster-wide role.
createdb drill_occupied
psql -Xq -v ON_ERROR_STOP=1 -d drill_occupied -c 'CREATE TABLE sentinel(id int)'
if DRILL_DATABASE_URL="${DRILL_DATABASE_URL%/*}/drill_occupied" \
  node scripts/deployment/recovery-point.mjs drill-offline >"$d/refused" 2>&1; then
  echo 'non-empty recovery target accepted' >&2
  exit 1
fi
grep -q 'drill database is not empty' "$d/refused"
[[ $(psql -XAt -d drill_occupied -c "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'crm\_%'") == 0 ]]
node scripts/deployment/recovery-point.mjs drill-offline
export ATTACHMENTS_STORAGE_DIR="$d/restored/attachments" AVATARS_STORAGE_DIR="$d/restored/avatars"
fixture verify
node - "$d/capture.json" "$d/fetched.json" "$failure" <<'JS'
const [sent, got, failure] = process.argv.slice(2)
const a = require(sent), b = require(got)
for (const k of Object.keys(b)) require('assert/strict').equal(a[k],b[k])
console.log(JSON.stringify({
  backupMs: Date.parse(a.lastVerifiedAt) - Date.parse(a.lastAttemptAt),
  snapshotAgeUpperBoundMs: Number(failure) - Date.parse(b.snapshotAt),
  recoveryThroughApiMs: Date.now() - Number(failure)
}))
JS
