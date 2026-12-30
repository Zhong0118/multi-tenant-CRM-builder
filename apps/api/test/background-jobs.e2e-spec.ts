import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { assertWorkerRole } from '../src/background-worker';
import type { TenantContext } from '../src/common/tenancy/tenant-context';
import { DatabaseService } from '../src/infrastructure/database/database.service';
import { DatabaseContextRunner } from '../src/infrastructure/database/context-runner';
import {
  BackgroundJobWorker,
  type Handler,
} from '../src/modules/background-jobs/background-job-worker';
import type {
  Claim,
  JobInput,
} from '../src/modules/background-jobs/background-jobs.repository';
import { BackgroundJobsService } from '../src/modules/background-jobs/background-jobs.service';
import {
  useCriticalHarness,
  provisionCriticalFixture,
  type CriticalHarness,
  type CriticalActor,
} from './helpers/critical-fixture';

jest.setTimeout(45000);
describe('background jobs on restricted PostgreSQL', () => {
  let h: CriticalHarness,
    runner: DatabaseContextRunner,
    jobs: BackgroundJobsService;
  let owner: TenantContext,
    admin: TenantContext,
    peer: TenantContext,
    foreign: TenantContext;
  const sessionCreatedAt = new Date('2026-09-18T00:00:00.123Z');
  useCriticalHarness(async (harness) => {
    h = harness;
    const db = h.app.get(DatabaseService);
    await assertWorkerRole(db);
    runner = new DatabaseContextRunner(db);
    jobs = new BackgroundJobsService(db);
    const f = await provisionCriticalFixture(h);
    const actor = (
      a: CriticalActor,
      role: TenantContext['role'],
      tenant = f.tenantA,
    ) => ({
      tenantId: tenant.id,
      tenantCode: tenant.code,
      userId: a.userId,
      memberId: a.memberId,
      role,
      sessionCreatedAt,
    });
    owner = actor(f.employee, 'EMPLOYEE');
    admin = actor(f.admin, 'TENANT_ADMIN');
    peer = actor(f.otherEmployee, 'EMPLOYEE');
    foreign = actor(f.tenantBAdmin, 'TENANT_ADMIN', f.tenantB);
  });
  afterEach(async () => {
    await h.adminDatabase.backgroundJob.deleteMany({
      where: { tenantId: owner.tenantId },
    });
  });
  const input = (): JobInput => ({
    kind: 'FILE_PARSE',
    sourceId: randomUUID(),
    inputRevision: '1',
    dedupeKey: randomUUID(),
  });
  const enqueue = (data = input(), ctx = owner) =>
    runner.withTenant(ctx, (tx) => jobs.enqueue(tx, ctx, data));
  const claim = async () => (await jobs.claim(['FILE_PARSE']))!;
  const row = (id: string) =>
    h.adminDatabase.backgroundJob.findUniqueOrThrow({ where: { id } });
  const expire = (id: string) =>
    h.adminDatabase.backgroundJob.update({
      where: { id },
      data: { leaseUntil: new Date(0) },
    });
  const fenced = async (c: Claim) => {
    expect(await jobs.renewLease(c)).toBe(false);
    const write = jest.fn();
    expect(await jobs.complete(c, write)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(await jobs.requeue(c, 'RETRY')).toBe(false);
    expect(await jobs.pause(c, 'QUOTA')).toBe(false);
    expect(await jobs.fail(c, 'FAILED')).toBe(false);
  };

  it('rolls back with its caller, deduplicates concurrent submissions and only exposes safe state', async () => {
    const data = input();
    await expect(
      runner.withTenant(owner, async (tx) => {
        await jobs.enqueue(tx, owner, data);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await claim()).toBeUndefined();
    const [a, b] = await Promise.all([enqueue(data), enqueue(data)]);
    expect(a.id).toBe(b.id);
    expect(await jobs.status(admin, a.id)).toEqual(a);
    for (const key of [
      'leaseToken',
      'payloadMeta',
      'sourceId',
      'dedupeKey',
      'sessionCreatedAt',
    ])
      expect(a).not.toHaveProperty(key);
    for (const ctx of [peer, foreign]) {
      expect(await jobs.status(ctx, a.id)).toBeNull();
      expect(await jobs.requestCancel(ctx, a.id)).toBe(false);
    }
    expect((await enqueue(data, peer)).id).not.toBe(a.id);
    expect(await jobs.requestCancel(admin, a.id)).toBe(true);
    expect((await row(a.id)).status).toBe('CANCELLED');
    expect((await enqueue(data)).id).not.toBe(a.id);
  });

  it('rejects forged actors, missing sessions, arbitrary JSON and invalid ranges', async () => {
    await expect(
      enqueue(input(), { ...owner, sessionCreatedAt: undefined }),
    ).rejects.toThrow('original session');
    await expect(
      enqueue(input(), { ...owner, memberId: admin.memberId }),
    ).rejects.toThrow();
    await expect(
      enqueue(input(), { ...owner, role: 'TENANT_ADMIN' }),
    ).rejects.toThrow();
    for (const payloadMeta of [
      { pageFrom: 1, pageTo: 2, prompt: 'blocked' },
      { pageFrom: 3, pageTo: 1 },
    ]) {
      await expect(enqueue({ ...input(), payloadMeta })).rejects.toThrow();
    }
    expect(await claim()).toBeUndefined();
  });

  it('skips a locked candidate and never hands one lease to two consumers', async () => {
    const a = await enqueue(),
      b = await enqueue();
    expect(await jobs.claim(['FILE_OCR'])).toBeUndefined();
    await h.runtimeDatabase.$transaction(async (tx) => {
      const [first] = await tx.$queryRaw<
        Claim[]
      >`SELECT * FROM public.claim_background_job(ARRAY['FILE_PARSE'])`;
      const second = await claim();
      expect(new Set([first.jobId, second.jobId])).toEqual(
        new Set([a.id, b.id]),
      );
      expect(await claim()).toBeUndefined();
    });
    const c = await enqueue();
    const pair = await Promise.all([claim(), claim()]);
    expect(pair.filter(Boolean).map((x) => x.jobId)).toEqual([c.id]);
  });

  it('renews, reclaims with the original session and fences every stale write', async () => {
    const { id } = await enqueue();
    const old = await claim();
    const before = (await row(id)).leaseUntil!;
    expect(await jobs.renewLease(old)).toBe(true);
    expect((await row(id)).leaseUntil!.getTime()).toBeGreaterThan(
      before.getTime(),
    );
    await expire(id);
    await fenced(old);
    const next = await claim();
    expect(next).toMatchObject({ jobId: id, attempts: 2, sessionCreatedAt });
    expect(next.token).not.toBe(old.token);
    await fenced(old);
    expect(await jobs.cancel(old)).toBe(false);
    await expect(
      jobs.complete(next, async (tx) => {
        await jobs.enqueue(tx, owner, input());
        throw new Error('domain failed');
      }),
    ).rejects.toThrow('domain failed');
    expect(await row(id)).toMatchObject({
      status: 'RUNNING',
      leaseToken: next.token,
    });
    expect(await claim()).toBeUndefined();
    expect(await jobs.complete(next)).toBe(true);
    expect(await row(id)).toMatchObject({
      status: 'SUCCEEDED',
      leaseToken: null,
    });
    expect((await row(id)).finishedAt).toBeInstanceOf(Date);
  });

  it('handles pause, resume, backoff and exhaustion including a dead last consumer', async () => {
    const data = { ...input(), maxAttempts: 2 };
    const { id } = await enqueue(data);
    expect(await jobs.pause(await claim(), 'QUOTA')).toBe(true);
    expect((await enqueue(data)).id).toBe(id);
    expect(await claim()).toBeUndefined();
    expect(await jobs.resume(peer, id)).toBe(false);
    expect(await jobs.resume(owner, id)).toBe(true);
    expect(await jobs.requeue(await claim(), 'RETRY')).toBe(true);
    expect(await row(id)).toMatchObject({ status: 'QUEUED', retryable: true });
    expect(await claim()).toBeUndefined();
    await h.adminDatabase.backgroundJob.update({
      where: { id },
      data: { dueAt: new Date(0) },
    });
    expect(await jobs.requeue(await claim(), 'RETRY')).toBe(true);
    expect(await row(id)).toMatchObject({ status: 'FAILED', retryable: false });
    const dead = await enqueue({ ...input(), maxAttempts: 1 });
    await claim();
    await expire(dead.id);
    expect(await claim()).toBeUndefined();
    expect((await row(dead.id)).status).toBe('FAILED');
  });

  it('cancels paused jobs directly and closes abandoned cancellation requests without reclaiming', async () => {
    const a = await enqueue();
    await jobs.pause(await claim(), 'QUOTA');
    await jobs.requestCancel(owner, a.id);
    expect((await row(a.id)).status).toBe('CANCELLED');
    const b = await enqueue();
    const c = await claim();
    await jobs.requestCancel(owner, b.id);
    await fenced(c);
    await expire(b.id);
    expect(await claim()).toBeUndefined();
    expect((await row(b.id)).status).toBe('CANCELLED');
  });

  it('commits the domain write with the fenced result and handles cancellation just before commit', async () => {
    const payloadMeta = { pageFrom: 1, pageTo: 4 };
    const { id } = await enqueue({ ...input(), payloadMeta });
    const followUp = input();
    const handler: Handler = async (c, data) => {
      if (c.jobId !== id) await jobs.requestCancel(owner, c.jobId);
      return {
        action: 'complete',
        commit: async (tx) => {
          expect(data.payloadMeta).toEqual(payloadMeta);
          await jobs.enqueue(tx, c, followUp);
        },
      };
    };
    const worker = new BackgroundJobWorker(
      jobs,
      { FILE_PARSE: handler },
      jest.fn(),
    );
    const { signal } = new AbortController();
    await worker.runOnce(signal);
    expect((await row(id)).status).toBe('SUCCEEDED');
    await worker.runOnce(signal);
    const children = await h.adminDatabase.backgroundJob.findMany({
      where: { dedupeKey: followUp.dedupeKey },
    });
    expect(children.map((x) => x.status)).toEqual(['CANCELLED']);
  });

  it('aborts both cancelled and superseded handlers on the real renewal tick', async () => {
    const a = await enqueue(),
      b = await enqueue({ ...input(), kind: 'FILE_OCR' });
    const aborted: string[] = [];
    const beat = jest.fn();
    const handler: Handler = async (c, _, signal) => {
      if (c.jobId === a.id) await jobs.requestCancel(admin, a.id);
      else {
        await expire(b.id);
        await jobs.claim(['FILE_OCR']);
      }
      await once(signal, 'abort');
      aborted.push(c.jobId);
      return { action: 'complete' };
    };
    const stop = new AbortController();
    await Promise.all([
      new BackgroundJobWorker(jobs, { FILE_PARSE: handler }, beat).runOnce(
        stop.signal,
      ),
      new BackgroundJobWorker(jobs, { FILE_OCR: handler }, beat).runOnce(
        stop.signal,
      ),
    ]);
    expect(new Set(aborted)).toEqual(new Set([a.id, b.id]));
    expect(beat).toHaveBeenCalledTimes(2);
    expect((await row(a.id)).status).toBe('CANCELLED');
    expect(await row(b.id)).toMatchObject({ status: 'RUNNING', attempts: 2 });
  });

  it('rejects an original session after reactivation even on retry', async () => {
    const { id } = await enqueue();
    const c = await claim();
    await expire(id);
    for (const status of ['DISABLED', 'ACTIVE'] as const) {
      await h.adminDatabase.tenantMember.update({
        where: { id: owner.memberId },
        data: { status },
      });
    }
    const next = await claim();
    expect(next.sessionCreatedAt).toEqual(c.sessionCreatedAt);
    await expect(jobs.prepare(next)).rejects.toMatchObject({
      code: 'WORKSPACE_FORBIDDEN',
    });
    await expect(jobs.complete(next)).rejects.toMatchObject({
      code: 'WORKSPACE_FORBIDDEN',
    });
    expect(await jobs.fail(next, 'ACCESS_DENIED')).toBe(true);
  });
});
