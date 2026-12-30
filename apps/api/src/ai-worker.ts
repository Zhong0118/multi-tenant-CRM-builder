import { DocumentOcrService } from './modules/ai/governance/document-ocr.service';
import { ocrHandler } from './modules/files/ocr-handler';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { startBackgroundWorker } from './background-worker';
import { inRecoveryMode } from './config/recovery-mode';
import { DatabaseContextRunner } from './infrastructure/database/context-runner';
import { RedisRateLimiter } from './infrastructure/rate-limit/redis-rate-limiter';
import { AiLedgerService } from './modules/ai/governance/ai-ledger.service';
import { KnowledgeEmbeddingService } from './modules/ai/governance/knowledge-embedding.service';
import { ModelKeyring } from './modules/ai/governance/model-secrets';
import { ModelConfigurationStore } from './modules/ai/governance/model-configuration.store';
import { BackgroundJobsService } from './modules/background-jobs/background-jobs.service';
import { embeddingHandler } from './modules/files/embedding-handler';

export async function startAiWorker() {
  if (inRecoveryMode()) return;
  const enabled = [
    ...(process.env.FILE_VECTOR_ENABLED === 'true' ? ['KNOWLEDGE_EMBED'] : []),
    ...(process.env.FILE_OCR_ENABLED === 'true' ? ['FILE_OCR'] : []),
  ];
  process.env.BACKGROUND_WORKER_KINDS ??= enabled.join(',');
  const requested = process.env.BACKGROUND_WORKER_KINDS.split(',').map((k) =>
    k.trim(),
  );
  if (
    requested.some((k) => !enabled.includes(k)) ||
    (requested.includes('FILE_OCR') &&
      process.env.NODE_ENV === 'production' &&
      !process.env.ATTACHMENTS_STORAGE_DIR?.trim()) ||
    !process.env.REDIS_URL ||
    !process.env.AI_MODEL_KEYRING ||
    process.env.FILE_TEXT_ENABLED === 'false'
  )
    throw new Error('Invalid AI worker configuration');
  new ModelKeyring(process.env.AI_MODEL_KEYRING);
  const limiter = new RedisRateLimiter(process.env.REDIS_URL);
  try {
    await startBackgroundWorker(
      (db) => {
        const runner = new DatabaseContextRunner(db);
        const ledger = new AiLedgerService(runner);
        const models = new ModelConfigurationStore(runner, new ConfigService());
        const jobs = new BackgroundJobsService(db);
        return {
          KNOWLEDGE_EMBED: embeddingHandler(
            jobs,
            ledger,
            new KnowledgeEmbeddingService(models, ledger, limiter),
          ),
          FILE_OCR: ocrHandler(
            jobs,
            new DocumentOcrService(models, ledger, limiter),
          ),
        };
      },
      async (tenant, work) => {
        const key = 'knowledge-index:' + tenant;
        const owner = randomUUID();
        if (!(await limiter.acquire(key, owner, 90)))
          return { action: 'defer' };
        try {
          if (!(await limiter.acquire(key + ':cooldown', owner, 5)))
            return { action: 'defer' };
          return await work();
        } finally {
          await limiter.release(key, owner).catch(() => undefined); // expires independently
        }
      },
    );
  } finally {
    await limiter.onModuleDestroy();
  }
}
if (require.main === module)
  void startAiWorker().catch(() => {
    console.error({ event: 'ai-worker.start_failed' });
    process.exitCode = 1;
  });
