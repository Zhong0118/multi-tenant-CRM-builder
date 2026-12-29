BEGIN;
ALTER TABLE member_groups
  ADD COLUMN parent_id uuid,
  ADD COLUMN parent_linked_at timestamptz(3),
  ADD FOREIGN KEY (tenant_id,parent_id) REFERENCES member_groups(tenant_id,id) ON DELETE RESTRICT,
  ADD CHECK (parent_id IS DISTINCT FROM id),
  ADD CHECK ((parent_id IS NULL) = (parent_linked_at IS NULL));
CREATE INDEX member_groups_tenant_id_parent_id_idx ON member_groups(tenant_id,parent_id);

ALTER TABLE tenant_members ADD COLUMN group_joined_at timestamptz(3);
UPDATE tenant_members SET group_joined_at=updated_at WHERE group_id IS NOT NULL;
ALTER TABLE tenant_members ADD CHECK ((group_id IS NULL) = (group_joined_at IS NULL));

-- Cover both Prisma writes and bulk roster SQL. Unchanged edges retain their clocks.
CREATE FUNCTION stamp_member_group() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' OR OLD.group_id IS DISTINCT FROM NEW.group_id THEN
    NEW.group_joined_at := CASE WHEN NEW.group_id IS NOT NULL THEN statement_timestamp() END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stamp_member_group BEFORE INSERT OR UPDATE OF group_id ON tenant_members
FOR EACH ROW EXECUTE FUNCTION stamp_member_group();

CREATE FUNCTION stamp_group_parent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' OR OLD.parent_id IS DISTINCT FROM NEW.parent_id THEN
    NEW.parent_linked_at := CASE WHEN NEW.parent_id IS NOT NULL THEN statement_timestamp() END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stamp_group_parent BEFORE INSERT OR UPDATE OF parent_id ON member_groups
FOR EACH ROW EXECUTE FUNCTION stamp_group_parent();

CREATE TABLE member_group_telephony_managers (
  tenant_id uuid NOT NULL,
  group_id uuid NOT NULL,
  member_id uuid NOT NULL,
  can_view_recordings boolean NOT NULL DEFAULT false,
  granted_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  recordings_granted_at timestamptz(3),
  PRIMARY KEY (tenant_id,group_id,member_id),
  FOREIGN KEY (tenant_id,group_id) REFERENCES member_groups(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,member_id) REFERENCES tenant_members(tenant_id,id) ON DELETE CASCADE,
  CHECK (can_view_recordings = (recordings_granted_at IS NOT NULL))
);
CREATE INDEX group_managers_member_idx ON member_group_telephony_managers(tenant_id,member_id);
ALTER TABLE member_group_telephony_managers ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_group_telephony_managers FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON member_group_telephony_managers TO crm_app;
CREATE POLICY group_managers_tenant_access ON member_group_telephony_managers TO crm_app
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid);
COMMIT;
