BEGIN;
-- Historical receipts predate payload checks. Preserve their replay protection.
ALTER TABLE public.record_import_rows ADD COLUMN input_hash text;

CREATE TABLE public.record_import_jobs (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  member_id uuid NOT NULL,
  actor_role "MemberRole" NOT NULL,
  tenant_code text NOT NULL,
  object_id uuid NOT NULL,
  publication_id uuid NOT NULL,
  id uuid NOT NULL,
  batch_id uuid NOT NULL,
  mapping text[] NOT NULL,
  match_fields text[] NOT NULL,
  status text NOT NULL DEFAULT 'STAGING' CHECK (status IN
    ('STAGING','QUEUED','RUNNING','PAUSED','COMPLETED','FAILED','CANCELLED')),
  total int NOT NULL CHECK (total BETWEEN 1 AND 10000),
  staged int NOT NULL DEFAULT 0 CHECK (staged BETWEEN 0 AND total),
  parts int NOT NULL DEFAULT 0 CHECK (parts BETWEEN 0 AND staged),
  staged_bytes int NOT NULL DEFAULT 0 CHECK (staged_bytes BETWEEN 0 AND 67108864),
  created int NOT NULL DEFAULT 0 CHECK (created >= 0),
  skipped int NOT NULL DEFAULT 0 CHECK (skipped >= 0),
  failed int NOT NULL DEFAULT 0 CHECK (failed >= 0),
  attempts int NOT NULL DEFAULT 0,
  retryable boolean NOT NULL DEFAULT false,
  message text,
  token uuid,
  lease_until timestamptz,
  due_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (tenant_id,user_id,id),
  FOREIGN KEY (tenant_id,member_id) REFERENCES public.tenant_members(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,object_id) REFERENCES public.object_definitions(tenant_id,id) ON DELETE CASCADE,
  CHECK ((status='RUNNING')=(token IS NOT NULL) AND (token IS NULL)=(lease_until IS NULL)),
  CHECK (created+skipped+failed <= staged),
  CHECK (status<>'COMPLETED' OR created+skipped+failed=total)
);

CREATE INDEX record_import_jobs_member ON public.record_import_jobs(tenant_id,member_id,object_id,created_at DESC);
CREATE INDEX record_import_jobs_due ON public.record_import_jobs(due_at,id) WHERE status IN ('QUEUED','RUNNING');
CREATE INDEX record_import_jobs_expiry ON public.record_import_jobs(expires_at);

-- A row's input is erased in the transaction recording its outcome.
CREATE TABLE public.record_import_job_rows (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  job_id uuid NOT NULL,
  row_number int NOT NULL CHECK (row_number >= 2),
  part int NOT NULL CHECK (part >= 0),
  part_hash text NOT NULL,
  placement jsonb NOT NULL,
  payload jsonb,
  status text NOT NULL CHECK (status IN ('PENDING','CREATED','SKIPPED','FAILED')),
  message text,
  PRIMARY KEY(tenant_id,user_id,job_id,row_number),
  FOREIGN KEY(tenant_id,user_id,job_id) REFERENCES public.record_import_jobs(tenant_id,user_id,id) ON DELETE CASCADE
);
CREATE INDEX record_import_job_parts ON public.record_import_job_rows(tenant_id,user_id,job_id,part,row_number);
CREATE INDEX record_import_job_pending ON public.record_import_job_rows(tenant_id,user_id,job_id,part) WHERE status='PENDING';

ALTER TABLE public.record_import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.record_import_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.record_import_job_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.record_import_job_rows FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE ON public.record_import_jobs,public.record_import_job_rows TO crm_app;
CREATE POLICY own_jobs ON public.record_import_jobs TO crm_app USING (
  tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid AND user_id=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY own_rows ON public.record_import_job_rows TO crm_app USING (
  tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid AND user_id=nullif(current_setting('app.user_id',true),'')::uuid);

-- Only the migration owner schedules headers. No row values, mapping or
-- customer data are returned by the cross-tenant operation.
CREATE POLICY import_scheduler ON public.record_import_jobs TO CURRENT_USER USING (true);
CREATE FUNCTION public.claim_record_import_job()
RETURNS TABLE("tenantId" uuid,"tenantCode" text,"userId" uuid,"memberId" uuid,role "MemberRole",
              "sessionCreatedAt" timestamptz,"jobId" uuid,token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  DELETE FROM public.record_import_jobs h WHERE (h.tenant_id,h.user_id,h.id) IN (
    SELECT j.tenant_id,j.user_id,j.id FROM public.record_import_jobs j
    WHERE j.expires_at<=now() ORDER BY j.expires_at LIMIT 5 FOR UPDATE SKIP LOCKED);
  RETURN QUERY WITH candidate AS (
    SELECT j.tenant_id,j.user_id,j.id FROM public.record_import_jobs j
    WHERE j.expires_at>now() AND j.status IN ('QUEUED','RUNNING') AND j.due_at<=now()
      AND (j.lease_until IS NULL OR j.lease_until<=now())
    ORDER BY j.due_at,j.id LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.record_import_jobs j SET status='RUNNING',token=gen_random_uuid(),
    lease_until=now()+interval '30 seconds',due_at=now()+interval '30 seconds',
    attempts=j.attempts+1,updated_at=now()
  FROM candidate c WHERE (j.tenant_id,j.user_id,j.id)=(c.tenant_id,c.user_id,c.id)
  RETURNING j.tenant_id,j.tenant_code,j.user_id,j.member_id,j.actor_role,j.created_at,j.id,j.token;
END
$$;
REVOKE ALL ON FUNCTION public.claim_record_import_job() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_record_import_job() TO crm_app;
COMMIT;
