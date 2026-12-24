ALTER TYPE "VerificationPurpose" ADD VALUE 'TELEPHONY_PHONE';
-- Existing registration and reset challenges are unscoped. A seat challenge is
-- bound to its workspace, member, binding version and supplier account.
ALTER TABLE verification_challenges ADD COLUMN scope varchar(64);
ALTER TABLE telephony_member_bindings ADD COLUMN allow_phone_change boolean NOT NULL DEFAULT false;
