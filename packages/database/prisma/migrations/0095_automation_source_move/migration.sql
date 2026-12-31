BEGIN;

-- Keep the source and its existing attachments, calls and relations addressable.
-- Only a successful execution belonging to this exact source may hide it.
ALTER TABLE record_automation_executions
  ADD CONSTRAINT record_automation_executions_source_id_key UNIQUE (tenant_id, source_record_id, id);
ALTER TABLE records ADD COLUMN moved_by_execution_id uuid,
  ADD CONSTRAINT records_move_execution_fk FOREIGN KEY (tenant_id, id, moved_by_execution_id)
    REFERENCES record_automation_executions (tenant_id, source_record_id, id)
    ON DELETE SET NULL (moved_by_execution_id);
CREATE INDEX records_moved_source_idx ON records (tenant_id, object_id, moved_by_execution_id)
  WHERE moved_by_execution_id IS NOT NULL AND deleted_at IS NULL;

COMMIT;
