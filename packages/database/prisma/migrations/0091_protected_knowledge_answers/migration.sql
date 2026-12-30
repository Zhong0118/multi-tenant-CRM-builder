BEGIN;
CREATE TABLE protected_knowledge_answers (
  tenant_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid PRIMARY KEY,
  turn_id uuid NOT NULL,
  role "AiMessageRole" NOT NULL DEFAULT 'ASSISTANT' CHECK (role='ASSISTANT'),
  content text NOT NULL,
  sources jsonb NOT NULL CHECK (jsonb_typeof(sources)='array' AND jsonb_array_length(sources)>0),
  FOREIGN KEY (tenant_id,conversation_id,message_id,turn_id,role)
    REFERENCES ai_messages(tenant_id,conversation_id,id,turn_id,role) ON DELETE CASCADE
);
ALTER TABLE protected_knowledge_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE protected_knowledge_answers FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON protected_knowledge_answers TO crm_app;
-- ai_messages RLS already requires the active owner of this conversation.
CREATE POLICY protected_answer_owner ON protected_knowledge_answers TO crm_app USING (
  tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid AND EXISTS (
    SELECT FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id
    WHERE m.id=protected_knowledge_answers.message_id AND m.tenant_id=protected_knowledge_answers.tenant_id
      AND m.role='ASSISTANT' AND m.status='COMPLETED' AND m.content='' AND c.deleted_at IS NULL
  )
);
COMMIT;
