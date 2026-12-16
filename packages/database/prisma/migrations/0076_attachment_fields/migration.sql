BEGIN;

-- Existing attachments remain record-scoped. Field attachments must share
-- both the record's object and the field's tenant, even for direct writes.
ALTER TABLE record_attachments
  ADD COLUMN object_id uuid,
  ADD COLUMN field_id uuid,
  ADD COLUMN position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  ADD COLUMN thumbnail bytea,
  ADD CONSTRAINT attachment_field_scope CHECK ((object_id IS NULL) = (field_id IS NULL)),
  ADD CONSTRAINT attachment_record_object_fk
    FOREIGN KEY (tenant_id, object_id, record_id) REFERENCES records(tenant_id, object_id, id),
  ADD CONSTRAINT attachment_field_fk
    FOREIGN KEY (tenant_id, object_id, field_id) REFERENCES field_definitions(tenant_id, object_id, id);

COMMIT;
