BEGIN;

-- The file or record is still the authority for reading a reference. There is
-- no second copy of a title, excerpt, original or body in either library.
CREATE UNIQUE INDEX record_attachments_tenant_id_id_key ON record_attachments(tenant_id, id);
CREATE TABLE file_knowledge_entries (
  id uuid PRIMARY KEY DEFAULT crm_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  owner_user_id uuid,
  file_id uuid,
  version_id uuid,
  attachment_id uuid,
  category varchar(40) NOT NULL CHECK (btrim(category) <> ''),
  FOREIGN KEY (tenant_id, owner_user_id) REFERENCES tenant_members(tenant_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, file_id, version_id) REFERENCES workspace_file_versions(tenant_id, file_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, attachment_id) REFERENCES record_attachments(tenant_id, id) ON DELETE CASCADE,
  CHECK ((file_id IS NOT NULL AND version_id IS NOT NULL AND attachment_id IS NULL)
      OR (file_id IS NULL AND version_id IS NULL AND attachment_id IS NOT NULL AND owner_user_id IS NOT NULL)),
  UNIQUE NULLS NOT DISTINCT (tenant_id, owner_user_id, version_id, attachment_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON file_knowledge_entries TO crm_app;
ALTER TABLE file_knowledge_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_knowledge_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY knowledge_tenant ON file_knowledge_entries AS RESTRICTIVE TO crm_app
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY knowledge_read ON file_knowledge_entries FOR SELECT TO crm_app
  USING (owner_user_id IS NULL OR owner_user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
-- FOR ALL applies the same actor check to old and new rows. Private entries
-- belong to the signed-in user, even when the source is a shared attachment.
CREATE POLICY knowledge_manage ON file_knowledge_entries FOR ALL TO crm_app
  USING (owner_user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
    OR (owner_user_id IS NULL AND EXISTS (
      SELECT 1 FROM tenant_members m
      WHERE m.tenant_id = file_knowledge_entries.tenant_id
        AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
        AND m.role = 'TENANT_ADMIN' AND m.status = 'ACTIVE'
    )));

COMMIT;
