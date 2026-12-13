import type {
  AiPublicStreamEvent,
  AssistantBatchResult,
  components,
} from '@crm/contracts';
import { randomUUID } from 'node:crypto';
import { assertIsolatedTestDatabase } from './helpers/isolated-database';
import request from 'supertest';

import { AiProposalService } from '../src/modules/ai/ai-proposal.service';
import { validateProposalCandidate } from '../src/modules/ai/ai-proposal.schema';
import { parsePublishedObjectSchema } from '../src/modules/objects/published-object.service';
import type { TenantContext } from '../src/common/tenancy/tenant-context';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
  type CriticalFixture,
  type CriticalHarness,
} from './helpers/critical-fixture';

jest.setTimeout(180_000);

type Schemas = components['schemas'];
type Proposal = Schemas['AiProposalResponseDto'];
type OperationType = Proposal['operation'];

function streamEvents(text: string): AiPublicStreamEvent[] {
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const lines = block.split('\n');
      const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
      const data = lines.find((line) => line.startsWith('data: '));
      return {
        event,
        data: data ? (JSON.parse(data.slice(6)) as unknown) : null,
      } as AiPublicStreamEvent;
    });
}

function assistantMessage({ body }: { body: unknown }) {
  return (body as Schemas['AiMessagePageDto']).items.find(
    (item) => item.role === 'ASSISTANT',
  );
}

function candidate(type: OperationType, recordId: string) {
  if (type === 'UPDATE_RECORD') {
    return {
      operationType: type,
      objectCode: 'leads',
      recordId,
      values: { name: 'HTTP confirmed' },
    };
  }
  if (type === 'CREATE_FOLLOW_UP') {
    return {
      operationType: type,
      objectCode: 'leads',
      recordId,
      title: 'HTTP follow-up',
      dueAt: '2026-10-01T12:00:00Z',
    };
  }
  return {
    operationType: type,
    objectCode: 'leads',
    recordId,
    content: 'HTTP note',
  };
}

