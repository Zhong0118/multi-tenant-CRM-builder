import type { Prisma } from '@crm/database';
import { ApiException } from '../../common/errors/api.exception';
import type { AiLedgerService } from '../ai/governance/ai-ledger.service';
import type { KnowledgeEmbeddingService } from '../ai/governance/knowledge-embedding.service';
import { fileTextEnabled } from '../attachments/file-text';
import { AuditRepository } from '../audit/audit.repository';
import { AuditService } from '../audit/audit.service';
import type { PreparedHandler } from '../background-jobs/background-job-worker';
import type { BackgroundJobsService } from '../background-jobs/background-jobs.service';
import { hash, embeddingKey, consentScope } from './embedding-queue';
import { managedEntry } from './files.service';
import {
  assertLease,
  changed,
  claimBatch,
  saveBatch,
  vectorStorage,
} from './vector-index';

const audit = new AuditService(new AuditRepository());

export function embeddingHandler(
  jobs: BackgroundJobsService,
  ledger: AiLedgerService,
  embeddings: KnowledgeEmbeddingService,
): PreparedHandler {
  return {
    async prepare(tx, c, data) {
      const {
        entryId,
        resourceId,
        sourceId,
        modelKey,
        grantId,
        consentEpoch,
        inputRevision,
      } = data;
      if (!entryId || !sourceId || !resourceId || !modelKey || !grantId)
        throw changed();
      const lease = {
        entryId,
        sourceId,
        tenantId: c.tenantId,
        key: modelKey,
        lease: c.token,
      };
      const verify = async (tx: Prisma.TransactionClient) => {
        if (
          !fileTextEnabled() ||
          process.env.FILE_VECTOR_ENABLED !== 'true' ||
          !(await vectorStorage(tx))
        )
          throw changed();
        const entry = await managedEntry(tx, c, resourceId, sourceId);
        if (
          entry.id !== entryId ||
          hash(entry.parser, entry.epoch) !== inputRevision
        )
          throw changed();
        const [grant] = await tx.$queryRaw<
          unknown[]
        >`SELECT 1 FROM file_semantic_access WHERE tenant_id=${c.tenantId}::uuid
        AND grant_id=${grantId}::uuid AND model_key=${modelKey}`;
        if (!grant) throw changed();
        if (
          consentEpoch &&
          (entry.excluded ||
            !(await tx.knowledgeAutomationConsent.findFirst({
              where: {
                ...consentScope(c, entry.library),
                consentEpoch,
                grantId,
                modelKey,
              },
            })))
        )
          throw changed();
        await ledger.assertFeature(c, 'knowledge_index', tx);
        const model = await embeddings.current(c, tx);
        if (!model || embeddingKey(model) !== modelKey) throw changed();
        return { model, library: entry.library };
      };
      const { model, library } = await verify(tx);
      const rows = await claimBatch(tx, lease);
      if (rows === 'busy')
        return () => Promise.resolve({ action: 'defer' as const });
      if (rows === 'ready')
        return () => Promise.resolve({ action: 'complete' as const });
      return async (signal) => {
        let vectors: number[][];
        try {
          vectors = await embeddings.embed(
            c,
            model,
            'knowledge_index',
            rows.map((row) => row.text),
            async () => {
              const valid = await jobs.prepare(c, async (tx) => {
                await verify(tx);
                if (!(await jobs.lockLease(tx, c))) throw changed();
                await assertLease(tx, lease);
                return true;
              });
              if (!valid) throw changed();
            },
            signal,
          );
        } catch (error) {
          if (error instanceof ApiException) {
            if (
              [
                'AI_MEMBER_QUOTA_EXHAUSTED',
                'AI_TENANT_QUOTA_EXHAUSTED',
                'AI_REQUEST_BUDGET_INSUFFICIENT',
                'AI_BUDGET_RESERVED',
              ].includes(error.code)
            )
              return { action: 'pause', code: error.code };
            if (error.getStatus() === 429)
              return { action: 'requeue', code: 'RATE_LIMITED' };
          }
          throw error;
        }
        return {
          action: 'batch',
          commit: async (tx) => {
            await verify(tx);
            if (!(await jobs.lockLease(tx, c))) throw changed();
            await assertLease(tx, lease);
            signal.throwIfAborted();
            const ready = await saveBatch(
              tx,
              lease,
              rows.map((row) => row.start),
              vectors,
            );
            if (ready)
              await audit.append(tx, {
                tenantId: c.tenantId,
                actorType: 'USER',
                actorId: c.userId,
                requestId: c.jobId,
                action: 'file.semantic_indexed',
                resourceId,
                resourceType:
                  library === 'PERSONAL'
                    ? 'personal_workspace_file'
                    : 'workspace_file',
                after: {
                  versionId: sourceId,
                  modelKey,
                  automatic: !!consentEpoch,
                },
              });
            return ready;
          },
        };
      };
    },
  };
}
