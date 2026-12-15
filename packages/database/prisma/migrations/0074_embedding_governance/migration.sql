BEGIN;

-- Embedding calls consume input tokens only. Preserve the positive output
-- reservation for text generation and the NULL limit for unmetered actions.
ALTER TABLE ai_feature_catalog
  DROP CONSTRAINT ai_feature_catalog_output_limit_check,
  ADD CONSTRAINT ai_feature_catalog_output_limit_check CHECK (
    CASE WHEN purpose='embedding' THEN output_limit IS NOT DISTINCT FROM 0
         ELSE output_limit IS NULL OR output_limit>0 END
  );
ALTER TABLE ai_model_calls
  DROP CONSTRAINT ai_model_calls_reserved_output_check,
  ADD CONSTRAINT ai_model_calls_reserved_output_check CHECK (
    CASE WHEN feature IN ('knowledge_index','knowledge_search')
         THEN reserved_output=0 AND output_tokens=0 ELSE reserved_output>0 END
  );

-- Existing plans remain unchanged. The catalog trigger enforces dependencies.
INSERT INTO ai_feature_catalog
  (key, label, group_label, position, purpose, requires_key, released, output_limit)
VALUES
  ('knowledge_search', '知识库语义检索', '知识库', 10, 'embedding', NULL, TRUE, 0),
  ('knowledge_index', '知识库向量索引', '知识库', 11, 'embedding', 'knowledge_search', TRUE, 0);

-- Resolve the probed dimensions in the very same snapshot as the provider
-- identity, assignment version and credentials. Keep the original grants.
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
 WHERE a.purpose=p AND (p<>'embedding' OR (r.embeddings AND 'embedding'=ANY(md.capabilities)));
END $$;

COMMIT;
