import { setTimeout } from 'node:timers/promises';
import { pollImports, workerDatabaseUrl } from './import-worker-runtime';

jest.mock('node:timers/promises', () => ({ setTimeout: jest.fn() }));

afterEach(() => {
  jest.restoreAllMocks();
});

it('requires a PostgreSQL runtime URL before opening a connection', () => {
  for (const url of [
    undefined,
    '',
    'redis://crm_app@db/crm',
    'postgres://crm@db/crm',
  ]) {
    expect(() => workerDatabaseUrl(url)).toThrow(/DATABASE_URL/);
  }
  const runtime = 'postgresql://crm_app@db/crm';
  expect(workerDatabaseUrl(runtime)).toBe(runtime);
});

it('drains the in-flight batch before stopping and takes no next job', async () => {
  const stop = new AbortController();
  const events: string[] = [];
  const run = jest.fn(async () => {
    stop.abort();
    await Promise.resolve();
    events.push('committed');
    return true;
  });
  await pollImports(run, stop.signal);
  events.push('stopped');
  expect(events).toEqual(['committed', 'stopped']);
  expect(run).toHaveBeenCalledTimes(1);
});

it('backs off on failures without leaking values and resets after recovery', async () => {
  const wait = jest.mocked(setTimeout).mockResolvedValue(undefined);
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  const stop = new AbortController();
  const run = jest
    .fn<Promise<boolean>, []>()
    .mockRejectedValueOnce(new Error('private row'))
    .mockRejectedValueOnce(new Error('private row'))
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error('private row'))
    .mockResolvedValueOnce(false)
    .mockImplementationOnce(() => {
      stop.abort();
      return Promise.resolve(false);
    });
  await pollImports(run, stop.signal);
  expect(wait.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000, 1000, 1000]);
  expect(JSON.stringify(log.mock.calls)).not.toContain('private row');
});
