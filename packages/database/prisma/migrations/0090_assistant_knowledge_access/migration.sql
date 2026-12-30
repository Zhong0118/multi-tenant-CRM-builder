BEGIN;
-- Absence means off. Never import per-request or embedding consent.
CREATE TABLE assistant_knowledge_access (
  tenant_id uuid PRIMARY KEY REFERENCES tenants ON DELETE CASCADE,
  model_key text NOT NULL CHECK (model_key ~ '^[0-9a-f]{64}$'),
  grant_id uuid NOT NULL DEFAULT gen_random_uuid(),
  UNIQUE (tenant_id, grant_id)
);
CREATE TABLE assistant_personal_knowledge (
  tenant_id uuid NOT NULL,
  member_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, member_id),
  FOREIGN KEY (tenant_id, member_id) REFERENCES tenant_members(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, grant_id) REFERENCES assistant_knowledge_access(tenant_id,grant_id) ON DELETE CASCADE
);

ALTER TABLE assistant_knowledge_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_knowledge_access FORCE ROW LEVEL SECURITY;
GRANT SELECT, DELETE, INSERT (tenant_id,model_key) ON assistant_knowledge_access TO crm_app;
CREATE POLICY assistant_tenant ON assistant_knowledge_access AS RESTRICTIVE TO crm_app
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
CREATE POLICY assistant_read ON assistant_knowledge_access FOR SELECT TO crm_app USING (EXISTS (
  SELECT FROM tenant_members m WHERE m.tenant_id=assistant_knowledge_access.tenant_id
    AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid AND m.status='ACTIVE'));
CREATE POLICY assistant_manage ON assistant_knowledge_access TO crm_app USING (EXISTS (
  SELECT FROM tenant_members m WHERE m.tenant_id=assistant_knowledge_access.tenant_id
    AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid
    AND m.status='ACTIVE' AND m.role='TENANT_ADMIN'));

ALTER TABLE assistant_personal_knowledge ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_personal_knowledge FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON assistant_personal_knowledge TO crm_app;
CREATE POLICY assistant_self ON assistant_personal_knowledge TO crm_app USING (
  tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid AND EXISTS (
    SELECT FROM tenant_members m WHERE m.tenant_id=assistant_personal_knowledge.tenant_id
      AND m.id=assistant_personal_knowledge.member_id
      AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid AND m.status='ACTIVE'));

-- A first platform assignment also supersedes an environment model.
CREATE POLICY assistant_invalidation ON assistant_knowledge_access TO CURRENT_USER USING (true);
CREATE POLICY assistant_invalidation_audit ON audit_logs FOR INSERT TO CURRENT_USER
  WITH CHECK (actor_type='SYSTEM' AND action='file.assistant_access_invalidated');
CREATE FUNCTION public.invalidate_assistant_knowledge() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF (TG_OP <> 'INSERT' AND OLD.purpose='text') OR (TG_OP <> 'DELETE' AND NEW.purpose='text') THEN
    WITH revoked AS (DELETE FROM public.assistant_knowledge_access RETURNING tenant_id,model_key)
    INSERT INTO public.audit_logs(id,tenant_id,actor_type,action,resource_type,resource_id,"before","after",request_id)
      SELECT gen_random_uuid(),tenant_id,'SYSTEM','file.assistant_access_invalidated','tenant',tenant_id,
        jsonb_build_object('modelKey',model_key),jsonb_build_object('enabled',false),gen_random_uuid()::text
      FROM revoked;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.invalidate_assistant_knowledge() FROM PUBLIC;
CREATE TRIGGER assignment_assistant_knowledge AFTER INSERT OR UPDATE OR DELETE ON ai_model_assignments
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_assistant_knowledge();
COMMIT;
