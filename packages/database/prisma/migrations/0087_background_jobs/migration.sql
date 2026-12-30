BEGIN;
CREATE TABLE public.background_jobs (
  id uuid PRIMARY KEY DEFAULT public.crm_uuid_v7(),
  tenant_id uuid NOT NULL,
  tenant_code text NOT NULL,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  member_id uuid NOT NULL,
  actor_role public."MemberRole" NOT NULL,
  session_created_at timestamptz(3) NOT NULL,
  kind text NOT NULL CHECK (kind IN ('FILE_PARSE','KNOWLEDGE_EMBED','FILE_OCR')),
  resource_id uuid,
  source_id uuid,
  entry_id uuid,
  input_revision text NOT NULL CHECK (length(input_revision) BETWEEN 1 AND 128),
  model_key text CHECK (model_key ~ '^[0-9a-f]{64}$'),
  grant_id uuid,
  consent_epoch uuid,
  payload_meta jsonb NOT NULL DEFAULT '{}',
  dedupe_key text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 256),
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN
    ('QUEUED','RUNNING','PAUSED','SUCCEEDED','FAILED','CANCELLED')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
  due_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_until timestamptz,
  cancel_requested_at timestamptz,
  last_error_code text CHECK (last_error_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  retryable boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  finished_at timestamptz,
  expires_at timestamptz,
  FOREIGN KEY (tenant_id,member_id) REFERENCES public.tenant_members(tenant_id,id) ON DELETE CASCADE,
  CHECK (num_nonnulls(resource_id,source_id,entry_id) > 0),
  -- No free-form JSON. Only a complete numeric page range may leave the caller.
  CHECK (payload_meta = '{}'::jsonb OR (
    jsonb_typeof(payload_meta)='object' AND payload_meta ?& ARRAY['pageFrom','pageTo']
    AND payload_meta - 'pageFrom' - 'pageTo' = '{}'::jsonb
    AND jsonb_typeof(payload_meta->'pageFrom')='number' AND jsonb_typeof(payload_meta->'pageTo')='number'
    AND payload_meta->>'pageFrom' ~ '^[1-9][0-9]{0,5}$' AND payload_meta->>'pageTo' ~ '^[1-9][0-9]{0,5}$'
    AND (payload_meta->>'pageFrom')::int <= (payload_meta->>'pageTo')::int)),
  CHECK (attempts BETWEEN 0 AND max_attempts),
  CHECK ((status='RUNNING')=(lease_token IS NOT NULL) AND (lease_token IS NULL)=(lease_until IS NULL)),
  CHECK ((status IN ('SUCCEEDED','FAILED','CANCELLED'))=(finished_at IS NOT NULL)
    AND (finished_at IS NULL)=(expires_at IS NULL)),
  CHECK (cancel_requested_at IS NULL OR status IN ('RUNNING','CANCELLED'))
);

-- Dedupe within an actor's visibility boundary. Never return another user's job.
CREATE UNIQUE INDEX background_jobs_active ON public.background_jobs(tenant_id,user_id,kind,dedupe_key)
  WHERE status IN ('QUEUED','RUNNING','PAUSED');
CREATE INDEX background_jobs_due ON public.background_jobs(kind,due_at,id) WHERE status='QUEUED';
CREATE INDEX background_jobs_lease ON public.background_jobs(kind,lease_until) WHERE status='RUNNING';
CREATE INDEX background_jobs_expiry ON public.background_jobs(expires_at) WHERE expires_at IS NOT NULL;

ALTER TABLE public.background_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.background_jobs FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT (tenant_id,tenant_code,user_id,member_id,actor_role,session_created_at,kind,
  resource_id,source_id,entry_id,input_revision,model_key,grant_id,consent_epoch,payload_meta,dedupe_key,max_attempts),
  UPDATE (status,attempts,due_at,lease_token,lease_until,cancel_requested_at,last_error_code,retryable,
    updated_at,finished_at,expires_at) ON public.background_jobs TO crm_app;

