import express from 'express';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { ApiResponseTimes, importWorkerStatus } from './runtime-signals';

it('uses nearest-rank P95, expires old responses and bounds the ring', () => {
  const times = new ApiResponseTimes();
  expect(times.snapshot(0)).toEqual({ count: 0, p95Ms: null });
  for (let n = 20; n > 0; n--) times.record(100, n);
  expect(times.snapshot(100)).toEqual({ count: 20, p95Ms: 19 });
  for (let n = 0; n < 500; n++) times.record(200, 0.2);
  expect(times.snapshot(300_199)).toEqual({ count: 500, p95Ms: 1 });
  expect(times.snapshot(300_200)).toEqual({ count: 0, p95Ms: null });
});

it('only counts completed API requests, without retaining request data', async () => {
  const app = express();
  const times = new ApiResponseTimes();
  app.use(times.observe);
  app.use((_req, res) => res.sendStatus(200));
  for (const route of [
    '/api/v1/health',
    '/api/v1/health/ready?x=1',
    '/api/v1/platform/runtime-status',
    '/',
  ]) {
    await request(app).get(route).expect(200);
  }
  await request(app).options('/api/v1/me').expect(200);
  await request(app)
    .get('/api/v1/workspaces/private-name?x=secret')
    .expect(200);
  expect(times.snapshot().count).toBe(1);
  expect(JSON.stringify(times)).not.toMatch(/private-name|secret/);
});

it('distinguishes disabled, unwired, missing, live and stale worker heartbeats', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'worker-status-'));
  const path = join(dir, 'heartbeat');
  const status = async () => (await importWorkerStatus(path, false)).status;
  try {
    expect((await importWorkerStatus(path, true)).status).toBe('PAUSED');
    expect((await importWorkerStatus(undefined, false)).status).toBe(
      'UNAVAILABLE',
    );
    expect(await status()).toBe('ACTION_REQUIRED');
    await writeFile(path, 'ok');
    expect(await status()).toBe('READY');
    const old = new Date(Date.now() - 31_000);
    await utimes(path, old, old);
    expect(await status()).toBe('ACTION_REQUIRED');
    expect(JSON.stringify(await importWorkerStatus(path, false))).not.toContain(
      dir,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
