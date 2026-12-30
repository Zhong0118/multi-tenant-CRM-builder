import { offlineHandlers } from './modules/files/file-parse';
import { BackgroundJobsService } from './modules/background-jobs/background-jobs.service';
import { BackgroundJobWorker } from './modules/background-jobs/background-job-worker';
import { inRecoveryMode } from './config/recovery-mode';
import { ConfigService } from '@nestjs/config';
import { writeFile } from 'node:fs/promises';
import { pollImports, workerDatabaseUrl } from './import-worker-runtime';
import { DatabaseContextRunner } from './infrastructure/database/context-runner';
import { DatabaseService } from './infrastructure/database/database.service';
import { AuditRepository } from './modules/audit/audit.repository';
import { AuditService } from './modules/audit/audit.service';
import { RecordImportWorker } from './modules/records/record-import-worker';
import { PrismaRecordsRepository } from './modules/records/records.repository';

async function start() {
  if (inRecoveryMode()) {
    console.warn('Import worker disabled during CRM recovery');
    return;
  }
  const stop = new AbortController();
  process.once('SIGTERM', () => stop.abort());
  process.once('SIGINT', () => stop.abort());
  const heartbeat = process.env.IMPORT_WORKER_HEARTBEAT;
  const database = new DatabaseService(
    new ConfigService({
      DATABASE_URL: workerDatabaseUrl(process.env.DATABASE_URL),
    }),
  );
  try {
    await database.onModuleInit();
    const roles = await database.client.$queryRaw<{ ok: number }[]>`
      SELECT 1 AS ok FROM pg_roles
      WHERE rolname = current_user AND current_user = 'crm_app'
        AND NOT rolsuper AND NOT rolbypassrls`;
    if (!roles.length) throw new Error('Invalid worker database role');

    // Keep HTTP controllers and all API maintenance timers out of this process.
    const worker = new RecordImportWorker(
      database,
      new PrismaRecordsRepository(
        new DatabaseContextRunner(database),
        new AuditService(new AuditRepository()),
      ),
    );
    console.info('Import worker started');
    const handlers = offlineHandlers();
    const parseHeartbeat = process.env.BACKGROUND_WORKER_HEARTBEAT;
    const parser = new BackgroundJobWorker(
      new BackgroundJobsService(database),
      handlers,
      async () => {
        if (parseHeartbeat) await writeFile(parseHeartbeat, 'ok');
      },
    );
    await Promise.all([
      handlers.FILE_PARSE && parser.run(stop.signal),
      pollImports(async () => {
        const worked = await worker.runOnce();
        if (heartbeat) await writeFile(heartbeat, 'ok');
        return worked;
      }, stop.signal),
    ]);
  } finally {
    await database.onModuleDestroy();
  }
  console.info('Import worker stopped');
}

void start().catch(() => {
  console.error(
    'Import worker failed. Check CRM_RECOVERY_MODE, DATABASE_URL, crm_app and PostgreSQL.',
  );
  process.exitCode = 1;
});
