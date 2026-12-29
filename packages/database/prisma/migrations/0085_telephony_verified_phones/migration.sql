BEGIN;
CREATE TABLE telephony_verified_phones (
  tenant_id uuid NOT NULL,
  member_id uuid NOT NULL,
  account_ref char(64) NOT NULL CHECK (account_ref ~ '^[0-9a-f]{64}$'),
  phone varchar(20) NOT NULL CHECK (phone ~ '^1[3-9][0-9]{9}$'),
  verified_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, member_id, account_ref, phone),
  FOREIGN KEY (tenant_id, member_id) REFERENCES tenant_members(tenant_id, id) ON DELETE CASCADE
);

-- Older bindings have no separate verification timestamp. Preserve only the
-- last known successful user + callback pair, ordered by its binding update.
INSERT INTO telephony_verified_phones (tenant_id, member_id, account_ref, phone, verified_at)
SELECT tenant_id, member_id, callback_account_ref, phone, updated_at
FROM telephony_member_bindings
WHERE callback_number IS NOT NULL AND seat_id = phone AND phone ~ '^1[3-9][0-9]{9}$';

ALTER TABLE telephony_verified_phones ENABLE ROW LEVEL SECURITY;
ALTER TABLE telephony_verified_phones FORCE ROW LEVEL SECURITY;
REVOKE ALL ON telephony_verified_phones FROM PUBLIC, crm_app;
GRANT SELECT, INSERT, UPDATE (verified_at) ON telephony_verified_phones TO crm_app;
CREATE POLICY verified_phone_access ON telephony_verified_phones TO crm_app
USING (
  tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid AND EXISTS (
    SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id
    WHERE m.tenant_id = telephony_verified_phones.tenant_id
      AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
      AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
      AND (m.id = telephony_verified_phones.member_id OR m.role = 'TENANT_ADMIN')
  )
);
COMMIT;