describe('AI confirmation API acceptance (isolated HTTP + DB)', () => {
  let harness: CriticalHarness;
  let fixture: CriticalFixture;
  let fixtureTenants: { tenantId: { in: string[] } };
  let proposals: AiProposalService;
  let context: TenantContext;

  beforeAll(async () => {
    assertIsolatedTestDatabase(
      process.env.TEST_DATABASE_URL,
      process.env.TEST_DATABASE_ADMIN_URL,
    );
    harness = await createCriticalHarness();
    proposals = harness.app.get(AiProposalService);
  });

  beforeEach(async () => {
    fixture = await provisionCriticalFixture(harness);
    fixtureTenants = {
      tenantId: { in: [fixture.tenantA.id, fixture.tenantB.id] },
    };
    context = {
      tenantId: fixture.tenantA.id,
      tenantCode: fixture.tenantA.code,
      memberId: fixture.employee.memberId,
      userId: fixture.employee.userId,
      role: 'EMPLOYEE',
    };
  });

  afterAll(async () => {
    if (harness) await closeCriticalHarness(harness);
  });

  async function proposal(type: OperationType = 'ADD_ACTIVITY_NOTE') {
    const turnId = randomUUID();
    const conversation = await harness.adminDatabase.aiConversation.create({
      data: {
        tenantId: context.tenantId,
        createdByMemberId: context.memberId,
        title: 'HTTP acceptance',
        lastMessageAt: new Date(),
      },
    });
    await harness.adminDatabase.aiMessage.create({
      data: {
        tenantId: context.tenantId,
        conversationId: conversation.id,
        turnId,
        role: 'USER',
        status: 'COMPLETED',
        content: 'make the change',
      },
    });
    return proposals.preview(
      context,
      turnId,
      candidate(type, fixture.ownedRecord.id),
      'make the change',
    );
  }

  it('enforces independent entitlements on direct, retried, single and batch requests', async () => {
    const db = harness.adminDatabase;
    const base = '/api/v1/workspaces/' + fixture.tenantA.code;
    const post = (
      path: string,
      body: object,
      cookie = fixture.employee.cookie,
    ) =>
      request(harness.app.getHttpServer())
        .post(base + path)
        .set('Cookie', cookie)
        .set('Origin', 'http://localhost:3000')
        .send(body);
    const pending = await proposal();
    const { turnId } = await db.aiOperation.findUniqueOrThrow({
      where: { id: pending.proposalId },
      select: { turnId: true },
    });
    const drafts =
      '/objects/leads/records/' +
      fixture.ownedRecord.id +
      '/communication-drafts';
    const generated = await post(drafts, {
      requestId: randomUUID(),
      text: '客户说下周联系',
    }).expect(201);
    const { id: draftId, note } = generated.body as {
      id: string;
      note: string;
    };
    const plan = randomUUID();
    await db.$executeRaw`INSERT INTO ai_plans (id, name, features, monthly_tokens)
      VALUES (${plan}::uuid, ${'gate-' + plan}, ARRAY['communication'], 0)`;
    try {
      await db.$executeRaw`UPDATE tenant_ai_configs SET plan_id=${plan}::uuid WHERE tenant_id=${context.tenantId}::uuid`;
      const opPath = '/ai/proposals/' + pending.proposalId;
      const retryDraft = {
        requestId: randomUUID(),
        text: '保留这次沟通的原文',
      };
      const noBudget = await post(drafts, retryDraft).expect(429);
      expect(noBudget.body).toMatchObject({
        code: 'AI_TENANT_QUOTA_EXHAUSTED',
      });
      const pendingDraft = await db.aiRecordDraft.findFirstOrThrow({
        where: { tenantId: context.tenantId, requestId: retryDraft.requestId },
      });
      expect(pendingDraft.output).toBeNull();

      for (const [path, body] of [
        [opPath + '/confirm', { idempotencyKey: randomUUID() }],
        [
          '/ai/turns/' + turnId + '/proposals/confirm',
          {
            items: [
              { proposalId: pending.proposalId, idempotencyKey: randomUUID() },
            ],
          },
        ],
        [
          '/objects/leads/filter-preview',
          {
            text: '我负责的',
            currentRule: { version: 1, match: 'all', conditions: [] },
          },
        ],
      ] as const) {
        const denied = await post(path, body).expect(403);
        expect(denied.body).toMatchObject({ code: 'AI_FEATURE_NOT_INCLUDED' });
      }
      const adminDenied = await post(
        '/ai/table-builder/preview',
        { description: '客户信息' },
        fixture.admin.cookie,
      ).expect(403);
      expect(adminDenied.body).toMatchObject({
        code: 'AI_FEATURE_NOT_INCLUDED',
      });
      const employeeDenied = await post('/ai/table-builder/preview', {
        description: '客户信息',
      }).expect(403);
      expect(employeeDenied.body).toMatchObject({
        code: 'OBJECT_ACTION_FORBIDDEN',
      });
      const initial = await post('/ai/turns', { content: '回答我' }).expect(
        200,
      );
      expect(initial.text).toContain('AI_FEATURE_NOT_INCLUDED');
      const frame = initial.text
        .split('\n\n')
        .find((block) => block.startsWith('event: turn.failed'))!;
      const failed = JSON.parse(frame.split('data: ')[1]) as { turnId: string };
      const retry = await post(
        '/ai/turns/' + failed.turnId + '/retry',
        {},
      ).expect(200);
      expect(retry.text).toContain('AI_FEATURE_NOT_INCLUDED');
      expect(
        await db.aiOperation.findUniqueOrThrow({
          where: { id: pending.proposalId },
        }),
      ).toMatchObject({ status: 'PROPOSED' });
      await post(opPath + '/reject', {}).expect(200);
      const confirmed = await post(drafts + '/' + draftId + '/confirm', {
        items: [{ itemKey: 'note', editedValue: note }],
      }).expect(200);
      expect(confirmed.body).toMatchObject({
        results: [
          expect.objectContaining({ itemKey: 'note', status: 'EXECUTED' }),
        ],
      });
      await db.$executeRaw`UPDATE ai_plans SET monthly_tokens=1000000 WHERE id=${plan}::uuid`;
      const regenerated = await post(drafts, retryDraft).expect(201);
      expect(regenerated.body).toMatchObject({
        id: pendingDraft.id,
        status: 'READY',
        text: retryDraft.text,
      });
      await db.$executeRaw`UPDATE tenant_ai_configs SET plan_id=NULL WHERE tenant_id=${context.tenantId}::uuid`;
      const denied = await post(drafts + '/' + draftId + '/confirm', {
        items: [{ itemKey: 'note', editedValue: note }],
      }).expect(403);
      expect(denied.body).toMatchObject({ code: 'AI_FEATURE_NOT_INCLUDED' });
      const records = await db.$queryRaw<
        { feature: string }[]
      >`SELECT feature FROM ai_operation_records
        WHERE tenant_id=${context.tenantId}::uuid AND source='denial'`;
      expect(new Set(records.map((row) => row.feature))).toEqual(
        new Set([
          'write_proposal',
          'assistant',
          'communication',
          'filter',
          'table_builder',
        ]),
      );
    } finally {
      await db.$executeRaw`UPDATE tenant_ai_configs SET plan_id=(SELECT default_plan_id FROM ai_platform_settings)
        WHERE tenant_id=${context.tenantId}::uuid`;
      await db.$executeRaw`DELETE FROM ai_plans WHERE id=${plan}::uuid`;
    }
  });

  it.each(['UPDATE_RECORD', 'CREATE_FOLLOW_UP', 'ADD_ACTIVITY_NOTE'] as const)(
    'creates %s through an HTTP turn and restores its safe proposal before confirmation',
    async (type) => {
      const before = await Promise.all([
        harness.adminDatabase.record.findUniqueOrThrow({
          where: { id: fixture.ownedRecord.id },
        }),
        harness.adminDatabase.recordFollowUp.count(),
        harness.adminDatabase.recordActivity.count(),
        harness.adminDatabase.auditLog.count(),
      ]);
      const base = `/api/v1/workspaces/${fixture.tenantA.code}/ai`;
      const turn = await request(harness.app.getHttpServer())
        .post(`${base}/turns`)
        .set('Cookie', fixture.employee.cookie)
        .set('Origin', 'http://localhost:3000')
        .set('Accept', 'text/event-stream')
        .send({
          content: `critical:propose-change:${type}:${fixture.ownedRecord.id}`,
        })
        .expect(200);
      expect(turn.headers['content-type']).toMatch(/text\/event-stream/);
      const events = streamEvents(turn.text);
      const ready = events.find((event) => event.event === 'proposal.ready');
      expect(ready).toBeDefined();
      expect(events.map((event) => event.event)).toContain('turn.completed');
      const view = ready!.data.batch.items[0];
      expect(view).toMatchObject({ operation: type, status: 'PROPOSED' });
      const safeStream = JSON.stringify(events);
      for (const secret of [
        'hidden-owned',
        'hidden-other',
        '"secret"',
        'provider-raw-secret',
      ]) {
        expect(safeStream).not.toContain(secret);
      }
      const preview = await request(harness.app.getHttpServer())
        .get(`${base}/proposals/${view.proposalId}`)
        .set('Cookie', fixture.employee.cookie)
        .expect(200);
      expect(preview.body).toMatchObject(view);
      const conversationId = events.find(
        (event) => event.event === 'conversation.ready',
      )!.data.conversationId;
      const history = await request(harness.app.getHttpServer())
        .get(`${base}/conversations/${conversationId}/messages`)
        .set('Cookie', fixture.employee.cookie)
        .expect(200);
      expect(JSON.stringify(history.body)).toContain(view.proposalId);
      for (const secret of [
        'hidden-owned',
        'hidden-other',
        '"secret"',
        'provider-raw-secret',
      ]) {
        expect(JSON.stringify(preview.body)).not.toContain(secret);
        expect(JSON.stringify(history.body)).not.toContain(secret);
      }
      expect(
        await Promise.all([
          harness.adminDatabase.record.findUniqueOrThrow({
            where: { id: fixture.ownedRecord.id },
          }),
          harness.adminDatabase.recordFollowUp.count(),
          harness.adminDatabase.recordActivity.count(),
          harness.adminDatabase.auditLog.count(),
        ]),
      ).toEqual(before);
      const confirmed = await request(harness.app.getHttpServer())
        .post(`${base}/proposals/${view.proposalId}/confirm`)
        .set('Cookie', fixture.employee.cookie)
        .set('Origin', 'http://localhost:3000')
        .send({ idempotencyKey: randomUUID() })
        .expect(200);
      expect(confirmed.body).toMatchObject({ status: 'EXECUTED' });
      expect((confirmed.body as Proposal).auditId).toEqual(expect.any(String));
      const operation =
        await harness.adminDatabase.aiOperation.findUniqueOrThrow({
          where: { id: view.proposalId },
        });
      expect(operation.auditId).toBe((confirmed.body as Proposal).auditId);
      const audit = await harness.adminDatabase.auditLog.findUnique({
        where: { id: operation.auditId! },
      });
      expect(audit).toMatchObject({
        after: { aiOperationId: view.proposalId },
      });
      expect(audit?.action).toBe(
        {
          UPDATE_RECORD: 'record.updated',
          CREATE_FOLLOW_UP: 'follow_up.created',
          ADD_ACTIVITY_NOTE: 'record.activity_created',
        }[type],
      );
      if (type === 'UPDATE_RECORD') {
        expect(
          await harness.adminDatabase.record.findUniqueOrThrow({
            where: { id: fixture.ownedRecord.id },
          }),
        ).toMatchObject({
          version: before[0].version + 1,
          data: { name: 'HTTP confirmed' },
        });
      } else if (type === 'CREATE_FOLLOW_UP') {
        expect(
          await harness.adminDatabase.recordFollowUp.findMany({
            where: fixtureTenants,
          }),
        ).toEqual([
          expect.objectContaining({
            tenantId: fixture.tenantA.id,
            recordId: fixture.ownedRecord.id,
            assigneeMemberId: fixture.employee.memberId,
            title: 'HTTP follow-up',
          }),
        ]);
      } else {
        expect(
          await harness.adminDatabase.recordActivity.findMany({
            where: fixtureTenants,
          }),
        ).toEqual([
          expect.objectContaining({
            tenantId: fixture.tenantA.id,
            recordId: fixture.ownedRecord.id,
            actorMemberId: fixture.employee.memberId,
            activityType: 'NOTE',
            content: 'HTTP note',
          }),
        ]);
      }
      expect(await harness.adminDatabase.auditLog.count()).toBe(before[3] + 1);
    },
  );

  it('redacts a reassigned Follow-up result for the original employee while the new assignee can list it', async () => {
    const base = `/api/v1/workspaces/${fixture.tenantA.code}/ai`;
    const turn = await request(harness.app.getHttpServer())
      .post(`${base}/turns`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('Accept', 'text/event-stream')
      .send({
        content: `critical:propose-change:CREATE_FOLLOW_UP:${fixture.ownedRecord.id}`,
      })
      .expect(200);
    const events = streamEvents(turn.text);
    const proposalReady = events.find((e) => e.event === 'proposal.ready');
    const conversationReady = events.find(
      (e) => e.event === 'conversation.ready',
    );
    expect(proposalReady).toBeTruthy();
    expect(conversationReady).toBeTruthy();
    const proposalView = proposalReady!.data.batch.items[0];
    const { conversationId } = conversationReady!.data;

    const confirmed = await request(harness.app.getHttpServer())
      .post(`${base}/proposals/${proposalView.proposalId}/confirm`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ idempotencyKey: randomUUID() })
      .expect(200);
    const { auditId, result } = confirmed.body as Proposal;
    expect(confirmed.body).toMatchObject({
      status: 'EXECUTED',
      result: {
        objectCode: 'leads',
        recordId: fixture.ownedRecord.id,
      },
    });
    expect(auditId).toEqual(expect.any(String));
    const followUpId = result?.followUpId;
    if (typeof followUpId !== 'string' || !followUpId) {
      throw new Error('Expected a follow-up ID in the confirmed proposal');
    }

    await harness.adminDatabase.objectPermission.createMany({
      data: [
        {
          tenantId: context.tenantId,
          objectId: fixture.object.id,
          subjectType: 'MEMBER',
          subjectMemberId: fixture.admin.memberId,
          canCreate: true,
          canRead: true,
          canUpdate: true,
          readScope: 'ALL',
          updateScope: 'ALL',
        },
        {
          tenantId: context.tenantId,
          objectId: fixture.object.id,
          subjectType: 'MEMBER',
          subjectMemberId: fixture.otherEmployee.memberId,
          canCreate: true,
          canRead: true,
          canUpdate: true,
          readScope: 'ALL',
          updateScope: 'ALL',
        },
      ],
    });

    await request(harness.app.getHttpServer())
      .patch(
        `/api/v1/workspaces/${fixture.tenantA.code}/follow-ups/${followUpId}`,
      )
      .set('Cookie', fixture.admin.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({
        assigneeMemberId: fixture.otherEmployee.memberId,
        version: 1,
      })
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          id: followUpId,
          assigneeMemberId: fixture.otherEmployee.memberId,
          version: 2,
        });
      });

    const employeeProposal = await request(harness.app.getHttpServer())
      .get(`${base}/proposals/${proposalView.proposalId}`)
      .set('Cookie', fixture.employee.cookie)
      .expect(200);
    expect(employeeProposal.body).toMatchObject({
      status: 'EXECUTED',
      auditId,
      result: null,
      changes: [],
    });

    const history = await request(harness.app.getHttpServer())
      .get(`${base}/conversations/${conversationId}/messages`)
      .set('Cookie', fixture.employee.cookie)
      .expect(200);
    const assistant = assistantMessage(history);
    expect(assistant?.proposal).toMatchObject({
      status: 'EXECUTED',
      auditId,
      result: null,
      changes: [],
    });

    expect(assistant?.batch?.items).toEqual([assistant?.proposal]);
    expect(assistant?.batch?.coverage).toBeUndefined();

    await request(harness.app.getHttpServer())
      .get(`/api/v1/workspaces/${fixture.tenantA.code}/follow-ups`)
      .set('Cookie', fixture.otherEmployee.cookie)
      .expect(200)
      .expect(({ body }) => {
        expect((body as Schemas['FollowUpPageDto']).items).toEqual([
          expect.objectContaining({
            id: followUpId,
            assigneeMemberId: fixture.otherEmployee.memberId,
            recordId: fixture.ownedRecord.id,
          }),
        ]);
      });
  });

  it('does not replay an earlier proposal on a later ordinary HTTP turn in the same conversation', async () => {
    const base = `/api/v1/workspaces/${fixture.tenantA.code}/ai`;
    const first = await request(harness.app.getHttpServer())
      .post(`${base}/turns`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('Accept', 'text/event-stream')
      .send({
        content: `critical:propose-change:ADD_ACTIVITY_NOTE:${fixture.ownedRecord.id}`,
      })
      .expect(200);
    const conversationId = streamEvents(first.text).find(
      (event) => event.event === 'conversation.ready',
    )!.data.conversationId;
    expect(first.text).toContain('event: proposal.ready');
    const second = await request(harness.app.getHttpServer())
      .post(`${base}/turns`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('Accept', 'text/event-stream')
      .send({ conversationId, content: '谢谢，请解释一下建议。' })
      .expect(200);
    expect(second.text).toContain('event: turn.completed');
    expect(second.text).not.toContain('event: proposal.ready');
    expect(
      await harness.adminDatabase.aiOperation.count({ where: fixtureTenants }),
    ).toBe(1);
    expect(
      await harness.adminDatabase.recordActivity.count({
        where: fixtureTenants,
      }),
    ).toBe(0);
    expect(
      await harness.adminDatabase.auditLog.count({ where: fixtureTenants }),
    ).toBe(0);
  });

  it('rejects an HTTP proposal without writing any business data', async () => {
    const view = await proposal('ADD_ACTIVITY_NOTE');
    const base = `/api/v1/workspaces/${fixture.tenantA.code}/ai/proposals/${view.proposalId}`;
    const before = await Promise.all([
      harness.adminDatabase.record.findUniqueOrThrow({
        where: { id: fixture.ownedRecord.id },
      }),
      harness.adminDatabase.recordActivity.count(),
      harness.adminDatabase.auditLog.count(),
    ]);
    const rejected = await request(harness.app.getHttpServer())
      .post(`${base}/reject`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .expect(200);
    expect(rejected.body).toMatchObject({ status: 'REJECTED', auditId: null });
    const rejectedAgain = await request(harness.app.getHttpServer())
      .post(`${base}/reject`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .expect(200);
    expect(rejectedAgain.body).toEqual(rejected.body);
    await request(harness.app.getHttpServer())
      .post(`${base}/confirm`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ idempotencyKey: randomUUID() })
      .expect(200)
      .expect(({ body }) => expect(body).toHaveProperty('status', 'REJECTED'));
    expect(
      await Promise.all([
        harness.adminDatabase.record.findUniqueOrThrow({
          where: { id: fixture.ownedRecord.id },
        }),
        harness.adminDatabase.recordActivity.count(),
        harness.adminDatabase.auditLog.count(),
      ]),
    ).toEqual(before);
  });

  it('denies a published ordinary READ_ONLY field after candidate schema validation, without a proposal or leak', async () => {
    const publication =
      await harness.adminDatabase.objectDefinition.findUniqueOrThrow({
        where: { id: fixture.object.id },
        include: { activePublication: true },
      });
    const published = parsePublishedObjectSchema(
      publication.activePublication!.configuration,
    );
    expect(published.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fieldKey: 'reviewCode',
          type: 'TEXT',
          required: false,
          isSystem: false,
        }),
      ]),
    );
    expect(published.employeeAccess.fields.reviewCode).toBe('READ_ONLY');
    expect(
      validateProposalCandidate({
        operationType: 'UPDATE_RECORD',
        objectCode: 'leads',
        recordId: fixture.ownedRecord.id,
        values: { reviewCode: 'changed' },
      }),
    ).toMatchObject({ values: { reviewCode: 'changed' } });
    const before = await harness.adminDatabase.record.findUniqueOrThrow({
      where: { id: fixture.ownedRecord.id },
    });
    expect(before.data).toMatchObject({ reviewCode: 'initial-review-code' });
    const turn = await request(harness.app.getHttpServer())
      .post(`/api/v1/workspaces/${fixture.tenantA.code}/ai/turns`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('Accept', 'text/event-stream')
      .send({
        content: `critical:propose-change:UPDATE_RECORD:${fixture.ownedRecord.id}:READ_ONLY`,
      })
      .expect(200);
    expect(turn.text).toMatch(/event: turn\.(failed|completed)/);
    expect(turn.text).not.toContain('event: proposal.ready');
    expect(turn.text).not.toContain('initial-review-code');
    expect(turn.text).not.toContain('hidden-owned');
    expect(turn.text).not.toContain('"secret"');
    expect(
      await harness.adminDatabase.aiOperation.count({ where: fixtureTenants }),
    ).toBe(0);
    expect(
      await harness.adminDatabase.auditLog.count({ where: fixtureTenants }),
    ).toBe(0);
    expect(
      await harness.adminDatabase.record.findUniqueOrThrow({
        where: { id: fixture.ownedRecord.id },
      }),
    ).toEqual(before);
  });

  it('denies hidden fields and another owner through HTTP turn before proposal creation', async () => {
    const base = `/api/v1/workspaces/${fixture.tenantA.code}/ai`;
    const cases = [
      `critical:propose-change:UPDATE_RECORD:${fixture.ownedRecord.id}:HIDDEN`,
      `critical:propose-change:UPDATE_RECORD:${fixture.otherRecord.id}`,
    ];
    for (const content of cases) {
      const turn = await request(harness.app.getHttpServer())
        .post(`${base}/turns`)
        .set('Cookie', fixture.employee.cookie)
        .set('Origin', 'http://localhost:3000')
        .set('Accept', 'text/event-stream')
        .send({ content })
        .expect(200);
      expect(turn.text).toMatch(/event: turn\.(failed|completed)/);
      expect(turn.text).not.toContain('event: proposal.ready');
      expect(turn.text).not.toContain('hidden-owned');
      expect(turn.text).not.toContain('hidden-other');
      expect(turn.text).not.toContain('内部备注');
      expect(turn.text).not.toContain('"secret"');
    }
    expect(
      await harness.adminDatabase.aiOperation.count({ where: fixtureTenants }),
    ).toBe(0);
    expect(
      await harness.adminDatabase.auditLog.count({ where: fixtureTenants }),
    ).toBe(0);
    expect(
      await harness.adminDatabase.record.findUniqueOrThrow({
        where: { id: fixture.ownedRecord.id },
      }),
    ).toMatchObject({ version: fixture.ownedRecord.version });
  });

  it('does not publish a provider raw failure code or secrets in the HTTP SSE', async () => {
    const response = await request(harness.app.getHttpServer())
      .post(`/api/v1/workspaces/${fixture.tenantA.code}/ai/turns`)
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .set('Accept', 'text/event-stream')
      .send({ content: 'critical:provider-secret-failure' })
      .expect(200);
    expect(response.text).toContain('turn.failed');
    expect(response.text).toContain('AI_TURN_FAILED');
    expect(response.text).not.toContain('provider-raw-secret');
    expect(response.text).not.toContain('hidden-owned');
  });

  it('uses a non-BYPASSRLS runtime role and FORCE RLS on AI persistence tables', async () => {
    const role = await harness.runtimeDatabase.$queryRaw<
      Array<{ rolname: string; rolbypassrls: boolean }>
    >`
      SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual([{ rolname: 'crm_app', rolbypassrls: false }]);
    const tables = await harness.runtimeDatabase.$queryRaw<
      Array<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>
    >`
      SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
        AND relname IN ('ai_conversations', 'ai_messages', 'ai_operations')`;
    expect(tables).toHaveLength(3);
    expect(tables.map(({ relname }) => relname).sort()).toEqual([
      'ai_conversations',
      'ai_messages',
      'ai_operations',
    ]);
    expect(
      tables.every(
        ({ relrowsecurity, relforcerowsecurity }) =>
          relrowsecurity && relforcerowsecurity,
      ),
    ).toBe(true);
  });

  it.each(['UPDATE_RECORD', 'CREATE_FOLLOW_UP', 'ADD_ACTIVITY_NOTE'] as const)(
    'runs %s through HTTP preview status and confirm, with no write before confirm',
    async (type) => {
      const before = await Promise.all([
        harness.adminDatabase.record.findUniqueOrThrow({
          where: { id: fixture.ownedRecord.id },
        }),
        harness.adminDatabase.recordFollowUp.count(),
        harness.adminDatabase.recordActivity.count(),
        harness.adminDatabase.auditLog.count(),
      ]);
      const view = await proposal(type);
      const base = `/api/v1/workspaces/${fixture.tenantA.code}/ai/proposals/${view.proposalId}`;

      const preview = await request(harness.app.getHttpServer())
        .get(base)
        .set('Cookie', fixture.employee.cookie)
        .expect(200);
      expect(preview.body).toMatchObject({
        proposalId: view.proposalId,
        status: 'PROPOSED',
      });
      // Supertest connects to IPv4. The fixture must still own that listener for confirm.
      expect(new URL(await harness.app.getUrl()).hostname).toBe('127.0.0.1');
      expect(
        await Promise.all([
          harness.adminDatabase.record.findUniqueOrThrow({
            where: { id: fixture.ownedRecord.id },
          }),
          harness.adminDatabase.recordFollowUp.count(),
          harness.adminDatabase.recordActivity.count(),
          harness.adminDatabase.auditLog.count(),
        ]),
      ).toEqual(before);

      const confirmed = await request(harness.app.getHttpServer())
        .post(`${base}/confirm`)
        .set('Cookie', fixture.employee.cookie)
        .set('Origin', 'http://localhost:3000')
        .set('X-Request-Id', randomUUID())
        .send({ idempotencyKey: randomUUID() })
        .expect(200);
      expect(confirmed.body).toMatchObject({
        proposalId: view.proposalId,
        status: 'EXECUTED',
      });
      expect((confirmed.body as Proposal).auditId).toEqual(expect.any(String));
      const operation =
        await harness.adminDatabase.aiOperation.findUniqueOrThrow({
          where: { id: view.proposalId },
        });
      expect(operation.status).toBe('EXECUTED');
      expect(operation.auditId).toBe((confirmed.body as Proposal).auditId);
      expect(
        await harness.adminDatabase.auditLog.findUnique({
          where: { id: operation.auditId! },
        }),
      ).toMatchObject({
        id: operation.auditId,
        after: { aiOperationId: view.proposalId },
      });
    },
  );

  it('denies cross-tenant and different-member HTTP reads/confirms without mutation', async () => {
    const view = await proposal('UPDATE_RECORD');
    const path = `/api/v1/workspaces/${fixture.tenantA.code}/ai/proposals/${view.proposalId}`;
    await request(harness.app.getHttpServer())
      .get(
        `/api/v1/workspaces/${fixture.tenantA.code}/ai/proposals/${view.proposalId}`,
      )
      .set('Cookie', fixture.otherEmployee.cookie)
      .expect(404);
    await request(harness.app.getHttpServer())
      .post(`${path}/confirm`)
      .set('Cookie', fixture.otherEmployee.cookie)
      .send({ idempotencyKey: randomUUID() })
      .expect(403);
    await request(harness.app.getHttpServer())
      .get(
        `/api/v1/workspaces/${fixture.tenantB.code}/ai/proposals/${view.proposalId}`,
      )
      .set('Cookie', fixture.tenantBAdmin.cookie)
      .expect(404);
    expect(
      await harness.adminDatabase.aiOperation.findUniqueOrThrow({
        where: { id: view.proposalId },
      }),
    ).toMatchObject({ status: 'PROPOSED', auditId: null });
  });

  it('redacts a saved proposal and conversation history when record read access is revoked', async () => {
    const view = await proposal('UPDATE_RECORD');
    const operation = await harness.adminDatabase.aiOperation.findUniqueOrThrow(
      {
        where: { id: view.proposalId },
      },
    );
    if (!operation.conversationId || !operation.turnId)
      throw new Error('Expected a chat proposal');
    await harness.adminDatabase.aiMessage.create({
      data: {
        tenantId: context.tenantId,
        conversationId: operation.conversationId,
        turnId: operation.turnId,
        role: 'ASSISTANT',
        status: 'COMPLETED',
        content: '已生成建议',
      },
    });
    await harness.adminDatabase.objectPermission.create({
      data: {
        tenantId: context.tenantId,
        objectId: fixture.object.id,
        subjectType: 'MEMBER',
        subjectMemberId: context.memberId,
        canRead: false,
        canUpdate: false,
        readScope: 'NONE',
        updateScope: 'NONE',
      },
    });
    const stored = await harness.adminDatabase.aiOperation.findUniqueOrThrow({
      where: { id: view.proposalId },
    });
    expect(JSON.stringify(stored.displayChangesJson)).toContain(
      '员工自己的线索',
    );
    expect(stored.displayChangesJson).toMatchObject({ titleFieldKey: 'name' });
    const route = `/api/v1/workspaces/${fixture.tenantA.code}/ai`;
    const get = await request(harness.app.getHttpServer())
      .get(`${route}/proposals/${view.proposalId}`)
      .set('Cookie', fixture.employee.cookie)
      .expect(200);
    expect(get.body).toMatchObject({
      status: 'PROPOSED',
      targetSummary: '',
      changes: [],
      result: null,
    });
    const history = await request(harness.app.getHttpServer())
      .get(`${route}/conversations/${operation.conversationId}/messages`)
      .set('Cookie', fixture.employee.cookie)
      .expect(200);
    const assistant = assistantMessage(history);
    expect(assistant?.proposal).toMatchObject({
      targetSummary: '',
      changes: [],
      result: null,
    });
    expect(
      JSON.stringify(get.body) + JSON.stringify(assistant?.proposal),
    ).not.toContain('员工自己的线索');
  });

  it('redacts persisted field-level failure feedback on GET and history after permission revocation', async () => {
    const view = await proposal('UPDATE_RECORD');
    const operation = await harness.adminDatabase.aiOperation.findUniqueOrThrow(
      { where: { id: view.proposalId } },
    );
    if (!operation.conversationId || !operation.turnId)
      throw new Error('Expected a chat proposal');
    await harness.adminDatabase.aiMessage.create({
      data: {
        tenantId: context.tenantId,
        conversationId: operation.conversationId,
        turnId: operation.turnId,
        role: 'ASSISTANT',
        status: 'COMPLETED',
        content: '已生成建议',
      },
    });
    await harness.adminDatabase.aiOperation.update({
      where: { id: view.proposalId },
      data: {
        status: 'FAILED',
        failureCode: 'FIELD_INVALID',
        displayChangesJson: {
          ...(operation.displayChangesJson as object),
          failureFieldCodes: { name: 'FIELD_INVALID' },
        },
      },
    });
    const base = `/api/v1/workspaces/${fixture.tenantA.code}/ai`;
    const get = () =>
      request(harness.app.getHttpServer())
        .get(`${base}/proposals/${view.proposalId}`)
        .set('Cookie', fixture.employee.cookie)
        .expect(200);
    const history = () =>
      request(harness.app.getHttpServer())
        .get(`${base}/conversations/${operation.conversationId}/messages`)
        .set('Cookie', fixture.employee.cookie)
        .expect(200);
    const replay = await request(harness.app.getHttpServer())
      .post(base + '/turns/' + operation.turnId + '/proposals/confirm')
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({
        items: [{ proposalId: view.proposalId, idempotencyKey: randomUUID() }],
      })
      .expect(200);
    expect((replay.body as AssistantBatchResult).items[0].message).toBe(
      '姓名：字段值格式不正确。',
    );
    expect(((await get()).body as Proposal).fieldErrors).toEqual({
      name: ['姓名：字段值格式不正确。'],
    });
    expect(assistantMessage(await history())?.proposal?.fieldErrors).toEqual({
      name: ['姓名：字段值格式不正确。'],
    });
    await harness.adminDatabase.objectPermission.create({
      data: {
        tenantId: context.tenantId,
        objectId: fixture.object.id,
        subjectType: 'MEMBER',
        subjectMemberId: context.memberId,
        canRead: true,
        canUpdate: false,
        readScope: 'OWN',
        updateScope: 'NONE',
      },
    });
    expect(((await get()).body as Proposal).fieldErrors).toEqual({});
    expect(assistantMessage(await history())?.proposal?.fieldErrors).toEqual(
      {},
    );
    expect(
      (
        await harness.adminDatabase.aiOperation.findUniqueOrThrow({
          where: { id: view.proposalId },
        })
      ).status,
    ).toBe('FAILED');
  });

  it('rechecks permission, record version, and expiry at HTTP confirm', async () => {
    const permission = await proposal('UPDATE_RECORD');
    await harness.adminDatabase.objectPermission.create({
      data: {
        tenantId: context.tenantId,
        objectId: fixture.object.id,
        subjectType: 'MEMBER',
        subjectMemberId: context.memberId,
        canRead: true,
        canUpdate: false,
        readScope: 'OWN',
        updateScope: 'NONE',
      },
    });
    await request(harness.app.getHttpServer())
      .post(
        `/api/v1/workspaces/${fixture.tenantA.code}/ai/proposals/${permission.proposalId}/confirm`,
      )
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ idempotencyKey: randomUUID() })
      .expect(200)
      .expect(({ body }) =>
        expect(body).toHaveProperty('status', 'CONFLICTED'),
      );
    await harness.adminDatabase.objectPermission.deleteMany({
      where: {
        tenantId: context.tenantId,
        objectId: fixture.object.id,
        subjectMemberId: context.memberId,
      },
    });

    const stale = await proposal('ADD_ACTIVITY_NOTE');
    await harness.adminDatabase.record.update({
      where: { id: fixture.ownedRecord.id },
      data: { version: { increment: 1 } },
    });
    await request(harness.app.getHttpServer())
      .post(
        `/api/v1/workspaces/${fixture.tenantA.code}/ai/proposals/${stale.proposalId}/confirm`,
      )
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ idempotencyKey: randomUUID() })
      .expect(200)
      .expect(({ body }) =>
        expect(body).toHaveProperty('status', 'CONFLICTED'),
      );

    const expired = await proposal('CREATE_FOLLOW_UP');
    await harness.adminDatabase.aiOperation.update({
      where: { id: expired.proposalId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await request(harness.app.getHttpServer())
      .post(
        `/api/v1/workspaces/${fixture.tenantA.code}/ai/proposals/${expired.proposalId}/confirm`,
      )
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ idempotencyKey: randomUUID() })
      .expect(200)
      .expect(({ body }) => expect(body).toHaveProperty('status', 'EXPIRED'));
  });

  it('makes duplicate HTTP confirms idempotent and audits invalid stored input without creating a task', async () => {
    const view = await proposal('ADD_ACTIVITY_NOTE');
    const path = `/api/v1/workspaces/${fixture.tenantA.code}/ai/proposals/${view.proposalId}/confirm`;
    const [first, second] = await Promise.all(
      [randomUUID(), randomUUID()].map((idempotencyKey) =>
        request(harness.app.getHttpServer())
          .post(path)
          .set('Cookie', fixture.employee.cookie)
          .set('Origin', 'http://localhost:3000')
          .send({ idempotencyKey }),
      ),
    );
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body).toHaveProperty('status', 'EXECUTED');
    expect(second.body).toHaveProperty('status', 'EXECUTED');
    expect(
      await harness.adminDatabase.recordActivity.count({
        where: fixtureTenants,
      }),
    ).toBe(1);
    expect(
      await harness.adminDatabase.auditLog.count({ where: fixtureTenants }),
    ).toBe(1);

    const failed = await proposal('CREATE_FOLLOW_UP');
    await harness.adminDatabase.aiOperation.update({
      where: { id: failed.proposalId },
      data: {
        proposalJson: {
          operationType: 'CREATE_FOLLOW_UP',
          objectCode: 'leads',
          recordId: fixture.ownedRecord.id,
          title: '',
          dueAt: 'invalid',
        },
      },
    });
    const before = await harness.adminDatabase.recordFollowUp.count({
      where: fixtureTenants,
    });
    await request(harness.app.getHttpServer())
      .post(
        `/api/v1/workspaces/${fixture.tenantA.code}/ai/proposals/${failed.proposalId}/confirm`,
      )
      .set('Cookie', fixture.employee.cookie)
      .set('Origin', 'http://localhost:3000')
      .send({ idempotencyKey: randomUUID() })
      .expect(200)
      .expect(({ body }) => expect(body).toHaveProperty('status', 'FAILED'));
    expect(
      await harness.adminDatabase.recordFollowUp.count({
        where: fixtureTenants,
      }),
    ).toBe(before);
    const failures = await harness.adminDatabase.auditLog.findMany({
      where: {
        tenantId: context.tenantId,
        resourceId: failed.proposalId,
        action: 'ai.proposal_failed',
      },
    });
    expect(failures).toHaveLength(1);
    expect(
      await harness.adminDatabase.aiOperation.findUniqueOrThrow({
        where: { id: failed.proposalId },
      }),
    ).toMatchObject({ status: 'FAILED', auditId: failures[0].id });
  });
  it('binds retries to a draft item, denies its chat confirmation and preserves an external edit', async () => {
    const database = harness.adminDatabase;
    const object = await database.objectDefinition.update({
      where: { id: fixture.object.id },
      data: { poolEnabled: true, poolLifecycleEnabled: true },
    });
    await database.record.update({
      where: { id: fixture.ownedRecord.id },
      data: {
        poolStage: 'FOLLOWING',
        ownershipExpiresAt: new Date(Date.now() + 86400000),
      },
    });
    const draft = await database.aiRecordDraft.create({
      data: {
        tenantId: context.tenantId,
        memberId: context.memberId,
        objectId: object.id,
        recordId: fixture.ownedRecord.id,
        publicationId: object.activePublicationId!,
        expectedVersion: fixture.ownedRecord.version,
        requestId: randomUUID(),
        text: '联系',
        output: { content: { note: '联系' } },
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    const attempt = (
      key: 'note' | 'fields' | 'followUp',
      edited: unknown,
      draftId = draft.id,
    ) =>
      proposals.executeDraftItem(
        context,
        {
          draftId,
          itemKey: key,
          requestText: draft.text,
          candidate: edited,
        },
        { requestId: randomUUID() },
      );
    const rejected = await attempt(
      'note',
      candidate('ADD_ACTIVITY_NOTE', fixture.otherRecord.id),
    );
    expect(rejected).toMatchObject({
      status: 'FAILED',
      failureCode: 'VALIDATION_FAILED',
    });
    expect(typeof rejected.auditId).toBe('string');
    await request(harness.app.getHttpServer())
      .post(
        `/api/v1/workspaces/${context.tenantCode}/ai/proposals/${rejected.proposalId}/confirm`,
      )
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', fixture.employee.cookie)
      .send({ idempotencyKey: randomUUID() })
      .expect(404);
    const before = await database.recordActivity.count({
      where: { recordId: draft.recordId },
    });
    const note = candidate('ADD_ACTIVITY_NOTE', draft.recordId);
    const saved = await Promise.all([
      attempt('note', note),
      attempt('note', note),
    ]);
    expect(saved[0]).toMatchObject({
      proposalId: rejected.proposalId,
      status: 'EXECUTED',
    });
    expect(typeof saved[0].auditId).toBe('string');
    expect(saved[1].auditId).toEqual(saved[0].auditId);
    expect(
      await database.recordActivity.count({
        where: { recordId: draft.recordId },
      }),
    ).toBe(before + 1);
    const renewed = await database.record.findUniqueOrThrow({
      where: { id: draft.recordId },
    });
    expect(renewed.version).toBeGreaterThan(draft.expectedVersion);
    const other = await database.aiRecordDraft.create({
      data: {
        ...draft,
        id: randomUUID(),
        requestId: randomUUID(),
        output: { content: { note: '另一份草稿' } },
      },
    });
    const followUp = candidate('CREATE_FOLLOW_UP', draft.recordId);
    expect(await attempt('followUp', followUp, other.id)).toMatchObject({
      status: 'CONFLICTED',
      failureCode: 'RECORD_VERSION_CONFLICT',
    });
    expect(await attempt('followUp', followUp)).toMatchObject({
      status: 'EXECUTED',
    });
    expect(
      await database.recordFollowUp.count({
        where: { recordId: draft.recordId },
      }),
    ).toBe(1);
    await database.record.update({
      where: { id: draft.recordId },
      data: { version: { increment: 1 }, title: '外部修改' },
    });
    const fields = await attempt(
      'fields',
      candidate('UPDATE_RECORD', draft.recordId),
    );
    expect(fields).toMatchObject({
      status: 'CONFLICTED',
      failureCode: 'RECORD_VERSION_CONFLICT',
    });
    expect(
      await database.record.findUniqueOrThrow({
        where: { id: draft.recordId },
      }),
    ).toMatchObject({ title: '外部修改' });
    const failures = await database.auditLog.findMany({
      where: { resourceId: draft.id, action: 'ai.communication_item_failed' },
    });
    expect(failures.map((row) => row.reason).sort()).toEqual([
      'fields',
      'note',
    ]);
    expect(
      failures.every(
        (row) => Object.keys(row.after as object).join(',') === 'code',
      ),
    ).toBe(true);
  });
});
