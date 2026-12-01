BEGIN;
SET LOCAL row_security = off;

-- A saved provider user survives member phone changes, disabling calling and switching to MOCK.
-- Capture subsequent writes before releasing the lock on the backfill source.
LOCK TABLE telephony_member_bindings IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE telephony_seat_provisions (
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 seat_id varchar(100) NOT NULL CHECK (seat_id <> '' AND seat_id NOT LIKE 'MOCK-%'),
 first_seen_at timestamptz(3) NOT NULL,
 PRIMARY KEY (tenant_id, seat_id)
);

-- A call or audit event proves the seat already existed on that date. An earlier
-- provisioning without any surviving evidence cannot be reconstructed.
WITH evidence AS (
 SELECT tenant_id, seat_id, coalesce(seat_created_at, updated_at) AS seen_at
 FROM telephony_member_bindings
 UNION ALL
 SELECT tenant_id, seat_id, created_at FROM telephony_calls WHERE mode='YUNSHENG'
 UNION ALL
 SELECT a.tenant_id, a.after->>'seatId', a.created_at FROM audit_logs a
 JOIN tenants t ON t.id=a.tenant_id
 WHERE a.action='telephony.member_updated' AND a.resource_type='telephony_member'
   AND jsonb_typeof(a.after->'seatId')='string'
)
INSERT INTO telephony_seat_provisions(tenant_id, seat_id, first_seen_at)
SELECT tenant_id, seat_id, min(seen_at) FROM evidence
WHERE length(seat_id) BETWEEN 1 AND 100 AND seat_id NOT LIKE 'MOCK-%'
GROUP BY tenant_id, seat_id;

ALTER TABLE telephony_seat_provisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE telephony_seat_provisions FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON telephony_seat_provisions TO crm_telephony_writer;
CREATE POLICY telephony_writer_access ON telephony_seat_provisions TO crm_telephony_writer
 USING (true) WITH CHECK (true);

CREATE FUNCTION telephony_record_seat() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 INSERT INTO telephony_seat_provisions AS p(tenant_id,seat_id,first_seen_at)
 VALUES (NEW.tenant_id,NEW.seat_id,coalesce(NEW.seat_created_at,NEW.updated_at))
 ON CONFLICT (tenant_id,seat_id) DO UPDATE SET first_seen_at=EXCLUDED.first_seen_at
 WHERE EXCLUDED.first_seen_at < p.first_seen_at;
 RETURN NULL;
END $$;
CREATE TRIGGER telephony_record_seat AFTER INSERT OR UPDATE OF seat_id,seat_created_at ON telephony_member_bindings
 FOR EACH ROW WHEN (NEW.seat_id <> '' AND NEW.seat_id NOT LIKE 'MOCK-%') EXECUTE FUNCTION telephony_record_seat();

-- The authenticated hook uses its dedicated context before entering the tenant.
-- With a local ID, the API checks both numbers and any existing binding under lock.
CREATE FUNCTION telephony_hook_target(b text, local_id uuid) RETURNS TABLE(tenant_id uuid, call_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT c.tenant_id,c.id FROM telephony_calls c
 WHERE current_setting('app.user_id',true)='00000000-0000-0000-0000-000000000000'
   AND nullif(current_setting('app.tenant_id',true),'') IS NULL
   AND (c.id=local_id OR (local_id IS NULL AND c.provider_bind_id=b))
$$;

GRANT CREATE ON SCHEMA public TO crm_telephony_writer;
ALTER FUNCTION telephony_record_seat() OWNER TO crm_telephony_writer;
REVOKE ALL ON FUNCTION telephony_record_seat() FROM PUBLIC,crm_app;
ALTER FUNCTION telephony_hook_target(text,uuid) OWNER TO crm_telephony_writer;
REVOKE ALL ON FUNCTION telephony_hook_target(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION telephony_hook_target(text,uuid) TO crm_app;
REVOKE CREATE ON SCHEMA public FROM crm_telephony_writer;

CREATE OR REPLACE FUNCTION telephony_report(mo date) RETURNS TABLE(tenant_id uuid, tenant_name text, plan_name text, monthly_price numeric, monthly_minutes integer, used_minutes integer, extra_minutes integer, extra_price numeric, minute_cost numeric, seats_provisioned integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
#variable_conflict use_column
BEGIN
 IF NOT ai_is_platform() THEN RAISE insufficient_privilege; END IF;
 IF extract(day FROM mo)<>1 THEN RAISE invalid_parameter_value; END IF;
 RETURN QUERY
 WITH bounds AS (
  SELECT tn.id, tn.name, ((mo + interval '1 month')::timestamp AT TIME ZONE tn.timezone) AS ends FROM tenants tn
 ), plan AS (
  SELECT DISTINCT ON (h.tenant_id) h.tenant_id, h.plan_id, h.plan_name, h.monthly_price, h.monthly_minutes
  FROM telephony_plan_history h JOIN bounds b ON b.id=h.tenant_id
  WHERE h.effective_at < b.ends
  ORDER BY h.tenant_id, h.effective_at DESC, h.id DESC
 ), billed AS (
  SELECT c.tenant_id, sum(c.billed_minutes)::int AS minutes, sum(c.billed_minutes*c.cost_per_minute) AS cost
  FROM telephony_calls c WHERE c.month=mo GROUP BY c.tenant_id
 ), added AS (
  SELECT a.tenant_id, sum(a.minutes)::int AS minutes, sum(a.price) AS price
  FROM telephony_minute_additions a WHERE a.month=mo GROUP BY a.tenant_id
 ), seat_owner AS (
  SELECT DISTINCT ON (s.seat_id) s.seat_id, s.tenant_id
  FROM telephony_seat_provisions s JOIN bounds b ON b.id=s.tenant_id
  WHERE s.first_seen_at < b.ends
  ORDER BY s.seat_id, s.first_seen_at, s.tenant_id
 ), provisioned AS (
  SELECT s.tenant_id, count(*)::int AS n FROM seat_owner s GROUP BY s.tenant_id
 )
 SELECT b.id, b.name::text, p.plan_name::text, coalesce(p.monthly_price,0)::numeric, coalesce(p.monthly_minutes,0),
  coalesce(bl.minutes,0), coalesce(ad.minutes,0), coalesce(ad.price,0)::numeric, coalesce(bl.cost,0)::numeric, coalesce(pv.n,0)
 FROM bounds b
 LEFT JOIN plan p ON p.tenant_id=b.id
 LEFT JOIN billed bl ON bl.tenant_id=b.id
 LEFT JOIN added ad ON ad.tenant_id=b.id
 LEFT JOIN provisioned pv ON pv.tenant_id=b.id
 WHERE p.plan_id IS NOT NULL OR bl.tenant_id IS NOT NULL OR ad.tenant_id IS NOT NULL OR pv.tenant_id IS NOT NULL
 ORDER BY b.name, b.id;
END $$;
CREATE OR REPLACE FUNCTION telephony_platform_seats() RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT ai_is_platform() THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT count(DISTINCT seat_id)::int FROM telephony_seat_provisions);
END $$;

COMMIT;
