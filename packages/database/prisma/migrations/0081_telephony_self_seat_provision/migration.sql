BEGIN;
GRANT CREATE ON SCHEMA public TO crm_telephony_writer;
GRANT SELECT (phone, purpose, status, scope, consumed_at) ON verification_challenges TO crm_telephony_writer;

-- Never accept a tenant or first_seen_at from the caller. For self-service
-- require the consumed challenge for this exact phone and current binding.
CREATE FUNCTION telephony_note_provision(actor uuid, mobile text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE company uuid := nullif(current_setting('app.tenant_id',true),'')::uuid;
BEGIN
 IF mobile IS NULL OR mobile !~ '^1[3-9][0-9]{9}$' OR NOT EXISTS (
   SELECT 1 FROM tenant_members m
   JOIN users u ON u.id=m.user_id AND u.status='ACTIVE'
   JOIN tenants t ON t.id=m.tenant_id AND t.status='ACTIVE'
   WHERE m.tenant_id=company AND m.id=actor AND m.status='ACTIVE'
     AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid
     AND (m.role='TENANT_ADMIN' OR EXISTS (
       SELECT 1 FROM telephony_member_bindings b
       JOIN telephony_platform_settings l ON l.mode='YUNSHENG'
       JOIN verification_challenges v ON v.phone='+86'||mobile
         AND v.purpose='TELEPHONY_PHONE' AND v.status='CONSUMED'
         AND v.consumed_at >= CURRENT_TIMESTAMP - interval '5 minutes'
         -- Match phoneChangeScope's compact JSON, including escaped app keys.
         AND v.scope=encode(sha256(convert_to(format('[%s,%s,%s,%s,%s,%s]',
           to_json(company),to_json(actor),to_json(m.user_id),b.version,
           to_json(l.mode),to_json(l.app_key)), 'UTF8')), 'hex')
       WHERE b.tenant_id=company AND b.member_id=actor AND b.enabled
         AND b.allow_phone_change AND b.phone<>mobile
     ))
 ) THEN RETURN false; END IF;
 INSERT INTO telephony_seat_provisions(tenant_id,seat_id) VALUES(company,mobile)
 ON CONFLICT DO NOTHING;
 RETURN true;
END $$;
ALTER FUNCTION telephony_note_provision(uuid,text) OWNER TO crm_telephony_writer;
REVOKE ALL ON FUNCTION telephony_note_provision(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION telephony_note_provision(uuid,text) TO crm_app;
REVOKE CREATE ON SCHEMA public FROM crm_telephony_writer;
COMMIT;
