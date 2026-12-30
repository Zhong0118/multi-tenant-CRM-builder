import { createHash } from 'node:crypto';
import type { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { KnowledgeEmbeddingModel } from '../ai/governance/knowledge-embedding.service';
import { BackgroundJobsService } from '../background-jobs/background-jobs.service';
import type { FileKnowledgeDto, Library } from './files.dto';
import { vectorStorage } from './vector-index';

type Tx = Prisma.TransactionClient;
export const hash = (...parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

export const embeddingKey = (model: KnowledgeEmbeddingModel) =>
  hash(
    'file-chunks-v1:body-v1',
    model.provider,
    model.revisionId,
    model.assignmentVersion,
    model.model,
  );

// Serialize consent changes with submissions, including a first collection
// that has no committed entry for a concurrent revocation to invalidate yet.
export async function lockConsent(tx: Tx, c: TenantContext, write = false) {
  if (write)
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${c.tenantId} || ':knowledge-consent',0))::text`;
  else
    await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${c.tenantId} || ':knowledge-consent',0))::text`;
}

export function consentScope(c: TenantContext, library: Library) {
  return {
    tenantId: c.tenantId,
    ownerUserId: library === 'COMPANY' ? null : c.userId,
  };
}

export async function enqueueEmbedding(
  tx: Tx,
  c: TenantContext,
  resourceId: string,
  sourceId: string,
  entry: { id: string; epoch: string | null; parser?: string | null },
  modelKey: string,
  grantId: string,
  consentEpoch?: string,
) {
  // The parent and entry are already locked. Share one active job across
  // company managers and across manual/automatic starts.
  const entryId = entry.id;
  const inputRevision = hash(entry.parser, entry.epoch);
  const active = await tx.backgroundJob.findFirst({
    where: {
      tenantId: c.tenantId,
      kind: 'KNOWLEDGE_EMBED',
      entryId,
      status: { in: ['QUEUED', 'RUNNING', 'PAUSED'] },
    },
    select: { id: true },
  });
  if (active) return;
  await BackgroundJobsService.enqueue(tx, c, {
    kind: 'KNOWLEDGE_EMBED',
    resourceId,
    sourceId,
    entryId,
    inputRevision,
    modelKey,
    grantId,
    consentEpoch,
    dedupeKey: hash(
      entryId,
      sourceId,
      inputRevision,
      modelKey,
      grantId,
      consentEpoch,
    ),
  });
}

export async function enqueueAutomatic(
  tx: Tx,
  c: TenantContext,
  id: string,
  sourceId: string,
  knowledge: FileKnowledgeDto,
  parser?: string | null,
) {
  if (process.env.FILE_VECTOR_ENABLED !== 'true' || !knowledge.canManage)
    return;
  await lockConsent(tx, c);
  const scope = consentScope(c, knowledge.library);
  const policy = await tx.knowledgeAutomationConsent.findFirst({
    where: scope,
  });
  if (!policy || !(await vectorStorage(tx))) return;
  const [model] = await tx.$queryRaw<
    KnowledgeEmbeddingModel[]
  >`SELECT * FROM knowledge_embedding_identity()`;
  if (!model || embeddingKey(model) !== policy.modelKey) return;
  const [entry] = await tx.$queryRaw<{ id: string; epoch: string | null }[]>`
    SELECT k.id,k.vector_epoch AS epoch FROM file_knowledge_entries k
    JOIN file_semantic_access g ON g.tenant_id=k.tenant_id AND g.grant_id=${policy.grantId}::uuid AND g.model_key=${policy.modelKey}
    WHERE k.tenant_id=${c.tenantId}::uuid AND k.owner_user_id IS NOT DISTINCT FROM ${scope.ownerUserId}::uuid
      AND coalesce(k.attachment_id,k.version_id)=${sourceId}::uuid AND NOT k.auto_index_excluded
      AND EXISTS (SELECT FROM file_search_chunks WHERE tenant_id=k.tenant_id AND source_id=${sourceId}::uuid)
      AND ai_feature_gate(k.tenant_id,${c.memberId}::uuid,'knowledge_index') IS NULL
      FOR UPDATE OF k`;
  if (entry)
    await enqueueEmbedding(
      tx,
      c,
      id,
      sourceId,
      { ...entry, parser },
      policy.modelKey,
      policy.grantId,
      policy.consentEpoch,
    );
}
