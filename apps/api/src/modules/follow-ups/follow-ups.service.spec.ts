import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { PublishedObjectService } from '../objects/published-object.service';
import type { FollowUpsRepository } from './follow-ups.repository';
import {
  FollowUpsService,
  validateCreateFollowUpInput,
} from './follow-ups.service';

const context: TenantContext = {
  tenantId: 'tenant',
  tenantCode: 'demo',
  userId: 'user',
  memberId: 'me',
  role: 'EMPLOYEE',
};
function fixture() {
  const resolved = {
    schema: { object: { id: 'object', code: 'leads' } },
    access: {
      canRead: true,
      canUpdate: true,
      readScope: 'OWN',
      updateScope: 'OWN',
    },
  };
  const objects = {
    resolveRuntimeSchema: jest.fn().mockResolvedValue(resolved),
    listAccessible: jest.fn().mockResolvedValue([{ code: 'leads' }]),
  };
  const repository = {
    activeMember: jest.fn().mockResolvedValue({
      id: 'other',
      userId: 'other-user',
      role: 'EMPLOYEE',
    }),
    findRecord: jest
      .fn()
      .mockResolvedValue({ id: 'record', ownerMemberId: 'me' }),
    create: jest.fn().mockResolvedValue({ id: 'task' }),
    find: jest.fn().mockResolvedValue({
      id: 'task',
      recordId: 'record',
      objectCode: 'leads',
      version: 1,
      status: 'OPEN',
    }),
    update: jest.fn().mockResolvedValue({ id: 'task', status: 'DONE' }),
    list: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    listForAi: jest
      .fn<
        ReturnType<FollowUpsRepository['listForAi']>,
        Parameters<FollowUpsRepository['listForAi']>
      >()
      .mockResolvedValue([]),
    getTenantTimezone: jest.fn().mockResolvedValue('Asia/Shanghai'),
    workbench: jest.fn().mockResolvedValue({
      timezone: 'Asia/Shanghai',
      counts: { allOpen: 0, overdue: 0, today: 0, upcoming: 0 },
      preview: { overdue: [], today: [], upcoming: [] },
    }),
  };
  const service = new FollowUpsService(
    repository as unknown as FollowUpsRepository,
    objects as unknown as PublishedObjectService,
  );
  return { service, repository, resolved, objects };
}
describe('shared follow-up creation validation', () => {
  it.each(['x'.repeat(201), ' '.repeat(201)])(
    'rejects titles longer than the HTTP 200-character bound',
    (title) => {
      expect(() =>
        validateCreateFollowUpInput({ title, dueAt: '2026-09-10T08:00:00Z' }),
      ).toThrow(ApiException);
    },
  );
  it.each(['2026-02-30T08:00:00Z', '2026-09-10T08:00:00', 'not-a-date'])(
    'rejects invalid or non-strict dueAt %s',
    (dueAt) => {
      expect(() =>
        validateCreateFollowUpInput({ title: 'Call', dueAt }),
      ).toThrow(ApiException);
    },
  );
  it('returns the trimmed title and original valid timezone-qualified date', () => {
    expect(
      validateCreateFollowUpInput({
        title: '  Call  ',
        dueAt: '2026-09-10T08:00:00+08:00',
      }),
    ).toEqual({ title: 'Call', dueAt: '2026-09-10T08:00:00+08:00' });
  });
});

