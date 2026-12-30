import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  assertWorkerRole,
  selectHandlers,
  startBackgroundWorker,
} from './background-worker';
import { DatabaseService } from './infrastructure/database/database.service';
import {
  BackgroundJobWorker,
  type Handler,
} from './modules/background-jobs/background-job-worker';
import type { BackgroundJobsService } from './modules/background-jobs/background-jobs.service';

jest.mock('node:timers/promises', () => ({ setTimeout: jest.fn() }));

afterEach(() => {
  jest.restoreAllMocks();
  jest.resetAllMocks();
});

const ok = { rolname: 'crm_app', rolsuper: false, rolbypassrls: false };
it.each(
  [
    [],
    [{ ...ok, rolname: 'crm' }],
    [{ ...ok, rolsuper: true }],
    [{ ...ok, rolbypassrls: true }],
  ].map((roles) => ({ roles })),
)('refuses unsafe database role $roles', async ({ roles }) => {
  const db = {
    client: { $queryRaw: () => Promise.resolve(roles) },
  } as unknown as DatabaseService;
  await expect(assertWorkerRole(db)).rejects.toThrow(
    'Invalid worker database role',
  );
});

it('returns before opening a connection in recovery mode', async () => {
  jest.replaceProperty(process, 'env', {
    ...process.env,
    CRM_RECOVERY_MODE: 'true',
  });
  const init = jest.spyOn(DatabaseService.prototype, 'onModuleInit');
  await startBackgroundWorker({ FILE_PARSE: jest.fn() });
  expect(init).not.toHaveBeenCalled();
});

it('only selects registered handlers within one network boundary', () => {
  const registered = {
    FILE_PARSE: jest.fn(),
    FILE_OCR: jest.fn(),
    KNOWLEDGE_EMBED: jest.fn(),
  };
  for (const value of [undefined, '', 'IMPORT', 'FILE_PARSE,FILE_OCR'])
    expect(() => selectHandlers(value, registered)).toThrow();
  expect(() => selectHandlers('FILE_PARSE', {})).toThrow();
  expect(
    Object.keys(selectHandlers('KNOWLEDGE_EMBED,FILE_OCR', registered)),
  ).toEqual(['KNOWLEDGE_EMBED', 'FILE_OCR']);
});

function setup(handler: Handler) {
  const claim = {
    jobId: 'job',
    kind: 'FILE_PARSE',
    token: 'private',
    attempts: 1,
  };
  const jobs = {
    claim: jest.fn().mockResolvedValue(claim),
    prepare: jest.fn().mockResolvedValue({}),
    renewLease: jest.fn(),
    cancel: jest.fn(),
    complete: jest.fn().mockResolvedValue(true),
    requeue: jest.fn().mockResolvedValue(true),
  };
  const heartbeat = jest.fn();
  const stop = new AbortController();
  const worker = new BackgroundJobWorker(
    jobs as unknown as BackgroundJobsService,
    { FILE_PARSE: handler },
    heartbeat,
  );
  return {
    jobs,
    stop,
    heartbeat,
    claim,
    run: () => worker.runOnce(stop.signal),
  };
}

it('heartbeats only on successful polls, including empty queues', async () => {
  const { jobs, run, heartbeat } = setup(jest.fn());
  jobs.claim
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(undefined);
  await expect(run()).rejects.toThrow('offline');
  expect(heartbeat).not.toHaveBeenCalled();
  expect(await run()).toBe(false);
  expect(heartbeat).toHaveBeenCalledTimes(1);
});

it('renews serially and aborts without a false heartbeat on database failure', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  const { jobs, run, heartbeat } = setup(async (_, __, signal) => {
    if (!signal.aborted) await once(signal, 'abort');
    return { action: 'complete' };
  });
  jest.mocked(sleep).mockResolvedValue(undefined);
  jobs.renewLease
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error('private'));
  await run();
  expect(jest.mocked(sleep).mock.calls.map(([ms]) => ms)).toEqual([
    20000, 20000,
  ]);
  expect(heartbeat).toHaveBeenCalledTimes(2);
  expect(jobs.complete).not.toHaveBeenCalled();
  expect(JSON.stringify(log.mock.calls)).not.toContain('private');
});

it('propagates shutdown to the handler and does not take a second job', async () => {
  const { jobs, run, stop } = setup((_, __, signal) => {
    stop.abort();
    expect(signal.aborted).toBe(true);
    return Promise.resolve({ action: 'complete' });
  });
  jest.mocked(sleep).mockImplementation(async (_, __, options) => {
    await once(options!.signal!, 'abort');
  });
  await run();
  expect(await run()).toBe(false);
  expect(jobs.claim).toHaveBeenCalledTimes(1);
  expect(jobs.complete).not.toHaveBeenCalled();
  expect(jobs.requeue).not.toHaveBeenCalled();
});

it('never persists or logs a raw handler error', async () => {
  const log = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const { run, jobs, claim } = setup(() =>
    Promise.reject(new Error('private')),
  );
  jest.mocked(sleep).mockImplementation(async (_, __, options) => {
    await once(options!.signal!, 'abort');
  });
  await run();
  expect(jobs.requeue).toHaveBeenCalledWith(claim, 'HANDLER_FAILED');
  expect(JSON.stringify(log.mock.calls)).not.toContain('private');
});
