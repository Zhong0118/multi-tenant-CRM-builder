BEGIN;

-- Consent to send selected passages to the text provider is independent of
-- embedding consent and does not require the optional vector extension.
CREATE TABLE file_answer_access (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  model_key text NOT NULL CHECK (model_key ~ '^[0-9a-f]{64}$'),
  grant_id uuid NOT NULL DEFAULT crm_uuid_v7()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON file_answer_access TO crm_app;
ALTER TABLE file_answer_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_answer_access FORCE ROW LEVEL SECURITY;
CREATE POLICY answer_tenant ON file_answer_access AS RESTRICTIVE TO crm_app
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY answer_read ON file_answer_access FOR SELECT TO crm_app
  USING (EXISTS (
    SELECT 1 FROM tenant_members m
    WHERE m.tenant_id = file_answer_access.tenant_id
      AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
      AND m.status = 'ACTIVE'
  ));
CREATE POLICY answer_manage ON file_answer_access FOR ALL TO crm_app
  USING (EXISTS (
    SELECT 1 FROM tenant_members m
    WHERE m.tenant_id = file_answer_access.tenant_id
      AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
      AND m.role = 'TENANT_ADMIN' AND m.status = 'ACTIVE'
  ));

COMMIT;
