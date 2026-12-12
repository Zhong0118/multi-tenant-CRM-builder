import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import { AiOperationRepository } from './ai-operation.repository';
import { resolvePublishedObjectInTransaction } from '../objects/published-object-transaction';

jest.mock('../objects/published-object-transaction', () => ({
  resolvePublishedObjectInTransaction: jest.fn(),
}));

const containing = (value: object): unknown => expect.objectContaining(value);
const resolved = {
  schema: {
    object: { id: 'object-id', titleFieldKey: 'name' },
    fields: [{ fieldKey: 'name' }, { fieldKey: 'phone' }],
  },
  access: {
    canRead: true,
    readScope: 'ALL',
    fields: { name: 'READ', phone: 'HIDDEN' },
  },
};

const context: TenantContext = {
  tenantId: '0198ad18-a74d-7b69-b81a-49a74f9a3e0d',
  memberId: '0198ad18-a74d-7b69-b81a-49a74f9a3e0e',
  userId: '0198ad18-a74d-7b69-b81a-49a74f9a3e0c',
  tenantCode: 'demo',
  role: 'EMPLOYEE',
};
const id = '0198ad18-a74d-7b69-b81a-49a74f9a3e14';
const conversationId = '0198ad18-a74d-7b69-b81a-49a74f9a3e15';
const turnId = '0198ad18-a74d-7b69-b81a-49a74f9a3e16';
const row = {
  id,
  tenantId: context.tenantId,
  conversationId,
  turnId,
  requestedByMemberId: context.memberId,
  operationType: 'ADD_ACTIVITY_NOTE',
  status: 'PROPOSED',
  requestText: 'write note',
  proposalJson: { objectCode: 'demo', recordId: id, content: 'secret' },
  displayChangesJson: {
    title: 'Note',
    titleFieldKey: 'name',
    targetSummary: 'Record',
    changes: [],
  },
  targetRefJson: { objectCode: 'demo', recordId: id },
  expectedVersion: 1,
  expectedPublicationId: id,
  auditId: null,
  resultJson: null,
  failureCode: null,
  expiresAt: new Date(Date.now() + 60_000),
  createdAt: new Date(),
  updatedAt: new Date(),
  confirmedAt: null,
  executedAt: null,
  confirmedByMemberId: null,
};

function setup(
  operation: Omit<typeof row, 'resultJson'> & {
    resultJson: null | { recordId: string };
  } = { ...row },
) {
  jest
    .mocked(resolvePublishedObjectInTransaction)
    .mockReset()
    .mockResolvedValue(resolved as never);
  const queryRaw = jest.fn().mockResolvedValue([{ ...operation }]);
  const updateMany = jest
    .fn<Promise<{ count: number }>, [unknown]>()
    .mockResolvedValue({ count: 1 });
  const findFirst = jest.fn().mockResolvedValue(operation);
  const tx = {
    $queryRaw: queryRaw,
    record: {
      findMany: jest
        .fn<Promise<{ id: string }[]>, [{ where: unknown }]>()
        .mockResolvedValue([{ id }]),
    },
    recordFollowUp: {
      findMany: jest
        .fn<Promise<{ id: string }[]>, [unknown]>()
        .mockResolvedValue([{ id: 'task-id' }]),
    },
    aiOperation: {
      updateMany,
      findFirst,
      findMany: jest.fn().mockResolvedValue([operation]),
      create: jest.fn().mockResolvedValue(operation),
    },
  };
  const runner = {
    withTenant: jest.fn(
      (
        _context: TenantContext,
        work: (transaction: typeof tx) => Promise<unknown>,
      ) => work(tx),
    ),
  };
  const repo = new AiOperationRepository(
    runner as unknown as DatabaseContextRunner,
    {
      visibleFollowUpIdsInTransaction: jest.fn(
        async (_tx, _context, ids: string[]) => {
          const items = await tx.recordFollowUp.findMany({
            where: {
              tenantId: context.tenantId,
              id: { in: ids },
              assigneeMemberId: context.memberId,
            },
            select: { id: true },
          });
          return items.map((item: { id: string }) => item.id);
        },
      ),
    } as never,
  );
  return { repo, tx, runner, queryRaw, updateMany, findFirst };
}

