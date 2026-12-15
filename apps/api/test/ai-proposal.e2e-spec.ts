import type { AssistantBatchResult } from '@crm/contracts';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { assertIsolatedTestDatabase } from './helpers/isolated-database';
import { AiProposalService } from '../src/modules/ai/ai-proposal.service';
import { ConversationService } from '../src/modules/ai/conversation.service';
import type { TenantContext } from '../src/common/tenancy/tenant-context';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
  type CriticalFixture,
  type CriticalHarness,
} from './helpers/critical-fixture';

jest.setTimeout(180_000);

describe('isolated AI proposal atomic confirmation', () => {
  let harness: CriticalHarness;
  let fixture: CriticalFixture;
  let fixtureTenants: { tenantId: { in: string[] } };
  let service: AiProposalService;
  let conversations: ConversationService;
  let context: TenantContext;
  beforeAll(async () => {
    assertIsolatedTestDatabase(
      process.env.TEST_DATABASE_URL,
      process.env.TEST_DATABASE_ADMIN_URL,
    );
    harness = await createCriticalHarness();
    service = harness.app.get(AiProposalService);
    conversations = harness.app.get(ConversationService);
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

  async function turn(): Promise<string> {
    const conversation = await harness.adminDatabase.aiConversation.create({
      data: {
        tenantId: context.tenantId,
        createdByMemberId: context.memberId,
        title: 'Write',
        lastMessageAt: new Date(),
      },
    });
    const turnId = randomUUID();
    await harness.adminDatabase.aiMessage.create({
      data: {
        tenantId: context.tenantId,
        conversationId: conversation.id,
        turnId,
        role: 'USER',
        status: 'COMPLETED',
        content: 'write',
      },
    });
    return turnId;
  }
  it('atomically completes the assistant and restores its own proposal, rolling both back if finalize fails', async () => {
    const begun = await conversations.beginTurn(context, {
      content: 'write note',
    });
    const candidate = {
      operationType: 'ADD_ACTIVITY_NOTE',
      objectCode: 'leads',
      recordId: fixture.ownedRecord.id,
      content: 'draft only',
    };
    const before = await harness.adminDatabase.recordActivity.count();
    const outcome = {
      status: 'COMPLETED' as const,
      content: 'Proposal awaiting approval',
    };
    const rejectFinalize = () =>
      Promise.reject(new Error('simulate finalize rollback'));
    await expect(
      service.completeWithProposal(
        context,
        begun.turnId,
        candidate,
        begun.user.content,
        outcome,
        rejectFinalize,
      ),
    ).rejects.toThrow('simulate finalize rollback');
    expect(
      await harness.adminDatabase.aiOperation.count({
        where: { turnId: begun.turnId },
      }),
    ).toBe(0);
    expect(
      (
        await harness.adminDatabase.aiMessage.findFirstOrThrow({
          where: { turnId: begun.turnId, role: 'ASSISTANT' },
        })
      ).status,
    ).toBe('GENERATING');
    const view = await service.completeWithProposal(
      context,
      begun.turnId,
      candidate,
      begun.user.content,
      outcome,
      (tx, actor, id, final) =>
        conversations.finalizeAssistantInTransaction(tx, actor, id, final),
    );
    expect(view.status).toBe('PROPOSED');
    const assistant = await harness.adminDatabase.aiMessage.findFirstOrThrow({
      where: { turnId: begun.turnId, role: 'ASSISTANT' },
    });
    expect(assistant.status).toBe('COMPLETED');
    expect(
      (
        await conversations.messages(context, begun.conversationId, {})
      ).items.find((message) => message.id === assistant.id)?.proposal
        ?.proposalId,
    ).toBe(view.proposalId);
    expect(await harness.adminDatabase.recordActivity.count()).toBe(before);
    const other: TenantContext = {
      ...context,
      memberId: fixture.otherEmployee.memberId,
      userId: fixture.otherEmployee.userId,
    };
    await expect(
      conversations.messages(other, begun.conversationId, {}),
    ).rejects.toMatchObject({ code: 'AI_CONVERSATION_NOT_FOUND' });
    await harness.adminDatabase.aiConversation.update({
      where: { id: begun.conversationId },
      data: { deletedAt: new Date() },
    });
    await expect(
      conversations.messages(context, begun.conversationId, {}),
    ).rejects.toMatchObject({ code: 'AI_CONVERSATION_NOT_FOUND' });
  });

  it.each(['PROPOSED', 'REJECTED', 'EXPIRED', 'FAILED', 'EXECUTED'] as const)(
    'never retries a turn with an existing %s operation',
    async (status) => {
      const begun = await conversations.beginTurn(context, {
        content: 'keep original answer',
      });
      await conversations.finalizeAssistant(context, begun.turnId, {
        status: 'FAILED',
        content: 'original answer',
      });
      const view = await service.preview(
        context,
        begun.turnId,
        {
          operationType: 'ADD_ACTIVITY_NOTE',
          objectCode: 'leads',
          recordId: fixture.ownedRecord.id,
          content: 'draft only',
        },
        begun.user.content,
      );
      await harness.adminDatabase.aiOperation.update({
        where: { id: view.proposalId },
        data: { status },
      });
      await expect(
        conversations.retryTurn(context, begun.turnId),
      ).rejects.toMatchObject({ code: 'AI_TURN_NOT_RETRYABLE' });
      expect(
        await harness.adminDatabase.aiMessage.findFirstOrThrow({
          where: { turnId: begun.turnId, role: 'ASSISTANT' },
        }),
      ).toMatchObject({ status: 'FAILED', content: 'original answer' });
    },
  );

  const meta = { requestId: randomUUID(), ip: '127.0.0.1' };
  it.each(['UPDATE_RECORD', 'CREATE_FOLLOW_UP', 'ADD_ACTIVITY_NOTE'] as const)(
    '%s writes one business row and correlated audit only after confirm; retry does not replay',
    async (operationType) => {
      const candidate =
        operationType === 'UPDATE_RECORD'
          ? {
              operationType,
              objectCode: 'leads',
              recordId: fixture.ownedRecord.id,
              values: { name: '已更新' },
            }
          : operationType === 'CREATE_FOLLOW_UP'
            ? {
                operationType,
                objectCode: 'leads',
                recordId: fixture.ownedRecord.id,
                title: '联系客户',
                dueAt: '2026-10-01T12:00:00Z',
              }
            : {
                operationType,
                objectCode: 'leads',
                recordId: fixture.ownedRecord.id,
                content: '沟通记录',
              };
      const before = await Promise.all([
        harness.adminDatabase.recordFollowUp.count(),
        harness.adminDatabase.recordActivity.count(),
        harness.adminDatabase.auditLog.count(),
      ]);
      const view = await service.preview(
        context,
        await turn(),
        candidate,
        'write',
      );
      expect(view.status).toBe('PROPOSED');
      expect(
        await Promise.all([
          harness.adminDatabase.recordFollowUp.count(),
          harness.adminDatabase.recordActivity.count(),
          harness.adminDatabase.auditLog.count(),
        ]),
      ).toEqual(before);
      const confirmed = await service.confirm(
        context,
        view.proposalId,
        randomUUID(),
        meta,
      );
      expect(confirmed.status).toBe('EXECUTED');
      expect(confirmed.auditId).toEqual(expect.any(String));
      const stored = await harness.adminDatabase.aiOperation.findUniqueOrThrow({
        where: { id: view.proposalId },
      });
      expect(stored.status).toBe('EXECUTED');
      expect(stored.auditId).toBe(confirmed.auditId);
      expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBe(
        15 * 60_000,
      );
      const audit = await harness.adminDatabase.auditLog.findUniqueOrThrow({
        where: { id: confirmed.auditId! },
      });
      expect(audit.after).toMatchObject({ aiOperationId: view.proposalId });
      const after = await Promise.all([
        harness.adminDatabase.recordFollowUp.count(),
        harness.adminDatabase.recordActivity.count(),
        harness.adminDatabase.auditLog.count(),
      ]);
      expect(after).toEqual([
        before[0] + Number(operationType === 'CREATE_FOLLOW_UP'),
        before[1] + Number(operationType === 'ADD_ACTIVITY_NOTE'),
        before[2] + 1,
      ]);
      expect(
        await service.confirm(context, view.proposalId, randomUUID(), meta),
      ).toEqual(confirmed);
      expect(
        await Promise.all([
          harness.adminDatabase.recordFollowUp.count(),
          harness.adminDatabase.recordActivity.count(),
          harness.adminDatabase.auditLog.count(),
        ]),
      ).toEqual(after);
    },
  );
  it('rejects without writing and cannot confirm after reject', async () => {
    const view = await service.preview(
      context,
      await turn(),
      {
        operationType: 'ADD_ACTIVITY_NOTE',
        objectCode: 'leads',
        recordId: fixture.ownedRecord.id,
        content: 'note',
      },
      'note',
    );
    const before = await harness.adminDatabase.recordActivity.count();
    expect((await service.reject(context, view.proposalId)).status).toBe(
      'REJECTED',
    );
    expect(
      (await service.confirm(context, view.proposalId, randomUUID(), meta))
        .status,
    ).toBe('REJECTED');
    expect(await harness.adminDatabase.recordActivity.count()).toBe(before);
  });
  it('denies cross-tenant and different-member proposal confirmation without mutation', async () => {
    const view = await service.preview(
      context,
      await turn(),
      {
        operationType: 'UPDATE_RECORD',
        objectCode: 'leads',
        recordId: fixture.ownedRecord.id,
        values: { name: 'changed' },
      },
      'update',
    );
    const foreign: TenantContext = {
      ...context,
      tenantId: fixture.tenantB.id,
      tenantCode: fixture.tenantB.code,
      memberId: fixture.tenantBAdmin.memberId,
      userId: fixture.tenantBAdmin.userId,
      role: 'TENANT_ADMIN',
    };
    const other: TenantContext = {
      ...context,
      memberId: fixture.otherEmployee.memberId,
      userId: fixture.otherEmployee.userId,
    };
    await expect(
      service.confirm(foreign, view.proposalId, randomUUID(), meta),
    ).rejects.toMatchObject({ code: 'AI_TURN_NOT_FOUND' });
    await expect(
      service.confirm(other, view.proposalId, randomUUID(), meta),
    ).rejects.toMatchObject({ code: 'AI_TURN_NOT_FOUND' });
    expect(
      (
        await harness.adminDatabase.aiOperation.findUniqueOrThrow({
          where: { id: view.proposalId },
        })
      ).status,
    ).toBe('PROPOSED');
  });
  it('forbids preview of a hidden field and a foreign-owned target', async () => {
    const turnId = await turn();
    await expect(
      service.preview(
        context,
        turnId,
        {
          operationType: 'UPDATE_RECORD',
          objectCode: 'leads',
          recordId: fixture.ownedRecord.id,
          values: { secret: 'hidden' },
        },
        'hidden',
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.preview(
        context,
        turnId,
        {
          operationType: 'CREATE_FOLLOW_UP',
          objectCode: 'leads',
          recordId: fixture.otherRecord.id,
          title: 'contact',
          dueAt: '2026-10-01T12:00:00Z',
        },
        'other',
      ),
    ).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
    expect(
      await harness.adminDatabase.aiOperation.count({ where: fixtureTenants }),
    ).toBe(0);
  });
  it.each(['UPDATE_RECORD', 'CREATE_FOLLOW_UP', 'ADD_ACTIVITY_NOTE'] as const)(
    '%s conflicts on stale record and records only the failed attempt',
    async (operationType) => {
      const candidate =
        operationType === 'UPDATE_RECORD'
          ? {
              operationType,
              objectCode: 'leads',
              recordId: fixture.ownedRecord.id,
              values: { name: '已更新' },
            }
          : operationType === 'CREATE_FOLLOW_UP'
            ? {
                operationType,
                objectCode: 'leads',
                recordId: fixture.ownedRecord.id,
                title: '联系客户',
                dueAt: '2026-10-01T12:00:00Z',
              }
            : {
                operationType,
                objectCode: 'leads',
                recordId: fixture.ownedRecord.id,
                content: '沟通记录',
              };
      const view = await service.preview(
        context,
        await turn(),
        candidate,
        'write',
      );
      await harness.adminDatabase.record.update({
        where: { id: fixture.ownedRecord.id },
        data: { version: { increment: 1 } },
      });
      const before = await Promise.all([
        harness.adminDatabase.recordFollowUp.count(),
        harness.adminDatabase.recordActivity.count(),
        harness.adminDatabase.auditLog.count(),
      ]);
      expect(
        (await service.confirm(context, view.proposalId, randomUUID(), meta))
          .status,
      ).toBe('CONFLICTED');
      expect(
        await Promise.all([
          harness.adminDatabase.recordFollowUp.count(),
          harness.adminDatabase.recordActivity.count(),
          harness.adminDatabase.auditLog.count(),
        ]),
      ).toEqual([before[0], before[1], before[2] + 1]);
    },
  );
  it('revalidates member permissions after preview without leaking hidden fields', async () => {
    const view = await service.preview(
      context,
      await turn(),
      {
        operationType: 'UPDATE_RECORD',
        objectCode: 'leads',
        recordId: fixture.ownedRecord.id,
        values: { name: 'changed' },
      },
      'update',
    );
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
    const before = await harness.adminDatabase.auditLog.count();
    expect(
      (await service.confirm(context, view.proposalId, randomUUID(), meta))
        .status,
    ).toBe('CONFLICTED');
    expect(await harness.adminDatabase.auditLog.count()).toBe(before + 1);
    expect(
      (
        await harness.adminDatabase.record.findUniqueOrThrow({
          where: { id: fixture.ownedRecord.id },
        })
      ).data,
    ).toMatchObject({ name: '员工自己的线索' });
  });
  it('commits expiration with no business write and concurrent confirms at most once', async () => {
    const expired = await service.preview(
      context,
      await turn(),
      {
        operationType: 'ADD_ACTIVITY_NOTE',
        objectCode: 'leads',
        recordId: fixture.ownedRecord.id,
        content: 'expired',
      },
      'expired',
    );
    await harness.adminDatabase.aiOperation.update({
      where: { id: expired.proposalId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(
      (await service.confirm(context, expired.proposalId, randomUUID(), meta))
        .status,
    ).toBe('EXPIRED');
    expect(
      (
        await harness.adminDatabase.aiOperation.findUniqueOrThrow({
          where: { id: expired.proposalId },
        })
      ).status,
    ).toBe('EXPIRED');
    const ready = await service.preview(
      context,
      await turn(),
      {
        operationType: 'ADD_ACTIVITY_NOTE',
        objectCode: 'leads',
        recordId: fixture.ownedRecord.id,
        content: 'once',
      },
      'once',
    );
    const results = await Promise.all([
      service.confirm(context, ready.proposalId, randomUUID(), meta),
      service.confirm(context, ready.proposalId, randomUUID(), meta),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      'EXECUTED',
      'EXECUTED',
    ]);
    expect(
      await harness.adminDatabase.recordActivity.count({
        where: fixtureTenants,
      }),
    ).toBe(1);
    expect(
      await harness.adminDatabase.auditLog.count({ where: fixtureTenants }),
    ).toBe(1);
  });
  it('rolls back invalid stored candidate then conditionally commits FAILED', async () => {
    const view = await service.preview(
      context,
      await turn(),
      {
        operationType: 'CREATE_FOLLOW_UP',
        objectCode: 'leads',
        recordId: fixture.ownedRecord.id,
        title: 'valid',
        dueAt: '2026-10-01T12:00:00Z',
      },
      'valid',
    );
    await harness.adminDatabase.aiOperation.update({
      where: { id: view.proposalId },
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
    expect(
      (await service.confirm(context, view.proposalId, randomUUID(), meta))
        .status,
    ).toBe('FAILED');
    expect(
      (
        await harness.adminDatabase.aiOperation.findUniqueOrThrow({
          where: { id: view.proposalId },
        })
      ).auditId,
    ).toEqual(expect.any(String));
    expect(
      await harness.adminDatabase.recordFollowUp.count({
        where: fixtureTenants,
      }),
    ).toBe(0);
    expect(
      await harness.adminDatabase.auditLog.count({ where: fixtureTenants }),
    ).toBe(1);
  });
  it('marks stale NOTE target conflicted and records a failed attempt', async () => {
    const view = await service.preview(
      context,
      await turn(),
      {
        operationType: 'ADD_ACTIVITY_NOTE',
        objectCode: 'leads',
        recordId: fixture.ownedRecord.id,
        content: 'note',
      },
      'note',
    );
    await harness.adminDatabase.record.update({
      where: { id: fixture.ownedRecord.id },
      data: { version: { increment: 1 } },
    });
    const before = await harness.adminDatabase.auditLog.count();
    expect(
      (await service.confirm(context, view.proposalId, randomUUID(), meta))
        .status,
    ).toBe('CONFLICTED');
    expect(await harness.adminDatabase.auditLog.count()).toBe(before + 1);
    expect(
      await harness.adminDatabase.recordActivity.count({
        where: fixtureTenants,
      }),
    ).toBe(0);
  });

  it('applies mixed selections to the same record across overlapping retries and detects later external edits', async () => {
    const turnId = await turn();
    const target = { objectCode: 'leads', recordId: fixture.ownedRecord.id };
    const note = {
      ...target,
      operationType: 'ADD_ACTIVITY_NOTE',
      content: '客户回电',
    };
    const otherTurn = await service.preview(
      context,
      await turn(),
      note,
      'write',
    );
    const batch = await service.completeWithBatch(
      context,
      turnId,
      [
        {
          ...target,
          operationType: 'UPDATE_RECORD',
          values: { name: '新名称' },
        },
        {
          ...target,
          operationType: 'CREATE_FOLLOW_UP',
          title: '联系客户',
          dueAt: '2027-01-06T01:00:00Z',
        },
        note,
        { ...note, content: '后续备注' },
        // Even a legacy batch with two edits must not overwrite reviewed values.
        {
          ...target,
          operationType: 'UPDATE_RECORD',
          values: { name: '旧预览' },
        },
      ],
      'write',
      { status: 'COMPLETED', content: '' },
      async () => {},
    );
    const [update, followUp, firstNote, lastNote, staleUpdate] =
      batch.items.map(({ proposalId }) => ({
        proposalId,
        idempotencyKey: randomUUID(),
      }));
    const confirm = (items: (typeof update)[]) =>
      service.confirmBatch(context, turnId, items, meta);
    expect((await confirm([update])).items[0].status).toBe('EXECUTED');
    const [left, right] = await Promise.all([
      confirm([update, followUp, firstNote]),
      confirm([firstNote, followUp]),
    ]);
    expect(left.items.map((item) => item.status)).toEqual([
      'EXECUTED',
      'EXECUTED',
      'EXECUTED',
    ]);
    expect(right.items.map((item) => item.status)).toEqual([
      'EXECUTED',
      'EXECUTED',
    ]);
    expect((await confirm([staleUpdate])).items[0].status).toBe('CONFLICTED');
    const writes = await harness.adminDatabase.aiOperation.findMany({
      where: { tenantId: context.tenantId, turnId, status: 'EXECUTED' },
      select: { auditId: true },
    });
    expect(writes).toHaveLength(3);
    expect(
      new Set(writes.map(({ auditId }) => auditId).filter(Boolean)).size,
    ).toBe(3);
    expect(
      (await service.confirm(context, otherTurn.proposalId, randomUUID(), meta))
        .status,
    ).toBe('CONFLICTED');
    await harness.adminDatabase.record.update({
      where: { id: target.recordId },
      data: { version: { increment: 1 } },
    });
    expect((await confirm([lastNote])).items[0].status).toBe('CONFLICTED');
    expect(
      await harness.adminDatabase.recordFollowUp.count({
        where: { recordId: target.recordId },
      }),
    ).toBe(1);
    expect(
      await harness.adminDatabase.recordActivity.count({
        where: { recordId: target.recordId },
      }),
    ).toBe(1);
    expect(
      await harness.adminDatabase.record.findUniqueOrThrow({
        where: { id: target.recordId },
      }),
    ).toMatchObject({
      title: '新名称',
      version: fixture.ownedRecord.version + 2,
    });
  });

  it('confirms an update after a sibling note renews the record ownership lease', async () => {
    const target = { objectCode: 'leads', recordId: fixture.ownedRecord.id };
    await harness.adminDatabase.objectDefinition.update({
      where: { id: fixture.object.id },
      data: { poolEnabled: true, poolLifecycleEnabled: true },
    });
    await harness.adminDatabase.record.update({
      where: { id: target.recordId },
      data: {
        poolStage: 'FOLLOWING',
        ownershipExpiresAt: new Date(Date.now() + 86400000),
      },
    });
    const turnId = await turn();
    const batch = await service.completeWithBatch(
      context,
      turnId,
      [
        { ...target, operationType: 'ADD_ACTIVITY_NOTE', content: '客户回电' },
        {
          ...target,
          operationType: 'UPDATE_RECORD',
          values: { name: '新名称' },
        },
      ],
      'write',
      { status: 'COMPLETED', content: '' },
      () => Promise.resolve(),
    );
    const items = batch.items.map(({ proposalId }) => ({
      proposalId,
      idempotencyKey: randomUUID(),
    }));
    const result = await service.confirmBatch(context, turnId, items, meta);
    expect(result.items.map((item) => item.status)).toEqual([
      'EXECUTED',
      'EXECUTED',
    ]);
    expect((await service.get(context, items[1].proposalId)).result).toEqual(
      target,
    );
    expect(
      await harness.adminDatabase.record.findUniqueOrThrow({
        where: { id: target.recordId },
      }),
    ).toMatchObject({
      title: '新名称',
      version: fixture.ownedRecord.version + 2,
    });
  });

  it('confirms edited selections once, leaving an unchecked target and the conflicted target untouched', async () => {
    const begun = await conversations.beginTurn(context, {
      content: '各新增一条跟进',
    });
    const other = await harness.adminDatabase.record.create({
      data: {
        tenantId: context.tenantId,
        objectId: fixture.object.id,
        recordNo: 4,
        ownerMemberId: context.memberId,
        title: '另一条线索',
        data: { name: '另一条线索' },
      },
    });
    const targets = [fixture.ownedRecord, fixture.workflowRecord, other];
    const candidates = targets.map(({ id }) => ({
      operationType: 'CREATE_FOLLOW_UP',
      objectCode: 'leads',
      recordId: id,
      title: '联系客户',
      dueAt: '2026-11-30T10:00:00+08:00',
    }));
    const batch = await service.completeWithBatch(
      context,
      begun.turnId,
      candidates,
      begun.user.content,
      { status: 'COMPLETED', content: '请核对' },
      (tx, actor, id, outcome) =>
        conversations.finalizeAssistantInTransaction(tx, actor, id, outcome),
      { total: 3, targets: 3 },
    );
    const [success, unchecked, conflict] = batch.items;
    expect(success.editableFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'title', value: '联系客户' }),
      ]),
    );
    await harness.adminDatabase.record.update({
      where: { id: other.id },
      data: { version: { increment: 1 } },
    });
    const items = [
      {
        proposalId: success.proposalId,
        idempotencyKey: randomUUID(),
        edits: { title: '再次联系' },
      },
      { proposalId: conflict.proposalId, idempotencyKey: randomUUID() },
    ];
    const post = (
      pathId: string,
      body: object,
      cookie = fixture.employee.cookie,
    ) =>
      request(harness.app.getHttpServer())
        .post(
          `/api/v1/workspaces/${context.tenantCode}/ai/turns/${pathId}/proposals/confirm`,
        )
        .set('Cookie', cookie)
        .set('Origin', 'http://localhost:3000')
        .send(body);
    await post(begun.turnId, { items: [items[0], items[0]] }).expect(400);
    await post(begun.turnId, {
      items: [
        ...items,
        { proposalId: randomUUID(), idempotencyKey: randomUUID() },
      ],
    }).expect(404);
    await post(begun.turnId, { items }, fixture.otherEmployee.cookie).expect(
      404,
    );
    expect(
      await harness.adminDatabase.recordFollowUp.count({
        where: fixtureTenants,
      }),
    ).toBe(0);
    const confirmations = await Promise.all([
      post(begun.turnId, { items }).expect(200),
      post(begun.turnId, { items }).expect(200),
    ]);
    for (const response of confirmations)
      expect((response.body as AssistantBatchResult).items).toMatchObject([
        { proposalId: success.proposalId, status: 'EXECUTED' },
        { proposalId: conflict.proposalId, status: 'CONFLICTED' },
      ]);
    expect(
      await harness.adminDatabase.recordFollowUp.findMany({
        where: fixtureTenants,
        select: { recordId: true, title: true },
      }),
    ).toEqual([{ recordId: fixture.ownedRecord.id, title: '再次联系' }]);
    const operations = await harness.adminDatabase.aiOperation.findMany({
      where: { turnId: begun.turnId },
      orderBy: { itemKey: 'asc' },
    });
    expect(operations.map(({ status }) => status)).toEqual([
      'EXECUTED',
      'PROPOSED',
      'CONFLICTED',
    ]);
    expect(operations[1]).toMatchObject({
      id: unchecked.proposalId,
      auditId: null,
    });
    const audits = await harness.adminDatabase.auditLog.findMany({
      where: fixtureTenants,
    });
    expect(audits).toHaveLength(2);
    expect(
      audits.find((row) => row.id === operations[0].auditId)?.after,
    ).toMatchObject({ aiOperationId: success.proposalId });
    expect(
      audits.find((row) => row.id === operations[2].auditId),
    ).toMatchObject({
      action: 'ai.proposal_failed',
      resourceId: conflict.proposalId,
      after: {
        code: 'RECORD_VERSION_CONFLICT',
        attemptId: items[1].idempotencyKey,
      },
    });
    await expect(
      service.retryCandidate(context, begun.conversationId, success.proposalId),
    ).rejects.toMatchObject({ code: 'AI_TURN_NOT_FOUND' });
    await expect(
      service.retryCandidate(
        context,
        begun.conversationId,
        conflict.proposalId,
      ),
    ).resolves.toEqual(candidates[2]);
  });
});
