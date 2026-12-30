BEGIN;
ALTER TABLE file_knowledge_entries ADD COLUMN auto_index_excluded boolean NOT NULL DEFAULT false;

-- Absence means off. NULL owner is the company library. No legacy grant is copied.
CREATE TABLE knowledge_automation_consent (
  consent_epoch uuid PRIMARY KEY DEFAULT crm_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants ON DELETE CASCADE,
  owner_user_id uuid,
  model_key text NOT NULL CHECK (model_key ~ '^[0-9a-f]{64}$'),
  grant_id uuid NOT NULL,
  FOREIGN KEY (tenant_id,owner_user_id) REFERENCES tenant_members(tenant_id,user_id) ON DELETE CASCADE,
  UNIQUE NULLS NOT DISTINCT (tenant_id,owner_user_id)
);
ALTER TABLE knowledge_automation_consent ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_automation_consent FORCE ROW LEVEL SECURITY;
GRANT SELECT,DELETE,INSERT (tenant_id,owner_user_id,model_key,grant_id) ON knowledge_automation_consent TO crm_app;
CREATE POLICY consent_scope ON knowledge_automation_consent TO crm_app USING (
  tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid AND EXISTS (
    SELECT FROM tenant_members m WHERE m.tenant_id=knowledge_automation_consent.tenant_id
      AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid AND m.status='ACTIVE'
      AND (m.user_id=owner_user_id OR (owner_user_id IS NULL AND m.role='TENANT_ADMIN'))));
CREATE POLICY consent_invalidation ON knowledge_automation_consent TO CURRENT_USER USING (true);

-- Offline parsing needs the public identity only, never an envelope or model keyring.
CREATE FUNCTION public.knowledge_embedding_identity()
RETURNS TABLE(provider text,"revisionId" uuid,"assignmentVersion" integer,model text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT r.preset,a.revision_id,a.version,a.model_name FROM public.ai_model_assignments a
    JOIN public.ai_model_providers p ON p.id=a.provider_id AND p.enabled AND p.active_revision_id=a.revision_id
    JOIN public.ai_model_revisions r ON r.id=a.revision_id AND r.embeddings
    JOIN public.ai_config_models m ON m.revision_id=r.id AND m.name=a.model_name AND 'embedding'=ANY(m.capabilities)
  WHERE a.purpose='embedding' AND a.dimensions=1024
$$;
REVOKE ALL ON FUNCTION public.knowledge_embedding_identity() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.knowledge_embedding_identity() TO crm_app;
GRANT CREATE ON SCHEMA public TO crm_ai_writer;
ALTER FUNCTION public.knowledge_embedding_identity() OWNER TO crm_ai_writer;
REVOKE CREATE ON SCHEMA public FROM crm_ai_writer;

CREATE INDEX background_embedding_entry ON background_jobs(tenant_id,entry_id,created_at DESC)
  WHERE kind='KNOWLEDGE_EMBED';

-- Invalidation must reach even private entries invisible to a transferring actor.
CREATE POLICY attachment_invalidation ON record_attachments FOR SELECT TO CURRENT_USER USING (true);
CREATE FUNCTION public.invalidate_embeddings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME='records' THEN
    UPDATE public.file_knowledge_entries k SET vector_epoch=gen_random_uuid()
      FROM public.record_attachments a WHERE a.tenant_id=OLD.tenant_id AND a.record_id=OLD.id
        AND k.tenant_id=a.tenant_id AND k.attachment_id=a.id;
  ELSIF TG_TABLE_NAME='ai_model_assignments' THEN
    DELETE FROM public.knowledge_automation_consent;
    UPDATE public.file_knowledge_entries k SET vector_epoch=gen_random_uuid()
      WHERE EXISTS (SELECT FROM public.background_jobs j WHERE j.tenant_id=k.tenant_id AND j.entry_id=k.id
        AND j.kind='KNOWLEDGE_EMBED' AND j.status IN ('QUEUED','RUNNING','PAUSED'));
  ELSIF TG_TABLE_NAME='knowledge_automation_consent' THEN
    UPDATE public.file_knowledge_entries k SET vector_epoch=gen_random_uuid()
      WHERE k.tenant_id=OLD.tenant_id AND EXISTS (SELECT FROM public.background_jobs j
        WHERE j.tenant_id=k.tenant_id AND j.entry_id=k.id AND j.consent_epoch=OLD.consent_epoch
          AND j.kind='KNOWLEDGE_EMBED' AND j.status IN ('QUEUED','RUNNING','PAUSED'));
  ELSE
    UPDATE public.background_jobs SET status='CANCELLED',lease_until=NULL,lease_token=NULL,
      cancel_requested_at=clock_timestamp(),finished_at=clock_timestamp(),updated_at=clock_timestamp(),
      expires_at=clock_timestamp()+interval '7 days',retryable=false
      WHERE tenant_id=OLD.tenant_id AND entry_id=OLD.id AND kind='KNOWLEDGE_EMBED'
        AND status IN ('QUEUED','RUNNING','PAUSED');
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.invalidate_embeddings() FROM PUBLIC;
CREATE TRIGGER transfer_embeddings AFTER UPDATE OF owner_member_id,deleted_at,in_public_pool ON records
  FOR EACH ROW WHEN (OLD.owner_member_id IS DISTINCT FROM NEW.owner_member_id OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
    OR OLD.in_public_pool IS DISTINCT FROM NEW.in_public_pool) EXECUTE FUNCTION public.invalidate_embeddings();
CREATE TRIGGER assignment_embeddings AFTER UPDATE OR DELETE ON ai_model_assignments
  FOR EACH ROW WHEN (OLD.purpose='embedding') EXECUTE FUNCTION public.invalidate_embeddings();
CREATE TRIGGER automation_embeddings AFTER DELETE ON knowledge_automation_consent
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_embeddings();
CREATE TRIGGER entry_embeddings AFTER UPDATE OF vector_epoch OR DELETE ON file_knowledge_entries
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_embeddings();

-- The vector lease uses the job token. Never release a successor's lease.
CREATE FUNCTION public.release_embedding_lease() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF to_regclass('public.file_vector_indexes') IS NOT NULL THEN
    UPDATE public.file_vector_indexes SET lease_id=NULL,lease_until=NULL
      WHERE tenant_id=OLD.tenant_id AND entry_id=OLD.entry_id AND lease_id=OLD.lease_token;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.release_embedding_lease() FROM PUBLIC;
CREATE TRIGGER release_embedding AFTER UPDATE OF status ON background_jobs
  FOR EACH ROW WHEN (OLD.kind='KNOWLEDGE_EMBED' AND OLD.status='RUNNING' AND NEW.status<>'RUNNING')
  EXECUTE FUNCTION public.release_embedding_lease();
COMMIT;
