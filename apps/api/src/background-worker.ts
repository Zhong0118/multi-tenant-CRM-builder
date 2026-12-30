import { offlineHandlers } from './modules/files/file-parse';
import { ConfigService } from '@nestjs/config';
import { writeFile } from 'node:fs/promises';
import { inRecoveryMode } from './config/recovery-mode';
import { workerDatabaseUrl } from './import-worker-runtime';
import { DatabaseService } from './infrastructure/database/database.service';
import {
  BackgroundJobWorker,
  type Handlers,
} from './modules/background-jobs/background-job-worker';
import { kinds } from './modules/background-jobs/background-jobs.repository';
import { BackgroundJobsService } from './modules/background-jobs/background-jobs.service';

export function selectHandlers(
  value: string | undefined,
  registered: Handlers,
) {
  const names = value?.split(',').map((name) => name.trim()) ?? [];
  const selected: Handlers = {};
  for (const name of names) {
    const kind = kinds.find((k) => k === name);
    if (!kind || !registered[kind])
      throw new Error('Unknown or unregistered background kind');
    selected[kind] = registered[kind];
  }
  if (!names.length || (selected.FILE_PARSE && names.length > 1)) {
    throw new Error('Select either offline or model worker kinds');
  }
  return selected;
}

export async function assertWorkerRole(db: DatabaseService) {
  const [role] = await db.client.$queryRaw<
    { rolname: string; rolsuper: boolean; rolbypassrls: boolean }[]
  >`
    SELECT rolname,rolsuper,rolbypassrls FROM pg_catalog.pg_roles WHERE rolname=current_user`;
  if (role?.rolname !== 'crm_app' || role.rolsuper || role.rolbypassrls) {
    throw new Error('Invalid worker database role');
  }
}

export async function startBackgroundWorker(
  registered: Handlers | ((db: DatabaseService) => Handlers),
  slot?: ConstructorParameters<typeof BackgroundJobWorker>[3],
) {
  if (inRecoveryMode()) return;
  const db = new DatabaseService(
    new ConfigService({
      DATABASE_URL: workerDatabaseUrl(process.env.DATABASE_URL),
    }),
  );
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGTERM', abort);
  process.once('SIGINT', abort);
  try {
    await db.onModuleInit();
    await assertWorkerRole(db);
    const handlers = selectHandlers(
      process.env.BACKGROUND_WORKER_KINDS,
      typeof registered === 'function' ? registered(db) : registered,
    );
    const file = process.env.BACKGROUND_WORKER_HEARTBEAT;
    const worker = new BackgroundJobWorker(
      new BackgroundJobsService(db),
      handlers,
      async () => {
        if (file) await writeFile(file, 'ok');
      },
      slot,
    );
    console.info({ event: 'background.started', kinds: Object.keys(handlers) });
    await worker.run(stop.signal);
  } finally {
    process.off('SIGTERM', abort);
    process.off('SIGINT', abort);
    await db.onModuleDestroy();
  }
}

if (require.main === module) {
  void startBackgroundWorker(offlineHandlers()).catch(() => {
    console.error({
      event: 'background.start_failed',
      check:
        'CRM_RECOVERY_MODE, DATABASE_URL, crm_app, PostgreSQL, BACKGROUND_WORKER_KINDS and registered handlers',
    });
    process.exitCode = 1;
  });
}
