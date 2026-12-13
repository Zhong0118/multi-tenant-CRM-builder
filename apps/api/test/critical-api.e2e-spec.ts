import type { components } from '@crm/contracts';
import request from 'supertest';
import { MeteredFakeProvider } from '../src/modules/ai/providers/metered-fake.provider';
import { ConfigService } from '@nestjs/config';

import {
  CRITICAL_SEARCH_OWN_LEADS_MARKER,
  getFakeAiProviderCapturedToolResult,
} from '../src/modules/ai/providers/fake-ai.provider';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
  type CriticalFixture,
  type CriticalHarness,
} from './helpers/critical-fixture';

type Schemas = components['schemas'];

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseSse(text: string): SseEvent[] {
  const events: SseEvent[] = [];
  for (const block of text.split('\n\n')) {
    const lines = block.split('\n').filter(Boolean);
    if (lines.length === 0) continue;
    const eventLine = lines.find((line) => line.startsWith('event: '));
    const dataLine = lines.find((line) => line.startsWith('data: '));
    if (!eventLine || !dataLine) continue;
    events.push({
      event: eventLine.slice('event: '.length),
      data: JSON.parse(dataLine.slice('data: '.length)) as Record<
        string,
        unknown
      >,
    });
  }
  return events;
}

function capturedRecordIds(captured: unknown): string[] {
  if (!captured || typeof captured !== 'object') return [];
  const items = (captured as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) =>
    item &&
    typeof item === 'object' &&
    typeof (item as { id?: unknown }).id === 'string'
      ? [(item as { id: string }).id]
      : [],
  );
}

jest.setTimeout(180_000);

