-- Optional install on the business database after migration 0074.
-- Use psql -v ON_ERROR_STOP=1 as the migration owner. Do not preinstall
-- on an empty restore target: pg_restore creates the extension and tables.
BEGIN;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

-- Rotate on deletion to invalidate confirmations in other tabs. A nullable
-- column leaves existing collections untouched at installation.
ALTER TABLE file_knowledge_entries ADD COLUMN IF NOT EXISTS vector_epoch uuid;

CREATE TABLE IF NOT EXISTS file_semantic_access (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  model_key text NOT NULL CHECK (model_key ~ '^[0-9a-f]{64}$'),
  grant_id uuid NOT NULL DEFAULT crm_uuid_v7()
);

-- One grant per collection, not per original. Bookmarking a shared attachment
-- does not let another reader use the first reader's vectors.
CREATE TABLE IF NOT EXISTS file_vector_indexes (
  tenant_id uuid NOT NULL,
  entry_id uuid NOT NULL REFERENCES file_knowledge_entries(id) ON DELETE CASCADE,
  source_id uuid NOT NULL,
  model_key text NOT NULL CHECK (model_key ~ '^[0-9a-f]{64}$'),
  ready boolean NOT NULL DEFAULT false,
  lease_id uuid,
  lease_until timestamptz,
  PRIMARY KEY (tenant_id,entry_id,source_id,model_key),
  CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
  CHECK (NOT ready OR lease_id IS NULL)
);
CREATE INDEX IF NOT EXISTS file_vector_indexes_entry ON file_vector_indexes(entry_id);
CREATE TABLE IF NOT EXISTS file_vectors (
  tenant_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  source_id uuid NOT NULL,
  model_key text NOT NULL,
  start_at integer NOT NULL,
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (tenant_id,entry_id,source_id,model_key,start_at),
  FOREIGN KEY (tenant_id,entry_id,source_id,model_key)
    REFERENCES file_vector_indexes ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,source_id,start_at)
    REFERENCES file_search_chunks ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS file_vectors_source ON file_vectors(tenant_id,source_id,start_at);
GRANT SELECT,INSERT,UPDATE,DELETE ON file_semantic_access,file_vector_indexes TO crm_app;
GRANT SELECT,INSERT ON file_vectors TO crm_app;

ALTER TABLE file_semantic_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_semantic_access FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS semantic_read ON file_semantic_access;
CREATE POLICY semantic_read ON file_semantic_access FOR SELECT TO crm_app
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS semantic_manage ON file_semantic_access;
CREATE POLICY semantic_manage ON file_semantic_access FOR ALL TO crm_app
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid
    AND EXISTS (SELECT FROM tenant_members m WHERE m.tenant_id=file_semantic_access.tenant_id
      AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid
      AND m.role='TENANT_ADMIN' AND m.status='ACTIVE'));

-- The entry itself uses forced RLS. The application additionally checks current
-- publication, object and record visibility before reading or sending content.
ALTER TABLE file_vector_indexes ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_vector_indexes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vector_invalidation ON file_vector_indexes;
CREATE POLICY vector_invalidation ON file_vector_indexes TO CURRENT_USER USING (true);
DROP POLICY IF EXISTS vector_entry ON file_vector_indexes;
CREATE POLICY vector_entry ON file_vector_indexes AS RESTRICTIVE TO crm_app
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid
    AND EXISTS (SELECT FROM file_knowledge_entries k WHERE k.tenant_id=file_vector_indexes.tenant_id
      AND k.id=file_vector_indexes.entry_id AND coalesce(k.attachment_id,k.version_id)=file_vector_indexes.source_id));
DROP POLICY IF EXISTS vector_read ON file_vector_indexes;
CREATE POLICY vector_read ON file_vector_indexes FOR SELECT TO crm_app USING (true);
DROP POLICY IF EXISTS vector_manage ON file_vector_indexes;
CREATE POLICY vector_manage ON file_vector_indexes FOR ALL TO crm_app USING (
  EXISTS (SELECT FROM file_knowledge_entries k WHERE k.id=file_vector_indexes.entry_id
    AND (k.owner_user_id IS NOT NULL OR EXISTS (SELECT FROM tenant_members m WHERE m.tenant_id=k.tenant_id
      AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid
      AND m.role='TENANT_ADMIN' AND m.status='ACTIVE'))));

ALTER TABLE file_vectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_vectors FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vector_index ON file_vectors;
CREATE POLICY vector_index ON file_vectors AS RESTRICTIVE TO crm_app
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid
    AND EXISTS (SELECT FROM file_vector_indexes i WHERE i.tenant_id=file_vectors.tenant_id
      AND i.entry_id=file_vectors.entry_id AND i.source_id=file_vectors.source_id AND i.model_key=file_vectors.model_key));
DROP POLICY IF EXISTS vector_read ON file_vectors;
CREATE POLICY vector_read ON file_vectors FOR SELECT TO crm_app USING (true);
DROP POLICY IF EXISTS vector_insert ON file_vectors;
CREATE POLICY vector_insert ON file_vectors FOR INSERT TO crm_app WITH CHECK (
  EXISTS (SELECT FROM file_knowledge_entries k WHERE k.id=file_vectors.entry_id
    AND (k.owner_user_id IS NOT NULL OR EXISTS (SELECT FROM tenant_members m WHERE m.tenant_id=k.tenant_id
      AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid
      AND m.role='TENANT_ADMIN' AND m.status='ACTIVE'))));
COMMIT;
