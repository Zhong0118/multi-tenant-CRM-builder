BEGIN;

CREATE TABLE workspace_files (
  id uuid PRIMARY KEY DEFAULT crm_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  scope varchar(16) NOT NULL CHECK (scope IN ('COMPANY','OBJECT','PERSONAL')),
  title varchar(180) NOT NULL CHECK (btrim(title) <> ''),
  object_id uuid,
  owner_member_id uuid,
  created_by_member_id uuid NOT NULL,
  current_version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,object_id) REFERENCES object_definitions(tenant_id,id),
  FOREIGN KEY (tenant_id,owner_member_id) REFERENCES tenant_members(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by_member_id) REFERENCES tenant_members(tenant_id,id),
  CHECK ((scope = 'OBJECT') = (object_id IS NOT NULL)),
  CHECK ((scope = 'PERSONAL') = (owner_member_id IS NOT NULL))
);

CREATE TABLE workspace_file_versions (
  id uuid PRIMARY KEY DEFAULT crm_uuid_v7(),
  tenant_id uuid NOT NULL,
  file_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number > 0),
  filename varchar(180) NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 20971520),
  content bytea,
  storage_key varchar(300),
  status varchar(16) NOT NULL CHECK (status IN ('DRAFT','PUBLISHED','WITHDRAWN')),
  effective_from timestamptz,
  effective_until timestamptz,
  parse_status varchar(16) NOT NULL DEFAULT 'PENDING'
    CHECK (parse_status IN ('PENDING','UNSUPPORTED','PROCESSING','READY','FAILED')),
  parse_error varchar(500),
  uploaded_by_member_id uuid NOT NULL,
  published_by_member_id uuid,
  published_at timestamptz,
  withdrawn_by_member_id uuid,
  withdrawn_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  FOREIGN KEY (tenant_id,file_id) REFERENCES workspace_files(tenant_id,id),
  FOREIGN KEY (tenant_id,uploaded_by_member_id) REFERENCES tenant_members(tenant_id,id),
  FOREIGN KEY (tenant_id,published_by_member_id) REFERENCES tenant_members(tenant_id,id),
  FOREIGN KEY (tenant_id,withdrawn_by_member_id) REFERENCES tenant_members(tenant_id,id),
  UNIQUE (tenant_id,file_id,version_number),
  UNIQUE (tenant_id,file_id,id),
  CHECK (effective_until IS NULL OR effective_from IS NULL OR effective_until > effective_from),
  CHECK ((deleted_at IS NULL AND
          ((content IS NOT NULL AND storage_key IS NULL AND octet_length(content)=byte_size)
           OR (content IS NULL AND storage_key IS NOT NULL)))
         OR (deleted_at IS NOT NULL AND content IS NULL AND storage_key IS NULL))
);
-- Latest uploaded version. Employee publication selection is evaluated at read time.
ALTER TABLE workspace_files ADD FOREIGN KEY (tenant_id,id,current_version_id)
  REFERENCES workspace_file_versions(tenant_id,file_id,id);
CREATE UNIQUE INDEX workspace_version_storage_key ON workspace_file_versions(storage_key) WHERE storage_key IS NOT NULL;
CREATE INDEX workspace_files_listing ON workspace_files(tenant_id,scope,updated_at DESC,id) WHERE deleted_at IS NULL;

GRANT SELECT, INSERT, UPDATE ON workspace_files,workspace_file_versions TO crm_app;
ALTER TABLE workspace_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_files FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_files_tenant_access ON workspace_files TO crm_app
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE workspace_file_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_file_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_versions_tenant_access ON workspace_file_versions TO crm_app
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);
-- Keep personal file IDs and filenames out of other members' audit feeds and totals.
CREATE POLICY personal_file_audit_owner ON audit_logs AS RESTRICTIVE FOR SELECT TO crm_app
  USING (resource_type IS DISTINCT FROM 'personal_workspace_file' OR
         (actor_id = NULLIF(current_setting('app.user_id',true),'')::uuid
          AND tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid));
COMMIT;
