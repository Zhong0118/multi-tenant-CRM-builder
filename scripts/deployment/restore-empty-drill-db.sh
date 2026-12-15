#!/usr/bin/env bash
set -Eeuo pipefail

: "${BACKUP_FILE:?Set BACKUP_FILE to an existing custom-format pg_dump file.}"
: "${DRILL_DATABASE_URL:?Set DRILL_DATABASE_URL to an explicit empty drill database URL.}"
: "${DATABASE_URL:?Set DATABASE_URL so the runtime database can be compared by identity.}"
: "${DATABASE_ADMIN_URL:?Set DATABASE_ADMIN_URL so the migration/admin database can be compared by identity.}"
[[ -f "$BACKUP_FILE" ]] || { echo 'backup not found' >&2; exit 2; }
command -v psql >/dev/null || { echo 'psql is required' >&2; exit 127; }
command -v pg_restore >/dev/null || { echo 'pg_restore is required' >&2; exit 127; }

identity() {
  psql --no-psqlrc --no-password --tuples-only --no-align "$1" \
    -c "select current_database() || E'|' || coalesce(inet_server_addr()::text,'local') || '|' || inet_server_port()" \
    | tr -d '\r\n'
}
db_name() { psql --no-psqlrc --no-password --tuples-only --no-align "$1" -c 'select current_database()' | tr -d '\r\n'; }
server_major() { psql --no-psqlrc --no-password --tuples-only --no-align "$1" -c 'show server_version_num' | tr -d '\r\n' | cut -c1-2; }
tool_major() { "$1" --version | sed -E 's/.* ([0-9]+)\..*/\1/'; }

runtime_id="$(identity "$DATABASE_URL")"
admin_id="$(identity "$DATABASE_ADMIN_URL")"
drill_id="$(identity "$DRILL_DATABASE_URL")"
[[ "$drill_id" != "$runtime_id" && "$drill_id" != "$admin_id" ]] || { echo 'refusing runtime/admin target' >&2; exit 2; }
drill_name="$(db_name "$DRILL_DATABASE_URL")"
[[ "$drill_name" == drill_* || "$drill_name" == *'_drill' ]] || { echo 'drill database name must start drill_ or end _drill' >&2; exit 2; }

server_major_number="$(server_major "$DRILL_DATABASE_URL")"
restore_major="$(tool_major pg_restore)"
[[ "$restore_major" == "$server_major_number" ]] || { echo "pg_restore major $restore_major does not match PostgreSQL server major $server_major_number" >&2; exit 2; }

count="$(psql -XwqAt "$DRILL_DATABASE_URL" -v ON_ERROR_STOP=1 -c "
  SELECT count(*) FROM (
    SELECT relnamespace AS ns FROM pg_class
    UNION ALL SELECT typnamespace FROM pg_type
    UNION ALL SELECT pronamespace FROM pg_proc
  ) objects JOIN pg_namespace n ON n.oid = objects.ns
  WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'")"
[[ "$count" == 0 ]] || { echo "drill database is not empty ($count user objects)" >&2; exit 2; }

# pg_dump records CREATE EXTENSION, but the server must supply its files.
# The restore itself creates the extension in the empty target transaction.
if pg_restore --list "$BACKUP_FILE" | grep -E '[[:space:]]EXTENSION - vector[[:space:]]*$' >/dev/null; then
  available="$(psql -XwqAt "$DRILL_DATABASE_URL" -v ON_ERROR_STOP=1 -c "SELECT default_version FROM pg_available_extensions WHERE name='vector'")"
  [[ -n "$available" ]] || { echo 'vector backup requires a pgvector-enabled drill server. Use the source PostgreSQL image and leave the drill database empty.' >&2; exit 2; }
fi

# pg_restore cannot repair cluster-wide roles. Refuse an unusable or
# privileged runtime login, including membership of the function owners.
safe_roles="$(psql -XwqAt "$DRILL_DATABASE_URL" -v ON_ERROR_STOP=1 -c "
  WITH owners AS (
    SELECT * FROM pg_roles WHERE rolname IN (
      'crm_registration_probe', 'crm_pool_reclaimer', 'crm_notification_writer',
      'crm_ai_writer', 'crm_telephony_writer'
    )
  )
  SELECT EXISTS (
    SELECT FROM pg_roles app
    WHERE app.rolname = 'crm_app' AND app.rolcanlogin
      AND NOT (app.rolsuper OR app.rolbypassrls OR app.rolcreatedb OR app.rolcreaterole OR app.rolreplication)
      AND NOT EXISTS (
        SELECT FROM pg_roles r WHERE (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.oid IN (SELECT oid FROM owners))
          AND pg_has_role(app.oid, r.oid, 'MEMBER')
      )
  ) AND NOT EXISTS (
    SELECT FROM owners WHERE rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication
  )")"
[[ "$safe_roles" == t ]] || { echo 'drill requires a restricted crm_app login and isolated function owners' >&2; exit 2; }

umask 077
# Cluster roles must already exist. Preserve object ownership and RLS. An
# absent role or an invalid dump must not leave a half-restored schema.
pg_restore --no-password --single-transaction --exit-on-error --dbname="$DRILL_DATABASE_URL" "$BACKUP_FILE" >/dev/null
printf 'restore drill passed for database identity %s\n' "$drill_id"