describe('personal record follow-ups', () => {
  it.each([
    { version: 1, status: null },
    { version: 1, dueAt: null },
    { version: 1, dueAt: 'bad-date' },
  ])('rejects malformed update %j without writing', async (input) => {
    const { service, repository } = fixture();
    await expect(
      service.update(context, 'task', input as never, { requestId: 'req' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('rejects follow-up creation on pool records even with ALL update access', async () => {
    const { service, repository, resolved } = fixture();
    resolved.access.readScope = 'ALL';
    resolved.access.updateScope = 'ALL';
    repository.findRecord.mockResolvedValue({
      id: 'record',
      ownerMemberId: null,
      inPublicPool: true,
    });
    await expect(
      service.create(
        context,
        {
          objectCode: 'leads',
          recordId: 'record',
          title: 'Call',
          dueAt: '2026-12-01T00:00:00Z',
        },
        { requestId: 'test' },
      ),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
  });

  it('denies creating a follow-up on a record outside OWN scope', async () => {
    const { service, repository } = fixture();
    repository.findRecord.mockResolvedValue({
      id: 'record',
      ownerMemberId: 'other',
    });
    await expect(
      service.create(
        context,
        {
          objectCode: 'leads',
          recordId: 'record',
          title: 'Call',
          dueAt: '2026-09-10T08:00:00Z',
        },
        { requestId: 'req' },
      ),
    ).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
    expect(repository.create).not.toHaveBeenCalled();
  });

  it.each([
    { title: '   ', dueAt: '2026-09-10T08:00:00Z' },
    { title: 'Call', dueAt: '2026-09-10T08:00:00' },
    { title: 'Call', dueAt: 'not-a-date' },
    { title: 42, dueAt: '2026-09-10T08:00:00Z' },
  ])('rejects an invalid follow-up create input %j', async (input) => {
    const { service, repository } = fixture();
    await expect(
      service.create(
        context,
        { objectCode: 'leads', recordId: 'record', ...input } as never,
        { requestId: 'req' },
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('trims the title and hands the resolved record scope to the repository transaction', async () => {
    const { service, repository } = fixture();
    await service.create(
      context,
      {
        objectCode: 'leads',
        recordId: 'record',
        title: '  Call  ',
        dueAt: '2026-09-10T08:00:00Z',
      },
      { requestId: 'req' },
    );
    expect(repository.create).toHaveBeenCalledTimes(1);
    expect(repository.create).toHaveBeenCalledWith(
      context,
      {
        objectCode: 'leads',
        recordId: 'record',
        title: 'Call',
        dueAt: '2026-09-10T08:00:00Z',
      },
      { requestId: 'req' },
      {
        objectId: 'object',
        recordId: 'record',
        expectedRole: 'EMPLOYEE',
        requiredOwnerMemberId: 'me',
      },
    );
  });

  it('lets a company administrator assign a new task to a member who can work on the record', async () => {
    const { service, repository, objects, resolved } = fixture();
    resolved.access.readScope = 'ALL';
    resolved.access.updateScope = 'ALL';
    const admin = {
      ...context,
      memberId: 'admin',
      role: 'TENANT_ADMIN' as const,
    };
    await service.create(
      admin,
      {
        objectCode: 'leads',
        recordId: 'record',
        title: '回访',
        dueAt: '2026-09-10T08:00:00Z',
        assigneeMemberId: 'other',
      },
      { requestId: 'req' },
    );
    expect(repository.activeMember).toHaveBeenCalledWith(admin, 'other');
    // The record is checked again as the assignee would see it.
    expect(objects.resolveRuntimeSchema).toHaveBeenLastCalledWith(
      expect.objectContaining({ memberId: 'other', role: 'EMPLOYEE' }),
      'leads',
    );
    const [, created] = repository.create.mock.calls[0] as unknown[];
    expect(created).toMatchObject({
      assigneeMemberId: 'other',
    });
  });

  it('keeps employees scheduling for themselves and refuses inactive assignees', async () => {
    const { service, repository } = fixture();
    await expect(
      service.create(
        context,
        {
          objectCode: 'leads',
          recordId: 'record',
          title: '回访',
          dueAt: '2026-09-10T08:00:00Z',
          assigneeMemberId: 'other',
        },
        { requestId: 'req' },
      ),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });

    repository.activeMember.mockResolvedValue(null);
    await expect(
      service.create(
        { ...context, role: 'TENANT_ADMIN' },
        {
          objectCode: 'leads',
          recordId: 'record',
          title: '回访',
          dueAt: '2026-09-10T08:00:00Z',
          assigneeMemberId: 'gone',
        },
        { requestId: 'req' },
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('rechecks UPDATE permission when completing an existing task', async () => {
    const { service, repository, resolved } = fixture();
    resolved.access.canUpdate = false;
    await expect(
      service.update(
        context,
        'task',
        { version: 1, status: 'DONE' },
        { requestId: 'req' },
      ),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
    expect(repository.update).not.toHaveBeenCalled();
  });
  it('rejects stale versions and prevents reopening terminal tasks', async () => {
    const { service, repository } = fixture();
    await expect(
      service.update(
        context,
        'task',
        { version: 2, status: 'DONE' },
        { requestId: 'req' },
      ),
    ).rejects.toMatchObject({ code: 'RECORD_VERSION_CONFLICT' });
    repository.find.mockResolvedValue({
      id: 'task',
      recordId: 'record',
      objectCode: 'leads',
      version: 1,
      status: 'DONE',
    });
    await expect(
      service.update(
        context,
        'task',
        { version: 1, dueAt: '2026-09-11T08:00:00Z' },
        { requestId: 'req' },
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('follow-up reassignment', () => {
  it('denies inactive recipients and performs no mutation', async () => {
    const { service, repository } = fixture();
    repository.activeMember.mockResolvedValue(null);
    await expect(
      service.update(
        context,
        'task',
        { version: 1, assigneeMemberId: 'other' },
        { requestId: 'req' },
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(repository.update).not.toHaveBeenCalled();
  });
  it('evaluates OWN permissions as the recipient, rather than the actor', async () => {
    const { service, repository } = fixture();
    await expect(
      service.update(
        context,
        'task',
        { version: 1, assigneeMemberId: 'other' },
        { requestId: 'req' },
      ),
    ).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
    expect(repository.update).not.toHaveBeenCalled();
  });
  it('passes both mutation scopes only when recipient can access the record', async () => {
    const { service, repository, resolved } = fixture();
    resolved.access.readScope = 'ALL';
    resolved.access.updateScope = 'ALL';
    await service.update(
      context,
      'task',
      { version: 1, assigneeMemberId: 'other' },
      { requestId: 'req' },
    );
    expect(repository.update).toHaveBeenCalledWith(
      context,
      'task',
      { version: 1, assigneeMemberId: 'other' },
      { requestId: 'req' },
      expect.objectContaining({ recordId: 'record' }),
      expect.objectContaining({ recordId: 'record' }),
    );
  });
});

describe('personal follow-up workbench', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('resolves the actor scopes and the exact tenant-calendar range once', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-17T02:00:00.000Z'));
    const { service, repository, objects } = fixture();

    await service.workbench(context);

    expect(objects.listAccessible).toHaveBeenCalledWith(context);
    expect(repository.getTenantTimezone).toHaveBeenCalledWith(context);
    expect(repository.workbench).toHaveBeenCalledTimes(1);
    expect(repository.workbench).toHaveBeenCalledWith(
      context,
      [
        {
          objectId: 'object',
          ownerMemberId: 'me',
          updateOwnerMemberId: 'me',
          canUpdate: true,
        },
      ],
      {
        now: new Date('2026-09-17T02:00:00.000Z'),
        todayStart: new Date('2026-09-16T16:00:00.000Z'),
        tomorrowStart: new Date('2026-09-17T16:00:00.000Z'),
        day8Start: new Date('2026-09-24T16:00:00.000Z'),
      },
      'Asia/Shanghai',
    );
  });

  it('accepts no actor-selection argument at all', () => {
    const { service } = fixture();

    // The Workbench is always "my own". A second parameter — including an
    // optional one — would let a caller name another member, so the arity is
    // asserted rather than merely documented.
    expect(service.workbench.length).toBe(1);
  });

  it('fails closed on an invalid tenant timezone without querying', async () => {
    const { service, repository } = fixture();
    repository.getTenantTimezone.mockResolvedValue('Not/A_Timezone');

    await expect(service.workbench(context)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    expect(repository.workbench).not.toHaveBeenCalled();
  });

  it('fails closed when the tenant has no timezone configured', async () => {
    const { service, repository } = fixture();
    repository.getTenantTimezone.mockResolvedValue(null);

    await expect(service.workbench(context)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    expect(repository.workbench).not.toHaveBeenCalled();
  });
});

describe('personal follow-up AI read', () => {
  const admin: TenantContext = { ...context, role: 'TENANT_ADMIN' };

  it('binds assignee to the actor and has no assignee parameter', async () => {
    const { service, repository, objects } = fixture();
    const input = {
      status: 'OPEN' as const,
      dueFrom: '2026-09-01T00:00:00.000Z',
      dueTo: '2026-09-30T00:00:00.000Z',
      recordId: '018f47a2-4b5c-7d8e-9f01-00000000000f',
      limit: 10,
    };

    await service.listForAi(context, input);

    expect(service.listForAi.length).toBe(2);
    expect(objects.listAccessible).toHaveBeenCalledWith(context);
    expect(repository.listForAi).toHaveBeenCalledWith(
      context,
      [
        {
          objectId: 'object',
          ownerMemberId: 'me',
          updateOwnerMemberId: 'me',
          canUpdate: true,
        },
      ],
      input,
    );
    expect(repository.listForAi.mock.calls[0][2]).not.toHaveProperty(
      'assigneeMemberId',
    );
  });

  it('still binds TENANT_ADMIN to own follow-ups, not a team list', async () => {
    const { service, repository, resolved } = fixture();
    resolved.access.readScope = 'ALL';
    resolved.access.updateScope = 'ALL';

    await service.listForAi(admin, { limit: 20 });

    expect(repository.listForAi).toHaveBeenCalledWith(
      admin,
      [
        {
          objectId: 'object',
          ownerMemberId: undefined,
          updateOwnerMemberId: undefined,
          canUpdate: true,
        },
      ],
      { limit: 20 },
    );
  });

  it('returns the safe DTO without assignee or tenant ids', async () => {
    const { service, repository } = fixture();
    repository.listForAi.mockResolvedValue([
      {
        id: 'task-1',
        objectCode: 'leads',
        objectName: '销售线索',
        recordId: 'record',
        recordTitle: '张三',
        title: '回访客户',
        dueAt: '2026-09-20T00:00:00.000Z',
        status: 'OPEN',
        overdue: true,
      },
    ]);

    const items = await service.listForAi(context, { limit: 20 });

    expect(items).toEqual([
      {
        id: 'task-1',
        objectCode: 'leads',
        objectName: '销售线索',
        recordId: 'record',
        recordTitle: '张三',
        title: '回访客户',
        dueAt: '2026-09-20T00:00:00.000Z',
        dueAtLocal: '2026-09-20T08:00:00.000+08:00',
        timezone: 'Asia/Shanghai',
        status: 'OPEN',
        overdue: true,
      },
    ]);
    expect(JSON.stringify(items)).not.toMatch(/assignee|tenantId|memberId/);
  });

  it('rejects an invisible objectCode before querying follow-ups', async () => {
    const { service, repository, objects } = fixture();
    objects.resolveRuntimeSchema.mockRejectedValue(
      new ApiException('OBJECT_ACTION_FORBIDDEN', 403),
    );

    await expect(
      service.listForAi(context, { objectCode: 'secret', limit: 20 }),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
    expect(repository.listForAi).not.toHaveBeenCalled();
  });

  it('narrows readable scopes to the requested objectCode', async () => {
    const { service, repository, objects, resolved } = fixture();
    objects.listAccessible.mockResolvedValue([
      { code: 'leads' },
      { code: 'deals' },
    ]);
    objects.resolveRuntimeSchema.mockImplementation(
      (_ctx: TenantContext, code: string) =>
        Promise.resolve(
          code === 'leads'
            ? resolved
            : {
                schema: { object: { id: 'object-deals', code: 'deals' } },
                access: {
                  canRead: true,
                  canUpdate: true,
                  readScope: 'ALL',
                  updateScope: 'ALL',
                },
              },
        ),
    );

    await service.listForAi(context, { objectCode: 'leads', limit: 5 });

    expect(objects.resolveRuntimeSchema).toHaveBeenCalledWith(context, 'leads');
    expect(repository.listForAi.mock.calls[0][1]).toEqual([
      {
        objectId: 'object',
        ownerMemberId: 'me',
        updateOwnerMemberId: 'me',
        canUpdate: true,
      },
    ]);
  });
});

describe('AI follow-up local time', () => {
  it.each([
    ['Asia/Shanghai', '1900-01-01T00:00:00.000Z', '1900-01-01T00:00:00.000Z'],
    [
      'Asia/Shanghai',
      '2026-09-17T02:00:00.123Z',
      '2026-09-17T10:00:00.123+08:00',
    ],
    [
      'America/New_York',
      '2026-07-01T02:00:00.000Z',
      '2026-06-30T22:00:00.000-04:00',
    ],
    [
      'America/New_York',
      '2026-01-01T02:00:00.000Z',
      '2025-12-31T21:00:00.000-05:00',
    ],
    [
      'America/New_York',
      '2026-03-08T06:59:00.000Z',
      '2026-03-08T01:59:00.000-05:00',
    ],
    [
      'America/New_York',
      '2026-03-08T07:00:00.000Z',
      '2026-03-08T03:00:00.000-04:00',
    ],
    [
      'America/New_York',
      '2026-11-01T05:30:00.000Z',
      '2026-11-01T01:30:00.000-04:00',
    ],
    [
      'America/New_York',
      '2026-11-01T06:30:00.000Z',
      '2026-11-01T01:30:00.000-05:00',
    ],
  ])(
    'returns a valid timezone-qualified due time for %s at %s',
    async (timezone, dueAt, dueAtLocal) => {
      const { service, repository } = fixture();
      repository.getTenantTimezone.mockResolvedValue(timezone);
      repository.listForAi.mockResolvedValue([
        {
          id: 'task',
          objectCode: 'leads',
          objectName: '线索',
          recordId: 'record',
          recordTitle: '客户',
          title: '回访',
          dueAt,
          status: 'OPEN',
          overdue: false,
        },
      ]);

      const items = await service.listForAi(context, { limit: 20 });

      expect(items).toEqual([
        expect.objectContaining({ dueAt, dueAtLocal, timezone }),
      ]);
      expect(Date.parse(items[0].dueAtLocal)).toBe(Date.parse(dueAt));
      expect(repository.getTenantTimezone).toHaveBeenCalledWith(context);
      expect(repository.listForAi).toHaveBeenCalledWith(
        context,
        [
          expect.objectContaining({
            objectId: 'object',
            ownerMemberId: 'me',
          }),
        ],
        { limit: 20 },
      );
    },
  );

  it.each([null, '', 'Not/A_Timezone'])(
    'rejects unusable timezone %s without returning misleading dates',
    async (timezone) => {
      const { service, repository } = fixture();
      repository.getTenantTimezone.mockResolvedValue(timezone);
      await expect(
        service.listForAi(context, { limit: 20 }),
      ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
      expect(repository.listForAi).not.toHaveBeenCalled();
    },
  );
});
