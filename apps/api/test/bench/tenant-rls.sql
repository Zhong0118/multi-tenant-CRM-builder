-- psql only. The control and treatment share one session-local synthetic
-- table. Never alter policy or role attributes on a persistent relation.
\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF current_database() !~ '(^|_)test(_|$)' OR current_user <> 'crm'
    OR coalesce(inet_server_addr() NOT IN ('127.0.0.1','::1'),false) THEN
    RAISE EXCEPTION 'Expected a local crm test database';
  END IF;
END $$;

CREATE TEMP TABLE scope_sample ON COMMIT DROP AS
SELECT i AS record_no, md5('company-'||(i%2))::uuid AS tenant_id,
       md5('object-'||(i%2))::uuid AS object_id, NULL::timestamptz AS deleted_at,
       now()-i*interval '1 second' AS updated_at
FROM generate_series(1,100000) i;
CREATE INDEX ON pg_temp.scope_sample (tenant_id,object_id,deleted_at,updated_at DESC);
ANALYZE pg_temp.scope_sample;
GRANT SELECT ON pg_temp.scope_sample TO crm_app;
CREATE POLICY tenant_filter ON pg_temp.scope_sample FOR SELECT TO crm_app
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);
SELECT set_config('app.tenant_id',md5('company-0')::uuid::text,true);

DO $$
DECLARE
  query text := $q$SELECT count(*) FROM pg_temp.scope_sample
    WHERE tenant_id=md5('company-0')::uuid AND object_id=md5('object-0')::uuid
      AND deleted_at IS NULL$q$;
  measured numeric[];
  plan json;
  matches int;
  visible int;
  enabled boolean;
BEGIN
  FOREACH enabled IN ARRAY ARRAY[false,true] LOOP
    IF enabled THEN
      ALTER TABLE pg_temp.scope_sample ENABLE ROW LEVEL SECURITY;
    END IF;
    SET LOCAL ROLE crm_app;
    IF row_security_active('pg_temp.scope_sample') <> enabled THEN
      RAISE EXCEPTION 'Unexpected RLS state';
    END IF;
    EXECUTE query INTO matches;
    SELECT count(*) INTO visible FROM pg_temp.scope_sample;
    IF matches <> 50000 OR visible <> (CASE WHEN enabled THEN 50000 ELSE 100000 END) THEN
      RAISE EXCEPTION 'Unexpected population';
    END IF;
    measured := '{}';
    FOR i IN 1..35 LOOP
      EXECUTE 'EXPLAIN (ANALYZE,BUFFERS,TIMING OFF,FORMAT JSON) '||query INTO plan;
      IF i > 5 THEN
        measured := array_append(measured,(plan->0->>'Execution Time')::numeric);
      END IF;
    END LOOP;
    SELECT array_agg(t ORDER BY t) INTO measured FROM unnest(measured) t;
    RAISE NOTICE 'role=%, RLS=%, matched=%, visible=%, p50=% ms, p95=% ms, max=% ms',
      current_user,enabled,matches,visible,measured[15],measured[29],measured[30];
    RAISE NOTICE 'plan=%',plan->0->'Plan';
    RESET ROLE;
  END LOOP;
END $$;
ROLLBACK;
