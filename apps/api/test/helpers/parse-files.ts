import { DatabaseService } from '../../src/infrastructure/database/database.service';
import { BackgroundJobsService } from '../../src/modules/background-jobs/background-jobs.service';
import { BackgroundJobWorker } from '../../src/modules/background-jobs/background-job-worker';
import { offlineHandlers } from '../../src/modules/files/file-parse';
import type { CriticalHarness } from './critical-fixture';

export async function parseFiles(h: Pick<CriticalHarness, 'app'>) {
  const worker = new BackgroundJobWorker(
    new BackgroundJobsService(h.app.get(DatabaseService)),
    offlineHandlers(),
    async () => {},
  );
  const signal = new AbortController().signal;
  let count = 0;
  while (await worker.runOnce(signal)) count++;
  return count;
}
