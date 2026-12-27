import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { RecordImportResponse } from '../src/modules/records/records.service';
import {
  createCriticalHarness,
  closeCriticalHarness,
  provisionCriticalFixture,
  type CriticalActor,
  type CriticalFixture,
  type CriticalHarness,
} from './helpers/critical-fixture';
interface Row {
  id: string;
  version: number;
  poolStage: string | null;
  poolOrigin: string | null;
  poolQuality: string | null;
  ownerMemberId: string | null;
  ownershipExpiresAt: string | null;
  poolLastFollowUpAt: string | null;
}
interface Config {
  version: number;
  preview?: { legacyUnassigned: number };
  permissions?: { readScope: string };
  protectionSources?: unknown[];
}
interface Imported {
  created: number;
  items: Array<{ record: Row; status: string }>;
}
const json = <T>(response: { body: unknown }) => response.body as T;
jest.setTimeout(120_000);
describe('generic record pool lifecycle HTTP', () => {
  let h: CriticalHarness, f: CriticalFixture;
  const path = () =>
    `/api/v1/workspaces/${f.tenantA.code}/objects/${f.object.code}`;
  const get = (suffix: string, actor: CriticalActor = f.admin) =>
    request(h.app.getHttpServer())
      .get(path() + suffix)
      .set('Cookie', actor.cookie);
  const post = (
    suffix: string,
    payload: object,
    actor: CriticalActor = f.admin,
  ) =>
    request(h.app.getHttpServer())
      .post(path() + suffix)
      .set('Cookie', actor.cookie)
      .set('Origin', 'http://localhost:3000')
      .send(payload);
  const state = (id: string) =>
    h.adminDatabase.record.findUniqueOrThrow({ where: { id } });
  async function configure(extra: object = {}) {
    const current = json<Config>(await get('/pool-config').expect(200));
    return request(h.app.getHttpServer())
      .patch(path() + '/pool-config')
      .set('Cookie', f.admin.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({
        enabled: true,
        lifecycleEnabled: true,
        ownershipTtlHours: null,
        contactTtlHours: 24,
        followUpTtlHours: 720,
        version: current.version,
        ...extra,
      })
      .expect(200);
  }
  const ownership = (
    row: { id: string; version: number },
    action: string,
    extra: object = {},
    actor: CriticalActor = f.admin,
  ) =>
    post(
      `/records/${row.id}/ownership`,
      { action, version: row.version, ...extra },
      actor,
    );
  async function pool() {
    const result = json<Imported>(
      await post('/records/import', {
        importToPool: true,
        rows: [{ rowNumber: 2, values: { name: 'Lifecycle resource' } }],
      }).expect(201),
    );
    expect(result.created).toBe(1);
    return result.items[0].record;
  }
  beforeAll(async () => {
    h = await createCriticalHarness();
  });
  beforeEach(async () => {
    f = await provisionCriticalFixture(h);
  });
  afterAll(async () => {
    if (h) await closeCriticalHarness(h);
  });
  it('enables without enrolling legacy data, previews only for admin and explicitly classifies legacy records', async () => {
    const old = await state(f.ownedRecord.id);
    const legacy = json<Row>(
      await post('/records', { values: { name: 'Legacy unassigned' } }).expect(
        201,
      ),
    );
    await configure();
    const after = await state(old.id);
    const adminSettings = json<Config>(await get('/pool-config').expect(200));
    expect(adminSettings.permissions?.readScope).toBe('OWN');
    expect(after).toEqual(old);
    expect(after.poolStage).toBeNull();
    const employee = json<Config>(
      await get('/pool-config', f.employee).expect(200),
    );
    expect(employee.preview).toBeUndefined();
    expect(employee.protectionSources).toBeUndefined();
    expect(employee.permissions?.readScope).toBe('OWN');
    expect((await state(legacy.id)).poolStage).toBeNull();
    await ownership(legacy, 'RELEASE', { reason: '分类' }).expect(400);
    await ownership(legacy, 'RELEASE', {
      reason: '确认资源进入线索池',
      poolStage: 'LEAD_POOL',
    }).expect(201);
    expect((await state(legacy.id)).poolStage).toBe('LEAD_POOL');
    // Records created once the lifecycle is on are placed, not left unclassified.
    const created = json<Row>(
      await post('/records', { values: { name: 'New unassigned' } }).expect(
        201,
      ),
    );
    expect(created.poolStage).toBe('LEAD_POOL');
    expect(created.ownerMemberId).toBeNull();
  });

  const waiter = async (blocker: number) => {
    const [row] = await h.adminDatabase.$queryRaw<
      { pid: number; target: string }[]
    >`
        SELECT pid, CASE WHEN wait_event = 'advisory' THEN 'configuration'
          WHEN query LIKE '%FROM object_definitions%' THEN 'object'
          WHEN query LIKE '%FROM records%' THEN 'record' ELSE 'other' END AS target
        FROM pg_stat_activity WHERE datname = current_database()
          AND usename = 'crm_app' AND ${blocker}::int = ANY(pg_blocking_pids(pid))
        LIMIT 1`;
    return row;
  };
  const waitFor = async (blocker: number, done: () => boolean) => {
    const deadline = Date.now() + 3000;
    while (!done() && Date.now() < deadline) {
      const blocked = await waiter(blocker);
      if (blocked) return blocked;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (!done()) throw new Error('No lock or completed request observed');
  };

  it('sees a revocation published while the claim waits for the configuration gate', async () => {
    const api = (method: 'post' | 'put', suffix: string, actor = f.admin) =>
      request(h.app.getHttpServer())
        [method](`/api/v1/workspaces/${f.tenantA.code}${suffix}`)
        .set('Cookie', actor.cookie)
        .set('Origin', 'http://localhost:3000');
    const root = '/object-definitions';
    const { object } = json<{ object: { id: string; version: number } }>(
      await api('post', root)
        .send({
          code: 'prospects',
          name: '候选客户',
          titleFieldKey: 'name',
          initialFields: [
            { fieldKey: 'name', label: '姓名', type: 'TEXT', required: true },
          ],
        })
        .expect(201),
    );
    const def = root + '/' + object.id;
    const access = async (expectedVersion: number, canUpdate: boolean) =>
      json<{ object: { version: number } }>(
        await api('put', def + '/permissions')
          .send({
            expectedVersion,
            canCreate: true,
            canRead: true,
            canUpdate,
            canDelete: false,
            readScope: 'OWN',
            updateScope: canUpdate ? 'OWN' : 'NONE',
            fields: { name: canUpdate ? 'EDIT' : 'READ_ONLY' },
          })
          .expect(200),
      ).object.version;
    const publish = (expectedVersion: number) =>
      api('post', def + '/publications').send({ expectedVersion });
    await publish(await access(object.version, true)).expect(201);
    const db = h.adminDatabase;
    const enabled = await db.objectDefinition.update({
      where: { id: object.id },
      data: { poolEnabled: true, poolLifecycleEnabled: true },
    });
    const row = await db.record.create({
      data: {
        objectId: object.id,
        tenantId: f.tenantA.id,
        recordNo: 1n,
        title: '待领取',
        data: { name: '待领取' },
        inPublicPool: true,
        poolStage: 'LEAD_POOL',
      },
    });
    const next = await access(enabled.version, false);
    const pending: Promise<number>[] = [];
    try {
      await db.$transaction(async (tx) => {
        const [{ pid }] = await tx.$queryRaw<
          { pid: number }[]
        >`SELECT pg_backend_pid() AS pid FROM object_definitions WHERE id=${object.id}::uuid FOR UPDATE`;
        pending.push(publish(next).then((r) => r.status));
        const writer = await waitFor(pid, () => false);
        expect(writer?.target).toBe('object');
        pending.push(
          api(
            'post',
            `/objects/prospects/records/${row.id}/ownership`,
            f.employee,
          )
            .send({ action: 'CLAIM', version: row.version })
            .then((r) => r.status),
        );
        expect((await waitFor(writer!.pid, () => false))?.target).toBe(
          'configuration',
        );
      });
    } finally {
      await Promise.allSettled(pending);
    }
    expect(await Promise.all(pending)).toEqual([201, 403]);
    expect(await state(row.id)).toMatchObject({
      version: row.version,
      ownerMemberId: null,
      inPublicPool: true,
    });
    expect(
      await db.auditLog.count({
        where: { resourceId: row.id, action: 'record.ownership_claim' },
      }),
    ).toBe(0);
  });

  async function reactivateWhileQueued(send: () => request.Test) {
    let attempt: Promise<number> | undefined;
    await h.adminDatabase.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid, pg_advisory_xact_lock(hashtextextended(${f.tenantA.id} || ':object-configuration',0))::text`;
      attempt = send().then((r) => r.status);
      expect((await waitFor(pid, () => false))?.target).toBe('configuration');
      for (const status of ['DISABLED', 'ACTIVE'] as const)
        await tx.tenantMember.update({
          where: { id: f.employee.memberId },
          data: { status },
        });
    });
    expect(await attempt).toBe(403);
  }

  it.each(['create', 'import', 'transition', 'follow-up', 'attachment'])(
    'rejects a queued %s after reactivation without committing data or audits',
    async (operation) => {
      const db = h.adminDatabase;
      const tenantId = f.tenantA.id;
      const values = { name: 'queued before reactivation' };
      await reactivateWhileQueued(() => {
        if (operation === 'create')
          return post('/records', { values }, f.employee);
        if (operation === 'import')
          return post(
            '/records/import',
            { rows: [{ rowNumber: 2, values }] },
            f.employee,
          );
        if (operation === 'transition')
          return post(
            `/records/${f.workflowRecord.id}/workflow/transitions/qualify`,
            { expectedVersion: f.workflowRecord.version },
            f.employee,
          );
        if (operation === 'follow-up')
          return request(h.app.getHttpServer())
            .post(`/api/v1/workspaces/${f.tenantA.code}/follow-ups`)
            .set('Cookie', f.employee.cookie)
            .set('Origin', 'http://localhost:3000')
            .send({
              objectCode: f.object.code,
              recordId: f.ownedRecord.id,
              title: values.name,
              dueAt: '2030-01-01T00:00:00Z',
            });
        return request(h.app.getHttpServer())
          .post(path() + `/records/${f.ownedRecord.id}/attachments`)
          .set('Cookie', f.employee.cookie)
          .set('Origin', 'http://localhost:3000')
          .attach('file', Buffer.from('queued'), 'notes.txt');
      });
      expect(
        await db.record.count({ where: { tenantId, title: values.name } }),
      ).toBe(0);
      expect((await state(f.workflowRecord.id)).version).toBe(
        f.workflowRecord.version,
      );
      expect(
        await db.recordFollowUp.count({
          where: { tenantId, title: values.name },
        }),
      ).toBe(0);
      expect(
        await db.$queryRaw`SELECT id FROM record_attachments WHERE tenant_id=${tenantId}::uuid`,
      ).toEqual([]);
      expect(
        await db.auditLog.count({
          where: { tenantId, actorId: f.employee.userId },
        }),
      ).toBe(0);
    },
  );

  it('denies a queued claim when the employee is disabled and reactivated behind the gate', async () => {
    await configure();
    const lead = await pool();
    await reactivateWhileQueued(() => ownership(lead, 'CLAIM', {}, f.employee));
    expect(await state(lead.id)).toMatchObject({
      version: lead.version,
      ownerMemberId: null,
      inPublicPool: true,
    });
    expect(
      await h.adminDatabase.auditLog.count({
        where: { resourceId: lead.id, action: 'record.ownership_claim' },
      }),
    ).toBe(0);
  });
  it('lets a different employee claim another row while the first claim holds the configuration gate', async () => {
    await configure();
    const first = await pool();
    const second = await pool();
    const db = h.adminDatabase;
    const calls: Promise<number>[] = [];
    let observed: string | undefined;
    try {
      await db.$transaction(
        async (tx) => {
          const [{ pid }] = await tx.$queryRaw<
            { pid: number }[]
          >`SELECT pg_backend_pid() AS pid FROM records WHERE id=${first.id}::uuid FOR UPDATE`;
          calls.push(
            ownership(first, 'CLAIM', {}, f.employee).then((r) => r.status),
          );
          const waiting = await waitFor(pid, () => false);
          expect(waiting?.target).toBe('record');
          let complete = false;
          calls.push(
            ownership(second, 'CLAIM', {}, f.otherEmployee).then((r) => {
              complete = true;
              return r.status;
            }),
          );
          observed = (await waitFor(waiting!.pid, () => complete))?.target;
          if (observed) return;
          // Even a database writer outside the advisory gate must wait.
          expect(
            await db.$queryRaw`SELECT id FROM object_definitions WHERE id=${f.object.id}::uuid FOR NO KEY UPDATE SKIP LOCKED`,
          ).toEqual([]);
          // Queue the configuration writer last. A queued exclusive advisory
          // lock would otherwise also block new readers.
          calls.push(configure({ contactTtlHours: 48 }).then((r) => r.status));
          expect((await waitFor(waiting!.pid, () => false))?.target).toBe(
            'configuration',
          );
        },
        { timeout: 10000 },
      );
    } finally {
      await Promise.allSettled(calls);
    }
    expect(observed).toBeUndefined();
    expect(await Promise.all(calls)).toEqual([201, 201, 200]);
    const third = await pool();
    await ownership(third, 'CLAIM', {}, f.employee).expect(201);
    for (const [row, member, hours] of [
      [first, f.employee, 24],
      [second, f.otherEmployee, 24],
      [third, f.employee, 48],
    ] as const) {
      const stored = await state(row.id);
      expect(stored.ownerMemberId).toBe(member.memberId);
      expect(stored.version).toBe(row.version + 1);
      expect(
        stored.ownershipExpiresAt!.getTime() - stored.poolClaimedAt!.getTime(),
      ).toBe(hours * 3600_000);
      expect(
        await db.auditLog.count({
          where: {
            tenantId: f.tenantA.id,
            resourceId: row.id,
            action: 'record.ownership_claim',
          },
        }),
      ).toBe(1);
    }
  });
  it('resolves a claim racing the lead creator as a conflict, never a deadlock', async () => {
    // The winner's second write re-checks every foreign key on its own fresh
    // row version, including created_by → the creator's member row, which the
    // creator's request locks first. Member locks must not block those checks.
    await configure();
    for (let round = 0; round < 6; round += 1) {
      const row = await pool();
      const attempts = await Promise.all([
        ownership(row, 'CLAIM', {}, f.employee),
        ownership(row, 'CLAIM', {}, f.admin),
      ]);
      for (const attempt of attempts)
        expect([201, 404, 409]).toContain(attempt.status);
      expect(attempts.filter((r) => r.status === 201)).toHaveLength(1);
    }
  });
  it('enrolls an employee import in the contact deadline once, including concurrent retries', async () => {
    await configure();
    const input = {
      batchId: '907771b9-be97-4c3b-9d73-af83b28afbb9',
      rows: [{ rowNumber: 2, values: { name: 'Imported lead' } }],
    };
    const results = await Promise.all([
      post('/records/import', input, f.employee).expect(201),
      post('/records/import', input, f.employee).expect(201),
    ]);
    const items = results.map((result) => json<Imported>(result).items[0]);
    expect(items.map((item) => item.status).sort()).toEqual([
      'CREATED',
      'SKIPPED',
    ]);
    const id = items.find((item) => item.status === 'CREATED')!.record.id;
    const row = await state(id);
    expect(row).toMatchObject({
      tenantId: f.tenantA.id,
      ownerMemberId: f.employee.memberId,
      poolStage: 'PENDING_CONTACT',
      poolOrigin: 'LEAD_POOL',
      inPublicPool: false,
    });
    expect(
      row.ownershipExpiresAt!.getTime() - row.poolClaimedAt!.getTime(),
    ).toBe(24 * 3600_000);
    const audits = await h.adminDatabase.auditLog.findMany({
      where: {
        tenantId: f.tenantA.id,
        resourceId: id,
        action: 'record.created',
      },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: f.employee.userId,
      after: {
        poolStage: 'PENDING_CONTACT',
        ownershipExpiresAt: row.ownershipExpiresAt!.toISOString(),
      },
    });
  });

  it('checks owner groups without mutation and preserves original ownership after a lost acknowledgement', async () => {
    const batchId = randomUUID();
    const rows = (rowNumber: number, name: string) => [
      { rowNumber, values: { name } },
    ];
    const input = (ownerMemberId: string, rowNumber: number, name: string) => ({
      ownerMemberId,
      batchId,
      matchFields: ['name'],
      rows: rows(rowNumber, name),
    });
    const a = input(f.employee.memberId, 4, '共享客户编号');
    const b = input(f.otherEmployee.memberId, 80, '共享客户编号');
    const c = input(f.otherEmployee.memberId, 81, '独立客户编号');
    const counts = async () => {
      const tenantId = f.tenantA.id;
      const [records, audits, receipts] = await Promise.all([
        h.adminDatabase.record.count({
          where: { tenantId, objectId: f.object.id },
        }),
        h.adminDatabase.auditLog.count({
          where: { tenantId, action: 'record.created' },
        }),
        h.adminDatabase.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM record_import_rows WHERE tenant_id = ${tenantId}::uuid AND batch_id = ${batchId}::uuid`,
      ]);
      return { records, audits, receipts: receipts[0].n };
    };
    const baseline = await counts();
    const run = async (body: object) =>
      json<RecordImportResponse>(
        await post('/records/import', body).expect(201),
      );

    const later = await run({
      ...b,
      dryRun: true,
      rows: [...b.rows, ...c.rows],
    });
    const fillerRows = Array.from({ length: 98 }, (_, i) => ({
      rowNumber: i + 100,
      values: { name: '批次边界' + i },
    }));
    const earlier = await run({
      ...a,
      dryRun: true,
      rows: [...rows(2, ''), ...a.rows, ...fillerRows],
    });
    expect(earlier.items).toHaveLength(100);
    expect(
      earlier.items.slice(0, 2).map((i) => [i.rowNumber, i.status]),
    ).toEqual([
      [2, 'FAILED'],
      [4, 'READY'],
    ]);
    expect(later.items.map((i) => [i.rowNumber, i.status])).toEqual([
      [80, 'READY'],
      [81, 'READY'],
    ]);
    expect(earlier.items[1].matchKey).toMatch(/^[0-9a-f]{64}$/);
    expect(later.items[0].matchKey).toBe(earlier.items[1].matchKey);
    expect(later.items[1].matchKey).not.toBe(earlier.items[1].matchKey);
    const nextBatch = await run({
      ...a,
      dryRun: true,
      rows: rows(200, '共享客户编号'),
    });
    expect(nextBatch.items[0].matchKey).toBe(earlier.items[1].matchKey);
    const competingFile = { ...b, batchId: randomUUID() };
    expect(
      (await run({ ...competingFile, dryRun: true })).items[0].status,
    ).toBe('READY');
    expect(await counts()).toEqual(baseline);

    // A client that lost the first write response only knows the original sheet and row.
    await post('/records/import', a).expect(201);
    const reassigned = input(f.otherEmployee.memberId, 4, '重新编辑');
    const rechecked = await run({ ...reassigned, dryRun: true });
    expect(rechecked.items).toMatchObject([
      { rowNumber: 4, status: 'SKIPPED', reason: '该行已导入。' },
    ]);
    const replay = await run(reassigned);
    expect(replay.created).toBe(0);
    // Both callers previously checked row 81 as ready.
    const writes = await Promise.all([run(c), run(c)]);
    expect(writes.map((r) => r.items[0].status).sort()).toEqual([
      'CREATED',
      'SKIPPED',
    ]);
    expect(await counts()).toEqual({
      records: baseline.records + 2,
      audits: baseline.audits + 2,
      receipts: 2,
    });
    const stored = await h.adminDatabase.record.findMany({
      where: {
        tenantId: f.tenantA.id,
        objectId: f.object.id,
        title: { in: ['共享客户编号', '独立客户编号'] },
      },
      select: { title: true, ownerMemberId: true, id: true },
    });
    const first = stored.find((r) => r.title === '共享客户编号')!;
    const second = stored.find((r) => r.title === '独立客户编号')!;
    expect(first.ownerMemberId).toBe(f.employee.memberId);
    expect(second.ownerMemberId).toBe(f.otherEmployee.memberId);
    await get('/records/' + first.id, f.employee).expect(200);
    await get('/records/' + second.id, f.employee).expect(404);
    await get('/records/' + second.id, f.otherEmployee).expect(200);
    const employeeCheck = json<RecordImportResponse>(
      await post(
        '/records/import',
        {
          dryRun: true,
          matchFields: ['name'],
          rows: [...a.rows, ...c.rows],
        },
        f.employee,
      ).expect(201),
    );
    expect(employeeCheck.items.map((item) => item.status)).toEqual([
      'SKIPPED',
      'READY',
    ]);
    for (const r of stored) {
      const audit = await h.adminDatabase.auditLog.findFirstOrThrow({
        where: { resourceId: r.id, action: 'record.created' },
      });
      expect(audit).toMatchObject({
        tenantId: f.tenantA.id,
        actorId: f.admin.userId,
        after: { ownerMemberId: r.ownerMemberId },
      });
    }
    // A different file can race a write between check and create.
    const newBatch = await run(competingFile);
    expect(newBatch.items).toMatchObject([
      { rowNumber: 80, status: 'SKIPPED' },
    ]);
  });

  it('validates group ownership on both check and write for employees, foreign members, disabled members, and a disabled pool', async () => {
    const rows = [{ rowNumber: 4, values: { name: '权限测试客户' } }];
    await h.adminDatabase.tenantMember.update({
      where: { id: f.otherEmployee.memberId },
      data: { status: 'DISABLED' },
    });
    for (const dryRun of [true, false]) {
      const body = { rows, batchId: randomUUID(), dryRun };
      await post(
        '/records/import',
        { ...body, ownerMemberId: f.admin.memberId },
        f.employee,
      ).expect(403);
      await post('/records/import', {
        ...body,
        ownerMemberId: f.tenantBAdmin.memberId,
      }).expect(400);
      await post('/records/import', {
        ...body,
        ownerMemberId: f.otherEmployee.memberId,
      }).expect(400);
      await post('/records/import', { ...body, importToPool: true }).expect(
        403,
      );
    }
    expect(
      await h.adminDatabase.record.count({
        where: { title: '权限测试客户', tenantId: f.tenantA.id },
      }),
    ).toBe(0);
  });

  it('starts an employee record waiting for contact and moves it only on an explicit contact outcome', async () => {
    await configure();
    const created = json<Row>(
      await post(
        '/records',
        { values: { name: 'Self-sourced lead' } },
        f.employee,
      ).expect(201),
    );
    expect(created).toMatchObject({
      ownerMemberId: f.employee.memberId,
      poolStage: 'PENDING_CONTACT',
    });
    const activity = (body: object, actor: CriticalActor = f.employee) =>
      post(`/records/${created.id}/activities`, body, actor);

    // Neither an unanswered call, a plain note nor a message without a reply
    // is contact.
    await activity({
      activityType: 'CALL',
      content: '无人接听',
      outcome: 'NOT_REACHED',
    }).expect(201);
    await activity({ activityType: 'NOTE', content: '准备资料' }).expect(201);
    await activity({ activityType: 'MESSAGE', content: '发了介绍' }).expect(
      201,
    );
    expect((await state(created.id)).poolStage).toBe('PENDING_CONTACT');

    // Outcomes that do not fit the kind of activity are refused.
    await activity({
      activityType: 'CALL',
      content: '加了微信',
      outcome: 'WECHAT_ADDED',
    }).expect(400);
    await activity({
      activityType: 'NOTE',
      content: '已联系',
      outcome: 'CONNECTED',
    }).expect(400);
    // Another employee, and another company, cannot log on this lead.
    await activity(
      { activityType: 'CALL', content: '越权', outcome: 'CONNECTED' },
      f.otherEmployee,
    ).expect((r) => expect([403, 404]).toContain(r.status));
    await request(h.app.getHttpServer())
      .post(
        `/api/v1/workspaces/${f.tenantA.code}/objects/${f.object.code}/records/${created.id}/activities`,
      )
      .set('Cookie', f.tenantBAdmin.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ activityType: 'CALL', content: '跨公司', outcome: 'CONNECTED' })
      .expect(403);
    expect((await state(created.id)).poolStage).toBe('PENDING_CONTACT');

    const logged = await activity({
      activityType: 'MESSAGE',
      content: '对方通过了好友申请',
      outcome: 'WECHAT_ADDED',
    }).expect(201);
    expect(logged.body).toMatchObject({ outcome: 'WECHAT_ADDED' });
    const following = await state(created.id);
    expect(following.poolStage).toBe('FOLLOWING');
    expect(
      following.ownershipExpiresAt!.getTime() - Date.now(),
    ).toBeGreaterThan(719 * 3600_000);
    // The same audited state change as the 确认联系 button.
    expect(
      await h.adminDatabase.auditLog.count({
        where: {
          tenantId: f.tenantA.id,
          resourceId: created.id,
          action: 'record.ownership_confirm_contact',
        },
      }),
    ).toBe(1);

    // A claimed lead moves the same way after a connected call.
    const lead = await pool();
    await ownership(lead, 'CLAIM', {}, f.employee).expect(201);
    await post(
      `/records/${lead.id}/activities`,
      { activityType: 'CALL', content: '接通，有意向', outcome: 'CONNECTED' },
      f.employee,
    ).expect(201);
    expect((await state(lead.id)).poolStage).toBe('FOLLOWING');
  });
  it('resolves an admin workflow transition racing the owner confirming contact without a deadlock', async () => {
    // Workflow transitions lock the record and then the owner's member row;
    // pool actions lock members, the table and then the record. Both orders
    // must meet without a cycle.
    await configure();
    for (let round = 0; round < 40; round += 1) {
      const row = await h.adminDatabase.record.update({
        where: { id: f.workflowRecord.id },
        data: {
          statusKey: 'new',
          ownerMemberId: f.employee.memberId,
          inPublicPool: false,
          poolStage: 'PENDING_CONTACT',
          poolOrigin: 'LEAD_POOL',
          poolClaimedAt: new Date(),
          ownershipExpiresAt: new Date(Date.now() + 24 * 3600_000),
        },
      });
      const attempts = await Promise.all([
        post(
          `/records/${row.id}/workflow/transitions/qualify`,
          { expectedVersion: row.version },
          f.admin,
        ),
        ownership(row, 'CONFIRM_CONTACT', {}, f.employee),
      ]);
      const statuses = attempts.map((r) => r.status);
      expect(statuses.filter((s) => s >= 500)).toEqual([]);
      expect(statuses.filter((s) => s === 200 || s === 201)).toHaveLength(1);
    }
  });
  it('claims once under contention, confirms contact, renews only by activity and releases with quality', async () => {
    await configure();
    const row = await pool();
    expect(row.poolStage).toBe('LEAD_POOL');
    expect(row.ownerMemberId).toBeNull();
    const claimed = await Promise.all([
      ownership(row, 'CLAIM', {}, f.employee),
      ownership(row, 'CLAIM', {}, f.otherEmployee),
    ]);
    expect(claimed.filter((r) => r.status === 201)).toHaveLength(1);
    expect(claimed.filter((r) => [404, 409].includes(r.status))).toHaveLength(
      1,
    );
    const pending = await state(row.id);
    const actor =
      pending.ownerMemberId === f.employee.memberId
        ? f.employee
        : f.otherEmployee;
    expect(pending.poolOrigin).toBe('LEAD_POOL');
    expect(pending.poolStage).toBe('PENDING_CONTACT');
    await post(
      `/records/${row.id}/activities`,
      { activityType: 'NOTE', content: '初次尝试联系' },
      actor,
    ).expect(201);
    expect((await state(row.id)).ownershipExpiresAt).toEqual(
      pending.ownershipExpiresAt,
    );
    await ownership(pending, 'CONFIRM_CONTACT', {}, actor).expect(201);
    const following = await state(row.id);
    expect(following.poolStage).toBe('FOLLOWING');
    expect(
      following.ownershipExpiresAt!.getTime() - Date.now(),
    ).toBeGreaterThan(719 * 3600_000);
    // Inquiry is ordinary business progress, independent of the pool lease.
    await request(h.app.getHttpServer())
      .patch(`${path()}/records/${row.id}`)
      .set('Cookie', actor.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ version: following.version, values: { name: '询单中' } })
      .expect(200);
    const inquiry = await state(row.id);
    expect(inquiry.poolStage).toBe('FOLLOWING');
    expect(inquiry.ownerMemberId).toBe(following.ownerMemberId);
    expect(inquiry.ownershipExpiresAt).toEqual(following.ownershipExpiresAt);
    await h.adminDatabase.record.update({
      where: { id: row.id },
      data: { ownershipExpiresAt: new Date(Date.now() + 3600_000) },
    });
    await post(
      `/records/${row.id}/activities`,
      {
        activityType: 'MESSAGE',
        content: '客户沟通结果',
        nextActionAt: new Date(Date.now() + 86400_000).toISOString(),
      },
      actor,
    ).expect(201);
    const renewed = await state(row.id);
    expect(renewed.ownershipExpiresAt!.getTime() - Date.now()).toBeGreaterThan(
      719 * 3600_000,
    );
    expect(renewed.poolLastFollowUpAt).not.toBeNull();
    await ownership(renewed, 'RELEASE', {}, actor).expect(400);
    await ownership(
      renewed,
      'RELEASE',
      { reason: '重复资源', quality: 'DUPLICATE' },
      actor,
    ).expect(201);
    const released = await state(row.id);
    expect(released.poolStage).toBe('CUSTOMER_POOL');
    expect(released.poolQuality).toBe('DUPLICATE');
    expect(released.ownerMemberId).toBeNull();
    expect(released.ownershipExpiresAt).toBeNull();
  });
  it('blocks overdue contact and followup before sweep and returns records to the correct pool', async () => {
    await configure();
    const row = await pool();
    await ownership(row, 'CLAIM', {}, f.employee).expect(201);
    await h.adminDatabase.record.update({
      where: { id: row.id },
      data: { ownershipExpiresAt: new Date(Date.now() - 1000) },
    });
    const overdue = await state(row.id);
    await ownership(overdue, 'CONFIRM_CONTACT', {}, f.employee).expect(409);
    await h.runtimeDatabase
      .$queryRaw`SELECT reclaim_expired_record_ownership(100)`;
    expect((await state(row.id)).poolStage).toBe('LEAD_POOL');
    const lead = await state(row.id);
    await ownership(lead, 'CLAIM', {}, f.employee).expect(201);
    await ownership(
      await state(row.id),
      'CONFIRM_CONTACT',
      {},
      f.employee,
    ).expect(201);
    await h.adminDatabase.record.update({
      where: { id: row.id },
      data: { ownershipExpiresAt: new Date(Date.now() - 1000) },
    });
    await post(
      `/records/${row.id}/activities`,
      { activityType: 'NOTE', content: '已过期不可续期' },
      f.employee,
    ).expect(409);
    await h.runtimeDatabase
      .$queryRaw`SELECT reclaim_expired_record_ownership(100)`;
    expect((await state(row.id)).poolStage).toBe('CUSTOMER_POOL');
  });
  it('validates import target exclusivity and active target table permissions', async () => {
    const payload = {
      importToPool: true,
      rows: [{ rowNumber: 2, values: { name: 'Import target' } }],
    };
    await post('/records/import', payload).expect(403);
    await configure();
    await post('/records/import', {
      ...payload,
      ownerMemberId: f.employee.memberId,
    }).expect(400);
    await post('/records/import', payload, f.employee).expect(403);
    await h.adminDatabase.objectPermission.create({
      data: {
        tenantId: f.tenantA.id,
        objectId: f.object.id,
        subjectType: 'MEMBER',
        subjectMemberId: f.otherEmployee.memberId,
        canRead: true,
        canUpdate: false,
        readScope: 'ALL',
        updateScope: 'NONE',
      },
    });
    const row = await pool();
    await ownership(row, 'ASSIGN', {
      ownerMemberId: f.otherEmployee.memberId,
    }).expect(400);
    await post('/records/import', {
      ownerMemberId: f.otherEmployee.memberId,
      rows: payload.rows,
    }).expect(400);
    const imported = json<Imported>(
      await post('/records/import', {
        ownerMemberId: f.employee.memberId,
        rows: payload.rows,
      }).expect(201),
    );
    expect(imported.items[0].record.poolStage).toBe('PENDING_CONTACT');
  });
  it('filters and counts visible stages without leaking other private records and filters quality', async () => {
    await configure();
    const a = await pool(),
      b = await pool();
    await ownership(a, 'CLAIM', {}, f.employee).expect(201);
    await ownership(b, 'CLAIM', {}, f.otherEmployee).expect(201);
    const result = json<{ items: Row[]; poolCounts: Record<string, number> }>(
      await get(
        '/records?poolStage=PENDING_CONTACT&scope=mine',
        f.employee,
      ).expect(200),
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe(a.id);
    expect(result.poolCounts.PENDING_CONTACT).toBe(1);
    expect(result).toMatchObject({ total: 1, poolCounts: { LEGACY: 2 } });
    const mismatched = await get(
      '/records?poolStage=PENDING_CONTACT&scope=pool',
      f.employee,
    ).expect(200);
    expect(mismatched.body).toMatchObject({
      total: 0,
      items: [],
      poolCounts: { PENDING_CONTACT: 1 },
    });
    const legacy = await get(
      '/records?poolStage=LEGACY&scope=mine',
      f.employee,
    ).expect(200);
    expect(legacy.body).toMatchObject({ total: 2, poolCounts: { LEGACY: 2 } });
    const own = await state(a.id);
    await ownership(
      own,
      'RELEASE',
      { reason: '空号', quality: 'INVALID' },
      f.employee,
    ).expect(201);
    const publicResult = json<{
      items: Row[];
      poolCounts: Record<string, number>;
    }>(
      await get(
        '/records?poolStage=LEAD_POOL&poolQuality=INVALID',
        f.employee,
      ).expect(200),
    );
    expect(publicResult.items.map((r) => r.id)).toEqual([a.id]);
    expect(publicResult.poolCounts.PENDING_CONTACT).toBe(0);
    const allCounts = json<{ poolCounts: Record<string, number> }>(
      await get('/records?scope=pool', f.otherEmployee).expect(200),
    );
    expect(allCounts.poolCounts.LEAD_POOL).toBe(1);
    expect(allCounts.poolCounts.PENDING_CONTACT).toBe(1);
  });
  it('keeps normal edits and legacy activity outside lifecycle and pauses renewal/reclaim while closed', async () => {
    await configure();
    const legacyBefore = await state(f.ownedRecord.id);
    await post(
      `/records/${legacyBefore.id}/activities`,
      { activityType: 'NOTE', content: '旧数据不入新流程' },
      f.employee,
    ).expect(201);
    expect(await state(legacyBefore.id)).toEqual(legacyBefore);
    const row = await pool();
    await ownership(row, 'CLAIM', {}, f.employee).expect(201);
    await ownership(
      await state(row.id),
      'CONFIRM_CONTACT',
      {},
      f.employee,
    ).expect(201);
    const before = await state(row.id);
    await request(h.app.getHttpServer())
      .patch(`${path()}/records/${row.id}`)
      .set('Cookie', f.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ version: before.version, values: { name: '普通编辑' } })
      .expect(200);
    expect((await state(row.id)).ownershipExpiresAt).toEqual(
      before.ownershipExpiresAt,
    );
    await configure({ enabled: false });
    await h.adminDatabase.record.update({
      where: { id: row.id },
      data: { ownershipExpiresAt: new Date(Date.now() - 1000) },
    });
    const paused = await state(row.id);
    await post(
      `/records/${row.id}/activities`,
      { activityType: 'NOTE', content: '关闭期间保留跟进历史' },
      f.employee,
    ).expect(201);
    await h.runtimeDatabase
      .$queryRaw`SELECT reclaim_expired_record_ownership(100)`;
    expect(await state(row.id)).toEqual(paused);
  });
  it('refuses downgrading enrolled lifecycle records and accepts closing the pool', async () => {
    await configure();
    await pool();
    const current = json<Config>(await get('/pool-config').expect(200));
    await request(h.app.getHttpServer())
      .patch(path() + '/pool-config')
      .set('Cookie', f.admin.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({
        enabled: true,
        lifecycleEnabled: false,
        ownershipTtlHours: null,
        version: current.version,
      })
      .expect(400);
    await configure({ enabled: false });
  });

  it('validates ordinary owner writes and prevents clearing protection outside the explicit command', async () => {
    await configure();
    const row = await pool();
    await ownership(row, 'ASSIGN', {
      ownerMemberId: f.employee.memberId,
    }).expect(201);
    await h.adminDatabase.objectPermission.create({
      data: {
        tenantId: f.tenantA.id,
        objectId: f.object.id,
        subjectType: 'MEMBER',
        subjectMemberId: f.otherEmployee.memberId,
        canRead: true,
        canUpdate: false,
        readScope: 'ALL',
        updateScope: 'NONE',
      },
    });
    const patch = (payload: object) =>
      request(h.app.getHttpServer())
        .patch(`${path()}/records/${row.id}`)
        .set('Cookie', f.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send(payload);
    let current = await state(row.id);
    await patch({
      version: current.version,
      ownerMemberId: f.otherEmployee.memberId,
    }).expect(400);
    await patch({ version: current.version, ownerMemberId: null }).expect(403);
    await ownership(current, 'CONFIRM_CONTACT').expect(201);
    current = await state(row.id);
    await patch({ version: current.version, ownerMemberId: null }).expect(403);
    await h.adminDatabase.record.update({
      where: { id: row.id },
      data: {
        poolStage: 'PROTECTED',
        poolProtectedAt: new Date(),
        ownershipExpiresAt: null,
      },
    });
    await patch({ version: current.version, ownerMemberId: null }).expect(403);
    await ownership(await state(row.id), 'ASSIGN', {
      ownerMemberId: f.admin.memberId,
    }).expect(201);
    expect((await state(row.id)).poolStage).toBe('PROTECTED');
    await ownership(await state(row.id), 'UNPROTECT_RELEASE', {
      reason: '管理员确认解除',
    }).expect(201);
    expect((await state(row.id)).poolStage).toBe('CUSTOMER_POOL');
  });
  it('keeps a fresh contact deadline when an administrator transfers while the pool is paused', async () => {
    await configure();
    const row = await pool();
    await ownership(row, 'ASSIGN', {
      ownerMemberId: f.employee.memberId,
    }).expect(201);
    await ownership(await state(row.id), 'CONFIRM_CONTACT').expect(201);
    await configure({ enabled: false });
    const before = await state(row.id);
    await request(h.app.getHttpServer())
      .patch(`${path()}/records/${row.id}`)
      .set('Cookie', f.admin.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({
        version: before.version,
        ownerMemberId: f.otherEmployee.memberId,
      })
      .expect(200);
    const moved = await state(row.id);
    expect(moved.poolStage).toBe('PENDING_CONTACT');
    expect(moved.ownershipExpiresAt).not.toBeNull();
    expect(moved.ownershipExpiresAt!.getTime() - Date.now()).toBeGreaterThan(
      23 * 3600_000,
    );
  });
});
