BEGIN;

-- Text inherits the original version's tenant RLS and lifetime. Old originals
-- stay available until a permitted user explicitly requests extraction.
ALTER TABLE workspace_file_versions ADD COLUMN extracted_text text;
ALTER TABLE record_attachments
  ADD COLUMN extracted_text text,
  ADD COLUMN parse_status varchar(16) CHECK (parse_status IN ('READY', 'FAILED', 'UNSUPPORTED', 'PENDING')),
  ADD COLUMN parse_error varchar(500);

COMMIT;
