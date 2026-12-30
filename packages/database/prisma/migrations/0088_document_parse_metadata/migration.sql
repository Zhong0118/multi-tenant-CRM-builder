BEGIN;
ALTER TABLE workspace_file_versions
  ADD COLUMN parser_revision text,
  ADD COLUMN parse_metadata jsonb CHECK (octet_length(parse_metadata::text) <= 524288);
ALTER TABLE record_attachments
  ADD COLUMN parser_revision text,
  ADD COLUMN parse_metadata jsonb CHECK (octet_length(parse_metadata::text) <= 524288);
ALTER TABLE file_search_chunks ADD COLUMN location jsonb;

-- One shared source may back private bookmarks invisible to the parser.
-- Only a source mutation can invalidate them. Never expose bookmark owners.
ALTER TABLE file_knowledge_entries ADD COLUMN IF NOT EXISTS vector_epoch uuid;
CREATE POLICY knowledge_invalidation ON file_knowledge_entries TO CURRENT_USER USING (true);
DO $$
BEGIN
  IF to_regclass('public.file_vector_indexes') IS NOT NULL THEN
    CREATE POLICY vector_invalidation ON public.file_vector_indexes TO CURRENT_USER USING (true);
  END IF;
END $$;
CREATE FUNCTION public.invalidate_document_vectors() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.file_knowledge_entries SET vector_epoch=gen_random_uuid()
    WHERE tenant_id=NEW.tenant_id AND coalesce(version_id,attachment_id)=NEW.id;
  IF to_regclass('public.file_vector_indexes') IS NOT NULL THEN
    DELETE FROM public.file_vector_indexes WHERE tenant_id=NEW.tenant_id AND source_id=NEW.id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.invalidate_document_vectors() FROM PUBLIC;
CREATE TRIGGER workspace_document_changed AFTER UPDATE OF extracted_text,parse_metadata ON workspace_file_versions
  FOR EACH ROW WHEN (OLD.extracted_text IS DISTINCT FROM NEW.extracted_text OR OLD.parse_metadata IS DISTINCT FROM NEW.parse_metadata)
  EXECUTE FUNCTION public.invalidate_document_vectors();
CREATE TRIGGER attachment_document_changed AFTER UPDATE OF extracted_text,parse_metadata ON record_attachments
  FOR EACH ROW WHEN (OLD.extracted_text IS DISTINCT FROM NEW.extracted_text OR OLD.parse_metadata IS DISTINCT FROM NEW.parse_metadata)
  EXECUTE FUNCTION public.invalidate_document_vectors();
COMMIT;
