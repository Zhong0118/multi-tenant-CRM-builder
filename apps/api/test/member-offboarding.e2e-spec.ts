import request from 'supertest';
import {
  closeCriticalHarness,
  createCriticalHarness,
  provisionCriticalFixture,
  type CriticalFixture,
  type CriticalHarness,
} from './helpers/critical-fixture';

describe('membership grants after offboarding (HTTP + PostgreSQL)', () => {
  let h: CriticalHarness;
  let f: CriticalFixture;
  const write = (method: 'post' | 'patch', path: string, body: object) =>
    request(h.app.getHttpServer())
      [method](`/api/v1/workspaces/${f.tenantA.code}/${path}`)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', f.admin.cookie)
      .send(body);
  const status = (id: string, status: string) =>
    write('patch', 'members/' + id, { status });
  const enableSeat = (tenantId: string, memberId: string) =>
    h.adminDatabase.telephonyMemberBinding.create({
      data: {
        tenantId,
        memberId,
        enabled: true,
        allowPhoneChange: true,
        allowManual: true,
        seatId: 'MOCK-1',
        phone: '13911113002',
      },
    });
  const binding = (tenantId: string, memberId: string) =>
    h.adminDatabase.telephonyMemberBinding.findUniqueOrThrow({
      where: { tenantId_memberId: { tenantId, memberId } },
    });

  beforeAll(async () => {
    h = await createCriticalHarness();
  });
  beforeEach(async () => {
    f = await provisionCriticalFixture(h);
  });
  afterEach(async () => {
    if (!f) return;
    await h.adminDatabase.memberFieldPermission.deleteMany({
      where: { tenantId: f.tenantA.id },
    });
  });
  afterAll(async () => {
    if (h) await closeCriticalHarness(h);
  });

  it('retires group leadership, grants and local calling without affecting the same user elsewhere', async () => {
    const db = h.adminDatabase;
    const tenantId = f.tenantA.id;
    const memberId = f.employee.memberId;
    const other = await db.tenantMember.create({
      data: {
        tenantId: f.tenantB.id,
        role: 'EMPLOYEE',
        userId: f.employee.userId,
      },
    });
    const foreign = await enableSeat(f.tenantB.id, other.id);
    await enableSeat(tenantId, memberId);
    await write('post', 'member-groups', {
      name: '销售一组',
      leaderMemberId: memberId,
      telephonyManagers: [{ memberId, canViewRecordings: true }],
      memberIds: [memberId, f.otherEmployee.memberId],
      reportingLines: [
        { memberId: f.otherEmployee.memberId, supervisorMemberId: memberId },
      ],
    }).expect(201);
    const objectId = f.object.id;
    const policy = await db.objectPermission.create({
      data: {
        tenantId,
        objectId,
        subjectType: 'MEMBER',
        subjectMemberId: memberId,
        canCreate: true,
        canRead: true,
        canUpdate: true,
        canExport: true,
        canImport: true,
        readScope: 'GROUP',
        updateScope: 'OWN',
        groupFieldAccess: { secret: 'EDIT' },
      },
    });
    const fields = await db.fieldDefinition.findMany({
      where: { tenantId, objectId },
    });
    await db.memberFieldPermission.createMany({
      data: fields.map((field) => ({
        tenantId,
        objectId,
        fieldId: field.id,
        memberId,
        access:
          field.fieldKey === 'name' ? ('HIDDEN' as const) : ('EDIT' as const),
      })),
    });
    await write('post', 'members/' + memberId + '/offboarding', {
      recipientMemberId: f.admin.memberId,
    }).expect(201);
    expect(
      await db.memberGroupTelephonyManager.count({
        where: { tenantId, memberId },
      }),
    ).toBe(0);
    expect(await binding(tenantId, memberId)).toMatchObject({
      enabled: false,
      allowPhoneChange: false,
      allowManual: false,
      seatId: 'MOCK-1',
      version: 2,
    });
    await write('post', 'invitations', {
      phone: '13911113002',
      role: 'TENANT_ADMIN',
    })
      .expect(409)
      .expect((res) =>
        expect(res.body).toMatchObject({ code: 'INVITATION_CONFLICT' }),
      );
    await status(memberId, 'ACTIVE').expect(200);
    expect(
      await db.tenantMember.findUniqueOrThrow({ where: { id: memberId } }),
    ).toMatchObject({
      status: 'ACTIVE',
      role: 'EMPLOYEE',
      groupId: null,
    });
    expect(
      await db.memberGroup.findFirstOrThrow({ where: { tenantId } }),
    ).toMatchObject({ leaderMemberId: null, version: 2 });
    expect(
      await db.tenantMember.findUniqueOrThrow({
        where: { id: f.otherEmployee.memberId },
      }),
    ).toMatchObject({ supervisorMemberId: null, supervisorSince: null });
    expect(
      await db.objectPermission.findUniqueOrThrow({ where: { id: policy.id } }),
    ).toMatchObject({
      canRead: false,
      canCreate: false,
      canUpdate: false,
      canImport: false,
      canExport: false,
      readScope: 'NONE',
      updateScope: 'NONE',
      groupFieldAccess: null,
    });
    expect(
      await db.memberFieldPermission.count({
        where: { tenantId, memberId, access: 'HIDDEN' },
      }),
    ).toBe(fields.length);
    expect(await binding(tenantId, memberId)).toMatchObject({
      enabled: false,
      allowManual: false,
      allowPhoneChange: false,
    });
    expect(await binding(f.tenantB.id, other.id)).toEqual(foreign);
    expect(
      await db.auditLog.findFirstOrThrow({
        where: {
          tenantId,
          action: 'membership.offboarded',
          resourceId: memberId,
        },
      }),
    ).toMatchObject({
      after: {
        accessReset: true,
        seatDisabled: true,
        blockedObjects: 1,
        hiddenFields: fields.length,
      },
    });
  });

  it('retains a temporarily suspended administrator role but requires a new seat approval', async () => {
    const tenantId = f.tenantA.id;
    const { id } = await h.adminDatabase.tenantMember.create({
      data: { tenantId, userId: f.tenantBAdmin.userId, role: 'TENANT_ADMIN' },
    });
    await enableSeat(tenantId, id);
    await status(id, 'DISABLED').expect(200);
    const disabled = await binding(tenantId, id);
    expect(disabled).toMatchObject({
      enabled: false,
      allowManual: false,
      allowPhoneChange: false,
    });
    await write('patch', 'telephony/members/' + id, {
      version: disabled.version,
      enabled: true,
      phone: disabled.phone,
    })
      .expect(400)
      .expect((res) =>
        expect(res.body).toMatchObject({ code: 'OWNER_INVALID' }),
      );
    await status(id, 'ACTIVE')
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({ role: 'TENANT_ADMIN' }),
      );
    expect(await binding(tenantId, id)).toMatchObject({
      enabled: false,
      allowManual: false,
      allowPhoneChange: false,
    });
  });

  it('does not count a globally disabled account as the last remaining administrator', async () => {
    const db = h.adminDatabase;
    const userId = f.tenantBAdmin.userId;
    const { id } = await db.tenantMember.create({
      data: { tenantId: f.tenantA.id, userId, role: 'TENANT_ADMIN' },
    });
    await db.user.update({
      where: { id: userId },
      data: { status: 'DISABLED' },
    });
    await status(f.admin.memberId, 'DISABLED')
      .expect(409)
      .expect((res) =>
        expect(res.body).toMatchObject({ code: 'TENANT_ADMIN_REQUIRED' }),
      );
    await write('post', 'members/' + id + '/offboarding', {
      recipientMemberId: f.admin.memberId,
    }).expect(201);
    expect(
      await db.tenantMember.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({
      role: 'EMPLOYEE',
      status: 'DISABLED',
    });
  });

  it('also removes privileges on a legacy departure, without undoing later re-approval', async () => {
    const db = h.adminDatabase;
    const tenantId = f.tenantA.id;
    const { id } = await db.tenantMember.create({
      data: {
        tenantId,
        userId: f.tenantBAdmin.userId,
        role: 'TENANT_ADMIN',
        status: 'DISABLED',
      },
    });
    await enableSeat(tenantId, id);
    await db.auditLog.create({
      data: {
        tenantId,
        actorType: 'USER',
        actorId: f.admin.userId,
        action: 'membership.offboarded',
        resourceType: 'tenant_member',
        resourceId: id,
        requestId: 'legacy',
        after: { status: 'DISABLED' },
      },
    });
    await status(id, 'ACTIVE')
      .expect(200)
      .expect((res) => expect(res.body).toMatchObject({ role: 'EMPLOYEE' }));
    expect(await binding(tenantId, id)).toMatchObject({
      enabled: false,
      allowManual: false,
      allowPhoneChange: false,
    });
    await write('patch', 'members/' + id + '/role', {
      role: 'TENANT_ADMIN',
    }).expect(200);
    await status(id, 'DISABLED').expect(200);
    await status(id, 'ACTIVE')
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({ role: 'TENANT_ADMIN' }),
      );
  });
});
