ALTER TABLE telephony_member_bindings
  ADD COLUMN allow_manual boolean NOT NULL DEFAULT false;

ALTER TABLE telephony_calls
  ADD COLUMN manual boolean NOT NULL DEFAULT false,
  ADD COLUMN note varchar(1000),
  ALTER COLUMN object_id DROP NOT NULL,
  ALTER COLUMN object_code DROP NOT NULL,
  ALTER COLUMN record_id DROP NOT NULL,
  ALTER COLUMN field_key DROP NOT NULL,
  ADD CONSTRAINT telephony_calls_complete_target CHECK (
    (object_id IS NOT NULL AND object_code IS NOT NULL AND record_id IS NOT NULL AND field_key IS NOT NULL)
    OR (manual AND object_id IS NULL AND object_code IS NULL AND record_id IS NULL AND field_key IS NULL AND activity_id IS NULL)
  );

-- The existing per-record index cannot deduplicate targets without a record.
CREATE UNIQUE INDEX telephony_calls_one_open_unlinked
  ON telephony_calls (tenant_id, actor_member_id, callee_phone)
  WHERE record_id IS NULL AND status IN ('REQUESTED','ACCEPTED','UNKNOWN');
