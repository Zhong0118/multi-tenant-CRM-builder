BEGIN;

ALTER TABLE ai_config_models DROP CONSTRAINT ai_config_models_capabilities_check,
  ADD CHECK (capabilities <@ ARRAY['text','vision','embedding','rerank'] AND array_position(capabilities,NULL) IS NULL);
ALTER TABLE ai_model_tests DROP CONSTRAINT ai_model_tests_purpose_check,
  ADD CHECK (purpose IN ('text','vision','embedding','rerank'));
ALTER TABLE ai_model_assignments DROP CONSTRAINT ai_model_assignments_purpose_check,
  ADD CHECK (purpose IN ('text','vision','embedding','rerank'));
ALTER TABLE ai_model_calls DROP CONSTRAINT ai_model_calls_purpose_check,
  ADD CHECK (purpose IN ('text','vision','embedding','rerank'));

-- Only platform administrators may remove the optional reranker.
CREATE POLICY rerank_only_delete ON ai_model_assignments AS RESTRICTIVE FOR DELETE TO crm_app
  USING (purpose='rerank');
GRANT DELETE ON ai_model_assignments TO crm_app;

ALTER TABLE assistant_knowledge_access ADD COLUMN rerank_key text CHECK (rerank_key ~ '^[0-9a-f]{64}$');
GRANT INSERT (rerank_key) ON assistant_knowledge_access TO crm_app;

ALTER TABLE ai_feature_catalog
  DROP CONSTRAINT ai_feature_catalog_output_limit_check,
  ADD CONSTRAINT ai_feature_catalog_output_limit_check CHECK (
    CASE WHEN purpose IN ('embedding','rerank') THEN output_limit IS NOT DISTINCT FROM 0
         ELSE output_limit IS NULL OR output_limit>0 END
  );
ALTER TABLE ai_model_calls
  DROP CONSTRAINT ai_model_calls_reserved_output_check,
  ADD CONSTRAINT ai_model_calls_reserved_output_check CHECK (
    CASE WHEN feature IN ('knowledge_index','knowledge_search','knowledge_rerank')
         THEN reserved_output=0 AND output_tokens=0 ELSE reserved_output>0 END
  );

INSERT INTO ai_feature_catalog
  (key,label,group_label,position,purpose,requires_key,released,output_limit)
VALUES ('knowledge_rerank','知识库精排','知识库',12,'rerank','assistant',true,0);

-- Consent must remain readable even if this replica cannot open the keyring.
CREATE FUNCTION public.knowledge_rerank_identity(t uuid, m uuid)
RETURNS TABLE(provider text,"providerId" uuid,"revisionId" uuid,"assignmentVersion" integer,model text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT r.preset,a.provider_id,a.revision_id,a.version,a.model_name
  FROM public.ai_model_assignments a
    JOIN public.ai_model_providers p ON p.id=a.provider_id AND p.enabled AND p.active_revision_id=a.revision_id
    JOIN public.ai_model_revisions r ON r.id=a.revision_id
    JOIN public.ai_config_models md ON md.revision_id=r.id AND md.name=a.model_name
  WHERE public.ai_is_member(t,m) AND a.purpose='rerank' AND 'rerank'=ANY(md.capabilities)
$$;
REVOKE ALL ON FUNCTION public.knowledge_rerank_identity(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.knowledge_rerank_identity(uuid,uuid) TO crm_app;
GRANT CREATE ON SCHEMA public TO crm_ai_writer;
ALTER FUNCTION public.knowledge_rerank_identity(uuid,uuid) OWNER TO crm_ai_writer;
REVOKE CREATE ON SCHEMA public FROM crm_ai_writer;

CREATE OR REPLACE FUNCTION ai_resolve_model(t uuid,m uuid,p text,proofs text[]) RETURNS TABLE(snapshot jsonb,credential_id uuid,envelope jsonb)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF ai_is_member(t,m) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY SELECT jsonb_build_object('purpose',a.purpose,'providerId',v.id,'provider',r.preset,
   'revisionId',r.id,'assignmentVersion',a.version,'model',md.name,'protocol',r.protocol,'baseURL',r.base_url,
   'contextTokens',md.context_tokens,'maxOutputTokens',md.max_output_tokens,'inputPrice',md.input_price::text,
   'outputPrice',md.output_price::text,'currency',md.currency,'dimensions',a.dimensions),
   r.credential_id,ai_model_open_envelope(r.credential_id,proofs)
 FROM ai_model_assignments a JOIN ai_model_providers v ON v.id=a.provider_id AND v.enabled AND v.active_revision_id=a.revision_id
 JOIN ai_model_revisions r ON r.id=a.revision_id JOIN ai_config_models md ON md.revision_id=r.id AND md.name=a.model_name
 WHERE a.purpose=p AND (p<>'embedding' OR (r.embeddings AND 'embedding'=ANY(md.capabilities)))
   AND (p<>'rerank' OR 'rerank'=ANY(md.capabilities));
END $$;

CREATE OR REPLACE FUNCTION public.invalidate_assistant_knowledge() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF (TG_OP <> 'INSERT' AND OLD.purpose='text') OR (TG_OP <> 'DELETE' AND NEW.purpose IN ('text','rerank')) THEN
    WITH revoked AS (DELETE FROM public.assistant_knowledge_access RETURNING tenant_id,model_key,rerank_key)
    INSERT INTO public.audit_logs(id,tenant_id,actor_type,action,resource_type,resource_id,"before","after",request_id)
      SELECT gen_random_uuid(),tenant_id,'SYSTEM','file.assistant_access_invalidated','tenant',tenant_id,
        jsonb_build_object('modelKey',model_key,'rerankKey',rerank_key),jsonb_build_object('enabled',false),gen_random_uuid()::text
      FROM revoked;
  END IF;
  RETURN NULL;
END $$;

COMMIT;
