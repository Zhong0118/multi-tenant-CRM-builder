BEGIN;

CREATE UNIQUE INDEX telephony_calls_one_open_per_target
  ON telephony_calls (tenant_id, actor_member_id, record_id, callee_phone)
  WHERE status IN ('REQUESTED', 'ACCEPTED', 'UNKNOWN');
DROP INDEX telephony_calls_one_open_per_actor;

COMMIT;
