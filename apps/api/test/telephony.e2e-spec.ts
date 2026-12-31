import { AuthService } from '../src/modules/auth/auth.service';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { TelephonySeats } from '../src/modules/integrations/telephony/telephony-seats';
import { TelephonyReconciliationScheduler } from '../src/modules/integrations/telephony/telephony-reconciliation.scheduler';
import {
  YunshengProvider,
  YunshengError,
} from '../src/modules/integrations/telephony/telephony-provider';
import {
  createCriticalHarness,
  provisionCriticalFixture,
  closeCriticalHarness,
  CRITICAL_TENANT_A,
  CRITICAL_TENANT_B,
  type CriticalHarness,
  type CriticalFixture,
} from './helpers/critical-fixture';
import {
  assertLocalTestDatabase,
  assignPlan,
  cleanupTelephony,
  configureLine,
  createPlan,
  promotePlatformAdmin,
  TELEPHONY_KEYRING,
  TEST_APP_KEY,
  VERIFIED_CALLBACK,
} from './helpers/telephony-fixture';

jest.setTimeout(120_000);
const origin = 'http://localhost:3000';
function json(response: { body: unknown }): {
  id: string;
  status: string;
  total: number;
  hasAppSecret: boolean;
  items: Array<{ id: string }>;
  fields: Array<{ fieldKey: string }>;
} {
  return response.body as ReturnType<typeof json>;
}
describe('tenant telephony', () => {
  let h: CriticalHarness;
  let f: CriticalFixture;
  let outbound: jest.SpyInstance;
  let confirmedMode = 'MOCK';
  let hookToken = '';
  let planId = '';
  let unrelatedActivitySnapshot: unknown;
  const unrelatedActivities = () =>
    h.adminDatabase.recordActivity.findMany({
      where: {
        tenant: { code: { notIn: [CRITICAL_TENANT_A, CRITICAL_TENANT_B] } },
      },
      orderBy: { id: 'asc' },
    });
  const base = () => `/api/v1/workspaces/${f.tenantA.code}/telephony`;
  const records = () =>
    `/api/v1/workspaces/${f.tenantA.code}/objects/leads/records`;
  const get = (path: string, cookie = f.admin.cookie) =>
    request(h.app.getHttpServer()).get(path).set('Cookie', cookie);
  const patch = (path: string, body: object, cookie = f.admin.cookie) =>
    request(h.app.getHttpServer())
      .patch(path)
      .set('Origin', origin)
      .set('Cookie', cookie)
      .send(body);
  const dial = (body: object = {}, cookie = f.employee.cookie) =>
    request(h.app.getHttpServer())
      .post(`${base()}/calls`)
      .set('Origin', origin)
      .set('Cookie', cookie)
      .send({
        requestId: randomUUID(),
        objectCode: 'leads',
        recordId: f.ownedRecord.id,
        fieldKey: 'reviewCode',
        confirmation: {
          mode: confirmedMode,
          callerPhone: '13911113002',
          calleePhone: '13812345678',
        },
        ...body,
      });
  beforeAll(async () => {
    assertLocalTestDatabase();
    process.env.AI_MODEL_KEYRING = TELEPHONY_KEYRING;
    process.env.TELEPHONY_LIVE_ENABLED = 'false';
    outbound = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        Promise.reject(
          new Error('Outbound network forbidden in local telephony test'),
        ),
      );
    h = await createCriticalHarness();
    h.app.get(ConfigService).set('AI_MODEL_KEYRING', TELEPHONY_KEYRING);
    h.app.get(ConfigService).set('TELEPHONY_LIVE_ENABLED', 'false');
    unrelatedActivitySnapshot = await unrelatedActivities();
  });
  beforeEach(async () => {
    await cleanupTelephony(h);
    f = await provisionCriticalFixture(h);
    await promotePlatformAdmin(h, f);
    await h.adminDatabase.record.update({
      where: { id: f.ownedRecord.id },
      data: {
        data: {
          name: '客户',
          reviewCode: '+8613812345678',
          secret: '13912345678',
        },
      },
    });
  });
  afterAll(async () => {
    await cleanupTelephony(h);
    expect(await unrelatedActivities()).toEqual(unrelatedActivitySnapshot);
    await closeCriticalHarness(h);
    outbound.mockRestore();
  });
  /** The platform opens the line and assigns a plan; the member gets a seat. */
  async function setup(mode: 'MOCK' | 'YUNSHENG' = 'MOCK') {
    confirmedMode = mode;
    hookToken = await configureLine(h, f, mode);
    planId = (await createPlan(h, f)).id;
    await assignPlan(h, f, f.tenantA.id, planId);
    const setting = await patch(`${base()}/settings`, {
      version: 0,
      phoneFields: [{ objectCode: 'leads', fieldKeys: ['reviewCode', 'name'] }],
    });
    expect(setting.status).toBe(200);
    // Adding a line user needs the line; tests that dial start with a saved one.
    await h.adminDatabase.telephonyMemberBinding.create({
      data: {
        tenantId: f.tenantA.id,
        memberId: f.employee.memberId,
        enabled: true,
        seatId: '13911113002',
        phone: '13911113002',
        ...(mode === 'YUNSHENG' ? VERIFIED_CALLBACK : {}),
        seatCreatedAt: new Date(),
      },
    });
  }
  it('requires login and admin for settings and bindings', async () => {
    expect(
      (await request(h.app.getHttpServer()).get(`${base()}/settings`)).status,
    ).toBe(401);
    expect((await get(`${base()}/settings`, f.employee.cookie)).status).toBe(
      403,
    );
    expect(
      (
        await patch(
          `${base()}/settings`,
          { version: 0, phoneFields: [] },
          f.employee.cookie,
        )
      ).status,
    ).toBe(403);
    expect((await get(`${base()}/members`, f.employee.cookie)).status).toBe(
      403,
    );
  });
  it('keeps calling closed until the platform assigns a plan', async () => {
    await configureLine(h, f, 'MOCK');
    expect(
      (await get(`${base()}/runtime`, f.employee.cookie)).body,
    ).toMatchObject({
      enabled: false,
      hasHistory: false,
      available: false,
      reason: 'NOT_ENABLED',
    });
    expect((await get(`${base()}/settings`)).body).toMatchObject({
      plan: null,
      usage: { usedMinutes: 0, allowance: 0 },
    });
    const closed = await patch(`${base()}/settings`, {
      version: 0,
      phoneFields: [],
    });
    expect(closed.status).toBe(403);
    expect(closed.body).toMatchObject({
      fieldErrors: { telephony: ['NOT_ENABLED'] },
    });
    expect(
      (
        await patch(`${base()}/members/${f.employee.memberId}`, {
          version: 0,
          enabled: true,
          phone: '13911113002',
        })
      ).status,
    ).toBe(403);
    await setup();
    expect((await get(`${base()}/settings`)).body).toMatchObject({
      version: 1,
      plan: { seats: 3, monthlyMinutes: 100 },
      usage: { usedMinutes: 0, allowance: 100, seatsEnabled: 1 },
      lineReady: true,
    });
    expect(
      (await get(`${base()}/runtime`, f.employee.cookie)).body,
    ).toMatchObject({
      enabled: true,
      available: true,
      reason: null,
      mode: 'MOCK',
    });
    expect(
      (await patch(`${base()}/settings`, { version: 0, phoneFields: [] }))
        .status,
    ).toBe(409);
  });
  it('takes caller only from actor binding, is concurrent-idempotent, and mock does not touch record or activities', async () => {
    await setup();
    const before = await h.adminDatabase.record.findUniqueOrThrow({
      where: { id: f.ownedRecord.id },
    });
    const requestId = randomUUID();
    const results = await Promise.all([
      dial({ requestId }),
      dial({ requestId }),
    ]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    expect(json(results[0]).id).toBe(json(results[1]).id);
    expect(results[0].body).toMatchObject({
      actorMemberId: f.employee.memberId,
      callerPhone: '13911113002',
      calleePhone: '13812345678',
      mode: 'MOCK',
      status: 'CONNECTED',
    });
    expect((await dial({ caller: '13899999999' })).status).toBe(400);
    expect(
      await h.adminDatabase.record.findUnique({
        where: { id: f.ownedRecord.id },
      }),
    ).toEqual(before);
    expect(
      await h.adminDatabase.recordActivity.count({
        where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
      }),
    ).toBe(0);
    expect(
      await h.adminDatabase.telephonyCall.findMany({
        where: { tenantId: f.tenantA.id },
      }),
    ).toHaveLength(1);
  });
  it('requires a complete confirmation snapshot before creating a call', async () => {
    await setup();
    for (const confirmation of [
      undefined,
      null,
      [],
      {},
      { mode: 'MOCK', callerPhone: '13911113002' },
    ]) {
      expect((await dial({ confirmation })).status).toBe(400);
    }
    expect(
      await h.adminDatabase.telephonyCall.count({
        where: { tenantId: f.tenantA.id },
      }),
    ).toBe(0);
  });
  it.each(['caller', 'callee', 'mode'])(
    'rejects an unpersisted retry after confirmed %s changes without dialing',
    async (changed) => {
      await setup();
      const requestId = randomUUID();
      await assignPlan(h, f, f.tenantA.id, null);
      expect((await dial({ requestId })).status).toBe(503);
      expect(
        await h.adminDatabase.telephonyCall.count({
          where: { tenantId: f.tenantA.id },
        }),
      ).toBe(0);
      await assignPlan(h, f, f.tenantA.id, planId);
      if (changed === 'mode') await configureLine(h, f, 'YUNSHENG');
      if (changed === 'caller')
        await patch(`${base()}/members/${f.employee.memberId}`, {
          version: 1,
          enabled: true,
          phone: '13911113003',
        });
      if (changed === 'callee')
        await h.adminDatabase.record.update({
          where: { id: f.ownedRecord.id },
          data: { data: { name: '客户', reviewCode: '13812345679' } },
        });
      const provider = jest.spyOn(h.app.get(YunshengProvider), 'dial');
      try {
        const retry = await dial({ requestId });
        expect(retry.status).toBe(409);
        expect(retry.body).toMatchObject({
          code: 'CONFIG_VERSION_CONFLICT',
          fieldErrors: { confirmation: ['TELEPHONY_CONFIRMATION_CHANGED'] },
        });
        expect(JSON.stringify(retry.body)).not.toMatch(
          /13911113003|13812345679/,
        );
        expect(
          await h.adminDatabase.telephonyCall.count({
            where: { tenantId: f.tenantA.id },
          }),
        ).toBe(0);
        expect(provider).not.toHaveBeenCalled();
      } finally {
        provider.mockRestore();
      }
    },
  );
  it('locks the current personal follow-up on queue dial and preserves it until explicit completion', async () => {
    await setup();
    const task = await h.adminDatabase.recordFollowUp.create({
      data: {
        tenantId: f.tenantA.id,
        recordId: f.ownedRecord.id,
        assigneeMemberId: f.employee.memberId,
        title: '安排回访',
        dueAt: new Date(),
      },
    });
    const target = { followUpId: task.id, followUpVersion: task.version };
    expect((await dial({ followUpId: task.id })).status).toBe(400);
    expect((await dial({ followUpVersion: task.version })).status).toBe(400);
    expect(
      (await dial({ ...target, followUpVersion: task.version + 1 })).status,
    ).toBe(409);
    const requestId = randomUUID();
    expect((await dial({ ...target, requestId })).status).toBe(201);
    const current = await h.adminDatabase.recordFollowUp.findUniqueOrThrow({
      where: { id: task.id },
    });
    expect(current).toMatchObject({ status: 'OPEN', version: task.version });
    await h.adminDatabase.recordFollowUp.update({
      where: { id: task.id },
      data: {
        assigneeMemberId: f.otherEmployee.memberId,
        version: { increment: 1 },
      },
    });
    expect(
      (await dial({ ...target, followUpVersion: task.version + 1 })).status,
    ).toBe(409);
    // A network retry still returns the first confirmed dial without placing a second call.
    expect((await dial({ ...target, requestId })).status).toBe(201);
    await h.adminDatabase.recordFollowUp.update({
      where: { id: task.id },
      data: {
        assigneeMemberId: f.employee.memberId,
        version: { increment: 1 },
      },
    });
    await h.adminDatabase.objectPermission.create({
      data: {
        tenantId: f.tenantA.id,
        objectId: f.object.id,
        subjectType: 'MEMBER',
        subjectMemberId: f.employee.memberId,
        canRead: true,
        canCreate: false,
        canUpdate: false,
        canDelete: false,
        readScope: 'OWN',
        updateScope: 'NONE',
      },
    });
    expect(
      (await dial({ ...target, followUpVersion: task.version + 2 })).status,
    ).toBe(403);
    expect(
      await h.adminDatabase.telephonyCall.count({
        where: { tenantId: f.tenantA.id },
      }),
    ).toBe(1);
  });

  it('checks confirmation on the initial POST and normalizes equivalent phone prefixes', async () => {
    await setup();
    const stale = await dial({
      confirmation: {
        mode: 'MOCK',
        callerPhone: '13911113002',
        calleePhone: '13812345679',
      },
    });
    expect(stale.status).toBe(409);
    expect(
      await h.adminDatabase.telephonyCall.count({
        where: { tenantId: f.tenantA.id },
      }),
    ).toBe(0);
    expect(
      (
        await dial({
          confirmation: {
            mode: 'MOCK',
            callerPhone: '+8613911113002',
            calleePhone: '+8613812345678',
          },
        })
      ).status,
    ).toBe(201);
  });
  it('returns a persisted request before comparing confirmation with changed settings or numbers', async () => {
    await setup();
    const requestId = randomUUID();
    const original = await dial({ requestId });
    expect(original.status).toBe(201);
    await assignPlan(h, f, f.tenantA.id, null);
    await configureLine(h, f, 'YUNSHENG');
    await h.adminDatabase.telephonyMemberBinding.update({
      where: {
        tenantId_memberId: {
          tenantId: f.tenantA.id,
          memberId: f.employee.memberId,
        },
      },
      data: { seatId: 'seat-2', phone: '13911113003' },
    });
    await h.adminDatabase.record.update({
      where: { id: f.ownedRecord.id },
      data: { data: { name: '客户', reviewCode: '13812345679' } },
    });
    const retry = await dial({ requestId });
    expect(retry.status).toBe(201);
    expect(retry.body).toEqual(original.body);
    // Turning the service off keeps the call log reachable.
    expect(
      (await get(`${base()}/runtime`, f.employee.cookie)).body,
    ).toMatchObject({
      enabled: false,
      hasHistory: true,
      reason: 'NOT_ENABLED',
    });
  });
  it('blocks cross tenant, other-owned, hidden fields, disabled members and archived objects', async () => {
    await setup();
    expect((await dial({}, f.tenantBAdmin.cookie)).status).toBe(403);
    expect((await dial({ recordId: f.otherRecord.id })).status).toBe(404);
    expect((await dial({ fieldKey: 'secret' })).status).toBe(403);
    await h.adminDatabase.tenantMember.update({
      where: { id: f.employee.memberId },
      data: { status: 'DISABLED' },
    });
    expect((await dial()).status).toBe(403);
    await h.adminDatabase.objectDefinition.update({
      where: { id: f.object.id },
      data: { status: 'ARCHIVED' },
    });
    expect((await dial({}, f.admin.cookie)).status).toBe(409);
  });
  it('keeps live disabled, returns runtime allowed fields and never calls network', async () => {
    await setup('YUNSHENG');
    const runtime = await get(
      `${base()}/runtime?objectCode=leads&recordId=${f.ownedRecord.id}`,
      f.employee.cookie,
    );
    expect(runtime.status).toBe(200);
    expect(runtime.body).toMatchObject({
      available: false,
      reason: 'PLATFORM_NOT_READY',
      fields: [
        { fieldKey: 'name', label: '姓名' },
        { fieldKey: 'reviewCode', label: '审核编号' },
      ],
    });
    expect((await dial()).status).toBe(503);
    expect(outbound).not.toHaveBeenCalled();
    expect(
      await h.adminDatabase.telephonyCall.findMany({
        where: { tenantId: f.tenantA.id },
      }),
    ).toHaveLength(0);
  });
  it('restricts global history to own calls and redacts record metadata after read permission revocation', async () => {
    await setup();
    const call = await dial();
    const recordingUrl = 'https://audio.example.com/previous-call.mp3';
    await h.adminDatabase.telephonyCall.update({
      where: { id: json(call).id },
      data: { recordingUrl },
    });
    const path = `${base()}/calls/${json(call).id}`;
    expect((await get(path, f.employee.cookie)).body).toMatchObject({
      recordingUrl,
    });
    expect(
      json(await get(`${base()}/calls`, f.otherEmployee.cookie)).total,
    ).toBe(0);
    await h.adminDatabase.record.update({
      where: { id: f.ownedRecord.id },
      data: { ownerMemberId: f.otherEmployee.memberId },
    });
    expect((await get(path)).body).toMatchObject({ recordingUrl });
    const detail = await get(path, f.employee.cookie);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      recordId: null,
      objectCode: null,
      fieldKey: null,
      calleePhone: null,
      recordingUrl: null,
      recordTitle: null,
    });
  });
  it('rejects callbacks without independent authentication and preserves ordinary origin checks', async () => {
    await setup();
    const hook = '/api/v1/telephony/hooks';
    expect(
      (await request(h.app.getHttpServer()).post(hook).send({})).status,
    ).toBe(401);
    expect(
      (
        await request(h.app.getHttpServer())
          .post(hook)
          .set('Authorization', 'Bearer wrong')
          .send({})
      ).status,
    ).toBe(401);
    expect(
      (
        await request(h.app.getHttpServer())
          .patch(`${base()}/settings`)
          .set('Cookie', f.admin.cookie)
          .send({ version: 1 })
      ).status,
    ).toBe(403);
  });
  async function acceptedCall(overrides: object = {}) {
    return h.adminDatabase.telephonyCall.create({
      data: {
        tenantId: f.tenantA.id,
        actorMemberId: f.employee.memberId,
        requestId: randomUUID(),
        objectId: f.object.id,
        objectCode: 'leads',
        recordId: f.ownedRecord.id,
        fieldKey: 'reviewCode',
        mode: 'YUNSHENG',
        status: 'ACCEPTED',
        callerPhone: '13911113002',
        calleePhone: '13812345678',
        seatId: '13911113002',
        providerBindId: randomUUID(),
        ...overrides,
      },
    });
  }
  const callback = (bindId: string, overrides: object = {}) =>
    request(h.app.getHttpServer())
      .post('/api/v1/telephony/hooks')
      .set('Authorization', `Bearer ${hookToken}`)
      .send({
        bindId,
        telA: '13911113002',
        telB: '+8613812345678',
        telX: '17100000000',
        startTime: '2026-10-30 12:00:00',
        endTime: '2026-10-30 12:01:00',
        duration: 60,
        finishStatus: 1,
        notifyData: '',
        preRecordUrl: '',
        ...overrides,
      });
  const post = (path: string, body: object) =>
    request(h.app.getHttpServer())
      .post(base() + path)
      .set('Cookie', f.employee.cookie)
      .set('Origin', origin)
      .send(body);
  it('counts only current-line visible record fields and scopes recent calls even for admins', async () => {
    await setup();
    const counts = () =>
      post('/call-counts', {
        objectCode: 'leads',
        recordIds: [f.ownedRecord.id, f.otherRecord.id, randomUUID()],
      });
    await h.adminDatabase.record.update({
      where: { id: f.otherRecord.id },
      data: { data: { name: '他人', reviewCode: '13812345678' } },
    });
    await acceptedCall({
      mode: 'MOCK',
      status: 'CONNECTED',
      recordId: f.otherRecord.id,
      actorMemberId: f.otherEmployee.memberId,
    });
    await acceptedCall({ status: 'CONNECTED' });
    await acceptedCall({
      mode: 'MOCK',
      status: 'CONNECTED',
      calleePhone: '13812345679',
    });
    await dial().expect(201);
    expect((await counts()).body).toEqual([
      { recordId: f.ownedRecord.id, fieldKey: 'reviewCode', count: 1 },
    ]);
    expect(
      json(await get(base() + '/calls?mine=true&mode=MOCK&limit=5')).total,
    ).toBe(0);
    await h.adminDatabase.record.update({
      where: { id: f.ownedRecord.id },
      data: { ownerMemberId: f.otherEmployee.memberId },
    });
    expect((await counts()).body).toEqual([]);
    // Both attempts remain in the caller's history after a number change,
    // with both customers' details redacted after ownership is transferred.
    const redacted = { recordId: null, calleePhone: null, recordTitle: null };
    expect(
      json(
        await get(
          base() + '/calls?mine=true&mode=MOCK&limit=5',
          f.employee.cookie,
        ),
      ).items,
    ).toMatchObject([redacted, redacted]);
    await post('/call-counts', {
      objectCode: 'leads',
      recordIds: [f.ownedRecord.id, f.ownedRecord.id],
    }).expect(400);
  });

  it('filters before pagination and export by latest visible call or confirmed history', async () => {
    await setup('YUNSHENG');
    const list = (status: string, cookie = f.employee.cookie) =>
      get(`${records()}?callStatus=${status}&limit=1`, cookie).expect(200);
    expect((await list('NEVER_DIALED')).body).toMatchObject({
      total: 1,
      items: [
        {
          id: f.ownedRecord.id,
          lastCallStatus: 'NEVER_DIALED',
          lastCallAt: null,
        },
      ],
    });
    const createdAt = new Date('2026-11-20T10:00:00Z');
    const call = await acceptedCall({ status: 'ENDED', createdAt });
    expect(json(await list('PENDING')).total).toBe(1);
    expect(json(await list('NEVER_CONNECTED')).total).toBe(0);
    await h.adminDatabase.telephonyCall.update({
      where: { id: call.id },
      data: { status: 'NOT_CONNECTED' },
    });
    expect(json(await list('NEVER_CONNECTED')).total).toBe(1);
    await acceptedCall({
      status: 'CONNECTED',
      createdAt: new Date('2026-11-20T09:00:00Z'),
    });
    await acceptedCall({ status: 'CONNECTED', mode: 'MOCK' });
    await acceptedCall({ status: 'CONNECTED', calleePhone: '13812345679' });
    await acceptedCall({
      status: 'CONNECTED',
      manual: true,
      objectId: null,
      objectCode: null,
      recordId: null,
      fieldKey: null,
    });
    await h.adminDatabase.record.update({
      where: { id: f.otherRecord.id },
      data: { data: { name: '他人线索', reviewCode: '13812345678' } },
    });
    await acceptedCall({ status: 'CONNECTED', recordId: f.otherRecord.id });
    expect(json(await list('NEVER_CONNECTED')).total).toBe(0);
    expect(json(await list('CONNECTED')).total).toBe(0);
    expect(json(await list('CONNECTED', f.admin.cookie)).items[0].id).toBe(
      f.otherRecord.id,
    );
    expect((await list('NOT_CONNECTED', f.admin.cookie)).body).toMatchObject({
      total: 1,
      items: [
        {
          id: f.ownedRecord.id,
          lastCallStatus: 'NOT_CONNECTED',
          lastCallAt: createdAt.toISOString(),
        },
      ],
    });
    const csv = await get(
      `${records()}/export?callStatus=NOT_CONNECTED`,
    ).expect(200);
    expect(csv.text).toContain('客户');
    expect(csv.text).not.toContain('他人线索');
  });

  it('separates simulated and real outcomes, scopes team reports, and only offers the latest missed number', async () => {
    await setup();
    const row = (hour: number, calleePhone: string, status: string) => ({
      id: randomUUID(),
      tenantId: f.tenantA.id,
      actorMemberId: f.employee.memberId,
      manual: true,
      mode: 'YUNSHENG',
      requestId: randomUUID(),
      status,
      callerPhone: '13911113002',
      seatId: '13911113002',
      calleePhone,
      createdAt: new Date(Date.UTC(2026, 11, 23, hour)),
    });
    const latest = row(3, '13800000001', 'NOT_CONNECTED');
    await h.adminDatabase.telephonyCall.createMany({
      data: [
        row(1, '13800000001', 'NOT_CONNECTED'),
        latest,
        row(2, '13800000002', 'NOT_CONNECTED'),
        { ...row(4, '13800000002', 'CONNECTED'), durationSeconds: 63 },
        row(5, '13800000003', 'ACCEPTED'),
        {
          ...row(6, '13800000001', 'CONNECTED'),
          mode: 'MOCK',
          durationSeconds: 30,
        },
        {
          ...row(7, '13800000001', 'NOT_CONNECTED'),
          actorMemberId: f.otherEmployee.memberId,
        },
        {
          ...row(8, '13800000001', 'NOT_CONNECTED'),
          tenantId: f.tenantB.id,
          actorMemberId: f.tenantBAdmin.memberId,
        },
      ],
    });
    const personal = await get(
      base() + '/summary?memberId=' + f.otherEmployee.memberId,
      f.employee.cookie,
    );
    expect(personal.body).toMatchObject({
      mode: 'YUNSHENG',
      totals: {
        total: 5,
        connected: 1,
        missed: 3,
        accepted: 1,
        connectedSeconds: 63,
      },
      members: [],
    });
    const team = await get(base() + '/summary?mode=YUNSHENG');
    expect(team.body).toMatchObject({
      totals: { total: 6, missed: 4 },
      members: [
        { memberId: f.employee.memberId, total: 5 },
        { memberId: f.otherEmployee.memberId, total: 1 },
      ],
    });
    expect((await get(base() + '/summary?mode=MOCK')).body).toMatchObject({
      totals: { total: 1, connected: 1, connectedSeconds: 30 },
    });
    const path = base() + '/calls?mode=YUNSHENG&status=LAST_MISSED';
    const mine = await get(
      path + '&dateTo=2026-12-23T03:30:00Z',
      f.employee.cookie,
    );
    expect(mine.body).toMatchObject({ total: 1, items: [{ id: latest.id }] });
    expect((await get(path + '&limit=1&page=2')).body).toMatchObject({
      total: 2,
      items: [{ id: latest.id }],
    });
    expect(
      (await get(path + '&dateFrom=2026-12-23T08:30:00Z')).body,
    ).toMatchObject({ total: 0, items: [] });
    expect(
      (await get(base() + '/summary?dateFrom=2026-12-25&dateTo=2026-12-22'))
        .status,
    ).toBe(400);
  });

  it('uses company midnights through DST, weights averages, sorts and exports only authorized details', async () => {
    await setup();
    const tenantId = f.tenantA.id;
    await h.adminDatabase.tenant.update({
      where: { id: tenantId },
      data: { timezone: 'America/New_York' },
    });
    const row = (
      date: string,
      durationSeconds: number | null,
      actorMemberId = f.employee.memberId,
    ) => ({
      tenantId,
      actorMemberId,
      manual: true,
      mode: 'YUNSHENG',
      status: 'CONNECTED',
      requestId: randomUUID(),
      createdAt: new Date(date),
      durationSeconds,
      callerPhone: '13911113002',
      calleePhone: '13812345678',
      seatId: '13911113002',
      note: '  =SUM(A1,A2)',
    });
    await h.adminDatabase.telephonyCall.createMany({
      data: [
        row('2020-03-08T04:59:59.999Z', 11),
        row('2020-03-08T05:00:00Z', 30),
        row('2020-03-08T08:00:00Z', null),
        row('2020-03-08T09:00:00Z', 60),
        row('2020-03-09T03:59:59.999Z', 120, f.otherEmployee.memberId),
        row('2020-03-09T04:00:00Z', 20),
        row(new Date().toISOString(), 65),
      ],
    });
    const range = 'dateFrom=2020-03-08&dateTo=2020-03-08';
    const summary = await get(
      base() + '/summary?' + range + '&sortBy=billedMinutes&order=desc',
    ).expect(200);
    const totals = {
      total: 4,
      connected: 4,
      connectedSeconds: 210,
      avgConnectedSeconds: 70,
      billedMinutes: 4,
    };
    expect(summary.body).toMatchObject({
      timezone: 'America/New_York',
      totals,
      today: { total: 1, billedMinutes: 2 },
      thisMonth: { billedMinutes: 2 },
      members: [
        { memberId: [f.employee.memberId, f.otherEmployee.memberId].sort()[0] },
        expect.anything(),
      ],
    });
    const { trend } = summary.body as { trend: { total: number }[] };
    expect(trend).toHaveLength(7);
    expect(trend[6].total).toBe(1);
    expect(JSON.stringify(summary.body)).not.toMatch(/cost|price|amount/i);
    expect(
      (await get(base() + '/summary?dateFrom=2099-01-01&includeZero=true'))
        .body,
    ).toMatchObject({
      members: [
        { memberId: f.employee.memberId, total: 0, avgConnectedSeconds: null },
      ],
    });
    await get(base() + '/summary?sortBy=cost_per_minute').expect(400);
    const periods = base() + '/periods?' + range;
    expect((await get(periods + '&granularity=day')).body).toMatchObject({
      totals,
      items: [{ period: '2020-03-08' }, { period: '2020-03-08' }],
    });
    expect(
      (
        await get(
          periods + '&granularity=month&memberId=' + f.otherEmployee.memberId,
          f.employee.cookie,
        )
      ).body,
    ).toMatchObject({
      totals: { total: 3, avgConnectedSeconds: 45 },
      items: [{ memberId: f.employee.memberId, period: '2020-03' }],
    });
    await get(
      periods + '&granularity=day&scope=team',
      f.employee.cookie,
    ).expect(403);
    const filters =
      '?' + range + '&minDurationSeconds=30&maxDurationSeconds=45';
    expect((await get(base() + '/calls' + filters)).body).toMatchObject({
      total: 1,
      items: [{ durationSeconds: 30 }],
    });
    await get(
      base() + '/calls?minDurationSeconds=60&maxDurationSeconds=30',
    ).expect(400);
    const csv = base() + '/calls/export' + filters;
    await get(csv, f.employee.cookie).expect(403);
    const file = await get(csv)
      .expect(200)
      .expect('Content-Type', /text\/csv/);
    expect(file.text.split('\r\n')).toHaveLength(2);
    expect(file.text).toContain('"\'  =SUM(A1,A2)"');
    expect(
      await h.adminDatabase.auditLog.count({
        where: { tenantId, action: 'telephony.calls_exported' },
      }),
    ).toBe(1);
  });

  it('refuses oversized CSV without silently truncating or logging success', async () => {
    await setup();
    await h.adminDatabase.$executeRaw`
      INSERT INTO telephony_calls(tenant_id,actor_member_id,manual,mode,status,request_id,caller_phone,callee_phone,seat_id)
      SELECT ${f.tenantA.id}::uuid,${f.employee.memberId}::uuid,true,'MOCK','NOT_CONNECTED',gen_random_uuid(),'13911113002','13812345678','MOCK-13911113002'
      FROM generate_series(1,5001)`;
    await get(base() + '/calls/export?mode=MOCK&limit=1').expect(400);
    expect(
      await h.adminDatabase.auditLog.count({
        where: { tenantId: f.tenantA.id, action: 'telephony.calls_exported' },
      }),
    ).toBe(0);
  });

  it('intersects parent, membership and QA clocks across team, record history and call detail', async () => {
    await setup();
    const db = h.adminDatabase;
    const tenantId = f.tenantA.id;
    const supervisor = f.employee.memberId;
    const actorMemberId = f.otherEmployee.memberId;
    const groupPath = '/api/v1/workspaces/' + f.tenantA.code + '/member-groups';
    const empty = { leaderMemberId: null, memberIds: [] };
    const create = async (body: object) =>
      json(
        await request(h.app.getHttpServer())
          .post(groupPath)
          .set('Cookie', f.admin.cookie)
          .set('Origin', origin)
          .send({ ...empty, ...body })
          .expect(201),
      ).id;
    const grant = (canViewRecordings: boolean) => [
      { memberId: supervisor, canViewRecordings },
    ];
    const root = await create({
      name: '华东',
      telephonyManagers: grant(false),
    });
    const child = await create({
      name: '杭州',
      parentId: root,
      memberIds: [actorMemberId],
    });
    const other = await create({ name: '华南' });
    const team = (groupId = root) =>
      get(base() + '/team?mode=YUNSHENG&groupId=' + groupId, f.employee.cookie);
    const history = () =>
      get(
        base() + '/calls?objectCode=leads&recordId=' + f.ownedRecord.id,
        f.employee.cookie,
      );
    const linked = {
      actorMemberId,
      note: '质检纪要',
      recordingUrl: 'https://example.org/audio.mp3',
      status: 'CONNECTED',
    };
    const old = await acceptedCall({
      ...linked,
      createdAt: new Date('2020-01-01'),
    });
    const before = await acceptedCall(linked);
    const detail = (id: string) =>
      get(base() + '/calls/' + id, f.employee.cookie);
    await team(other).expect(403);
    await team(f.tenantB.id).expect(403);
    await detail(before.id).expect(403);
    expect((await history()).body).toMatchObject({ total: 0, items: [] });
    expect((await team()).body).toMatchObject({
      total: 1,
      items: [{ groupName: '杭州' }],
    });
    expect((await team()).text).not.toMatch(
      /纪要|audio|calleePhone|recordId|callerPhone/,
    );
    await patch(groupPath + '/' + root, {
      ...empty,
      name: '华东',
      expectedVersion: 1,
      telephonyManagers: grant(true),
    }).expect(200);
    const allowed = await acceptedCall(linked);
    const manual = await acceptedCall({
      ...linked,
      manual: true,
      fieldKey: null,
      objectId: null,
      objectCode: null,
      recordId: null,
    });
    await detail(old.id).expect(403);
    await detail(before.id).expect(403);
    await detail(manual.id).expect(403);
    expect((await detail(allowed.id)).body).toMatchObject({
      note: linked.note,
      recordingUrl: linked.recordingUrl,
      callerPhone: '139****3002',
    });
    expect((await history()).body).toMatchObject({
      total: 1,
      items: [{ id: allowed.id, note: linked.note }],
    });
    const result = await team(child).expect(200);
    expect(result.body).toMatchObject({ total: 3, totals: { total: 3 } });
    expect(result.text.match(/质检纪要/g)).toHaveLength(1);
    expect(result.text.match(/13812345678/g)).toHaveLength(1);
    expect(result.text).not.toContain('13911113002');
    await db.telephonyMemberBinding.create({
      data: {
        tenantId,
        memberId: actorMemberId,
        enabled: true,
        seatId: '13812345678',
        phone: '13812345678',
      },
    });
    const seats = await get(
      base() + '/team/seats?groupId=' + root,
      f.employee.cookie,
    ).expect(200);
    expect(seats.body).toEqual([
      {
        memberId: actorMemberId,
        displayName: (
          await db.tenantMember.findUniqueOrThrow({
            where: { id: actorMemberId },
            include: { user: true },
          })
        ).user.displayName,
        groupName: '杭州',
        maskedPhone: '138****5678',
        enabled: true,
        seatStatus: 'READY',
      },
    ]);
    await get(base() + '/members?groupId=' + root, f.employee.cookie).expect(
      403,
    );
    await acceptedCall({ note: '组外' });
    expect((await get(base() + '/members?groupId=' + root)).body).toMatchObject(
      { members: [{ memberId: actorMemberId }] },
    );
    for (const endpoint of [
      'summary?includeZero=true',
      'periods?granularity=day',
    ]) {
      const response = await get(
        base() + '/' + endpoint + '&groupId=' + root,
      ).expect(200);
      expect(response.body).toMatchObject({ totals: { total: 4 } });
      expect(response.text).not.toContain(supervisor);
    }
    expect(json(await get(base() + '/calls?groupId=' + root)).total).toBe(4);
    expect(
      (await get(base() + '/calls/export?groupId=' + root).expect(200)).text,
    ).not.toContain('组外');
    const publication = await db.objectPublication.findFirstOrThrow({
      where: { tenantId, objectId: f.object.id },
    });
    const schema = publication.configuration as unknown as {
      fields: Array<{
        id: string;
        fieldKey: string;
        label: string;
        type: 'TEXT' | 'TEXTAREA';
      }>;
    };
    const field = await db.fieldDefinition.create({
      data: {
        ...schema.fields.find((f) => f.fieldKey === 'reviewCode')!,
        tenantId,
        objectId: f.object.id,
      },
    });
    const hidden = await db.memberFieldPermission.create({
      data: {
        tenantId,
        objectId: f.object.id,
        fieldId: field.id,
        memberId: supervisor,
        access: 'HIDDEN',
      },
    });
    try {
      expect((await team().expect(200)).text).not.toMatch(
        /质检纪要|audio|calleePhone|recordId/,
      );
      await detail(allowed.id).expect(403);
      expect(json(await history()).total).toBe(0);
    } finally {
      await db.memberFieldPermission.delete({ where: { id: hidden.id } });
    }
    await detail(allowed.id).expect(200);
    await db.record.update({
      where: { id: f.ownedRecord.id },
      data: { ownerMemberId: actorMemberId },
    });
    expect((await team()).text).not.toContain(linked.note);
    await detail(allowed.id).expect(403);
    const change = async (
      expectedVersion: number,
      parentId: string,
      memberIds: string[],
    ) =>
      patch(groupPath + '/' + child, {
        ...empty,
        name: '杭州',
        expectedVersion,
        parentId,
        memberIds,
      }).expect(200);
    await change(1, other, [actorMemberId]);
    await team().expect(403);
    await change(2, root, [actorMemberId]);
    expect(json(await team()).total).toBe(0);
    await acceptedCall(linked);
    expect(json(await team()).total).toBe(1);
    await change(3, root, []);
    await team().expect(403);
    await change(4, root, [actorMemberId]);
    expect(json(await team()).total).toBe(0);
    const edge = await db.tenantMember.findUniqueOrThrow({
      where: { id: actorMemberId },
    });
    const boundary = await acceptedCall({
      ...linked,
      createdAt: edge.groupJoinedAt,
    });
    expect(json(await team()).total).toBe(0);
    await db.tenantMember.update({
      where: { id: supervisor },
      data: { groupId: child },
    });
    await db.tenantMember.update({
      where: { id: actorMemberId },
      data: {
        supervisorMemberId: supervisor,
        supervisorSince: boundary.createdAt,
      },
    });
    const overlap = await acceptedCall(linked);
    expect(json(await team()).total).toBe(2);
    await detail(boundary.id).expect(403);
    await db.record.update({
      where: { id: f.ownedRecord.id },
      data: { ownerMemberId: supervisor },
    });
    await detail(boundary.id).expect(403);
    await detail(overlap.id).expect(200);
    await patch(groupPath + '/' + root, {
      ...empty,
      name: '华东',
      expectedVersion: 2,
      telephonyManagers: grant(false),
    }).expect(200);
    await detail(overlap.id).expect(403);
    expect((await team()).text).not.toContain(linked.note);
  });

  it('limits supervisory reporting to active direct assignments and never exposes phone or CRM details', async () => {
    await setup();
    const tenantId = f.tenantA.id;
    const supervisor = f.employee.memberId;
    const report = f.otherEmployee.memberId;
    const team = (suffix = '') =>
      get(base() + '/team?mode=MOCK' + suffix, f.employee.cookie);
    const group = await h.adminDatabase.memberGroup.create({
      data: { tenantId, name: '回访小组', leaderMemberId: supervisor },
    });
    await h.adminDatabase.tenantMember.updateMany({
      where: { tenantId, id: { in: [supervisor, report] } },
      data: { groupId: group.id },
    });
    expect((await team()).status).toBe(403); // Being a leader grants no phone access.
    const since = new Date('2026-12-10T00:00:00Z');
    await h.adminDatabase.tenantMember.update({
      where: { id: report },
      data: { supervisorMemberId: supervisor, supervisorSince: since },
    });
    const indirect = await h.adminDatabase.tenantMember.create({
      data: {
        tenantId,
        userId: f.tenantBAdmin.userId,
        role: 'EMPLOYEE',
        groupId: group.id,
        supervisorMemberId: report,
        supervisorSince: since,
      },
    });
    const row = (date: string, actorMemberId = report) => ({
      tenantId,
      actorMemberId,
      manual: true,
      mode: 'MOCK',
      status: 'CONNECTED',
      requestId: randomUUID(),
      createdAt: new Date(date),
      durationSeconds: 15,
      calleePhone: '13800000001',
      callerPhone: '13911113002',
      seatId: '13911113002',
      note: '私密纪要',
      recordingUrl: 'https://example.com/private.mp3',
    });
    await h.adminDatabase.telephonyCall.createMany({
      data: [
        row('2026-12-09'),
        row('2026-12-11', indirect.id),
        row('2026-12-11', supervisor),
        row('2026-12-11'),
        {
          ...row('2026-12-12'),
          status: 'NOT_CONNECTED',
          durationSeconds: null,
        },
        { ...row('2026-12-13'), mode: 'YUNSHENG' },
      ],
    });
    expect(
      (await get(base() + '/runtime', f.employee.cookie)).body,
    ).toMatchObject({ hasDirectReports: true });
    const periods = base() + '/periods?mode=MOCK&scope=team&granularity=month';
    expect((await get(periods, f.employee.cookie)).body).toMatchObject({
      totals: { total: 2 },
      items: [{ memberId: report, period: '2026-12' }],
    });
    await get(periods + '&memberId=' + indirect.id, f.employee.cookie).expect(
      403,
    );
    expect((await team('&minDurationSeconds=30')).body).toMatchObject({
      totals: { total: 2 },
      total: 0,
      items: [],
    });
    const scoped = await team('&status=CONNECTED');
    expect(scoped.status).toBe(200);
    expect(scoped.body).toMatchObject({
      totals: { total: 2, connectedSeconds: 15, missed: 1 },
      members: [{ memberId: report, since: since.toISOString(), total: 2 }],
      total: 1,
    });
    expect(json(scoped).items).toEqual([
      {
        memberId: report,
        createdAt: new Date('2026-12-11').toISOString(),
        groupName: '回访小组',
        billedMinutes: 1,
        status: 'CONNECTED',
        durationSeconds: 15,
      },
    ]);
    expect((await team('&dateFrom=2026-12-12')).body).toMatchObject({
      totals: { total: 1, missed: 1 },
    });
    expect((await team('&memberId=' + indirect.id)).status).toBe(403);
    expect((await team('&memberId=' + f.tenantBAdmin.memberId)).status).toBe(
      403,
    );
    expect(
      (await get(base() + '/calls?memberId=' + report, f.employee.cookie)).body,
    ).toMatchObject({ total: 1, items: [{ actorMemberId: supervisor }] });
    await h.adminDatabase.tenantMember.update({
      where: { id: report },
      data: { supervisorMemberId: null, supervisorSince: null },
    });
    expect((await team()).status).toBe(403);
    expect(
      (await get(base() + '/runtime', f.employee.cookie)).body,
    ).toMatchObject({ hasDirectReports: false });
  });

  const authorizeChange = (version = 1, allowPhoneChange = true) =>
    patch(base() + '/members/' + f.employee.memberId, {
      version,
      enabled: true,
      allowPhoneChange,
      allowManual: true,
      phone: '13911113002',
    });
  const changeTarget = { mode: 'MOCK', version: 2, phone: '13812340111' };
  const requestSeatCode = () => post('/my-seat/verification', changeTarget);
  const confirmSeat = (code = '123456', input: object = changeTarget) =>
    patch(base() + '/my-seat/phone', { ...input, code }, f.employee.cookie);

  it('changes only the authorized seat, never the login number, and rejects stale dial confirmations', async () => {
    await setup();
    const account = () =>
      h.adminDatabase.user.findUniqueOrThrow({
        where: { id: f.employee.userId },
        select: { phone: true, phoneVerifiedAt: true },
      });
    const original = await account();
    expect(
      (await post('/my-seat/verification', { ...changeTarget, version: 1 }))
        .status,
    ).toBe(403);
    expect((await authorizeChange()).body).toMatchObject({
      allowPhoneChange: true,
    });
    expect((await confirmSeat()).status).toBe(400);
    expect((await requestSeatCode()).status).toBe(202);
    expect((await requestSeatCode()).status).toBe(429);
    expect(
      (await confirmSeat('123456', { ...changeTarget, phone: '13812340112' }))
        .status,
    ).toBe(400);
    expect((await confirmSeat('000001')).status).toBe(400);
    expect((await confirmSeat()).body).toMatchObject({
      version: 3,
      enabled: true,
      allowManual: true,
      phone: changeTarget.phone,
      seatStatus: 'READY',
    });
    expect((await confirmSeat()).status).toBe(409);
    expect(
      (await get(base() + '/runtime', f.employee.cookie)).body,
    ).toMatchObject({
      callerPhone: changeTarget.phone,
      seat: { version: 3, status: 'READY' },
    });
    expect(await account()).toEqual(original);
    expect((await dial()).status).toBe(409);
    expect(
      (
        await dial({
          confirmation: {
            mode: 'MOCK',
            callerPhone: changeTarget.phone,
            calleePhone: '13812345678',
          },
        })
      ).status,
    ).toBe(201);
  });

  it('rejects a previously issued code after the administrator revokes and restores the permission', async () => {
    await setup();
    expect((await authorizeChange()).status).toBe(200);
    expect((await requestSeatCode()).status).toBe(202);
    expect((await authorizeChange(2, false)).status).toBe(200);
    expect(
      (await confirmSeat('123456', { ...changeTarget, version: 3 })).status,
    ).toBe(403);
    expect((await authorizeChange(3, true)).status).toBe(200);
    expect(
      (await confirmSeat('123456', { ...changeTarget, version: 4 })).status,
    ).toBe(400);
  });

  it('keeps the current seat after a supplier refusal, and a consumed code cannot re-provision it', async () => {
    await setup();
    expect((await authorizeChange()).status).toBe(200);
    expect((await requestSeatCode()).status).toBe(202);
    const ensure = jest
      .spyOn(h.app.get(TelephonySeats), 'ensure')
      .mockRejectedValueOnce(new YunshengError('号码未开通'));
    try {
      expect((await confirmSeat()).body).toMatchObject({
        fieldErrors: { seat: ['TELEPHONY_SEAT_FAILED'] },
      });
      expect((await confirmSeat()).status).toBe(400);
      expect(ensure).toHaveBeenCalledTimes(1);
      expect(
        (await get(base() + '/runtime', f.employee.cookie)).body,
      ).toMatchObject({
        callerPhone: '13911113002',
        available: true,
        seat: { status: 'READY', version: 2 },
      });
    } finally {
      ensure.mockRestore();
    }
  });

  it('keeps an admin revocation that arrives while a verified replacement is provisioning', async () => {
    await setup();
    expect((await authorizeChange()).status).toBe(200);
    expect((await requestSeatCode()).status).toBe(202);
    const ensure = jest
      .spyOn(h.app.get(TelephonySeats), 'ensure')
      .mockImplementationOnce(async () => {
        expect((await authorizeChange(2, false)).status).toBe(200);
        return { seatId: 'MOCK-' + changeTarget.phone, callbackNumber: null };
      });
    try {
      expect((await confirmSeat()).status).toBe(409);
      expect(
        (await get(base() + '/runtime', f.employee.cookie)).body,
      ).toMatchObject({
        callerPhone: '13911113002',
        seat: { version: 3, allowPhoneChange: false },
      });
    } finally {
      ensure.mockRestore();
    }
  });

  it('invalidates a first seat approval if the member leaves and returns while provisioning', async () => {
    await setup();
    const memberId = f.otherEmployee.memberId;
    const path = `/api/v1/workspaces/${f.tenantA.code}/members/${memberId}`;
    const ensure = jest
      .spyOn(h.app.get(TelephonySeats), 'ensure')
      .mockImplementationOnce(async () => {
        await request(h.app.getHttpServer())
          .post(path + '/offboarding')
          .set('Origin', origin)
          .set('Cookie', f.admin.cookie)
          .send({ recipientMemberId: f.admin.memberId })
          .expect(201);
        await patch(path, { status: 'ACTIVE' }).expect(200);
        return { seatId: 'MOCK-13911113003', callbackNumber: null };
      });
    try {
      await patch(base() + '/members/' + memberId, {
        version: 0,
        enabled: true,
        phone: '13911113003',
      }).expect(409);
      expect(ensure).toHaveBeenCalledTimes(1);
      expect(
        await h.adminDatabase.telephonyMemberBinding.count({
          where: { tenantId: f.tenantA.id, memberId },
        }),
      ).toBe(0);
    } finally {
      ensure.mockRestore();
    }
  });

  it.each(['success', 'partial', 'revoked'])(
    'live self provision: %s',
    async (outcome) => {
      await setup('YUNSHENG');
      await authorizeChange().expect(200);
      const config = h.app.get(ConfigService);
      config.set('TELEPHONY_LIVE_ENABLED', 'true');
      const delivery = jest
        .spyOn(h.app.get(AuthService), 'seatDelivery', 'get')
        .mockReturnValue('SMS');
      const provider = h.app.get(YunshengProvider);
      const add = jest.spyOn(provider, 'addUser').mockResolvedValue(undefined);
      const callback = jest
        .spyOn(provider, 'useCallback')
        .mockResolvedValue(undefined);
      const number = jest
        .spyOn(provider, 'ensureCallbackNumber')
        .mockImplementation(async () => {
          if (outcome === 'partial') throw new YunshengError('小号不足');
          if (outcome === 'revoked')
            await authorizeChange(2, false).expect(200);
          return '01012345678';
        });
      try {
        const target = {
          ...changeTarget,
          mode: 'YUNSHENG',
          phone:
            outcome === 'partial'
              ? '13812340113'
              : outcome === 'revoked'
                ? '13812340114'
                : '13812340115',
        };
        await post('/my-seat/verification', target).expect(202);
        const response = await confirmSeat('123456', target);
        const phones = await h.adminDatabase.telephonyVerifiedPhone.findMany({
          where: { tenantId: f.tenantA.id, memberId: f.employee.memberId },
          select: { phone: true },
        });
        expect(phones).toEqual(
          outcome === 'success' ? [{ phone: target.phone }] : [],
        );
        expect(add).toHaveBeenCalledTimes(1);
        expect(number).toHaveBeenCalledTimes(1);
        expect(response.status).toBe(
          outcome === 'success' ? 200 : outcome === 'partial' ? 400 : 409,
        );
        expect(
          await h.adminDatabase.telephonySeatProvision.count({
            where: { tenantId: f.tenantA.id, seatId: target.phone },
          }),
        ).toBe(outcome === 'revoked' ? 0 : 1);
        expect(
          await h.adminDatabase.telephonyMemberBinding.findFirst({
            where: { tenantId: f.tenantA.id, memberId: f.employee.memberId },
          }),
        ).toMatchObject({
          phone: outcome === 'success' ? target.phone : '13911113002',
          callbackNumber:
            outcome === 'success'
              ? '01012345678'
              : VERIFIED_CALLBACK.callbackNumber,
          allowPhoneChange: outcome !== 'revoked',
        });
      } finally {
        for (const spy of [delivery, add, callback, number]) spy.mockRestore();
        config.set('TELEPHONY_LIVE_ENABLED', 'false');
      }
    },
  );

  it('limits verified shortcuts to this member and account and enforces RLS for other employees', async () => {
    await setup('YUNSHENG');
    const config = h.app.get(ConfigService);
    config.set('TELEPHONY_LIVE_ENABLED', 'true');
    const ensure = jest
      .spyOn(h.app.get(TelephonySeats), 'ensure')
      .mockImplementation((_line, _current, _member, phone) =>
        Promise.resolve({
          seatId: phone,
          callbackNumber: '01012345678',
        }),
      );
    const history = () =>
      get(base() + '/my-seat/verified-phones', f.employee.cookie);
    const rows = (userId: string, tenantId = f.tenantA.id) =>
      h.runtimeDatabase.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id',${tenantId},true),set_config('app.user_id',${userId},true)`;
        return tx.telephonyVerifiedPhone.count();
      });
    try {
      const save = (phone: string, version: number) =>
        patch(base() + '/members/' + f.employee.memberId, {
          version,
          phone,
          enabled: true,
          allowPhoneChange: true,
          allowManual: true,
        });
      await save('13812340116', 1).expect(200);
      await save('13812340117', 2).expect(200);
      expect((await history()).body).toEqual(['13812340116']);
      expect(await rows(f.employee.userId)).toBe(2);
      expect(await rows(f.admin.userId)).toBe(2);
      expect(await rows(f.otherEmployee.userId)).toBe(0);
      expect(await rows(f.admin.userId, f.tenantB.id)).toBe(0);
      await h.adminDatabase.telephonyVerifiedPhone.updateMany({
        where: { tenantId: f.tenantA.id },
        data: { accountRef: '0'.repeat(64) },
      });
      expect((await history()).body).toEqual([]);
    } finally {
      ensure.mockRestore();
      config.set('TELEPHONY_LIVE_ENABLED', 'false');
    }
  });

  it('denies direct provision without permission or a matching verification', async () => {
    await setup('YUNSHENG');
    const attempt = () =>
      h.runtimeDatabase.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id',${f.tenantA.id},true),set_config('app.user_id',${f.employee.userId},true)`;
        return tx.$queryRaw`SELECT current_user AS role, telephony_note_provision(${f.employee.memberId}::uuid,${changeTarget.phone}) AS ok`;
      });
    expect(await attempt()).toEqual([{ role: 'crm_app', ok: false }]);
    await authorizeChange().expect(200);
    expect(await attempt()).toEqual([{ role: 'crm_app', ok: false }]);
  });

  it('cannot use development verification codes to bind a live line', async () => {
    await setup('YUNSHENG');
    expect((await authorizeChange()).status).toBe(200);
    expect(
      (
        await post('/my-seat/verification', {
          ...changeTarget,
          mode: 'YUNSHENG',
        })
      ).status,
    ).toBe(503);
  });

  it('allows manual calls without configured fields and revokes access when the seat is turned off', async () => {
    await setup();
    const seat = base() + '/members/' + f.employee.memberId;
    const phone = '13911113002';
    const dialInput = {
      requestId: randomUUID(),
      confirmation: {
        mode: 'MOCK',
        callerPhone: phone,
        calleePhone: '13812345678',
      },
    };
    expect(
      (await patch(base() + '/settings', { version: 1, phoneFields: [] }))
        .status,
    ).toBe(200);
    expect(
      (
        await patch(seat, {
          version: 1,
          enabled: true,
          allowManual: true,
          phone,
        })
      ).status,
    ).toBe(200);
    expect((await dial()).status).toBe(403);
    const manual = await post('/calls/manual', dialInput);
    expect(manual.body).toMatchObject({
      status: 'CONNECTED',
      manual: true,
      unlinked: true,
    });
    expect(
      (
        await post('/calls/manual', {
          ...dialInput,
          confirmation: {
            ...dialInput.confirmation,
            calleePhone: '13911112222',
          },
        })
      ).status,
    ).toBe(409);
    expect(
      (await patch(seat, { version: 2, enabled: false, phone })).body,
    ).toMatchObject({ allowManual: false });
    expect(
      (await patch(seat, { version: 3, enabled: true, phone })).body,
    ).toMatchObject({ allowManual: false });
    expect(
      (await post('/calls/manual', { ...dialInput, requestId: randomUUID() }))
        .status,
    ).toBe(403);
    expect(
      (await get(base() + '/calls/' + json(manual).id, f.employee.cookie)).body,
    ).toMatchObject({ unlinked: true });
  });
  it.each([true, false])(
    'links manual calls once (callback first: %s) without counting notes as calls',
    async (callbackFirst) => {
      await setup('YUNSHENG');
      const confirmation = {
        mode: 'YUNSHENG',
        callerPhone: '13911113002',
        calleePhone: '13812345678',
      };
      const body = { requestId: randomUUID(), confirmation };
      const target = {
        objectCode: 'leads',
        recordId: f.ownedRecord.id,
        fieldKey: 'reviewCode',
      };
      expect((await post('/calls/manual', body)).status).toBe(403);
      expect(
        (await post('/matches', { phone: confirmation.calleePhone })).status,
      ).toBe(403);
      const config = h.app.get(ConfigService);
      config.set('TELEPHONY_LIVE_ENABLED', 'true');
      const spy = jest
        .spyOn(h.app.get(YunshengProvider), 'dial')
        .mockImplementation((_account, call) =>
          Promise.resolve({
            status: 'ACCEPTED',
            providerBindId: call.callId,
            failureReason: null,
          }),
        );
      try {
        const grant = await patch(base() + '/members/' + f.employee.memberId, {
          version: 1,
          enabled: true,
          allowManual: true,
          phone: confirmation.callerPhone,
        });
        expect(grant.body).toMatchObject({ allowManual: true });
        expect(
          (await post('/matches', { phone: '+86' + confirmation.calleePhone }))
            .body,
        ).toMatchObject({ items: [target] });
        expect(
          (await post('/matches', { phone: '13912345678' })).body,
        ).toMatchObject({ items: [] });
        const created = await post('/calls/manual', body);
        expect(created.body).toMatchObject({
          unlinked: true,
          manual: true,
          recordId: null,
          calleePhone: confirmation.calleePhone,
        });
        const id = json(created).id;
        const path = '/calls/' + id;
        expect((await dial()).status).toBe(409);
        expect(
          (await post('/calls/manual', { ...body, requestId: randomUUID() }))
            .status,
        ).toBe(409);
        const note = { previousNote: '', note: '下周发报价' };
        expect((await patch(base() + path + '/note', note)).status).toBe(403);
        expect(
          (await patch(base() + path + '/note', note, f.employee.cookie)).body,
        ).toMatchObject({ note: note.note });
        expect(
          (
            await patch(
              base() + path + '/note',
              { ...note, note: '覆盖' },
              f.employee.cookie,
            )
          ).status,
        ).toBe(409);
        expect(
          (await post(path + '/link', { ...target, fieldKey: 'secret' }))
            .status,
        ).toBe(403);
        await h.adminDatabase.record.update({
          where: { id: target.recordId },
          data: { data: { name: '客户', reviewCode: '13812345679' } },
        });
        expect((await post(path + '/link', target)).status).toBe(409);
        await h.adminDatabase.record.update({
          where: { id: target.recordId },
          data: { data: { name: '客户', reviewCode: '13812345678' } },
        });
        if (callbackFirst) expect((await callback(id)).status).toBe(200);
        expect((await post(path + '/link', target)).body).toMatchObject({
          ...target,
          unlinked: false,
          note: note.note,
        });
        expect((await callback(id)).status).toBe(200);
        expect((await post(path + '/link', target)).status).toBe(200);
        expect(json(await post('/calls/manual', body)).id).toBe(id);
        expect(spy).toHaveBeenCalledTimes(1);
        const saved = await h.adminDatabase.telephonyCall.findUniqueOrThrow({
          where: { id },
        });
        expect(saved.billedMinutes).toBe(1);
        expect(saved.activityId).toBeTruthy();
        expect(
          await h.adminDatabase.recordActivity.count({
            where: { recordId: target.recordId, activityType: 'CALL' },
          }),
        ).toBe(1);
      } finally {
        spy.mockRestore();
        config.set('TELEPHONY_LIVE_ENABLED', 'false');
      }
    },
  );
  it('renews FOLLOWING only on explicit NOTE sync, once per version, without doubling real-line goal counts', async () => {
    await setup('YUNSHENG');
    const id = f.ownedRecord.id;
    await h.adminDatabase.objectDefinition.update({
      where: { id: f.object.id },
      data: { poolEnabled: true, poolLifecycleEnabled: true },
    });
    const deadline = new Date(Date.now() + 3600000);
    const before = await h.adminDatabase.record.update({
      where: { id },
      data: { poolStage: 'FOLLOWING', ownershipExpiresAt: deadline },
    });
    const config = h.app.get(ConfigService);
    config.set('TELEPHONY_LIVE_ENABLED', 'true');
    const spy = jest
      .spyOn(h.app.get(YunshengProvider), 'dial')
      .mockImplementation((_account, call) =>
        Promise.resolve({
          status: 'ACCEPTED',
          providerBindId: call.callId,
          failureReason: null,
        }),
      );
    try {
      const callId = json(await dial().expect(201)).id;
      await callback(callId).expect(200);
      const note = '下周回访';
      const path = '/calls/' + callId;
      const saved = await patch(
        base() + path + '/note',
        { note, previousNote: '' },
        f.employee.cookie,
      ).expect(200);
      expect(saved.body).toMatchObject({
        protection: {
          stage: 'FOLLOWING',
          version: before.version,
          expiresAt: deadline.toISOString(),
        },
      });
      const sync = (version: number) =>
        post(path + '/follow-up', { version, note });
      await post(path + '/follow-up', {
        version: before.version,
        note: '旧纪要',
      }).expect(409);
      const results = await Promise.all([
        sync(before.version),
        sync(before.version),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const after = await h.adminDatabase.record.findUniqueOrThrow({
        where: { id },
      });
      expect(after.ownershipExpiresAt!.getTime()).toBeGreaterThan(
        deadline.getTime(),
      );
      expect(after.version).toBe(before.version + 1);
      expect(
        await h.adminDatabase.recordActivity.count({
          where: { recordId: id, activityType: 'NOTE', content: note },
        }),
      ).toBe(1);
      const goals = await h.adminDatabase
        .$queryRaw`SELECT metric,actual FROM count_member_goal_work(${f.tenantA.id}::uuid,now()-interval '1 hour',now()+interval '1 hour',ARRAY[${f.employee.memberId}::uuid]) WHERE metric IN ('calls','connectedCalls') ORDER BY metric`;
      expect(goals).toEqual([
        { metric: 'calls', actual: 1 },
        { metric: 'connectedCalls', actual: 1 },
      ]);
      await h.adminDatabase.record.update({
        where: { id },
        data: { ownershipExpiresAt: new Date(Date.now() - 1000) },
      });
      await sync(after.version).expect(409);
      await h.adminDatabase.record.update({
        where: { id },
        data: { ownerMemberId: f.otherEmployee.memberId },
      });
      await sync(after.version).expect(403);
    } finally {
      spy.mockRestore();
      config.set('TELEPHONY_LIVE_ENABLED', 'false');
    }
  });

  it('merges replayed 话单 once, adds a later recording and leaves FOLLOWING unchanged', async () => {
    await setup();
    await h.adminDatabase.objectDefinition.update({
      where: { id: f.object.id },
      data: { poolEnabled: true, poolLifecycleEnabled: true },
    });
    await h.adminDatabase.record.update({
      where: { id: f.ownedRecord.id },
      data: {
        poolStage: 'FOLLOWING',
        ownershipExpiresAt: new Date('2099-01-01T00:00:00Z'),
      },
    });
    const before = await h.adminDatabase.record.findUniqueOrThrow({
      where: { id: f.ownedRecord.id },
    });
    const call = await acceptedCall();
    const responses = await Promise.all([
      callback(call.providerBindId!),
      callback(call.providerBindId!),
    ]);
    expect(responses.map((entry) => entry.status)).toEqual([200, 200]);
    expect(responses[0].body).toEqual({ code: 200, message: 'success' });
    // A later push cannot change the outcome, but may bring the recording.
    expect((await callback(call.providerBindId!, { duration: 0 })).status).toBe(
      200,
    );
    expect(
      (
        await callback(call.providerBindId!, {
          preRecordUrl: 'https://audio.example.com/call.mp3',
        })
      ).status,
    ).toBe(200);
    const saved = await h.adminDatabase.telephonyCall.findUniqueOrThrow({
      where: { id: call.id },
    });
    expect(saved).toMatchObject({
      status: 'CONNECTED',
      recordingUrl: 'https://audio.example.com/call.mp3',
      durationSeconds: 60,
    });
    const activities = await h.adminDatabase.recordActivity.findMany({
      where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
    });
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({
      activityType: 'CALL',
      resultKey: 'CONNECTED',
      actorMemberId: f.employee.memberId,
    });
    expect(JSON.stringify(activities)).not.toMatch(
      /13812345678|13911113002|audio.example/,
    );
    expect(
      await h.adminDatabase.record.findUnique({
        where: { id: f.ownedRecord.id },
      }),
    ).toEqual(before);
  });
  it('preserves a numeric binding over HTTP and requires an existing binding for a UUID-only push', async () => {
    await setup();
    const bindId = '1987654321098765432';
    const call = await acceptedCall({ providerBindId: bindId });
    await callback(bindId, { bindId: null }).expect(400);
    await callback(bindId, {
      bindId: null,
      notifyData: call.id,
      telB: '13899999999',
    }).expect(403);
    await request(h.app.getHttpServer())
      .post('/api/v1/telephony/hooks')
      .type('json')
      .set('Authorization', `Bearer ${hookToken}`)
      .send(
        `{"bindId":${bindId},"duration":61,"telA":"13911113002","telB":"13812345678"}`,
      )
      .expect(200);
    await callback(bindId, { bindId: undefined, notifyData: call.id }).expect(
      200,
    );
    expect(
      await h.adminDatabase.telephonyCall.findUniqueOrThrow({
        where: { id: call.id },
      }),
    ).toMatchObject({
      providerBindId: bindId,
      billedMinutes: 2,
      durationSeconds: 61,
    });
    const unbound = await acceptedCall({
      status: 'UNKNOWN',
      providerBindId: null,
    });
    await callback(bindId, { bindId: null, notifyData: unbound.id }).expect(
      400,
    );
    await callback(bindId, { notifyData: unbound.id }).expect(403);
    await h.adminDatabase.telephonyCall.update({
      where: { id: unbound.id },
      data: { providerBindId: 'second' },
    });
    await callback(bindId, {
      bindId: null,
      notifyData: unbound.id,
      duration: 0,
    }).expect(200);
    expect(
      await h.adminDatabase.telephonyCall.findUniqueOrThrow({
        where: { id: unbound.id },
      }),
    ).toMatchObject({
      providerBindId: 'second',
      status: 'NOT_CONNECTED',
      billedMinutes: 0,
    });
  });
  it('authenticates the platform credential and validates callback binding, phones and payload', async () => {
    await setup();
    const call = await acceptedCall();
    expect((await callback('unknown')).status).toBe(404);
    expect(
      (await callback(call.providerBindId!, { telB: '13899999999' })).status,
    ).toBe(403);
    expect(
      (await callback(call.providerBindId!, { telA: '13911113009' })).status,
    ).toBe(403);
    expect((await callback(call.providerBindId!, { telA: 'abc' })).status).toBe(
      400,
    );
    expect(
      (await callback(call.providerBindId!, { duration: undefined })).status,
    ).toBe(400);
    expect(
      (await callback(call.providerBindId!, { duration: -1 })).status,
    ).toBe(400);
    expect(
      (
        await callback(call.providerBindId!, {
          startTime: '2026-10-30 12:02:00',
          endTime: '2026-10-30 12:01:00',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(h.app.getHttpServer())
          .post('/api/v1/telephony/hooks')
          .set('Authorization', `Bearer ${hookToken}x`)
          .send({})
      ).status,
    ).toBe(401);
    expect(
      await h.adminDatabase.recordActivity.count({
        where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
      }),
    ).toBe(0);
  });
  it('accepts authoritative outcomes after member disable and record access revocation without leaking protected metadata', async () => {
    await setup();
    const call = await acceptedCall();
    await h.adminDatabase.tenantMember.update({
      where: { id: f.employee.memberId },
      data: { status: 'DISABLED' },
    });
    await h.adminDatabase.objectDefinition.update({
      where: { id: f.object.id },
      data: { status: 'ARCHIVED' },
    });
    expect((await callback(call.providerBindId!)).status).toBe(200);
    expect(
      await h.adminDatabase.recordActivity.count({
        where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
      }),
    ).toBe(1);
    const response = await get(`${base()}/calls/${call.id}`);
    expect(response.body).toMatchObject({
      status: 'CONNECTED',
      recordId: null,
      calleePhone: null,
      recordTitle: null,
    });
  });
  it('protects the same open target including UNKNOWN and preserves database tenant isolation', async () => {
    await setup();
    const first = await acceptedCall({ status: 'UNKNOWN' });
    expect((await dial()).status).toBe(409);
    await expect(acceptedCall()).rejects.toThrow();
    await expect(
      acceptedCall({ calleePhone: '13812345679' }),
    ).resolves.toMatchObject({ status: 'ACCEPTED' });
    expect(await h.runtimeDatabase.telephonyCall.findMany()).toEqual([]);
    const otherTenantRows = await h.runtimeDatabase.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantB.id}, true)`;
      return tx.telephonyCall.findMany({ where: { id: first.id } });
    });
    expect(otherTenantRows).toEqual([]);
    await expect(
      acceptedCall({ tenantId: f.tenantB.id, providerBindId: 'cross-tenant' }),
    ).rejects.toThrow();
  });
  it('lets one member dial two numbers concurrently and matches each callback and open field', async () => {
    await setup('YUNSHENG');
    const config = h.app.get(ConfigService);
    config.set('TELEPHONY_LIVE_ENABLED', 'true');
    const spy = jest
      .spyOn(h.app.get(YunshengProvider), 'dial')
      .mockImplementation((_account, call) =>
        Promise.resolve({
          status: 'ACCEPTED',
          providerBindId: call.callId,
          failureReason: null,
        }),
      );
    try {
      const secondNumber = '13812345679';
      await h.adminDatabase.record.update({
        where: { id: f.ownedRecord.id },
        data: { data: { name: secondNumber, reviewCode: '13812345678' } },
      });
      const [first, second] = await Promise.all([
        dial(),
        dial({
          fieldKey: 'name',
          confirmation: {
            mode: 'YUNSHENG',
            callerPhone: '13911113002',
            calleePhone: secondNumber,
          },
        }),
      ]);
      expect([first.status, second.status]).toEqual([201, 201]);
      const firstId = json(first).id;
      const secondId = json(second).id;
      expect(firstId).not.toBe(secondId);
      expect((await dial()).status).toBe(409);
      expect(spy).toHaveBeenCalledTimes(2);
      const runtime = await get(
        `${base()}/runtime?objectCode=leads&recordId=${f.ownedRecord.id}`,
        f.employee.cookie,
      );
      expect(runtime.body).toMatchObject({
        fields: expect.arrayContaining([
          expect.objectContaining({
            fieldKey: 'reviewCode',
            openCallId: firstId,
          }),
          expect.objectContaining({ fieldKey: 'name', openCallId: secondId }),
        ]) as unknown,
      });
      expect(
        (await callback(secondId, { telB: secondNumber, duration: 61 })).status,
      ).toBe(200);
      expect((await callback(firstId, { duration: 10 })).status).toBe(200);
      const calls = await h.adminDatabase.telephonyCall.findMany({
        where: { id: { in: [firstId, secondId] } },
      });
      expect(calls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: firstId,
            durationSeconds: 10,
            billedMinutes: 1,
          }),
          expect.objectContaining({
            id: secondId,
            durationSeconds: 61,
            billedMinutes: 2,
          }),
        ]),
      );
    } finally {
      spy.mockRestore();
      config.set('TELEPHONY_LIVE_ENABLED', 'false');
    }
  });
  it('uses per-record GROUP phone access and allows record history without widening global history', async () => {
    await setup();
    const groupId = randomUUID();
    await h.adminDatabase.memberGroup.create({
      data: {
        id: groupId,
        tenantId: f.tenantA.id,
        name: '电话组',
        leaderMemberId: f.employee.memberId,
      },
    });
    await h.adminDatabase.tenantMember.updateMany({
      where: { id: { in: [f.employee.memberId, f.otherEmployee.memberId] } },
      data: { groupId },
    });
    await h.adminDatabase.objectPermission.create({
      data: {
        tenantId: f.tenantA.id,
        objectId: f.object.id,
        subjectType: 'MEMBER',
        subjectMemberId: f.employee.memberId,
        canRead: true,
        canCreate: false,
        canUpdate: false,
        canDelete: false,
        readScope: 'GROUP',
        updateScope: 'NONE',
        groupFieldAccess: {
          name: 'READ_ONLY',
          reviewCode: 'HIDDEN',
          secret: 'HIDDEN',
        },
      },
    });
    await h.adminDatabase.record.update({
      where: { id: f.otherRecord.id },
      data: { data: { name: '组员', reviewCode: '13812345678' } },
    });
    expect((await dial({ recordId: f.otherRecord.id })).status).toBe(403);
    const runtime = await get(
      `${base()}/runtime?objectCode=leads&recordId=${f.otherRecord.id}`,
      f.employee.cookie,
    );
    expect(
      json(runtime).fields.map((field: { fieldKey: string }) => field.fieldKey),
    ).not.toContain('reviewCode');
    const call = await acceptedCall({
      actorMemberId: f.otherEmployee.memberId,
      recordId: f.otherRecord.id,
    });
    expect(json(await get(`${base()}/calls`, f.employee.cookie)).total).toBe(0);
    await h.adminDatabase.telephonyCall.update({
      where: { id: call.id },
      data: { mode: 'MOCK' },
    });
    const counts = () =>
      post('/call-counts', {
        objectCode: 'leads',
        recordIds: [f.otherRecord.id],
      });
    expect((await counts()).body).toEqual([]);
    const pending = () =>
      get(
        `${records()}?scope=group&callStatus=PENDING`,
        f.employee.cookie,
      ).expect(200);
    expect(json(await pending()).total).toBe(0);
    const hiddenHistory = await get(
      `${base()}/calls?objectCode=leads&recordId=${f.otherRecord.id}`,
      f.employee.cookie,
    );
    expect(json(hiddenHistory).items).toEqual([]);
    await h.adminDatabase.objectPermission.updateMany({
      where: { tenantId: f.tenantA.id, subjectMemberId: f.employee.memberId },
      data: {
        groupFieldAccess: {
          name: 'READ_ONLY',
          reviewCode: 'READ_ONLY',
          secret: 'HIDDEN',
        },
      },
    });
    expect((await counts()).body).toEqual([
      { recordId: f.otherRecord.id, fieldKey: 'reviewCode', count: 1 },
    ]);
    expect(json(await pending()).items).toMatchObject([
      { id: f.otherRecord.id, lastCallStatus: 'PENDING' },
    ]);
    const visibleHistory = await get(
      `${base()}/calls?objectCode=leads&recordId=${f.otherRecord.id}`,
      f.employee.cookie,
    );
    expect(json(visibleHistory).items[0]).toMatchObject({
      id: call.id,
      recordId: f.otherRecord.id,
      calleePhone: '13812345678',
    });
  });
  it('records an unanswered final outcome once with the existing NOT_REACHED activity vocabulary', async () => {
    await setup();
    const call = await acceptedCall();
    expect(
      (await callback(call.providerBindId!, { status: '0', duration: 0 }))
        .status,
    ).toBe(200);
    expect((await callback(call.providerBindId!, { status: '1' })).status).toBe(
      200,
    );
    expect(
      await h.adminDatabase.recordActivity.findMany({
        where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
        select: { resultKey: true },
      }),
    ).toEqual([{ resultKey: 'NOT_REACHED' }]);
    expect(json(await get(`${base()}/calls/${call.id}`)).status).toBe(
      'NOT_CONNECTED',
    );
  });
  it('filters record-history phone permissions before pagination and totals', async () => {
    await setup();
    await acceptedCall({ fieldKey: 'secret', status: 'CONNECTED' });
    await acceptedCall({ fieldKey: 'secret', status: 'CONNECTED' });
    const allowed = await acceptedCall({
      fieldKey: 'reviewCode',
      status: 'CONNECTED',
    });
    const result = await get(
      `${base()}/calls?objectCode=leads&recordId=${f.ownedRecord.id}&limit=1&page=1`,
      f.employee.cookie,
    );
    expect(json(result).total).toBe(1);
    expect(json(result).items).toHaveLength(1);
    expect(json(result).items[0].id).toBe(allowed.id);
  });
  it.each([false, true])(
    'rechecks a supplier-reported missing callback number while respecting a newer seat save (%s)',
    async (reconfigured) => {
      await setup('YUNSHENG');
      const config = h.app.get(ConfigService);
      config.set('TELEPHONY_LIVE_ENABLED', 'true');
      const spy = jest
        .spyOn(h.app.get(YunshengProvider), 'dial')
        .mockImplementation(async () => {
          const where = {
            tenantId_memberId: {
              tenantId: f.tenantA.id,
              memberId: f.employee.memberId,
            },
          };
          if (reconfigured)
            await h.adminDatabase.telephonyMemberBinding.update({
              where,
              data: {
                version: { increment: 1 },
                callbackNumber: '17000000002',
              },
            });
          return {
            status: 'FAILED',
            providerBindId: null,
            failureReason: '用户未绑定中间号',
          };
        });
      try {
        expect((await dial()).body).toMatchObject({
          status: 'FAILED',
          failureReason: '用户未绑定中间号',
        });
        expect(
          (await get(`${base()}/runtime`, f.employee.cookie)).body,
        ).toMatchObject({
          available: reconfigured,
          reason: reconfigured ? null : 'MEMBER_NOT_CONFIGURED',
        });
        if (!reconfigured) expect((await dial()).status).toBe(503);
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
        config.set('TELEPHONY_LIVE_ENABLED', 'false');
      }
    },
  );
  it('persists ambiguous submission as UNKNOWN, does not retry, rejects other calls', async () => {
    await setup('YUNSHENG');
    const config = h.app.get(ConfigService);
    config.set('TELEPHONY_LIVE_ENABLED', 'true');
    let attempts = 0;
    const provider = h.app.get(YunshengProvider);
    const original = new YunshengProvider();
    const spy = jest
      .spyOn(provider, 'dial')
      .mockImplementation((account, call) =>
        original.dial(account, call, () => {
          attempts++;
          throw new Error('local test timeout');
        }),
      );
    try {
      const requestId = randomUUID();
      expect(json(await dial({ requestId })).status).toBe('UNKNOWN');
      expect(json(await dial({ requestId })).status).toBe('UNKNOWN');
      expect(attempts).toBe(1);
      expect((await dial()).status).toBe(409);
      expect(
        await h.adminDatabase.recordActivity.count({
          where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
        }),
      ).toBe(0);
    } finally {
      spy.mockRestore();
      config.set('TELEPHONY_LIVE_ENABLED', 'false');
    }
  });
  it('recovers a lost dial reply by its echoed call ID, billing concurrent retries once', async () => {
    await setup('YUNSHENG');
    const config = h.app.get(ConfigService);
    config.set('TELEPHONY_LIVE_ENABLED', 'true');
    const spy = jest
      .spyOn(h.app.get(YunshengProvider), 'dial')
      .mockResolvedValue({
        status: 'UNKNOWN',
        providerBindId: null,
        failureReason: null,
      });
    try {
      const requestId = randomUUID();
      const unknown = json(await dial({ requestId }));
      expect(unknown.status).toBe('UNKNOWN');
      const bindId = randomUUID();
      const echo = { notifyData: unknown.id };
      expect((await callback(bindId)).status).toBe(404);
      expect(
        (await callback(bindId, { ...echo, telA: '13911113004' })).status,
      ).toBe(403);
      expect(
        (await callback(bindId, { ...echo, telB: '13911113004' })).status,
      ).toBe(403);
      const replies = await Promise.all([
        callback(bindId, echo),
        callback(bindId, echo),
      ]);
      expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
      expect((await callback(bindId)).status).toBe(200);
      expect((await callback(randomUUID(), echo)).status).toBe(403);
      expect(json(await dial({ requestId }))).toMatchObject({
        id: unknown.id,
        status: 'CONNECTED',
      });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(
        await h.adminDatabase.telephonyCall.findUniqueOrThrow({
          where: { id: unknown.id },
        }),
      ).toMatchObject({ providerBindId: bindId, billedMinutes: 1 });
      expect(
        await h.adminDatabase.recordActivity.count({
          where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
        }),
      ).toBe(1);
      const months = await h.adminDatabase.telephonyTenantMonth.findMany({
        where: { tenantId: f.tenantA.id },
      });
      expect(months.map((month) => month.usedMinutes)).toEqual([1]);
    } finally {
      spy.mockRestore();
      config.set('TELEPHONY_LIVE_ENABLED', 'false');
    }
  });

  it('records a definite supplier refusal even after a second tab ended waiting', async () => {
    await setup('YUNSHENG');
    const config = h.app.get(ConfigService);
    config.set('TELEPHONY_LIVE_ENABLED', 'true');
    const spy = jest
      .spyOn(h.app.get(YunshengProvider), 'dial')
      .mockImplementation(async (_account, call) => {
        await post('/calls/' + call.callId + '/close', {}).expect(200);
        return {
          status: 'FAILED',
          providerBindId: null,
          failureReason: '线路拒绝',
        };
      });
    try {
      const response = await dial().expect(201);
      expect(response.body).toMatchObject({
        status: 'FAILED',
        failureReason: '线路拒绝',
      });
      expect(
        await h.adminDatabase.telephonyCall.findUniqueOrThrow({
          where: { id: json(response).id },
        }),
      ).toMatchObject({ billedMinutes: 0, reconcileAfter: null });
    } finally {
      spy.mockRestore();
      config.set('TELEPHONY_LIVE_ENABLED', 'false');
    }
  });
  it('keeps an early callback when the dial later times out', async () => {
    await setup('YUNSHENG');
    const config = h.app.get(ConfigService);
    config.set('TELEPHONY_LIVE_ENABLED', 'true');
    const bindId = randomUUID();
    const spy = jest
      .spyOn(h.app.get(YunshengProvider), 'dial')
      .mockImplementation(async (_account, call) => {
        await callback(bindId, { notifyData: call.callId }).expect(200);
        return { status: 'UNKNOWN', providerBindId: null, failureReason: null };
      });
    try {
      const response = await dial();
      expect(response.status).toBe(201);
      expect(json(response).status).toBe('CONNECTED');
      expect((await callback(bindId)).status).toBe(200);
    } finally {
      spy.mockRestore();
      config.set('TELEPHONY_LIVE_ENABLED', 'false');
    }
  });

  it('stops dialing a field the administrator no longer allows, keeping its history', async () => {
    await setup();
    const call = await dial();
    const settings = await get(`${base()}/settings`);
    const removed = await patch(`${base()}/settings`, {
      version: (settings.body as { version: number }).version,
      phoneFields: [{ objectCode: 'leads', fieldKeys: ['name'] }],
    });
    expect(removed.status).toBe(200);
    expect((await dial()).status).toBe(403);
    const runtime = await get(
      `${base()}/runtime?objectCode=leads&recordId=${f.ownedRecord.id}`,
      f.employee.cookie,
    );
    expect(json(runtime).fields.map((entry) => entry.fieldKey)).toEqual([
      'name',
    ]);
    // The past call stays readable: the record and its phone field still are.
    expect(
      (await get(`${base()}/calls/${json(call).id}`, f.employee.cookie)).body,
    ).toMatchObject({ recordId: f.ownedRecord.id, calleePhone: '13812345678' });
  });
  it('does not associate a second call with an already used supplier binding ID', async () => {
    await setup('YUNSHENG');
    const otherCall = await acceptedCall({
      actorMemberId: f.otherEmployee.memberId,
    });
    const config = h.app.get(ConfigService);
    config.set('TELEPHONY_LIVE_ENABLED', 'true');
    const spy = jest
      .spyOn(h.app.get(YunshengProvider), 'dial')
      .mockResolvedValue({
        status: 'ACCEPTED',
        providerBindId: otherCall.providerBindId,
        failureReason: null,
      });
    try {
      const response = await dial();
      expect(response.status).toBe(201);
      expect(json(response).status).toBe('UNKNOWN');
      const saved = await h.adminDatabase.telephonyCall.findUniqueOrThrow({
        where: { id: json(response).id },
      });
      expect(saved.providerBindId).toBeNull();
      // These members dialed the same numbers. The bind ID must still belong to its original caller.
      await callback(otherCall.providerBindId!, {
        notifyData: saved.id,
      }).expect(403);
      expect((await callback(otherCall.providerBindId!)).status).toBe(200);
      expect(
        (await get(`${base()}/calls/${json(response).id}`)).body,
      ).toMatchObject({ status: 'UNKNOWN' });
    } finally {
      spy.mockRestore();
      config.set('TELEPHONY_LIVE_ENABLED', 'false');
    }
  });
  it('reads a 话单 with no talk time as 未接通 and drops a recording that is not public HTTPS', async () => {
    await setup();
    const call = await acceptedCall();
    const response = await callback(call.providerBindId!, {
      duration: '0',
      finishStatus: 3,
      startTime: '',
      endTime: '',
      preRecordUrl: 'http://127.0.0.1/a.wav',
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ code: 200, message: 'success' });
    expect(
      await h.adminDatabase.telephonyCall.findUniqueOrThrow({
        where: { id: call.id },
      }),
    ).toMatchObject({
      status: 'NOT_CONNECTED',
      durationSeconds: 0,
      recordingUrl: null,
    });
    expect(
      await h.adminDatabase.recordActivity.findMany({
        where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
        select: { resultKey: true, content: true },
      }),
    ).toEqual([{ resultKey: 'NOT_REACHED', content: '电话外呼：未接通' }]);
  });
  it('accepts the credential in the callback URL, ignores fields the supplier adds and rejects a rotated credential', async () => {
    await setup();
    const call = await acceptedCall();
    const body = {
      bindId: call.providerBindId,
      telA: '13911113002',
      telB: '13812345678',
      telX: '17000000000',
      startTime: '2026-10-30 12:00:00',
      endTime: '2026-10-30 12:00:45',
      duration: 45,
      finishStatus: 1,
      notifyData: call.id,
      preRecordUrl: '',
      company_note: 'a field the documentation does not list',
    };
    const hook = '/api/v1/telephony/hooks';
    const old = hookToken;
    const viaQuery = await request(h.app.getHttpServer())
      .post(`${hook}?token=${encodeURIComponent(old)}`)
      .send(body);
    expect(viaQuery.status).toBe(200);
    expect(viaQuery.body).toEqual({ code: 200, message: 'success' });
    const activities = await h.adminDatabase.recordActivity.findMany({
      where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
    });
    expect(activities).toEqual([
      expect.objectContaining({
        activityType: 'CALL',
        resultKey: 'CONNECTED',
        content: '电话外呼：已接通，通话 45 秒',
      }),
    ]);
    const rotated = await request(h.app.getHttpServer())
      .post('/api/v1/platform/telephony-settings/callback-token')
      .set('Origin', origin)
      .set('Cookie', f.tenantBAdmin.cookie);
    expect(rotated.status).toBe(200);
    expect(
      (
        await request(h.app.getHttpServer())
          .post(`${hook}?token=${encodeURIComponent(old)}`)
          .send(body)
      ).status,
    ).toBe(401);
    expect(
      (
        await request(h.app.getHttpServer())
          .post('/api/v1/platform/telephony-settings/callback-token')
          .set('Origin', origin)
          .set('Cookie', f.admin.cookie)
      ).status,
    ).toBe(403);
  });
  it('still records a 话单 that arrives after the call was ended by hand', async () => {
    await setup();
    const call = await acceptedCall({ status: 'ENDED' });
    // The member is free to dial again; ENDED does not hold the open-call gate.
    expect((await dial()).status).toBe(201);
    expect((await callback(call.providerBindId!, { duration: 0 })).status).toBe(
      200,
    );
    expect(
      await h.adminDatabase.recordActivity.findMany({
        where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
        select: { resultKey: true, content: true },
      }),
    ).toEqual([{ resultKey: 'NOT_REACHED', content: '电话外呼：未接通' }]);
  });
  it('resolves a manual dial conflict after record deletion without disclosing the former target', async () => {
    await setup();
    await patch(base() + '/members/' + f.employee.memberId, {
      version: 1,
      enabled: true,
      allowManual: true,
      phone: '13911113002',
    }).expect(200);
    const call = await acceptedCall({
      createdAt: new Date(Date.now() - 600_000),
      note: 'private',
    });
    await h.adminDatabase.record.update({
      where: { id: f.ownedRecord.id },
      data: { deletedAt: new Date() },
    });
    const dialInput = {
      requestId: randomUUID(),
      confirmation: {
        mode: 'MOCK',
        callerPhone: call.callerPhone,
        calleePhone: call.calleePhone,
      },
    };
    const blocked = await post('/calls/manual', dialInput).expect(409);
    expect(blocked.body).toMatchObject({
      fieldErrors: { call: ['TELEPHONY_CALL_OPEN'], openCallId: [call.id] },
    });
    const hidden = {
      canManageCall: true,
      canAnnotate: false,
      calleePhone: null,
      recordId: null,
      recordTitle: null,
      note: null,
      recordingUrl: null,
    };
    expect(
      (await get(base() + '/calls/' + call.id, f.employee.cookie)).body,
    ).toMatchObject(hidden);
    expect(
      (await post('/calls/' + call.id + '/close', {}).expect(200)).body,
    ).toMatchObject({ ...hidden, status: 'ENDED' });
    await post('/calls/manual', dialInput).expect(201);
    await callback(call.providerBindId!, {
      preRecordUrl: 'https://audio.example.com/late.mp3',
    }).expect(200);
    expect(
      (await get(base() + '/calls/' + call.id, f.employee.cookie)).body,
    ).toMatchObject({ ...hidden, status: 'CONNECTED' });
  });

  describe('lost supplier push', () => {
    const previous = {
      providerAccountRef: VERIFIED_CALLBACK.callbackAccountRef,
    };
    const outcome = {
      duration: 65,
      beganAt: null,
      endedAt: null,
      recordingUrl: 'https://audio.example.com/recovered.mp3',
    };
    const check = (id: string, cookie = f.employee.cookie) =>
      request(h.app.getHttpServer())
        .post(base() + '/calls/' + id + '/reconcile')
        .set('Origin', origin)
        .set('Cookie', cookie);
    let detail: jest.SpiedFunction<YunshengProvider['callDetail']>;
    beforeEach(async () => {
      await setup('YUNSHENG');
      h.app.get(ConfigService).set('TELEPHONY_LIVE_ENABLED', 'true');
      detail = jest
        .spyOn(h.app.get(YunshengProvider), 'callDetail')
        .mockResolvedValue(null);
    });
    afterEach(() => {
      detail.mockRestore();
      h.app.get(ConfigService).set('TELEPHONY_LIVE_ENABLED', 'false');
    });
    it('checks authority, age, line identity and ambiguity before charging anything', async () => {
      const call = await acceptedCall({ ...previous });
      await check(call.id, f.otherEmployee.cookie).expect(403);
      await check(call.id).expect(409);
      const where = { id: call.id };
      await h.adminDatabase.telephonyCall.update({
        where,
        data: {
          createdAt: new Date(Date.now() - 300_000),
          providerAccountRef: null,
        },
      });
      await check(call.id).expect(409);
      expect(detail).not.toHaveBeenCalled();
      await h.adminDatabase.telephonyCall.update({ where, data: previous });
      await check(call.id).expect(409);
      await check(call.id, f.admin.cookie).expect(429);
      expect(detail).toHaveBeenCalledTimes(1);
      expect(
        await h.adminDatabase.telephonyCall.findUniqueOrThrow({ where }),
      ).toMatchObject({
        status: 'ACCEPTED',
        billedMinutes: 0,
        activityId: null,
      });
    });
    it('rechecks the operator after the lookup before writing a result', async () => {
      const call = await acceptedCall({
        ...previous,
        createdAt: new Date(Date.now() - 600_000),
      });
      detail.mockImplementationOnce(async () => {
        await h.adminDatabase.tenantMember.update({
          where: { id: f.employee.memberId },
          data: { status: 'DISABLED' },
        });
        return outcome;
      });
      await check(call.id).expect(403);
      expect(
        await h.adminDatabase.telephonyCall.findUniqueOrThrow({
          where: { id: call.id },
        }),
      ).toMatchObject({
        status: 'ACCEPTED',
        billedMinutes: 0,
        activityId: null,
      });
    });
    it('accepts late evidence after a manual close and never bills twice', async () => {
      const call = await acceptedCall({
        ...previous,
        createdAt: new Date(Date.now() - 600_000),
      });
      await post('/calls/' + call.id + '/close', {}).expect(200);
      detail.mockResolvedValueOnce(outcome);
      expect(
        (await check(call.id, f.admin.cookie).expect(200)).body,
      ).toMatchObject({
        status: 'CONNECTED',
        durationSeconds: 65,
        recordingUrl: outcome.recordingUrl,
      });
      await callback(call.providerBindId!, { duration: 11 }).expect(200);
      await check(call.id).expect(200);
      expect(detail).toHaveBeenCalledTimes(1);
      expect(
        await h.adminDatabase.telephonyCall.findUniqueOrThrow({
          where: { id: call.id },
        }),
      ).toMatchObject({ billedMinutes: 2, durationSeconds: 65 });
      expect(
        await h.adminDatabase.recordActivity.count({
          where: { recordId: f.ownedRecord.id },
        }),
      ).toBe(1);
      expect((await get(base() + '/settings')).body).toMatchObject({
        usage: { usedMinutes: 2 },
      });
    });
    it('keeps a callback that arrives during the network request', async () => {
      const call = await acceptedCall({
        ...previous,
        createdAt: new Date(Date.now() - 600_000),
      });
      detail.mockImplementationOnce(async () => {
        await callback(call.providerBindId!, { duration: 15 }).expect(200);
        return outcome;
      });
      expect((await check(call.id).expect(200)).body).toMatchObject({
        status: 'CONNECTED',
        durationSeconds: 15,
      });
      expect((await get(base() + '/settings')).body).toMatchObject({
        usage: { usedMinutes: 1 },
      });
    });
    it('claims due calls once, including a pending push without binding, and never redials', async () => {
      const scheduler = h.app.get(TelephonyReconciliationScheduler);
      const dialer = jest
        .spyOn(h.app.get(YunshengProvider), 'dial')
        .mockResolvedValueOnce({
          status: 'ACCEPTED',
          providerBindId: randomUUID(),
          failureReason: null,
        });
      try {
        const { id } = json(await dial().expect(201));
        const created = await h.adminDatabase.telephonyCall.findUniqueOrThrow({
          where: { id },
        });
        expect(created).toMatchObject(previous);
        expect(created.reconcileAfter).not.toBeNull();
        const due = {
          createdAt: new Date(Date.now() - 360_000),
          reconcileAfter: new Date(Date.now() - 60_000),
        };
        await h.adminDatabase.telephonyCall.update({
          where: { id },
          data: due,
        });
        const unbound = await acceptedCall({
          ...due,
          actorMemberId: f.otherEmployee.memberId,
          providerBindId: null,
          status: 'REQUESTED',
        });
        const legacy = await acceptedCall({
          ...previous,
          createdAt: due.createdAt,
          actorMemberId: f.admin.memberId,
        });
        const closed = await acceptedCall({
          ...due,
          ...previous,
          status: 'ENDED',
          createdAt: new Date(Date.now() - 3700_000),
        });
        const claimed = await h.runtimeDatabase.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantA.id}, true)`;
          return tx.$queryRaw`SELECT * FROM public.claim_telephony_reconciliation()`;
        });
        expect(claimed).toEqual([]);
        detail.mockImplementation((_account, call) =>
          Promise.resolve(call.id === id ? null : outcome),
        );
        await scheduler.sweep();
        await scheduler.sweep();
        expect(detail).toHaveBeenCalledTimes(2);
        expect(dialer).toHaveBeenCalledTimes(1);
        expect(
          await h.adminDatabase.telephonyCall.findUniqueOrThrow({
            where: { id: legacy.id },
          }),
        ).toMatchObject({
          status: 'UNKNOWN',
          reconcileAfter: null,
          billedMinutes: 0,
        });
        const pending = await get(
          base() + '/calls?status=UNKNOWN&mode=YUNSHENG',
        ).expect(200);
        expect(
          json(pending)
            .items.map((item) => item.id)
            .sort(),
        ).toEqual([id, unbound.id, legacy.id].sort());
        expect(
          await h.adminDatabase.telephonyCall.findUniqueOrThrow({
            where: { id },
          }),
        ).toMatchObject({
          status: 'UNKNOWN',
          reconcileAfter: new Date(due.createdAt.getTime() + 900_000),
          billedMinutes: 0,
        });
        expect(
          await h.adminDatabase.telephonyCall.findUniqueOrThrow({
            where: { id: unbound.id },
          }),
        ).toMatchObject({
          status: 'UNKNOWN',
          reconcileAfter: null,
          billedMinutes: 0,
        });
        expect(
          await h.adminDatabase.telephonyCall.findUniqueOrThrow({
            where: { id: closed.id },
          }),
        ).toMatchObject({
          status: 'CONNECTED',
          reconcileAfter: null,
          billedMinutes: 2,
        });
        expect(
          await h.adminDatabase.auditLog.count({
            where: {
              resourceId: closed.id,
              action: 'telephony.call_reconciled',
              actorType: 'SYSTEM',
            },
          }),
        ).toBe(1);
      } finally {
        dialer.mockRestore();
      }
    });
  });
  it('lets the caller or administrator stop waiting immediately, never another employee', async () => {
    await setup();
    const fresh = await acceptedCall({
      status: 'UNKNOWN',
      providerBindId: null,
    });
    const close = (id: string, cookie: string) =>
      request(h.app.getHttpServer())
        .post(`${base()}/calls/${id}/close`)
        .set('Origin', origin)
        .set('Cookie', cookie);
    expect((await close(fresh.id, f.otherEmployee.cookie)).status).toBe(403);
    const closed = await close(fresh.id, f.employee.cookie);
    expect(closed.status).toBe(200);
    expect(json(closed).status).toBe('ENDED');
    await close(fresh.id, f.employee.cookie).expect(200);
    expect(
      await h.adminDatabase.auditLog.count({
        where: { resourceId: fresh.id, action: 'telephony.call_closed' },
      }),
    ).toBe(1);
    expect((await dial()).status).toBe(201);
    const stuck = await acceptedCall({
      actorMemberId: f.otherEmployee.memberId,
    });
    expect(json(await close(stuck.id, f.admin.cookie)).status).toBe('ENDED');
    // Closing never writes an activity or touches the record.
    expect(
      await h.adminDatabase.recordActivity.count({
        where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
      }),
    ).toBe(0);
    await callback(stuck.providerBindId!, { duration: 0 }).expect(200);
    expect((await close(stuck.id, f.admin.cookie)).body).toMatchObject({
      status: 'NOT_CONNECTED',
      durationSeconds: 0,
    });
    expect(
      await h.adminDatabase.telephonyCall.findUniqueOrThrow({
        where: { id: stuck.id },
      }),
    ).toMatchObject({ billedMinutes: 0, status: 'NOT_CONNECTED' });
  });
  it('shows the supplier refusal reason and frees the member when the line rejects the dial', async () => {
    await setup('YUNSHENG');
    const config = h.app.get(ConfigService);
    config.set('TELEPHONY_LIVE_ENABLED', 'true');
    const spy = jest
      .spyOn(h.app.get(YunshengProvider), 'dial')
      .mockResolvedValue({
        status: 'FAILED',
        providerBindId: null,
        failureReason: '未获取到您的可用套餐，请联系管理员',
      });
    try {
      const response = await dial({
        confirmation: {
          mode: 'YUNSHENG',
          callerPhone: '13911113002',
          calleePhone: '13812345678',
        },
      });
      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        status: 'FAILED',
        failureReason: '未获取到您的可用套餐，请联系管理员',
        actorName: expect.any(String) as unknown,
      });
      expect(spy).toHaveBeenCalledWith(
        {
          appKey: TEST_APP_KEY,
          appSecret: 'platform-secret',
          origin: 'https://68.yunshengscrm.com',
        },
        {
          caller: '13911113002',
          callee: '13812345678',
          callId: json(response).id,
        },
      );
      const runtime = await get(`${base()}/runtime`, f.employee.cookie);
      expect(runtime.body).toMatchObject({ available: true, openCallId: null });
    } finally {
      spy.mockRestore();
      config.set('TELEPHONY_LIVE_ENABLED', 'false');
    }
  });
  it('keeps a call outcome when an administrator deletes its activity', async () => {
    await setup();
    const call = await acceptedCall();
    expect((await callback(call.providerBindId!)).status).toBe(200);
    const activity = await h.adminDatabase.recordActivity.findFirstOrThrow({
      where: { tenantId: f.tenantA.id, recordId: f.ownedRecord.id },
    });
    await h.runtimeDatabase.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${f.tenantA.id}, true)`;
      await tx.$executeRaw`SELECT set_config('app.user_id', ${f.admin.userId}, true)`;
      await tx.recordActivity.delete({ where: { id: activity.id } });
    });
    expect(
      await h.adminDatabase.telephonyCall.findUniqueOrThrow({
        where: { id: call.id },
      }),
    ).toMatchObject({ status: 'CONNECTED', activityId: null });
  });
});