describe('AiOperationRepository', () => {
  it('redacts cached peer changes against current row fields, preserving own history', async () => {
    const { repo, tx } = setup({
      ...row,
      operationType: 'UPDATE_RECORD',
      displayChangesJson: {
        ...row.displayChangesJson,
        changes: [
          {
            fieldKey: 'phone',
            label: 'Phone',
            before: 'sensitive',
            after: 'sensitive',
          },
        ],
      },
    } as never);
    jest.mocked(resolvePublishedObjectInTransaction).mockResolvedValue({
      ...resolved,
      access: {
        ...resolved.access,
        readScope: 'GROUP',
        memberId: context.memberId,
        groupOwnerMemberIds: [context.memberId, 'peer'],
        fields: { name: 'EDIT', phone: 'EDIT' },
        groupFieldAccess: { name: 'READ_ONLY', phone: 'HIDDEN' },
      },
    } as never);
    tx.record.findMany.mockResolvedValue([
      { id, ownerMemberId: 'peer', inPublicPool: false },
    ] as never);
    expect(JSON.stringify(await repo.getOwned(context, id))).not.toContain(
      'sensitive',
    );
    tx.record.findMany.mockResolvedValue([
      { id, ownerMemberId: context.memberId, inPublicPool: false },
    ] as never);
    expect(JSON.stringify(await repo.getOwned(context, id))).toContain(
      'sensitive',
    );
  });
  it('hides revoked historical UPDATE values and never exposes internal field keys', async () => {
    const { repo, tx } = setup();
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...row,
      operationType: 'UPDATE_RECORD',
      status: 'EXECUTED',
      auditId: 'audit-id',
      displayChangesJson: {
        title: '修改记录',
        titleFieldKey: 'name',
        targetSummary: 'Record',
        validationWarnings: [],
        changes: [
          {
            fieldKey: 'phone',
            label: 'Phone',
            before: 'old-secret',
            after: 'new-secret',
          },
          {
            fieldKey: 'name',
            label: 'Name',
            before: 'Old name',
            after: 'New name',
          },
          { label: 'Legacy', before: 'legacy-secret', after: 'legacy-secret' },
        ],
      },
    });
    const view = await repo.getOwned(context, id);
    expect(view).toMatchObject({
      targetSummary: 'Record',
      status: 'EXECUTED',
      auditId: 'audit-id',
      changes: [{ label: 'Name', before: 'Old name', after: 'New name' }],
    });
    expect(JSON.stringify(view)).not.toMatch(/secret|fieldKey|phone/);
  });
  it('redacts an old title when its source field becomes hidden after republishing', async () => {
    const { repo, tx } = setup();
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...row,
      displayChangesJson: {
        title: 'Note',
        titleFieldKey: 'phone',
        targetSummary: 'secret old title',
        changes: [],
        validationWarnings: [],
      },
    });
    const view = await repo.getOwned(context, id);
    expect(view?.targetSummary).toBe('');
    expect(JSON.stringify(view)).not.toContain('titleFieldKey');
  });
  it('renders current option labels for saved before/after keys and Chinese activity labels', async () => {
    const { repo, tx } = setup();
    const options = [
      { key: 'quote', label: '报价' },
      { key: 'win', label: '签约' },
    ];
    const fields = [
      {
        fieldKey: 'stage',
        label: '当前阶段',
        type: 'SINGLE_SELECT',
        config: { options },
      },
      {
        fieldKey: 'tags',
        label: '标签',
        type: 'MULTI_SELECT',
        config: { options },
      },
    ];
    jest.mocked(resolvePublishedObjectInTransaction).mockResolvedValue({
      ...resolved,
      schema: {
        ...resolved.schema,
        fields: [...resolved.schema.fields, ...fields],
      },
      access: {
        ...resolved.access,
        fields: { ...resolved.access.fields, stage: 'READ', tags: 'READ' },
      },
    } as never);
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...row,
      operationType: 'UPDATE_RECORD',
      status: 'EXECUTED',
      displayChangesJson: {
        ...row.displayChangesJson,
        changes: [
          { fieldKey: 'stage', label: '旧阶段', before: 'quote', after: 'win' },
          {
            fieldKey: 'tags',
            label: '标签',
            before: 'old-unpublished',
            after: 'quote, win',
          },
          { fieldKey: 'phone', label: '隐藏', after: 'secret' },
        ],
      },
    });
    expect((await repo.getOwned(context, id))?.changes).toEqual([
      { label: '当前阶段', before: '报价', after: '签约' },
      { label: '标签', before: '选项已不可用', after: '报价、签约' },
    ]);
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...row,
      status: 'EXECUTED',
      displayChangesJson: {
        ...row.displayChangesJson,
        changes: [{ label: 'NOTE', after: '回访完成' }],
      },
    });
    expect((await repo.getOwned(context, id))?.changes).toEqual([
      { label: '沟通纪要', after: '回访完成' },
    ]);
  });
  it('does not replay a reassigned follow-up link when the record remains readable', async () => {
    const { repo, tx } = setup();
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...row,
      operationType: 'CREATE_FOLLOW_UP',
      status: 'EXECUTED',
      displayChangesJson: {
        ...row.displayChangesJson,
        changes: [{ label: '跟进', after: '原待办内容' }],
      },
      resultJson: { objectCode: 'demo', recordId: id, followUpId: 'task-id' },
    });
    tx.recordFollowUp.findMany.mockResolvedValue([]);
    const view = await repo.getOwned(context, id);
    expect(view).toMatchObject({
      status: 'EXECUTED',
      targetSummary: 'Record',
      result: null,
      changes: [],
    });
    expect(tx.recordFollowUp.findMany).toHaveBeenCalledWith({
      where: {
        tenantId: context.tenantId,
        id: { in: ['task-id'] },
        assigneeMemberId: context.memberId,
      },
      select: { id: true },
    });
    tx.recordFollowUp.findMany.mockResolvedValue([{ id: 'task-id' }]);
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...row,
      operationType: 'CREATE_FOLLOW_UP',
      status: 'EXECUTED',
      resultJson: { objectCode: 'demo', recordId: id, followUpId: 'task-id' },
    });
    expect(await repo.getOwned(context, id)).toMatchObject({
      result: { objectCode: 'demo', recordId: id, followUpId: 'task-id' },
    });
  });
  it('fails closed for legacy display without title source metadata', async () => {
    const { repo, tx } = setup();
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...row,
      displayChangesJson: {
        title: 'Note',
        targetSummary: 'old untracked title',
        changes: [],
      },
    });
    expect(await repo.getOwned(context, id)).toMatchObject({
      targetSummary: '',
    });
  });
  it('fails closed for legacy history missing its target reference', async () => {
    const { repo, tx } = setup();
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...row,
      targetRefJson: null,
    });
    expect(await repo.getOwned(context, id)).toMatchObject({
      targetSummary: '',
      changes: [],
    });
  });

  it.each(['object', 'title', 'record', 'unpublished'])(
    'redacts revoked %s access across GET, history and terminal/failure responses',
    async (revocation) => {
      const { repo, tx } = setup({
        ...row,
        status: 'EXECUTED',
        resultJson: { recordId: id },
        auditId: 'audit-id',
        displayChangesJson: {
          title: 'Note',
          targetSummary: 'private-title',
          changes: [{ label: 'NOTE', after: 'private-note' }],
        },
      } as never);
      if (revocation === 'object')
        jest.mocked(resolvePublishedObjectInTransaction).mockResolvedValue({
          ...resolved,
          access: { ...resolved.access, canRead: false },
        } as never);
      if (revocation === 'title')
        jest.mocked(resolvePublishedObjectInTransaction).mockResolvedValue({
          ...resolved,
          access: { ...resolved.access, fields: { name: 'HIDDEN' } },
        } as never);
      if (revocation === 'record') tx.record.findMany.mockResolvedValue([]);
      if (revocation === 'unpublished')
        jest
          .mocked(resolvePublishedObjectInTransaction)
          .mockRejectedValue(new ApiException('OBJECT_NOT_FOUND', 404));
      const get = await repo.getOwned(context, id);
      const history = (
        await repo.listForTurns(context, conversationId, [turnId])
      )[0];
      const terminal = await repo.lockOwned(tx as never, context, id);
      if (terminal.kind === 'EXECUTED') expect(terminal.result).toBeNull();
      const failure = await repo.markFailureIfProposed(
        context,
        id,
        'CONFLICTED',
        'OBJECT_ACTION_FORBIDDEN',
      );
      for (const view of [
        get,
        history,
        'view' in terminal ? terminal.view : null,
        failure,
      ]) {
        expect(view).toMatchObject({
          status: 'EXECUTED',
          auditId: 'audit-id',
          targetSummary: '',
          changes: [],
          result: null,
        });
        expect(JSON.stringify(view)).not.toContain('private');
      }
    },
  );

  it('checks OWN read visibility in one tenant/object/deletion-scoped record batch, ignoring update scope', async () => {
    const { repo, tx } = setup();
    jest.mocked(resolvePublishedObjectInTransaction).mockResolvedValue({
      ...resolved,
      access: { ...resolved.access, readScope: 'OWN', updateScope: 'ALL' },
    } as never);
    tx.record.findMany.mockResolvedValue([]);
    expect(
      await repo.listForTurns(context, conversationId, [turnId]),
    ).toMatchObject([{ targetSummary: '', changes: [] }]);
    expect(tx.record.findMany).toHaveBeenCalledWith({
      where: {
        tenantId: context.tenantId,
        objectId: 'object-id',
        id: { in: [id] },
        deletedAt: null,
        ownerMemberId: context.memberId,
      },
      select: { id: true },
    });
    expect(tx.record.findMany).toHaveBeenCalledTimes(1);
    jest.mocked(resolvePublishedObjectInTransaction).mockResolvedValue({
      ...resolved,
      access: { ...resolved.access, readScope: 'ALL', updateScope: 'OWN' },
    } as never);
    tx.record.findMany.mockResolvedValue([{ id }]);
    expect(await repo.getOwned(context, id)).toMatchObject({
      targetSummary: 'Record',
    });
    expect(tx.record.findMany.mock.lastCall![0].where).not.toHaveProperty(
      'ownerMemberId',
    );
  });

  it('batches history record visibility once for each object', async () => {
    const { repo, tx } = setup();
    tx.aiOperation.findMany.mockResolvedValue([
      row,
      {
        ...row,
        id: 'second-operation',
        turnId: 'second-turn',
        targetRefJson: { objectCode: 'demo', recordId: 'second-record' },
      },
    ] as never);
    const views = await repo.listForTurns(context, conversationId, [
      turnId,
      'second-turn',
    ]);
    expect(views).toMatchObject([
      { targetSummary: 'Record' },
      { targetSummary: '' },
    ]);
    expect(resolvePublishedObjectInTransaction).toHaveBeenCalledTimes(1);
    expect(tx.record.findMany).toHaveBeenCalledTimes(1);
    expect(tx.record.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: containing({ id: { in: [id, 'second-record'] } }),
      }),
    );
  });

  it('returns not found if owner membership/conversation cannot be locked', async () => {
    const { repo, tx, queryRaw, updateMany } = setup();
    queryRaw.mockResolvedValueOnce([]);
    expect(await repo.lockOwned(tx as never, context, id)).toEqual({
      kind: 'NOT_FOUND',
    });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('locks in caller transaction and commits expiry instead of throwing after update', async () => {
    const { repo, tx, runner, updateMany } = setup({
      ...row,
      expiresAt: new Date(Date.now() - 10_000),
    });
    const outcome = await repo.lockOwned(tx as never, context, id);
    expect(outcome).toMatchObject({ kind: 'EXPIRED' });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: containing({
          id,
          tenantId: context.tenantId,
          requestedByMemberId: context.memberId,
          status: 'PROPOSED',
        }),
        data: containing({ status: 'EXPIRED' }),
      }),
    );
    expect(runner.withTenant).not.toHaveBeenCalled();
  });

  it('never replays an executed operation, returning stored result', async () => {
    const result = { recordId: id };
    const { repo, tx, updateMany } = setup({
      ...row,
      status: 'EXECUTED',
      resultJson: result,
    });
    expect(await repo.lockOwned(tx as never, context, id)).toMatchObject({
      kind: 'EXECUTED',
      result,
    });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('writes audit linkage and result in caller transaction only for proposed operation', async () => {
    const { repo, tx, runner, updateMany } = setup();
    await repo.markExecuted(tx as never, context, id, id, { recordId: id });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: containing({
          id,
          status: 'PROPOSED',
          requestedByMemberId: context.memberId,
        }),
        data: containing({
          status: 'EXECUTED',
          auditId: id,
          confirmedByMemberId: context.memberId,
          resultJson: { recordId: id },
        }),
      }),
    );
    expect(runner.withTenant).not.toHaveBeenCalled();
  });

  it('does not report success when execution state transition loses its race', async () => {
    const { repo, tx, updateMany } = setup();
    updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      repo.markExecuted(tx as never, context, id, id, { recordId: id }),
    ).rejects.toMatchObject({ code: 'AI_TURN_NOT_FOUND' });
  });

  it('persists domain failure separately and conditionally, never overwriting executed', async () => {
    const { repo, runner, updateMany } = setup();
    updateMany.mockResolvedValueOnce({ count: 0 });
    await repo.markFailureIfProposed(
      context,
      id,
      'CONFLICTED',
      'RECORD_VERSION_CONFLICT',
    );
    expect(runner.withTenant).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: containing({
          id,
          status: 'PROPOSED',
          requestedByMemberId: context.memberId,
        }),
        data: containing({
          status: 'CONFLICTED',
          failureCode: 'RECORD_VERSION_CONFLICT',
        }),
      }),
    );
  });

  it('strips internal field keys from the initial preview/stream result while storing them', async () => {
    const { repo, tx, queryRaw } = setup();
    queryRaw.mockResolvedValueOnce([{ created_at: new Date() }]);
    Object.assign(tx, {
      aiConversation: {
        findFirst: jest.fn().mockResolvedValue({ id: conversationId }),
      },
      aiMessage: { findFirst: jest.fn().mockResolvedValue({ id: turnId }) },
    });
    const display = {
      title: '修改记录',
      titleFieldKey: 'name',
      targetSummary: 'Record',
      validationWarnings: [],
      changes: [
        { fieldKey: 'name', label: 'Name', before: 'Old', after: 'New' },
      ],
    };
    tx.aiOperation.create.mockResolvedValueOnce({
      ...row,
      operationType: 'UPDATE_RECORD',
      displayChangesJson: display,
    });
    const view = await repo.createValidatedInTransaction(
      tx as never,
      context,
      turnId,
      {
        conversationId,
        operationType: 'UPDATE_RECORD',
        requestText: 'update',
        proposal: { values: { name: 'New' } },
        targetRef: { objectCode: 'demo', recordId: id },
        expectedVersion: 1,
        expectedPublicationId: id,
      },
      display,
    );
    expect(view.changes).toEqual([
      { label: 'Name', before: 'Old', after: 'New' },
    ]);
    expect(view.targetSummary).toBe('Record');
    expect(JSON.stringify(view)).not.toMatch(/fieldKey|titleFieldKey/);
    expect(tx.aiOperation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: containing({ displayChangesJson: display }),
      }),
    );
  });

  it('creates in the supplied transaction without opening a nested tenant runner', async () => {
    const { repo, tx, runner, queryRaw } = setup();
    queryRaw.mockResolvedValueOnce([
      { created_at: new Date('2026-09-24T12:34:56.789Z') },
    ]);
    Object.assign(tx, {
      aiConversation: {
        findFirst: jest.fn().mockResolvedValue({ id: conversationId }),
      },
      aiMessage: { findFirst: jest.fn().mockResolvedValue({ id: turnId }) },
    });
    await repo.createValidatedInTransaction(
      tx as never,
      context,
      turnId,
      {
        conversationId,
        operationType: 'ADD_ACTIVITY_NOTE',
        requestText: 'note',
        proposal: { content: 'note' },
        targetRef: { recordId: id },
        expectedVersion: 1,
        expectedPublicationId: id,
      },
      {
        title: 'Note',
        targetSummary: 'Record',
        changes: [],
        validationWarnings: [],
      },
    );
    expect(runner.withTenant).not.toHaveBeenCalled();
    expect(tx.aiOperation.create).toHaveBeenCalledWith({
      data: containing({
        createdAt: new Date('2026-09-24T12:34:56.789Z'),
        expiresAt: new Date('2026-09-24T12:49:56.789Z'),
      }),
    });
  });

  it('uses one database instant for creation and exact 15-minute expiry', async () => {
    const { repo, tx, queryRaw } = setup();
    const createdAt = new Date('2026-09-24T12:34:56.789Z');
    queryRaw.mockResolvedValueOnce([{ created_at: createdAt }]);
    Object.assign(tx, {
      aiConversation: {
        findFirst: jest.fn().mockResolvedValue({ id: conversationId }),
      },
      aiMessage: { findFirst: jest.fn().mockResolvedValue({ id: turnId }) },
    });
    await repo.createValidated(
      context,
      turnId,
      {
        conversationId,
        operationType: 'ADD_ACTIVITY_NOTE',
        requestText: 'note',
        proposal: { content: 'note' },
        targetRef: { recordId: id },
        expectedVersion: 1,
        expectedPublicationId: id,
      },
      {
        title: 'Note',
        targetSummary: 'Record',
        changes: [],
        validationWarnings: [],
      },
    );
    expect(tx.aiOperation.create).toHaveBeenCalledWith({
      data: containing({
        createdAt,
        expiresAt: new Date('2026-09-24T12:49:56.789Z'),
      }),
    });
  });

  it('does not create a proposal for a turn outside its owning conversation', async () => {
    const { repo, tx } = setup();
    Object.assign(tx, {
      aiConversation: {
        findFirst: jest.fn().mockResolvedValue({ id: conversationId }),
      },
      aiMessage: { findFirst: jest.fn().mockResolvedValue(null) },
    });
    await expect(
      repo.createValidated(
        context,
        turnId,
        {
          conversationId,
          operationType: 'ADD_ACTIVITY_NOTE',
          requestText: 'note',
          proposal: { content: 'note' },
          targetRef: { recordId: id },
          expectedVersion: 1,
          expectedPublicationId: id,
        },
        {
          title: 'Note',
          targetSummary: 'Record',
          changes: [],
          validationWarnings: [],
        },
      ),
    ).rejects.toMatchObject({ code: 'AI_TURN_NOT_FOUND' });
    expect(tx.aiOperation.create).not.toHaveBeenCalled();
  });

  it('persists allowlisted field failure codes without overwriting non-proposed operations', async () => {
    const { repo, tx, updateMany } = setup();
    await repo.markFailureIfProposed(context, id, 'FAILED', 'FIELD_INVALID', {
      name: 'FIELD_INVALID',
      phone: 'FIELD_REQUIRED',
    });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: containing({ id, status: 'PROPOSED' }),
        data: containing({
          status: 'FAILED',
          displayChangesJson: containing({
            failureFieldCodes: {
              name: 'FIELD_INVALID',
              phone: 'FIELD_REQUIRED',
            },
          }),
        }),
      }),
    );
    expect(tx.aiOperation.findFirst).toHaveBeenCalled();
  });

  it('ignores unapproved codes and oversized field keys before persistence', async () => {
    const { repo, updateMany } = setup();
    await repo.markFailureIfProposed(context, id, 'FAILED', 'FIELD_INVALID', {
      name: 'FIELD_INVALID',
      other: 'NOT_ALLOWLISTED',
      ['x'.repeat(121)]: 'FIELD_REQUIRED',
    } as never);
    expect(
      (
        updateMany.mock.calls[0][0] as {
          data: { displayChangesJson: { failureFieldCodes: unknown } };
        }
      ).data.displayChangesJson.failureFieldCodes,
    ).toEqual({
      name: 'FIELD_INVALID',
    });
  });

  it('projects current editable field failures using fixed messages and own-property checks', async () => {
    const { repo, tx } = setup();
    jest.mocked(resolvePublishedObjectInTransaction).mockResolvedValue({
      ...resolved,
      schema: {
        ...resolved.schema,
        fields: [
          { fieldKey: 'name', label: '客户名称' },
          { fieldKey: 'phone', label: '手机' },
        ],
      },
      access: {
        ...resolved.access,
        canUpdate: true,
        updateScope: 'ALL',
        fields: { name: 'EDIT', phone: 'HIDDEN' },
      },
    } as never);
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...row,
      operationType: 'UPDATE_RECORD',
      status: 'FAILED',
      displayChangesJson: {
        ...row.displayChangesJson,
        failureFieldCodes: Object.assign(
          Object.create({ inherited: 'FIELD_INVALID' }) as object,
          {
            name: 'FIELD_REQUIRED',
            phone: 'FIELD_INVALID',
            constructor: 'FIELD_INVALID',
            unknown: 'FIELD_INVALID',
          },
        ),
      },
    });
    const view = await repo.getOwned(context, id);
    expect(view?.fieldErrors).toEqual({
      name: ['客户名称：请填写必填字段。'],
    });
    expect(view).not.toHaveProperty('fieldErrors.phone');
  });

  it('does not expose stored codes for non-failed proposals or revoked update permission', async () => {
    const { repo, tx } = setup();
    const failed = {
      ...row,
      operationType: 'UPDATE_RECORD',
      status: 'FAILED',
      displayChangesJson: {
        ...row.displayChangesJson,
        failureFieldCodes: { name: 'FIELD_INVALID' },
      },
    };
    jest.mocked(resolvePublishedObjectInTransaction).mockResolvedValue({
      ...resolved,
      access: {
        ...resolved.access,
        canUpdate: true,
        updateScope: 'ALL',
        fields: { name: 'EDIT' },
      },
    } as never);
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...failed,
      status: 'PROPOSED',
    });
    expect((await repo.getOwned(context, id))?.fieldErrors).toEqual({});
    tx.aiOperation.findFirst.mockResolvedValueOnce(failed);
    jest.mocked(resolvePublishedObjectInTransaction).mockResolvedValue({
      ...resolved,
      access: {
        ...resolved.access,
        canUpdate: false,
        updateScope: 'ALL',
        fields: { name: 'EDIT' },
      },
    } as never);
    expect((await repo.getOwned(context, id))?.fieldErrors).toEqual({});
  });

  it('redacts field errors after ownership loss when read scope is ALL but update scope is OWN', async () => {
    const { repo, tx } = setup();
    jest.mocked(resolvePublishedObjectInTransaction).mockResolvedValue({
      ...resolved,
      access: {
        ...resolved.access,
        canUpdate: true,
        readScope: 'ALL',
        updateScope: 'OWN',
        fields: { name: 'EDIT' },
      },
    } as never);
    tx.aiOperation.findFirst.mockResolvedValue({
      ...row,
      operationType: 'UPDATE_RECORD',
      status: 'FAILED',
      displayChangesJson: {
        ...row.displayChangesJson,
        failureFieldCodes: { name: 'FIELD_INVALID' },
      },
    });
    tx.record.findMany
      .mockResolvedValueOnce([{ id }])
      .mockResolvedValueOnce([]);
    const view = await repo.getOwned(context, id);
    expect(view?.targetSummary).toBe('Record');
    expect(view?.fieldErrors).toEqual({});
    expect(tx.record.findMany).toHaveBeenCalledWith({
      where: containing({ ownerMemberId: context.memberId }),
      select: { id: true },
    });
  });

  it('ignores malformed and prototype-key stored field failure codes', async () => {
    const { repo, tx } = setup();
    jest.mocked(resolvePublishedObjectInTransaction).mockResolvedValue({
      ...resolved,
      schema: {
        ...resolved.schema,
        fields: [...resolved.schema.fields, { fieldKey: 'constructor' }],
      },
      access: {
        ...resolved.access,
        canUpdate: true,
        updateScope: 'ALL',
        fields: { name: 'EDIT', constructor: 'EDIT' },
      },
    } as never);
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...row,
      operationType: 'UPDATE_RECORD',
      status: 'FAILED',
      displayChangesJson: {
        ...row.displayChangesJson,
        failureFieldCodes: {
          name: ['untrusted'],
          constructor: 'FIELD_INVALID',
        },
      },
    });
    expect((await repo.getOwned(context, id))?.fieldErrors).toEqual({});
  });

  it('defaults field errors to an empty object for malformed stored maps', async () => {
    const { repo, tx } = setup();
    tx.aiOperation.findFirst.mockResolvedValueOnce({
      ...row,
      displayChangesJson: {
        ...row.displayChangesJson,
        failureFieldCodes: null,
      },
    });
    expect((await repo.getOwned(context, id))?.fieldErrors).toEqual({});
  });

  it('projects a safe display without returning raw candidate or request text', async () => {
    const { repo } = setup();
    const view = await repo.getOwned(context, id);
    expect(view).toMatchObject({
      proposalId: id,
      status: 'PROPOSED',
      operation: 'ADD_ACTIVITY_NOTE',
    });
    expect(JSON.stringify(view)).not.toContain('secret');
    expect(JSON.stringify(view)).not.toContain('requestText');
    expect(
      (await repo.listForTurns(context, conversationId, [turnId]))[0],
    ).toEqual(view);
  });
});
