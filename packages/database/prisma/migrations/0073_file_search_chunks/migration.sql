BEGIN;

-- One derived index per immutable source. A second private bookmark of the
-- same record attachment does not create a second copy of its index.
CREATE TABLE file_search_chunks (
  tenant_id uuid NOT NULL,
  file_id uuid,
  version_id uuid,
  attachment_id uuid,
  source_id uuid GENERATED ALWAYS AS (coalesce(version_id, attachment_id)) STORED,
  owner_user_id uuid,
  start_at integer NOT NULL CHECK (start_at >= 0),
  end_at integer NOT NULL CHECK (end_at > start_at),
  page integer NOT NULL CHECK (page > 0),
  paragraph integer NOT NULL CHECK (paragraph > 0),
  heading varchar(180),
  token_count integer NOT NULL CHECK (token_count >= 0),
  terms jsonb NOT NULL CHECK (jsonb_typeof(terms) = 'object'),
  PRIMARY KEY (tenant_id, source_id, start_at),
  FOREIGN KEY (tenant_id, file_id, version_id) REFERENCES workspace_file_versions(tenant_id, file_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, attachment_id) REFERENCES record_attachments(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, owner_user_id) REFERENCES tenant_members(tenant_id, user_id) ON DELETE CASCADE,
  CHECK ((file_id IS NOT NULL AND version_id IS NOT NULL AND attachment_id IS NULL)
      OR (file_id IS NULL AND version_id IS NULL AND attachment_id IS NOT NULL AND owner_user_id IS NULL))
);
CREATE INDEX file_search_chunks_terms ON file_search_chunks USING gin(terms);
GRANT SELECT, INSERT, DELETE ON file_search_chunks TO crm_app;
ALTER TABLE file_search_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_search_chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY file_search_source ON file_search_chunks TO crm_app
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true),'')::uuid
    AND (owner_user_id IS NULL OR owner_user_id = NULLIF(current_setting('app.user_id', true),'')::uuid));

COMMIT;