describe('Critical API E2E', () => {
  let harness: CriticalHarness;
  let fixture: CriticalFixture;

  beforeAll(async () => {
    harness = await createCriticalHarness();
  });

  beforeEach(async () => {
    fixture = await provisionCriticalFixture(harness);
  });

  afterAll(async () => {
    await closeCriticalHarness(harness);
  });

  it('rejects a valid tenant A actor from tenant B workspace data', async () => {
    const before = await harness.adminDatabase.record.count({
      where: { tenantId: fixture.tenantB.id },
    });

    await request(harness.app.getHttpServer())
      .get(
        `/api/v1/workspaces/${fixture.tenantB.code}/objects/${fixture.object.code}/records`,
      )
      .set('Cookie', fixture.employee.cookie)
      .expect(403);

    expect(
      await harness.adminDatabase.record.count({
        where: { tenantId: fixture.tenantB.id },
      }),
    ).toBe(before);
  });

  it('limits platform operators to operational events, including when they also administer the company', async () => {
    const server = harness.app.getHttpServer();
    const workspace = `/api/v1/workspaces/${fixture.tenantA.code}`;
    const platform = '/api/v1/platform';
    const tenantId = fixture.tenantA.id;
    await request(server)
      .post(`${workspace}/objects/${fixture.object.code}/records`)
      .set('Cookie', fixture.admin.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ values: { name: 'Private lead', secret: 'Private details' } })
      .expect(201);

    await request(server)
      .get(`${platform}/audit`)
      .set('Cookie', fixture.admin.cookie)
      .expect(403);
    await harness.adminDatabase.user.updateMany({
      where: {
        id: { in: [fixture.admin.userId, fixture.tenantBAdmin.userId] },
      },
      data: { isPlatformAdmin: true },
    });
    await request(server)
      .get(`${workspace}/audit`)
      .set('Cookie', fixture.tenantBAdmin.cookie)
      .expect(403);
    const company = await request(server)
      .get(`${workspace}/audit?action=record.created`)
      .set('Cookie', fixture.admin.cookie)
      .expect(200);
    expect(company.text).toContain('Private details');

    await request(server)
      .patch(`${platform}/tenants/${tenantId}/status`)
      .set('Cookie', fixture.tenantBAdmin.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ status: 'SUSPENDED', reason: 'Requested pause' })
      .expect(200);
    for (const actor of [fixture.tenantBAdmin, fixture.admin]) {
      const list = await request(server)
        .get(`${platform}/audit`)
        .query({ tenantId })
        .set('Cookie', actor.cookie)
        .expect(200);
      expect(list.text).not.toContain('Private');
      expect(list.body).toMatchObject({
        total: 1,
        items: [
          {
            action: 'platform.tenant.status_changed',
            before: { status: 'ACTIVE' },
            after: { status: 'SUSPENDED' },
            reason: 'Requested pause',
          },
        ],
      });
      const facets = await request(server)
        .get(`${platform}/audit/facets`)
        .query({ tenantId })
        .set('Cookie', actor.cookie)
        .expect(200);
      expect(facets.body).toEqual({
        actions: [{ value: 'platform.tenant.status_changed', count: 1 }],
        resourceTypes: [{ value: 'tenant', count: 1 }],
      });
      const filtered = await request(server)
        .get(`${platform}/audit`)
        .query({ tenantId, action: 'record.created' })
        .set('Cookie', actor.cookie)
        .expect(200);
      expect(filtered.body).toMatchObject({ total: 0, items: [] });
    }
  });

  it('enforces OWN scope, hidden fields, and optimistic locking on records', async () => {
    const base = `/api/v1/workspaces/${fixture.tenantA.code}/objects/${fixture.object.code}/records`;

    const created = await request(harness.app.getHttpServer())
      .post(base)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ values: { name: 'Critical lead' } })
      .expect(201);

    const record = created.body as Schemas['RecordResponseDto'];
    expect(record.values).toMatchObject({ name: 'Critical lead' });
    expect(record.values).not.toHaveProperty('secret');

    const mine = await request(harness.app.getHttpServer())
      .get(`${base}/${fixture.ownedRecord.id}`)
      .set('Cookie', fixture.employee.cookie)
      .expect(200);
    expect(
      (mine.body as Schemas['RecordResponseDto']).values,
    ).not.toHaveProperty('secret');

    const page = await request(harness.app.getHttpServer())
      .get(base)
      .set('Cookie', fixture.employee.cookie)
      .expect(200);
    const visibleIds = (
      page.body as Schemas['RecordPageResponseDto']
    ).items.map((item) => item.id);
    expect(visibleIds).toContain(fixture.ownedRecord.id);
    expect(visibleIds).toContain(record.id);
    expect(visibleIds).not.toContain(fixture.otherRecord.id);

    await request(harness.app.getHttpServer())
      .get(`${base}/${fixture.otherRecord.id}`)
      .set('Cookie', fixture.employee.cookie)
      .expect(404);

    const updated = await request(harness.app.getHttpServer())
      .patch(`${base}/${record.id}`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ version: record.version, values: { name: 'Updated lead' } })
      .expect(200);

    await request(harness.app.getHttpServer())
      .patch(`${base}/${record.id}`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ version: record.version, values: { name: 'Stale update' } })
      .expect(409);

    expect(
      (updated.body as Schemas['RecordResponseDto']).values,
    ).not.toHaveProperty('secret');
  });

  it('executes an allowed workflow transition and rejects a stale version', async () => {
    const path = `/api/v1/workspaces/${fixture.tenantA.code}/objects/${fixture.object.code}/records/${fixture.workflowRecord.id}/workflow`;

    const runtime = await request(harness.app.getHttpServer())
      .get(path)
      .set('Cookie', fixture.employee.cookie)
      .expect(200);

    const workflow = runtime.body as Schemas['RuntimeWorkflowResponseDto'];
    expect(workflow.currentState).toMatchObject({ key: 'new' });
    expect(workflow.availableTransitions).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'qualify' })]),
    );

    const executed = await request(harness.app.getHttpServer())
      .post(`${path}/transitions/qualify`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ expectedVersion: fixture.workflowRecord.version })
      .expect(201);

    expect(executed.body).toMatchObject({
      currentState: { key: 'qualified' },
      recordVersion: fixture.workflowRecord.version + 1,
    });

    const history = await request(harness.app.getHttpServer())
      .get(`${path}/history`)
      .set('Cookie', fixture.employee.cookie)
      .expect(200);
    expect((history.body as Schemas['WorkflowHistoryPageDto']).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ transitionKey: 'qualify' }),
      ]),
    );

    await request(harness.app.getHttpServer())
      .post(`${path}/transitions/reopen`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ expectedVersion: fixture.workflowRecord.version })
      .expect(409);
  });

  it('rolls back earlier action side effects when a later action is denied', async () => {
    const auditCountBefore = await harness.adminDatabase.auditLog.count({
      where: {
        tenantId: fixture.tenantA.id,
        action: { in: ['follow_up.created', 'record.transition_executed'] },
      },
    });

    const before = await harness.adminDatabase.record.findUniqueOrThrow({
      where: { id: fixture.rollbackRecord.id },
      select: {
        statusKey: true,
        version: true,
        data: true,
        ownerMemberId: true,
      },
    });

    const response = await request(harness.app.getHttpServer())
      .post(
        `/api/v1/workspaces/${fixture.tenantA.code}/objects/${fixture.rollbackObject.code}/records/${fixture.rollbackRecord.id}/workflow/transitions/close-won`,
      )
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ expectedVersion: fixture.rollbackRecord.version });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: 'ACTION_EXECUTION_FAILED' });

    expect(
      await harness.adminDatabase.recordFollowUp.count({
        where: { recordId: fixture.rollbackRecord.id },
      }),
    ).toBe(0);

    expect(
      await harness.adminDatabase.recordTransitionHistory.count({
        where: { recordId: fixture.rollbackRecord.id },
      }),
    ).toBe(0);

    const after = await harness.adminDatabase.record.findUniqueOrThrow({
      where: { id: fixture.rollbackRecord.id },
      select: {
        statusKey: true,
        version: true,
        data: true,
        ownerMemberId: true,
      },
    });
    expect(after).toEqual(before);

    expect(
      await harness.adminDatabase.auditLog.count({
        where: {
          tenantId: fixture.tenantA.id,
          action: { in: ['follow_up.created', 'record.transition_executed'] },
        },
      }),
    ).toBe(auditCountBefore);
  });

  it('rotates a pending invitation on resend and prevents joining after revocation', async () => {
    const client = request(harness.app.getHttpServer());
    const base = `/api/v1/workspaces/${fixture.tenantA.code}/invitations`;
    const headers = {
      Cookie: fixture.admin.cookie,
      Origin: 'http://localhost:3000',
    };
    const invite = await client
      .post(base)
      .set(headers)
      .send({ phone: '13911113004', role: 'EMPLOYEE' })
      .expect(201);
    const { id } = invite.body as { id: string };
    const read = () =>
      harness.adminDatabase.tenantInvitation.findUniqueOrThrow({
        where: { id },
      });
    const original = await read();
    const endpoint = `${base}/${id}`;
    await client
      .post(endpoint + '/revoke')
      .set({ ...headers, Cookie: fixture.employee.cookie })
      .expect(403);
    const resent = await client
      .post(endpoint + '/resend')
      .set(headers)
      .expect(201);
    const renewed = await read();
    expect(renewed.status).toBe('PENDING');
    expect(renewed.invitationCodeHash).not.toBe(original.invitationCodeHash);
    expect(renewed.expiresAt.getTime()).toBeGreaterThan(
      original.expiresAt.getTime(),
    );
    expect(resent.body).toEqual({
      accepted: true,
      expiresAt: renewed.expiresAt.toISOString(),
    });

    await client
      .post(endpoint + '/revoke')
      .set(headers)
      .expect(201, { accepted: true });
    await client
      .post(endpoint + '/resend')
      .set(headers)
      .expect(404);
    await client
      .post(`/api/v1/me/invitations/${id}/accept`)
      .set({ ...headers, Cookie: fixture.tenantBAdmin.cookie })
      .expect(404);
    expect((await read()).status).toBe('REVOKED');
    expect(
      await harness.adminDatabase.tenantMember.count({
        where: {
          tenantId: fixture.tenantA.id,
          userId: fixture.tenantBAdmin.userId,
        },
      }),
    ).toBe(0);
    const events = await harness.adminDatabase.auditLog.findMany({
      where: { tenantId: fixture.tenantA.id, resourceId: id },
      select: { action: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(events.map((event) => event.action)).toEqual([
      'invitation.created',
      'invitation.resent',
      'invitation.revoked',
    ]);
  });

  it('audits a declined invitation in the inviting tenant without creating a membership', async () => {
    const client = request(harness.app.getHttpServer());
    const origin = 'http://localhost:3000';
    const tenantId = fixture.tenantA.id;
    const invitee = fixture.tenantBAdmin;
    const invite = await client
      .post(`/api/v1/workspaces/${fixture.tenantA.code}/invitations`)
      .set('Cookie', fixture.admin.cookie)
      .set('Origin', origin)
      .send({ phone: '13911113004', role: 'EMPLOYEE' })
      .expect(201);
    const { id } = invite.body as { id: string };
    const endpoint = `/api/v1/me/invitations/${id}/decline`;
    await client
      .post(endpoint)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', origin)
      .expect(404);
    await client
      .post(endpoint)
      .set('Cookie', invitee.cookie)
      .set('Origin', origin)
      .expect(201, { accepted: true });
    const db = harness.adminDatabase;
    await expect(
      db.tenantInvitation.findUniqueOrThrow({ where: { id } }),
    ).resolves.toMatchObject({ status: 'DECLINED' });
    await expect(
      db.tenantMember.count({ where: { tenantId, userId: invitee.userId } }),
    ).resolves.toBe(0);
    await expect(
      db.auditLog.findMany({
        where: { resourceId: id, action: 'invitation.declined' },
        select: { tenantId: true, actorId: true },
      }),
    ).resolves.toEqual([{ tenantId, actorId: invitee.userId }]);
  });

  it('serializes accepting invitations with company roster changes under runtime RLS', async () => {
    const invitation = await request(harness.app.getHttpServer())
      .post(`/api/v1/workspaces/${fixture.tenantA.code}/invitations`)
      .set('Cookie', fixture.admin.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ phone: '13911113004', displayName: '新同事', role: 'EMPLOYEE' })
      .expect(201);
    let unlock!: () => void;
    let ready!: () => void;
    const held = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const release = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const lock = harness.adminDatabase.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${fixture.tenantA.id}, 0))::text`;
      ready();
      await release;
    });
    await held;
    const accepting = request(harness.app.getHttpServer())
      .post(
        `/api/v1/me/invitations/${(invitation.body as { id: string }).id}/accept`,
      )
      .set('Cookie', fixture.tenantBAdmin.cookie)
      .set('Origin', 'http://localhost:3000')
      .then((response) => response);
    try {
      let blocked = false;
      const deadline = Date.now() + 2000;
      while (!blocked && Date.now() < deadline) {
        const waiting = await harness.adminDatabase.$queryRaw<
          Array<{ count: number }>
        >`SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
        blocked = waiting[0].count > 0;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(blocked).toBe(true);
    } finally {
      unlock();
      await lock;
    }
    expect((await accepting).status).toBe(201);
  });

  it('onboards an invited employee and keeps company names isolated from their global account', async () => {
    const config = harness.app.get(ConfigService);
    const previousRegistration = config.get<string>(
      'PUBLIC_REGISTRATION_ENABLED',
    );
    config.set('PUBLIC_REGISTRATION_ENABLED', 'false');
    try {
      const server = harness.app.getHttpServer();
      const base = `/api/v1/workspaces/${fixture.tenantA.code}`;
      const phone = '13911113333';
      const invited = await request(server)
        .post(`${base}/invitations`)
        .set('Cookie', fixture.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ phone, displayName: '  公司张三  ', role: 'EMPLOYEE' })
        .expect(201);
      await request(server)
        .post(`${base}/invitations`)
        .set('Cookie', fixture.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ phone, displayName: '重复', role: 'EMPLOYEE' })
        .expect(409);
      const employee = request.agent(server);
      await employee
        .post('/api/v1/auth/verification-challenges')
        .set('Origin', 'http://localhost:3000')
        .send({ phone, purpose: 'REGISTER', deviceKey: 'onboarding' })
        .expect(202);
      await employee
        .post('/api/v1/auth/register')
        .set('Origin', 'http://localhost:3000')
        .send({
          phone,
          code: '123456',
          displayName: '个人姓名',
          password: 'member-test-password1',
          deviceSummary: 'Onboarding test',
        })
        .expect(201);
      const accepted = await employee
        .post(
          `/api/v1/me/invitations/${(invited.body as { id: string }).id}/accept`,
        )
        .set('Origin', 'http://localhost:3000')
        .expect(201);
      const member = await harness.adminDatabase.tenantMember.findFirstOrThrow({
        where: { tenantId: fixture.tenantA.id, user: { phone: '+86' + phone } },
      });
      expect(member.displayName).toBe('公司张三');
      expect(accepted.body).toBeDefined();
      const second = await request(server)
        .post(`/api/v1/workspaces/${fixture.tenantB.code}/invitations`)
        .set('Cookie', fixture.tenantBAdmin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ phone, displayName: '另一家公司姓名', role: 'EMPLOYEE' })
        .expect(201);
      await employee
        .post(
          `/api/v1/me/invitations/${(second.body as { id: string }).id}/accept`,
        )
        .set('Origin', 'http://localhost:3000')
        .expect(201);
      await request(server)
        .patch(`${base}/members/${member.id}/name`)
        .set('Cookie', fixture.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ displayName: '  新公司姓名  ' })
        .expect(200);
      expect(
        (
          await harness.adminDatabase.user.findUniqueOrThrow({
            where: { id: member.userId },
          })
        ).displayName,
      ).toBe('个人姓名');
      expect(
        (
          await harness.adminDatabase.tenantMember.findFirstOrThrow({
            where: { tenantId: fixture.tenantB.id, userId: member.userId },
          })
        ).displayName,
      ).toBe('另一家公司姓名');
      const list = await request(server)
        .get(`${base}/members`)
        .set('Cookie', fixture.admin.cookie)
        .expect(200);
      expect(
        (
          list.body as { items: Array<{ id: string; displayName: string }> }
        ).items.find((item) => item.id === member.id)?.displayName,
      ).toBe('新公司姓名');
      await employee
        .patch(`${base}/members/${member.id}/name`)
        .set('Origin', 'http://localhost:3000')
        .send({ displayName: '自改姓名' })
        .expect(403);
      await request(server)
        .patch(`${base}/members/${fixture.tenantBAdmin.memberId}/name`)
        .set('Cookie', fixture.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ displayName: '跨公司修改' })
        .expect(404);
      await request(server)
        .patch(`${base}/members/${member.id}/name`)
        .set('Cookie', fixture.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ displayName: '   ' })
        .expect(400);
      await request(server)
        .post(`${base}/invitations`)
        .set('Cookie', fixture.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ phone, role: 'EMPLOYEE' })
        .expect(409);
      await request(server)
        .patch(`${base}/members/${member.id}`)
        .set('Cookie', fixture.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ status: 'DISABLED' })
        .expect(200);
      await request(server)
        .post(`${base}/invitations`)
        .set('Cookie', fixture.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ phone, role: 'EMPLOYEE' })
        .expect(409);
      await request(server)
        .patch(`${base}/members/${member.id}`)
        .set('Cookie', fixture.admin.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ status: 'ACTIVE' })
        .expect(200);
    } finally {
      config.set('PUBLIC_REGISTRATION_ENABLED', previousRegistration);
    }
  });

  it('authenticates a session and revokes another active session', async () => {
    const first = request.agent(harness.app.getHttpServer());
    const second = request.agent(harness.app.getHttpServer());

    await first
      .post('/api/v1/auth/verification-challenges')
      .set('Origin', 'http://localhost:3000')
      .send({
        phone: '13911113333',
        purpose: 'REGISTER',
        deviceKey: 'critical-one',
      })
      .expect(202);

    await first
      .post('/api/v1/auth/register')
      .set('Origin', 'http://localhost:3000')
      .send({
        phone: '13911113333',
        code: '123456',
        displayName: 'Critical User',
        password: 'critical-password1',
        deviceSummary: 'Critical Browser One',
      })
      .expect(201);

    await first.get('/api/v1/me').expect(200);

    await second
      .post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:3000')
      .send({
        phone: '13911113333',
        password: 'critical-password1',
        deviceKey: 'critical-two',
        deviceSummary: 'Critical Browser Two',
      })
      .expect(200);

    const sessions = await second
      .get('/api/v1/me/sessions?kind=ACTIVE&page=1&limit=100')
      .expect(200);

    expect(sessions.body).toMatchObject({ page: 1, limit: 100, total: 2 });
    const { items } = sessions.body as Schemas['SessionPageResponseDto'];
    expect(items).toHaveLength(2);
    expect(items[0]).not.toHaveProperty('tokenHash');

    const firstSession = items.find(
      (item) => item.deviceSummary === 'Critical Browser One',
    );
    expect(firstSession).toBeDefined();

    await second
      .delete(`/api/v1/me/sessions/${firstSession!.id}`)
      .set('Origin', 'http://localhost:3000')
      .expect(200);

    await first.get('/api/v1/me').expect(401);
  });

  it('keeps long chat text and pages through the employee’s authorized records', async () => {
    const question = '查找小学英语，保留完整的要求。'.repeat(250);
    const answer = '已核对匹配范围。'.repeat(300);
    const seen: string[][] = [];
    const provider = MeteredFakeProvider.prototype;
    const mock = jest
      .spyOn(provider, 'streamTurn')
      .mockImplementationOnce(async function* ({ messages, tools }) {
        expect(messages.at(-1)?.content).toBe(question);
        const search = tools.find((tool) => tool.name === 'search_records')!;
        for (const page of [1, 2]) {
          const result = await search.execute(
            {
              objectCode: fixture.object.code,
              page,
              limit: 1,
              sort: 'recordNo',
              direction: 'asc',
            },
            'search-page-' + page,
          );
          seen.push(capturedRecordIds(result));
          expect(JSON.stringify(result)).not.toContain('hidden-owned');
        }
        yield { type: 'TEXT_DELTA', text: answer };
        yield { type: 'COMPLETED' };
      });
    try {
      const response = await request(harness.app.getHttpServer())
        .post(`/api/v1/workspaces/${fixture.tenantA.code}/ai/turns`)
        .set('Cookie', fixture.employee.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ content: question })
        .expect(200);
      const events = parseSse(response.text);
      expect(events.at(-1)?.event).toBe('turn.completed');
      expect(seen).toEqual([
        [fixture.ownedRecord.id],
        [fixture.workflowRecord.id],
      ]);
      const id = events.find((event) => event.event === 'conversation.ready')
        ?.data.conversationId;
      const history = await request(harness.app.getHttpServer())
        .get(
          `/api/v1/workspaces/${fixture.tenantA.code}/ai/conversations/${String(id)}/messages`,
        )
        .set('Cookie', fixture.employee.cookie)
        .expect(200);
      expect((history.body as Schemas['AiMessagePageDto']).items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: 'USER', content: question }),
          expect.objectContaining({ role: 'ASSISTANT', content: answer }),
        ]),
      );
    } finally {
      mock.mockRestore();
    }
  });

  it('publishes zero operations when the provider silently truncates 21 matches to 20', async () => {
    await harness.adminDatabase.record.createMany({
      data: Array.from({ length: 21 }, (_, i) => ({
        tenantId: fixture.tenantA.id,
        objectId: fixture.object.id,
        recordNo: 10 + i,
        ownerMemberId: fixture.employee.memberId,
        title: '批量上限' + i,
        data: { name: '批量上限' + i },
      })),
    });
    const provider = MeteredFakeProvider.prototype;
    const claim = '已生成 20 项提议';
    const mock = jest
      .spyOn(provider, 'streamTurn')
      .mockImplementationOnce(async function* ({ tools }) {
        const result = await tools
          .find((t) => t.name === 'search_records')!
          .execute(
            { objectCode: fixture.object.code, query: '批量上限', limit: 20 },
            'search',
          );
        expect(result).toMatchObject({ total: 21 });
        const ids = capturedRecordIds(result);
        expect(ids).toHaveLength(20);
        const write = tools.find((t) => t.name === 'propose_change')!;
        for (const id of ids)
          expect(
            await write.execute(
              {
                operationType: 'ADD_ACTIVITY_NOTE',
                objectCode: fixture.object.code,
                recordId: id,
                content: '跟进',
              },
              id,
            ),
          ).toMatchObject({ accepted: true });
        yield { type: 'TEXT_DELTA', text: claim };
        yield { type: 'COMPLETED' };
      });
    try {
      const response = await request(harness.app.getHttpServer())
        .post(`/api/v1/workspaces/${fixture.tenantA.code}/ai/turns`)
        .set('Cookie', fixture.employee.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ content: '给所有批量上限客户添加跟进备注' })
        .expect(200);
      const events = parseSse(response.text);
      expect(events.at(-1)?.event).toBe('turn.completed');
      const turnId = events.at(-1)!.data.turnId as string;
      expect(
        await harness.adminDatabase.aiOperation.count({ where: { turnId } }),
      ).toBe(0);
      expect(events.map((e) => e.event)).not.toContain('proposal.ready');
      expect(response.text).not.toContain(claim);
      const content = '共找到 21 条，单次最多处理 20 条，请缩小范围后再试。';
      expect(events).toContainEqual({
        event: 'assistant.delta',
        data: { text: content },
      });
      expect(
        await harness.adminDatabase.aiMessage.findFirstOrThrow({
          where: { turnId, role: 'ASSISTANT' },
        }),
      ).toMatchObject({
        status: 'COMPLETED',
        content,
      });
    } finally {
      mock.mockRestore();
    }
  });

  it('lets an employee search only owned leads and hides secret from the stream and captured tool result', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const response = await request(harness.app.getHttpServer())
      .post(`/api/v1/workspaces/${fixture.tenantA.code}/ai/turns`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('Accept', 'text/event-stream')
      .send({ content: `请查询 ${CRITICAL_SEARCH_OWN_LEADS_MARKER}` })
      .expect(200);

    expect(response.headers['content-type']).toMatch(/text\/event-stream/);
    const events = parseSse(response.text);
    const eventNames = events.map((event) => event.event);
    expect(eventNames).toContain('conversation.ready');
    expect(eventNames).toContain('turn.started');
    expect(eventNames).toContain('tool.started');
    expect(eventNames).toContain('tool.completed');
    expect(eventNames).toContain('turn.completed');
    expect(
      events.some(
        (event) =>
          (event.event === 'tool.started' ||
            event.event === 'tool.completed') &&
          event.data.toolName === 'search_records',
      ),
    ).toBe(true);

    const stream = response.text;
    expect(stream).not.toContain('hidden-owned');
    expect(stream).not.toContain('hidden-other');
    expect(stream).not.toContain('"secret"');
    expect(stream).not.toContain(fixture.ownedRecord.id);
    expect(stream).not.toContain(fixture.otherRecord.id);

    const captured = getFakeAiProviderCapturedToolResult();
    const ids = capturedRecordIds(captured);
    expect(ids).toContain(fixture.ownedRecord.id);
    expect(ids).not.toContain(fixture.otherRecord.id);
    expect(JSON.stringify(captured)).not.toContain('"secret"');
    expect(JSON.stringify(captured)).not.toContain('hidden-owned');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('hides another tenant and another employee from a conversation they do not own', async () => {
    const started = await request(harness.app.getHttpServer())
      .post(`/api/v1/workspaces/${fixture.tenantA.code}/ai/turns`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('Accept', 'text/event-stream')
      .send({ content: '员工 A 的私有会话标题内容' })
      .expect(200);

    const ready = parseSse(started.text).find(
      (event) => event.event === 'conversation.ready',
    );
    expect(ready).toBeDefined();
    const conversationId = ready!.data.conversationId as string;
    expect(conversationId).toEqual(expect.any(String));

    const tenantBMessages = await request(harness.app.getHttpServer())
      .get(
        `/api/v1/workspaces/${fixture.tenantA.code}/ai/conversations/${conversationId}/messages`,
      )
      .set('Cookie', fixture.tenantBAdmin.cookie);

    expect(tenantBMessages.status).toBe(403);
    expect(tenantBMessages.body).toMatchObject({ code: 'WORKSPACE_FORBIDDEN' });
    expect(JSON.stringify(tenantBMessages.body)).not.toContain(
      '员工 A 的私有会话标题内容',
    );
    expect(JSON.stringify(tenantBMessages.body)).not.toContain(conversationId);

    const tenantBList = await request(harness.app.getHttpServer())
      .get(`/api/v1/workspaces/${fixture.tenantB.code}/ai/conversations`)
      .set('Cookie', fixture.tenantBAdmin.cookie)
      .expect(200);
    expect(
      (tenantBList.body as Schemas['AiConversationPageDto']).items,
    ).toEqual([]);
    expect(JSON.stringify(tenantBList.body)).not.toContain(conversationId);
    expect(JSON.stringify(tenantBList.body)).not.toContain(
      '员工 A 的私有会话标题内容',
    );

    const otherMessages = await request(harness.app.getHttpServer())
      .get(
        `/api/v1/workspaces/${fixture.tenantA.code}/ai/conversations/${conversationId}/messages`,
      )
      .set('Cookie', fixture.otherEmployee.cookie)
      .expect(404);
    expect(otherMessages.body).toMatchObject({
      code: 'AI_CONVERSATION_NOT_FOUND',
    });
    expect(JSON.stringify(otherMessages.body)).not.toContain(
      '员工 A 的私有会话标题内容',
    );

    const otherList = await request(harness.app.getHttpServer())
      .get(`/api/v1/workspaces/${fixture.tenantA.code}/ai/conversations`)
      .set('Cookie', fixture.otherEmployee.cookie)
      .expect(200);
    expect((otherList.body as Schemas['AiConversationPageDto']).items).toEqual(
      [],
    );
    expect(JSON.stringify(otherList.body)).not.toContain(conversationId);
  });
});
