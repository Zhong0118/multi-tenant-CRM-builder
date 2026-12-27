-- An initial invitation works with an existing account session. Rejoining
-- after suspension requires a fresh login for this membership only.
ALTER TABLE public.tenant_members
  ADD COLUMN sessions_valid_after timestamptz(3);

CREATE FUNCTION public.crm_membership_session_cutoff() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF OLD.status = 'DISABLED' AND NEW.status = 'ACTIVE' THEN
    NEW.sessions_valid_after := greatest(OLD.sessions_valid_after, clock_timestamp());
  ELSE
    NEW.sessions_valid_after := OLD.sessions_valid_after;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tenant_member_session_cutoff
BEFORE UPDATE OF status, sessions_valid_after ON public.tenant_members
FOR EACH ROW EXECUTE FUNCTION public.crm_membership_session_cutoff();