CREATE POLICY background_tenant ON public.background_jobs AS RESTRICTIVE TO crm_app USING (
  tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
CREATE POLICY background_actor ON public.background_jobs TO crm_app USING (
  user_id=nullif(current_setting('app.user_id',true),'')::uuid OR EXISTS (
    SELECT 1 FROM public.tenant_members m WHERE m.tenant_id=background_jobs.tenant_id
      AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid
      AND m.status='ACTIVE' AND m.role='TENANT_ADMIN'));
CREATE POLICY background_submit ON public.background_jobs AS RESTRICTIVE FOR INSERT TO crm_app WITH CHECK (
  user_id=nullif(current_setting('app.user_id',true),'')::uuid AND EXISTS (
    SELECT 1 FROM public.tenant_members m WHERE m.tenant_id=background_jobs.tenant_id
      AND m.id=background_jobs.member_id AND m.user_id=background_jobs.user_id
      AND m.status='ACTIVE' AND m.role=background_jobs.actor_role
      AND (m.sessions_valid_after IS NULL OR m.sessions_valid_after<background_jobs.session_created_at)));

CREATE POLICY background_scheduler ON public.background_jobs TO CURRENT_USER USING (true);
CREATE FUNCTION public.claim_background_job(p_kinds text[], p_lease_seconds integer DEFAULT 90)
RETURNS TABLE("tenantId" uuid,"tenantCode" text,"userId" uuid,"memberId" uuid,role public."MemberRole",
  "sessionCreatedAt" timestamptz,"jobId" uuid,kind text,token uuid,attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 1 AND 3600 THEN
    RAISE EXCEPTION 'Invalid lease duration';
  END IF;
  DELETE FROM public.background_jobs WHERE id IN (
    SELECT j.id FROM public.background_jobs j WHERE j.expires_at<=statement_timestamp()
    ORDER BY j.expires_at LIMIT 5 FOR UPDATE SKIP LOCKED);

  -- A dead consumer cannot acknowledge cancellation or its last failed attempt.
  UPDATE public.background_jobs j SET
    status=CASE WHEN j.cancel_requested_at IS NULL THEN 'FAILED' ELSE 'CANCELLED' END,
    last_error_code=CASE WHEN j.cancel_requested_at IS NULL THEN 'LEASE_EXPIRED' END,
    lease_token=NULL, lease_until=NULL, retryable=false, updated_at=clock_timestamp(),
    finished_at=clock_timestamp(), expires_at=clock_timestamp()+interval '7 days'
  WHERE j.id IN (
    SELECT x.id FROM public.background_jobs x WHERE x.kind=ANY(p_kinds) AND x.status='RUNNING'
      AND x.lease_until<=statement_timestamp() AND (x.cancel_requested_at IS NOT NULL OR x.attempts>=x.max_attempts)
    ORDER BY x.lease_until LIMIT 5 FOR UPDATE SKIP LOCKED);

  RETURN QUERY WITH candidate AS (
    SELECT j.id FROM public.background_jobs j
    WHERE j.kind=ANY(p_kinds) AND j.cancel_requested_at IS NULL AND j.attempts<j.max_attempts
      AND ((j.status='QUEUED' AND j.due_at<=statement_timestamp())
        OR (j.status='RUNNING' AND j.lease_until<=statement_timestamp()))
    ORDER BY j.due_at,j.id LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.background_jobs j SET status='RUNNING',lease_token=gen_random_uuid(),
    lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),
    attempts=j.attempts+1,retryable=false,updated_at=clock_timestamp()
  FROM candidate c WHERE j.id=c.id
  RETURNING j.tenant_id,j.tenant_code,j.user_id,j.member_id,j.actor_role,j.session_created_at,
    j.id,j.kind,j.lease_token,j.attempts;
END
$$;
REVOKE ALL ON FUNCTION public.claim_background_job(text[],integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_background_job(text[],integer) TO crm_app;
COMMIT;
