BEGIN;

-- Old bindings prove a user existed. They do not prove Yunsheng assigned a callback number.
ALTER TABLE telephony_member_bindings
  ADD COLUMN callback_number varchar(20),
  ADD COLUMN callback_account_ref char(64),
  ADD CONSTRAINT telephony_callback_assignment CHECK (
    (callback_number IS NULL AND callback_account_ref IS NULL) OR
    (callback_number IS NOT NULL AND callback_account_ref IS NOT NULL
     AND callback_number ~ '^[+]?[0-9]{7,15}$' AND callback_account_ref ~ '^[0-9a-f]{64}$')
  );

-- A confirmed supplier user can incur costs even when assigning its number fails.
-- Allow the company admin to record first sight only; the database sets the timestamp.
ALTER TABLE telephony_seat_provisions ALTER COLUMN first_seen_at SET DEFAULT CURRENT_TIMESTAMP;
GRANT INSERT (tenant_id, seat_id) ON telephony_seat_provisions TO crm_app;
CREATE POLICY telephony_admin_note_provision ON telephony_seat_provisions FOR INSERT TO crm_app
WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid
  AND seat_id ~ '^1[3-9][0-9]{9}$'
  AND EXISTS (SELECT 1 FROM tenant_members m WHERE m.tenant_id=telephony_seat_provisions.tenant_id
    AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid
    AND m.role='TENANT_ADMIN' AND m.status='ACTIVE'));

COMMIT;
