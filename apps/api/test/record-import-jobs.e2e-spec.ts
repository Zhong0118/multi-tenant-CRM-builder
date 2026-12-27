import type { Prisma } from '@crm/database';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DatabaseService } from '../src/infrastructure/database/database.service';
import { RecordImportWorker } from '../src/modules/records/record-import-worker';
import { PrismaRecordsRepository } from '../src/modules/records/records.repository';
import type { ImportJobDto } from '../src/modules/records/dto/import-job.dto';
import {
  useCriticalHarness,
  provisionCriticalFixture,
  type CriticalActor,
  type CriticalHarness,
  type CriticalFixture,
} from './helpers/critical-fixture';

jest.setTimeout(45000);
describe('durable record imports', () => {
  let h: CriticalHarness,
    f: CriticalFixture,
    worker: RecordImportWorker,
    repository: PrismaRecordsRepository;
  useCriticalHarness(async (harness) => {
    h = harness;
    f = await provisionCriticalFixture(h);
    repository = h.app.get(PrismaRecordsRepository);
    worker = new RecordImportWorker(h.app.get(DatabaseService), repository);
  });
  const workspace = (actor: CriticalActor) =>
    '/api/v1/workspaces/' +
    (actor === f.tenantBAdmin ? f.tenantB.code : f.tenantA.code);
  const path = (actor: CriticalActor) =>
    workspace(actor) + '/objects/leads/records/import-jobs';
  const post = (actor: CriticalActor, suffix: string, body: object) =>
    request(h.app.getHttpServer())
      .post(path(actor) + suffix)
      .set('Cookie', actor.cookie)
      .set('Origin', 'http://localhost:3000')
      .send(body);
  const get = (actor: CriticalActor, suffix = '') =>
    request(h.app.getHttpServer())
      .get(path(actor) + suffix)
      .set('Cookie', actor.cookie);
  const row = (rowNumber: number, name: string) => ({
    rowNumber,
    values: { name },
  });
  function task(actor: CriticalActor, total: number, batchId = randomUUID()) {
    const jobId = randomUUID(),
      url = '/' + jobId;
    const body = {
      jobId,
      batchId,
      total,
      publicationNumber: 1,
      mapping: ['name'],
      matchFields: [],
    };
    return {
      jobId,
      url,
      create: () => post(actor, '', body),
      stage: (part: number, rows: object[], options: object = {}) =>
        post(actor, url + '/parts', { part, rows, ...options }),
      control: (action: string) => post(actor, url + '/control', { action }),
      read: async () =>
        ((await get(actor).expect(200)).body as ImportJobDto[]).find(
          (x) => x.id === jobId,
        )!,
    };
  }
  const persisted = async (jobId: string) =>
    h.adminDatabase.auditLog.count({
      where: { action: 'record.created', requestId: jobId },
    });
  const claim = async () =>
    (
      await h.runtimeDatabase.$queryRaw<
        Parameters<RecordImportWorker['processClaim']>[0][]
      >`SELECT * FROM public.claim_record_import_job()`
    )[0];
  const expire = (id: string) =>
    h.adminDatabase
      .$executeRaw`UPDATE record_import_jobs SET lease_until=now(),due_at=now() WHERE id=${id}::uuid`;
  it('requires complete checked parts and immutable input, deduplicates retries and fences expired claims', async () => {
    const id = randomUUID();
    const a = task(f.admin, 4, id);
    const rows = [row(5, '独立批次')];
    await a.create().expect(200);
    await a.create().expect(200);
    await a.stage(1, rows).expect(409);
    await a.stage(0, [row(5, '')]).expect(409);
    await a.stage(0, rows).expect(200);
    await a.stage(0, rows).expect(200);
    await a.stage(0, [row(5, '偷换数据')]).expect(409);
    await a.stage(1, rows).expect(409);
    await a.control('submit').expect(409);
    await a
      .stage(1, [
        { rowNumber: 2, values: {}, excluded: 'SKIPPED' },
        { rowNumber: 3, values: {}, excluded: 'FAILED' },
      ])
      .expect(200);
    await a
      .stage(2, [row(4, '指定负责人')], { ownerMemberId: f.employee.memberId })
      .expect(200);
    await a.control('submit').expect(200);
    await a.control('submit').expect(200);
    await h.runtimeDatabase.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id',${f.tenantA.id},true),set_config('app.user_id',${f.employee.userId},true)`;
      expect(await tx.$queryRaw`SELECT id FROM record_import_jobs`).toEqual([]);
      expect(
        await tx.$queryRaw`SELECT job_id FROM record_import_job_rows`,
      ).toEqual([]);
    });
    const old = await claim();
    expect(old.jobId).toBe(a.jobId);
    expect(await claim()).toBeUndefined();
    await expire(a.jobId);
    const fresh = await claim();
    expect(fresh.token).not.toBe(old.token);
    await worker.processClaim(old);
    expect(await persisted(a.jobId)).toBe(0);
    await worker.processClaim(fresh);
    await a.control('pause').expect(200);
    expect(await worker.runOnce()).toBe(false);
    expect(await a.read()).toMatchObject({
      created: 1,
      failed: 1,
      skipped: 1,
      status: 'PAUSED',
    });
    await a.control('resume').expect(200);
    await Promise.all([worker.runOnce(), worker.runOnce()]);
    expect(await a.read()).toMatchObject({
      created: 2,
      failed: 1,
      skipped: 1,
      status: 'COMPLETED',
    });
    expect(await persisted(a.jobId)).toBe(2);
    const audit = await request(h.app.getHttpServer())
      .get(workspace(f.admin) + '/audit')
      .set('Cookie', f.admin.cookie)
      .query({
        resourceType: 'record_import_job',
        action: 'record.import_completed',
      })
      .expect(200);
    expect(audit.body).toMatchObject({
      total: 1,
      items: [
        {
          resourceId: a.jobId,
          resourceName: '导入任务 #' + a.jobId.slice(0, 8),
          objectName: expect.any(String) as string,
          after: { created: 2, skipped: 1, failed: 1 },
        },
      ],
    });
    expect(audit.text).not.toContain('独立批次');
    expect(
      await h.adminDatabase.record.count({
        where: { ownerMemberId: f.employee.memberId, title: '指定负责人' },
      }),
    ).toBe(1);
    const report = await get(f.admin, a.url + '/results').expect(200);
    expect(report.body).toMatchObject([
      { rowNumber: 2, status: 'SKIPPED' },
      { rowNumber: 3, status: 'FAILED' },
      { rowNumber: 4, status: 'CREATED' },
      { rowNumber: 5, status: 'CREATED' },
    ]);
    expect(report.text).not.toContain('独立批次');
    await get(f.employee, a.url + '/results').expect(404);
    await get(f.tenantBAdmin, a.url + '/results').expect(404);
    const retry = task(f.admin, 1, id);
    await retry.create().expect(200);
    await retry.stage(0, [row(5, '另一份文件')]).expect(409);
    await retry.stage(0, rows).expect(200);
    await retry.control('submit').expect(200);
    await worker.runOnce();
    expect(await retry.read()).toMatchObject({
      created: 0,
      skipped: 1,
      status: 'COMPLETED',
    });
    expect(await persisted(retry.jobId)).toBe(0);
  });

  it('keeps a single verified receipt when foreground and background overlap', async () => {
    const batchId = randomUUID(),
      job = task(f.admin, 1, batchId);
    const rows = [row(2, '同一来源')];
    await job.create().expect(200);
    await job.stage(0, rows).expect(200);
    await job.control('submit').expect(200);
    const direct = (input: object[]) =>
      request(h.app.getHttpServer())
        .post(workspace(f.admin) + '/objects/leads/records/import')
        .set('Cookie', f.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ batchId, rows: input, verifyReplay: true });
    await direct(rows).expect(201);
    await worker.runOnce();
    expect(await job.read()).toMatchObject({
      created: 0,
      skipped: 1,
      status: 'COMPLETED',
    });
    const changed = task(f.admin, 1, batchId);
    await changed.create().expect(200);
    await changed.stage(0, [row(2, '内容已变化')]).expect(409);
    await direct([row(2, '内容已变化')]).expect(409);
    await changed.control('cancel').expect(200);
    expect(
      await h.adminDatabase.record.count({ where: { title: '同一来源' } }),
    ).toBe(1);
  });
  it('rotates queued tenants, cancels at a batch boundary and cleans up expired payloads', async () => {
    const a = task(f.admin, 2),
      b = task(f.tenantBAdmin, 1);
    for (const job of [a, b]) {
      await job.create().expect(200);
      await job.stage(0, [row(2, '两个租户')]).expect(200);
      if (job === a) await job.stage(1, [row(3, '不能提交')]).expect(200);
      await job.control('submit').expect(200);
    }
    await worker.runOnce();
    expect(await a.read()).toMatchObject({ created: 1 });
    await worker.runOnce();
    expect(await b.read()).toMatchObject({ created: 1, status: 'COMPLETED' });
    const lease = await claim();
    await a.control('cancel').expect(200);
    await worker.processClaim(lease);
    expect(await persisted(a.jobId)).toBe(1);
    await a.control('resume').expect(409);
    expect(
      await h.adminDatabase
        .$queryRaw`SELECT row_number FROM record_import_job_rows WHERE job_id=${a.jobId}::uuid AND payload IS NOT NULL`,
    ).toEqual([]);
    await h.adminDatabase
      .$executeRaw`UPDATE record_import_jobs SET expires_at=now() WHERE id=${a.jobId}::uuid`;
    expect(await worker.runOnce()).toBe(false);
    expect(
      await h.adminDatabase
        .$queryRaw`SELECT row_number FROM record_import_job_rows WHERE job_id=${a.jobId}::uuid`,
    ).toEqual([]);
  });
  it('rolls back rows, progress and creation audit together on worker failure, then resumes manually after bounded retries', async () => {
    const a = task(f.admin, 1);
    await a.create().expect(200);
    await a.stage(0, [row(2, '可重试')]).expect(200);
    await a.control('submit').expect(200);
    const execute = repository.withTenantTransaction.bind(repository);
    for (let attempt = 0; attempt < 3; attempt++) {
      jest
        .spyOn(repository, 'withTenantTransaction')
        .mockImplementationOnce((context, work) =>
          execute(context, async (session) => {
            await work(session);
            throw new Error('crash before commit');
          }),
        );
      await worker.runOnce();
      expect(await persisted(a.jobId)).toBe(0);
      expect(
        await h.adminDatabase.record.count({ where: { title: '可重试' } }),
      ).toBe(0);
      await h.adminDatabase
        .$executeRaw`UPDATE record_import_jobs SET due_at=now() WHERE id=${a.jobId}::uuid`;
    }
    jest.restoreAllMocks();
    expect(await a.read()).toMatchObject({
      status: 'FAILED',
      created: 0,
      retryable: true,
    });
    const staging = Array.from({ length: 5 }, () => task(f.admin, 1));
    for (const job of staging) await job.create().expect(200);
    await staging[0].create().expect(200); // idempotent at capacity
    await a.control('resume').expect(409);
    expect(await a.read()).toMatchObject({ status: 'FAILED', retryable: true });
    await staging[0].control('cancel').expect(200);
    // A new job and a retry compete for the same final slot.
    const [retry, created] = await Promise.all([
      a.control('resume'),
      task(f.admin, 1).create(),
    ]);
    expect([retry.status, created.status].sort()).toEqual([200, 409]);
    if (retry.status === 409) {
      await staging[1].control('cancel').expect(200);
      await a.control('resume').expect(200);
    }
    await a.control('pause').expect(200);
    await a.control('resume').expect(200); // a paused job already owns a slot
    await worker.runOnce();
    expect(await persisted(a.jobId)).toBe(1);
  });
  it('stops after revocation and denies report access even to the original actor', async () => {
    const access = (canImport: boolean) =>
      request(h.app.getHttpServer())
        .put(
          workspace(f.admin) +
            '/members/' +
            f.employee.memberId +
            '/object-access/' +
            f.object.id,
        )
        .set('Cookie', f.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({
          mode: 'OVERRIDE',
          canRead: true,
          canCreate: true,
          canUpdate: false,
          canImport,
          canExport: false,
          readScope: 'OWN',
          updateScope: 'NONE',
        })
        .expect(200);
    await access(true);
    const a = task(f.employee, 2);
    await a.create().expect(200);
    await a
      .stage(0, [{ rowNumber: 2, values: { name: '隐藏', secret: 'hidden' } }])
      .expect(409);
    await a.stage(0, [row(2, '撤权前')]).expect(200);
    await a.stage(1, [row(3, '撤权后')]).expect(200);
    await a.control('submit').expect(200);
    await worker.runOnce();
    await access(false);
    await worker.runOnce();
    await get(f.employee, a.url + '/results').expect(403);
    await get(f.admin, a.url + '/results').expect(404);
    await access(true);
    expect(await a.read()).toMatchObject({
      status: 'FAILED',
      created: 1,
      retryable: false,
    });
    expect(await persisted(a.jobId)).toBe(1);
    await a.control('resume').expect(409);
  });

  it('rejects a stale publication on submit or between batches and leaves committed rows intact', async () => {
    const staged = task(f.tenantBAdmin, 1),
      active = task(f.tenantBAdmin, 2);
    for (const job of [staged, active]) {
      await job.create().expect(200);
      await job.stage(0, [row(2, '原版本数据')]).expect(200);
    }
    await active.stage(1, [row(3, '新版本不得自动导入')]).expect(200);
    await active.control('submit').expect(200);
    await worker.runOnce();
    const database = h.adminDatabase;
    const old = await database.objectPublication.findFirstOrThrow({
      where: { tenantId: f.tenantB.id, object: { code: 'leads' } },
    });
    const configuration = old.configuration as Prisma.JsonObject;
    const id = randomUUID();
    configuration.publication = {
      ...(configuration.publication as Prisma.JsonObject),
      id,
      number: 2,
    };
    await database.objectPublication.create({
      data: { ...old, id, publicationNo: 2, configuration, changeSummary: {} },
    });
    await database.objectDefinition.update({
      where: { id: old.objectId },
      data: { activePublicationId: id },
    });
    await staged.control('submit').expect(409);
    await worker.runOnce();
    expect(await active.read()).toMatchObject({
      status: 'FAILED',
      retryable: false,
      created: 1,
    });
    expect(await persisted(active.jobId)).toBe(1);
  });

  it('does not restart an old job after offboarding and reactivation', async () => {
    const a = task(f.otherEmployee, 1);
    await a.create().expect(200);
    await a.stage(0, [row(2, '离职前任务')]).expect(200);
    await a.control('submit').expect(200);
    const member = workspace(f.admin) + '/members/' + f.otherEmployee.memberId;
    const server = h.app.getHttpServer();
    await request(server)
      .post(member + '/offboarding')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', f.admin.cookie)
      .send({ recipientMemberId: f.admin.memberId })
      .expect(201);
    await request(server)
      .patch(member)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', f.admin.cookie)
      .send({ status: 'ACTIVE' })
      .expect(200);
    await worker.runOnce();
    expect(await persisted(a.jobId)).toBe(0);
    expect(
      await h.adminDatabase
        .$queryRaw`SELECT status,retryable FROM record_import_jobs WHERE id=${a.jobId}::uuid`,
    ).toEqual([{ status: 'FAILED', retryable: false }]);
  });
});
