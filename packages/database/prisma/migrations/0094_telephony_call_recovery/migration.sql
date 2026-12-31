BEGIN;
SET LOCAL row_security = off;

ALTER TABLE public.telephony_calls
  ADD COLUMN provider_account_ref char(64),
  ADD COLUMN reconcile_after timestamptz(3);

-- Older calls may be checked by hand only when the platform line has not
-- changed since dialing. Do not schedule a network replay of the backlog.
UPDATE public.telephony_calls c
SET provider_account_ref = encode(sha256(convert_to(s.app_key, 'UTF8')), 'hex')
FROM public.telephony_platform_settings s
WHERE c.mode = 'YUNSHENG' AND s.mode = 'YUNSHENG' AND s.app_key <> ''
  AND c.provider_bind_id IS NOT NULL AND s.updated_at <= c.created_at
  AND c.status IN ('REQUESTED','ACCEPTED','UNKNOWN','ENDED');

CREATE INDEX telephony_calls_reconcile_due_idx ON public.telephony_calls (coalesce(reconcile_after, created_at), id)
  WHERE mode = 'YUNSHENG' AND (status IN ('REQUESTED','ACCEPTED')
    OR (status IN ('UNKNOWN','ENDED') AND reconcile_after IS NOT NULL));

-- Claim a bounded batch under the same internal context as the hook router.
-- Advance before I/O. A lost response cannot cause a retry loop or a redial.
CREATE FUNCTION public.claim_telephony_reconciliation()
RETURNS TABLE(tenant_id uuid, call_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH due AS (
    SELECT c.id, c.reconcile_after IS NOT NULL AS scheduled FROM public.telephony_calls c
    JOIN public.tenants t ON t.id = c.tenant_id AND t.status = 'ACTIVE'
    WHERE current_setting('app.user_id',true) = '00000000-0000-0000-0000-000000000000'
      AND nullif(current_setting('app.tenant_id',true),'') IS NULL
      AND c.mode = 'YUNSHENG' AND (c.status IN ('REQUESTED','ACCEPTED')
        OR (c.status IN ('UNKNOWN','ENDED') AND c.reconcile_after IS NOT NULL))
      AND (c.reconcile_after <= now()
        OR (c.reconcile_after IS NULL AND c.created_at <= now() - interval '5 minutes'))
    ORDER BY coalesce(c.reconcile_after, c.created_at), c.id LIMIT 10 FOR UPDATE OF c SKIP LOCKED
  ), claimed AS (
    UPDATE public.telephony_calls c SET
      status = CASE WHEN c.status IN ('REQUESTED','ACCEPTED') THEN 'UNKNOWN' ELSE c.status END,
      reconcile_after = CASE
        WHEN NOT due.scheduled OR c.provider_bind_id IS NULL OR c.created_at <= now() - interval '60 minutes' THEN NULL
        WHEN c.created_at <= now() - interval '15 minutes' THEN c.created_at + interval '60 minutes'
        ELSE c.created_at + interval '15 minutes'
      END,
      updated_at = now()
    FROM due WHERE c.id = due.id
    RETURNING c.tenant_id, c.id, c.provider_bind_id, due.scheduled
  )
  SELECT tenant_id, id FROM claimed WHERE scheduled AND provider_bind_id IS NOT NULL
$$;
GRANT CREATE ON SCHEMA public TO crm_telephony_writer;
ALTER FUNCTION public.claim_telephony_reconciliation() OWNER TO crm_telephony_writer;
REVOKE ALL ON FUNCTION public.claim_telephony_reconciliation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_telephony_reconciliation() TO crm_app;
REVOKE CREATE ON SCHEMA public FROM crm_telephony_writer;
COMMIT;
