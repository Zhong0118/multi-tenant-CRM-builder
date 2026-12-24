-- Latest call per member and number for the recall list, independent of record association.
CREATE INDEX telephony_calls_last_target_idx
  ON telephony_calls (tenant_id, mode, actor_member_id, callee_phone, created_at DESC, id DESC);
