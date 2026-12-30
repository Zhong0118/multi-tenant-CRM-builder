BEGIN;
INSERT INTO ai_feature_catalog
  (key,label,group_label,position,purpose,requires_key,released,output_limit)
VALUES ('document_ocr','文档文字识别（OCR）','知识库',13,'vision',NULL,true,4096);

-- Only public model identity crosses the API boundary. The worker resolves credentials.
CREATE FUNCTION public.document_ocr_identity(t uuid, m uuid)
RETURNS TABLE(provider text,"providerId" uuid,"revisionId" uuid,"assignmentVersion" integer,model text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT r.preset,a.provider_id,a.revision_id,a.version,a.model_name
  FROM public.ai_model_assignments a
    JOIN public.ai_model_providers p ON p.id=a.provider_id AND p.enabled AND p.active_revision_id=a.revision_id
    JOIN public.ai_model_revisions r ON r.id=a.revision_id
    JOIN public.ai_config_models md ON md.revision_id=r.id AND md.name=a.model_name
  WHERE public.ai_is_member(t,m) AND a.purpose='vision' AND 'vision'=ANY(md.capabilities)
$$;
REVOKE ALL ON FUNCTION public.document_ocr_identity(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.document_ocr_identity(uuid,uuid) TO crm_app;
GRANT CREATE ON SCHEMA public TO crm_ai_writer;
ALTER FUNCTION public.document_ocr_identity(uuid,uuid) OWNER TO crm_ai_writer;
REVOKE CREATE ON SCHEMA public FROM crm_ai_writer;

-- 0087 already reserves FILE_OCR. Never put document content in job payloads.
ALTER TABLE background_jobs ADD COLUMN ocr_total integer NOT NULL DEFAULT 0,
  ADD COLUMN ocr_completed integer NOT NULL DEFAULT 0,
  ADD CHECK (ocr_completed BETWEEN 0 AND ocr_total AND ocr_total BETWEEN 0 AND 10
             AND (kind='FILE_OCR' OR ocr_total=0));
GRANT UPDATE (ocr_total,ocr_completed) ON background_jobs TO crm_app;
CREATE INDEX background_ocr_source ON background_jobs(tenant_id,source_id,created_at DESC)
  WHERE kind='FILE_OCR';

CREATE TABLE document_ocr_pages (
  job_id uuid NOT NULL REFERENCES background_jobs ON DELETE CASCADE,
  page integer NOT NULL CHECK(page BETWEEN 1 AND 10),
  body text NOT NULL CHECK(octet_length(body)<=65536),
  PRIMARY KEY(job_id,page)
);
ALTER TABLE document_ocr_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_ocr_pages FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT ON document_ocr_pages TO crm_app;
CREATE POLICY ocr_actor ON document_ocr_pages TO crm_app USING (EXISTS (
  SELECT FROM background_jobs j WHERE j.id=job_id AND j.kind='FILE_OCR' AND j.status='RUNNING'
    AND j.user_id=nullif(current_setting('app.user_id',true),'')::uuid
    AND j.tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid));
CREATE POLICY ocr_cleanup ON document_ocr_pages TO CURRENT_USER USING (true);
CREATE FUNCTION public.clear_ocr_pages() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  DELETE FROM public.document_ocr_pages WHERE job_id=OLD.id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.clear_ocr_pages() FROM PUBLIC;
CREATE TRIGGER clear_ocr AFTER UPDATE OF status ON background_jobs
  FOR EACH ROW WHEN (OLD.kind='FILE_OCR' AND NEW.status IN ('FAILED','CANCELLED','SUCCEEDED'))
  EXECUTE FUNCTION public.clear_ocr_pages();

-- Revoke leases even across private job boundaries and on transfer away and back.
CREATE FUNCTION public.cancel_document_ocr() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE sources uuid[]; actor uuid; company uuid; plan uuid;
BEGIN
  IF TG_TABLE_NAME='records' THEN
    SELECT ARRAY(SELECT a.id FROM public.record_attachments a WHERE a.tenant_id=OLD.tenant_id
      AND a.record_id=OLD.id) INTO sources;
  ELSIF TG_TABLE_NAME='tenant_members' THEN
    actor:=OLD.id;
  ELSIF TG_TABLE_NAME='tenant_ai_configs' THEN
    company:=OLD.tenant_id;
  ELSIF TG_TABLE_NAME='ai_plans' THEN
    plan:=OLD.id;
  ELSIF TG_TABLE_NAME NOT IN ('ai_model_assignments','ai_platform_settings') THEN
    sources:=ARRAY[OLD.id];
  END IF;
  UPDATE public.background_jobs SET status='CANCELLED',lease_until=NULL,lease_token=NULL,
    cancel_requested_at=clock_timestamp(),finished_at=clock_timestamp(),updated_at=clock_timestamp(),
    expires_at=clock_timestamp()+interval '7 days',retryable=false
  WHERE kind='FILE_OCR' AND status IN ('QUEUED','RUNNING','PAUSED')
    AND (sources IS NULL OR source_id=ANY(sources)) AND (actor IS NULL OR member_id=actor)
    AND (company IS NULL OR tenant_id=company) AND (plan IS NULL OR grant_id=plan);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.cancel_document_ocr() FROM PUBLIC;
CREATE TRIGGER transfer_ocr AFTER UPDATE OF owner_member_id,deleted_at,in_public_pool ON records
  FOR EACH ROW WHEN (OLD.owner_member_id IS DISTINCT FROM NEW.owner_member_id OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
    OR OLD.in_public_pool IS DISTINCT FROM NEW.in_public_pool) EXECUTE FUNCTION public.cancel_document_ocr();
CREATE TRIGGER member_ocr AFTER UPDATE OF status,role ON tenant_members
  FOR EACH ROW WHEN (OLD.status<>NEW.status OR OLD.role<>NEW.role) EXECUTE FUNCTION public.cancel_document_ocr();
CREATE TRIGGER plan_ocr AFTER UPDATE OF plan_id ON tenant_ai_configs
  FOR EACH ROW WHEN (OLD.plan_id IS DISTINCT FROM NEW.plan_id) EXECUTE FUNCTION public.cancel_document_ocr();
CREATE TRIGGER feature_ocr AFTER UPDATE OF features ON ai_plans
  FOR EACH ROW WHEN ('document_ocr'=ANY(OLD.features) AND NOT ('document_ocr'=ANY(NEW.features)))
  EXECUTE FUNCTION public.cancel_document_ocr();
CREATE TRIGGER disabled_ocr AFTER UPDATE OF disabled ON ai_platform_settings
  FOR EACH ROW WHEN (NEW.disabled AND NOT OLD.disabled) EXECUTE FUNCTION public.cancel_document_ocr();
CREATE TRIGGER assignment_ocr AFTER UPDATE OR DELETE ON ai_model_assignments
  FOR EACH ROW WHEN (OLD.purpose='vision') EXECUTE FUNCTION public.cancel_document_ocr();
CREATE TRIGGER version_ocr AFTER UPDATE OF deleted_at,status OR DELETE ON workspace_file_versions
  FOR EACH ROW EXECUTE FUNCTION public.cancel_document_ocr();
CREATE TRIGGER attachment_ocr AFTER UPDATE OF deleted_at,field_id OR DELETE ON record_attachments
  FOR EACH ROW EXECUTE FUNCTION public.cancel_document_ocr();
COMMIT;
