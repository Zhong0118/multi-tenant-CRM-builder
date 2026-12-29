import { avatarUrl } from '../users/avatar-codec';
import { transferSettings } from '../objects/effective-access';
import type { PublishedFieldAccess } from '../objects/object-schema';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@crm/database';

import type { TenantContext } from '../../common/tenancy/tenant-context';
import type {
  WorkspaceResolution,
  WorkspaceResolver,
} from '../../common/tenancy/workspace.guard';
import { ApiException } from '../../common/errors/api.exception';
import { sessionMembershipFilter } from '../../common/tenancy/session-membership';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuditService } from '../audit/audit.service';
import { lockObjectConfiguration } from '../objects/object-configuration-lock';
import { parsePublishedObjectSchema } from '../objects/published-object.service';
import type {
  InvitationPage,
  InvitationPageQuery,
  MemberPageQuery,
  MembershipsRepository,
  MembershipStore,
  MemberObjectAccessSource,
  MemberFieldAccessChange,
  MemberObjectPolicy,
  TenantMemberSummary,
  WorkspaceSummary,
} from './memberships.service';

const SET_USER = "SELECT set_config('app.user_id', $1, true)";
const SET_TENANT = "SELECT set_config('app.tenant_id', $1, true)";

@Injectable()
export class PrismaMembershipsRepository
  implements MembershipsRepository, WorkspaceResolver
{
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  withTenant<T>(
    context: TenantContext,
    work: (store: MembershipStore) => Promise<T>,
  ): Promise<T> {
    return this.database.transaction(async (transaction) => {
      await transaction.$queryRawUnsafe(SET_USER, context.userId);
      await transaction.$queryRawUnsafe(SET_TENANT, context.tenantId);
      return work(
        new PrismaMembershipStore(transaction, this.audit, context.tenantId),
      );
    });
  }

  listWorkspaces(
    userId: string,
    sessionCreatedAt: Date,
  ): Promise<WorkspaceSummary[]> {
    return this.database.transaction(async (transaction) => {
      await transaction.$queryRawUnsafe(SET_USER, userId);
      const members = await transaction.tenantMember.findMany({
        where: { userId, ...sessionMembershipFilter(sessionCreatedAt) },
        include: { tenant: true },
        orderBy: [{ tenant: { name: 'asc' } }, { id: 'asc' }],
      });
      // `tenants_member_select` only exposes a company while the membership is
      // ACTIVE, so the relation comes back empty for a member whose access was
      // revoked even though the foreign key guarantees a row exists. Returning
      // the membership anyway used to dereference null and answer 500; the
      // caller gets an empty list, which the account page already renders.
      return members.flatMap((member) => {
        const tenant = member.tenant as typeof member.tenant | null;
        if (!tenant) return [];
        return [
          {
            tenantId: member.tenantId,
            tenantCode: tenant.code,
            tenantName: tenant.name,
            tenantStatus: tenant.status,
            memberId: member.id,
            memberStatus: member.status,
            role: member.role,
          },
        ];
      });
    });
  }

  resolve(
    userId: string,
    tenantCode: string,
    sessionCreatedAt: Date,
  ): Promise<WorkspaceResolution | null> {
    return this.database.transaction(async (transaction) => {
      await transaction.$queryRawUnsafe(SET_USER, userId);
      const memberships = await transaction.tenantMember.findMany({
        where: { userId, ...sessionMembershipFilter(sessionCreatedAt) },
      });
      for (const member of memberships) {
        await transaction.$queryRawUnsafe(SET_TENANT, member.tenantId);
        const tenant = await transaction.tenant.findFirst({
          where: { id: member.tenantId, code: tenantCode },
        });
        if (tenant) {
          return {
            userId,
            tenantId: tenant.id,
            tenantCode: tenant.code,
            tenantName: tenant.name,
            tenantStatus: tenant.status,
            memberId: member.id,
            memberStatus: member.status,
            role: member.role,
          };
        }
      }
      return null;
    });
  }
}

class PrismaMembershipStore implements MembershipStore {
  constructor(
    private readonly transaction: Prisma.TransactionClient,
    private readonly audit: AuditService,
    private readonly tenantId: string,
  ) {}

  async lockAdminRoster(): Promise<void> {
    await lockObjectConfiguration(this.transaction, this.tenantId);
    await this.transaction.$queryRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${this.tenantId}, 0))::text
    `;
  }

  async isUsableMember(id: string) {
    return (
      (await this.transaction.tenantMember.count({
        where: {
          id,
          tenantId: this.tenantId,
          status: 'ACTIVE',
          user: { status: 'ACTIVE' },
        },
      })) === 1
    );
  }

  async isGroupLeader(id: string): Promise<boolean> {
    return (
      (await this.transaction.tenantMember.count({
        where: {
          id,
          tenantId: this.tenantId,
          role: 'EMPLOYEE',
          status: 'ACTIVE',
          user: { status: 'ACTIVE' },
          group: { leaderMemberId: id },
        },
      })) === 1
    );
  }

  async lockMembers(ids: string[]) {
    for (const id of ids)
      await this.transaction
        .$queryRaw`SELECT id FROM tenant_members WHERE tenant_id = ${this.tenantId}::uuid AND id = ${id}::uuid FOR NO KEY UPDATE`;
  }

  private async revokeReportingLines(id: string) {
    await this.transaction.tenantMember.updateMany({
      where: {
        tenantId: this.tenantId,
        OR: [
          { id, supervisorMemberId: { not: null } },
          { supervisorMemberId: id },
        ],
      },
      data: { supervisorMemberId: null, supervisorSince: null },
    });
  }

  private async revokeGroupAccess(id: string, leaveGroup: boolean) {
    // Bump the roster version to prevent a stale group editor from regranting
    // reporting lines on suspension or restoring a former leader on departure.
    await this.transaction.memberGroup.updateMany({
      where: {
        tenantId: this.tenantId,
        OR: [
          { members: { some: { id } } },
          { telephonyManagers: { some: { memberId: id } } },
        ],
      },
      data: { version: { increment: 1 } },
    });
    const revoked =
      await this.transaction.memberGroupTelephonyManager.deleteMany({
        where: { tenantId: this.tenantId, memberId: id },
      });
    await this.revokeReportingLines(id);
    if (leaveGroup) {
      await this.transaction.memberGroup.updateMany({
        where: { tenantId: this.tenantId, leaderMemberId: id },
        data: { leaderMemberId: null },
      });
    }
    return revoked.count;
  }

  async updateMemberRole(id: string, role: 'TENANT_ADMIN' | 'EMPLOYEE') {
    const promoted = role === 'TENANT_ADMIN';
    const revokedTelephonyGroups = promoted
      ? await this.revokeGroupAccess(id, true)
      : 0;
    const member = await this.transaction.tenantMember.update({
      where: { id, tenantId: this.tenantId },
      data: { role, ...(promoted ? { groupId: null } : {}) },
    });
    return {
      ...member,
      revokedTelephonyGroups,
      displayName: member.displayName ?? undefined,
    };
  }

  async offboardingCounts(id: string) {
    const records = await this.transaction.record.count({
      where: { tenantId: this.tenantId, ownerMemberId: id },
    });
    const openTasks = await this.transaction.recordFollowUp.count({
      where: { tenantId: this.tenantId, assigneeMemberId: id, status: 'OPEN' },
    });
    const workTasks = await this.transaction.workTask.count({
      where: { tenantId: this.tenantId, assigneeMemberId: id, status: 'OPEN' },
    });
    return { records, openTasks: openTasks + workTasks };
  }

  async offboardingRecipients(id: string) {
    const members = await this.transaction.tenantMember.findMany({
      where: {
        tenantId: this.tenantId,
        id: { not: id },
        user: { status: 'ACTIVE' },
        role: 'TENANT_ADMIN',
        status: 'ACTIVE',
      },
      include: { user: { select: { displayName: true, phone: true } } },
      orderBy: { id: 'asc' },
    });
    return members.map((member) => ({
      ...member,
      displayName: member.displayName ?? member.user.displayName,
      phone: member.user.phone,
    }));
  }

  async transferWork(source: string, recipient: string) {
    const records = await this.transaction.record.updateMany({
      where: { tenantId: this.tenantId, ownerMemberId: source },
      data: { ownerMemberId: recipient, version: { increment: 1 } },
    });
    const tasks = await this.transaction.recordFollowUp.updateMany({
      where: {
        tenantId: this.tenantId,
        assigneeMemberId: source,
        status: 'OPEN',
      },
      data: { assigneeMemberId: recipient, version: { increment: 1 } },
    });
    const workTasks = await this.transaction.workTask.updateMany({
      where: {
        tenantId: this.tenantId,
        assigneeMemberId: source,
        status: 'OPEN',
      },
      data: { assigneeMemberId: recipient, version: { increment: 1 } },
    });
    return { records: records.count, openTasks: tasks.count + workTasks.count };
  }

  async listMembers(page: MemberPageQuery) {
    const query = page.q?.trim();
    const where: Prisma.TenantMemberWhereInput = {
      tenantId: this.tenantId,
      role: page.role,
      status: page.status,
      groupId: page.groupId === 'NONE' ? null : page.groupId,
      ...(query
        ? {
            OR: [
              { displayName: { contains: query, mode: 'insensitive' } },
              {
                displayName: null,
                user: { displayName: { contains: query, mode: 'insensitive' } },
              },
              { user: { phone: { contains: query.replace(/\s+/gu, '') } } },
            ],
          }
        : {}),
    };
    const [members, total, activeAdminCount] = await Promise.all([
      this.transaction.tenantMember.findMany({
        where,
        include: {
          user: {
            select: {
              displayName: true,
              phone: true,
              status: true,
              avatarVersion: true,
            },
          },
          group: { select: { name: true, leaderMemberId: true } },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: (page.page - 1) * page.limit,
        take: page.limit,
      }),
      this.transaction.tenantMember.count({ where }),
      this.countActiveAdmins(),
    ]);
    return {
      items: members.map((member) => ({
        id: member.id,
        userId: member.userId,
        tenantId: member.tenantId,
        role: member.role,
        status: member.status,
        displayName: member.displayName ?? member.user.displayName,
        phone: member.user.phone,
        groupId: member.groupId,
        groupName: member.group?.name ?? null,
        jobTitle: member.jobTitle,
        avatarUrl: avatarUrl(member.userId, member.user.avatarVersion),
        isGroupLeader:
          member.role === 'EMPLOYEE' &&
          member.status === 'ACTIVE' &&
          member.user.status === 'ACTIVE' &&
          member.group?.leaderMemberId === member.id,
      })),
      page: page.page,
      limit: page.limit,
      total,
      activeAdminCount,
    };
  }

  async listInvitations(page: InvitationPageQuery): Promise<InvitationPage> {
    const invitations = await this.transaction.tenantInvitation.findMany({
      select: {
        id: true,
        targetPhone: true,
        displayName: true,
        targetUserId: true,
        role: true,
        status: true,
        expiresAt: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      cursor: page.cursor ? { id: page.cursor } : undefined,
      skip: page.cursor ? 1 : 0,
      take: page.limit + 1,
    });
    const hasNextPage = invitations.length > page.limit;
    const items = hasNextPage ? invitations.slice(0, page.limit) : invitations;
    return {
      items: items.map((item) => ({
        ...item,
        displayName: item.displayName ?? undefined,
      })),
      nextCursor: hasNextPage ? items.at(-1)?.id : undefined,
    };
  }

  async createInvitation(input: {
    displayName?: string;
    tenantId: string;
    targetPhone: string;
    role: 'TENANT_ADMIN' | 'EMPLOYEE';
    invitationCodeHash: string;
    createdByUserId: string;
    expiresAt: Date;
  }): Promise<{ id: string; status: 'PENDING' }> {
    const existing = await this.transaction.tenantMember.findFirst({
      where: { tenantId: this.tenantId, user: { phone: input.targetPhone } },
      select: { id: true },
    });
    if (existing)
      throw new ApiException('INVITATION_CONFLICT', 409, {
        message: '该手机号已是公司成员，请在名册中管理或恢复。',
      });
    const target = await this.transaction.user.findUnique({
      where: { phone: input.targetPhone },
      select: { id: true },
    });
    try {
      const invitation = await this.transaction.tenantInvitation.create({
        data: { ...input, targetUserId: target?.id, status: 'PENDING' },
        select: { id: true },
      });
      return { id: invitation.id, status: 'PENDING' };
    } catch (error) {
      if (hasErrorCode(error, 'P2002')) {
        throw new ApiException('INVITATION_CONFLICT', 409);
      }
      throw error;
    }
  }

  async updateMemberName(
    id: string,
    displayName: string | undefined,
    jobTitle?: string | null,
  ): Promise<TenantMemberSummary> {
    const member = await this.transaction.tenantMember.update({
      where: { id, tenantId: this.tenantId },
      data: { displayName, jobTitle },
    });
    return { ...member, displayName: member.displayName ?? undefined };
  }

  async findMember(id: string): Promise<TenantMemberSummary | null> {
    const member = await this.transaction.tenantMember.findUnique({
      where: { id, tenantId: this.tenantId },
    });
    return member
      ? {
          id: member.id,
          userId: member.userId,
          tenantId: member.tenantId,
          role: member.role,
          groupId: member.groupId,
          status: member.status,
          displayName: member.displayName ?? undefined,
          jobTitle: member.jobTitle,
        }
      : null;
  }

  countActiveAdmins(): Promise<number> {
    return this.transaction.tenantMember.count({
      where: {
        tenantId: this.tenantId,
        role: 'TENANT_ADMIN',
        status: 'ACTIVE',
        user: { status: 'ACTIVE' },
      },
    });
  }

  async wasOffboarded(id: string) {
    // Ignore duplicate DISABLED actions. An intervening return supersedes a
    // historical departure, so a later suspension preserves newly approved rights.
    const event = await this.transaction.auditLog.findFirst({
      where: {
        tenantId: this.tenantId,
        resourceType: 'tenant_member',
        resourceId: id,
        OR: [
          { action: 'membership.offboarded' },
          {
            action: 'membership.status_changed',
            after: { path: ['status'], equals: 'ACTIVE' },
          },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { action: true },
    });
    return event?.action === 'membership.offboarded';
  }

  async updateMemberStatus(
    id: string,
    status: 'ACTIVE' | 'DISABLED',
    resetAccess: boolean,
  ) {
    const tenantId = this.tenantId;
    const revokedTelephonyGroups =
      status === 'DISABLED' || resetAccess
        ? await this.revokeGroupAccess(id, resetAccess)
        : 0;

    // Local authorization only. Keep the supplier seat, historical calls and
    // billing intact; stale phone-change challenges carry the old binding version.
    const seat = await this.transaction.telephonyMemberBinding.updateMany({
      where: {
        tenantId,
        memberId: id,
        OR: [
          { enabled: true },
          { allowManual: true },
          { allowPhoneChange: true },
        ],
      },
      data: {
        enabled: false,
        allowManual: false,
        allowPhoneChange: false,
        version: { increment: 1 },
      },
    });
    let blockedObjects = 0;
    let hiddenFields = 0;
    if (resetAccess) {
      // Removing overrides would also remove restrictions where employee
      // defaults are more permissive. Keep existing exceptions closed for review.
      blockedObjects = (
        await this.transaction.objectPermission.updateMany({
          where: { tenantId, subjectType: 'MEMBER', subjectMemberId: id },
          data: {
            canCreate: false,
            canRead: false,
            canUpdate: false,
            canDelete: false,
            canImport: false,
            canExport: false,
            readScope: 'NONE',
            updateScope: 'NONE',
            groupFieldAccess: Prisma.DbNull,
          },
        })
      ).count;
      hiddenFields = (
        await this.transaction.memberFieldPermission.updateMany({
          where: { tenantId, memberId: id },
          data: { access: 'HIDDEN' },
        })
      ).count;
    }
    const member = await this.transaction.tenantMember.update({
      where: { id, tenantId },
      data: {
        status,
        ...(resetAccess ? { role: 'EMPLOYEE' as const, groupId: null } : {}),
      },
      select: {
        id: true,
        userId: true,
        tenantId: true,
        role: true,
        status: true,
      },
    });
    return {
      member,
      revokedTelephonyGroups,
      seatDisabled: seat.count > 0,
      blockedObjects,
      hiddenFields,
    };
  }

  async listPublishedObjectAccess(
    memberId: string,
    objectId?: string,
  ): Promise<MemberObjectAccessSource[]> {
    const objects = await this.transaction.objectDefinition.findMany({
      where: {
        id: objectId,
        tenantId: this.tenantId,
        status: 'ACTIVE',
        activePublicationId: { not: null },
        deletedAt: null,
      },
      include: {
        activePublication: { select: { configuration: true } },
        fields: { select: { id: true } },
        memberFieldPermissions: { where: { memberId } },
        permissions: {
          where: {
            subjectType: 'MEMBER',
            subjectMemberId: memberId,
          },
          take: 1,
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
    return objects.map((object) => {
      const schema = parsePublishedObjectSchema(
        object.activePublication?.configuration,
      );
      const override = object.permissions[0];
      return {
        fields: schema.fields
          .filter((field) => object.fields.some((live) => live.id === field.id))
          .map((field) => {
            const inherited = field.isSystem
              ? ('READ_ONLY' as const)
              : (schema.employeeAccess.fields[field.fieldKey] ?? 'EDIT');
            const override = field.isSystem
              ? null
              : (object.memberFieldPermissions.find(
                  (permission) => permission.fieldId === field.id,
                )?.access ?? null);
            return {
              fieldId: field.id,
              ...(field.type === 'ATTACHMENT' ? { isAttachment: true } : {}),
              fieldKey: field.fieldKey,
              label: field.label,
              isSystem: field.isSystem,
              inherited,
              override,
              effective: override ?? inherited,
            };
          }),
        titleFieldKey: schema.object.titleFieldKey,
        objectId: object.id,
        objectCode: object.code,
        objectName: object.name,
        inherited: {
          ...transferSettings(schema.employeeAccess),
          canCreate: schema.employeeAccess.canCreate,
          canRead: schema.employeeAccess.canRead,
          canUpdate: schema.employeeAccess.canUpdate,
          canDelete: false,
          readScope: schema.employeeAccess.readScope,
          updateScope: schema.employeeAccess.updateScope,
        },
        override: override
          ? {
              groupFieldAccess: override.groupFieldAccess as Record<
                string,
                PublishedFieldAccess
              > | null,
              ...transferSettings(override),
              canCreate: override.canCreate,
              canRead: override.canRead,
              canUpdate: override.canUpdate,
              canDelete: false,
              readScope: override.readScope,
              updateScope:
                override.updateScope === 'GROUP'
                  ? 'NONE'
                  : override.updateScope,
            }
          : null,
      };
    });
  }

  private async lockObjectForPermissionMutation(
    objectId: string,
  ): Promise<void> {
    const rows = await this.transaction.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM object_definitions
      WHERE tenant_id = ${this.tenantId}::uuid AND id = ${objectId}::uuid
        AND deleted_at IS NULL AND active_publication_id IS NOT NULL
      FOR NO KEY UPDATE
    `;
    if (!rows.length || rows[0].status === 'DRAFT')
      throw new ApiException('OBJECT_NOT_FOUND', 404);
    if (rows[0].status === 'ARCHIVED')
      throw new ApiException('OBJECT_ARCHIVED', 409);
  }

  async replaceMemberObjectAccess(
    memberId: string,
    objectId: string,
    policy: MemberObjectPolicy,
  ): Promise<void> {
    await this.lockObjectForPermissionMutation(objectId);
    await this.transaction.objectPermission.deleteMany({
      where: {
        tenantId: this.tenantId,
        objectId,
        subjectType: 'MEMBER',
        subjectMemberId: memberId,
      },
    });
    await this.transaction.objectPermission.create({
      data: {
        tenantId: this.tenantId,
        objectId,
        subjectType: 'MEMBER',
        subjectRole: null,
        subjectMemberId: memberId,
        ...(policy.groupFieldAccess != null
          ? { groupFieldAccess: policy.groupFieldAccess }
          : {}),
        ...transferSettings(policy),
        canCreate: policy.canCreate,
        canRead: policy.canRead,
        canUpdate: policy.canUpdate,
        canDelete: false,
        readScope: policy.readScope,
        updateScope: policy.updateScope,
      },
    });
  }

  async deleteMemberObjectAccess(
    memberId: string,
    objectId: string,
  ): Promise<void> {
    await this.lockObjectForPermissionMutation(objectId);
    await this.transaction.objectPermission.deleteMany({
      where: {
        tenantId: this.tenantId,
        objectId,
        subjectType: 'MEMBER',
        subjectMemberId: memberId,
      },
    });
  }

  async setMemberFieldAccess(
    memberId: string,
    objectId: string,
    fields: MemberFieldAccessChange[],
  ): Promise<void> {
    await this.lockObjectForPermissionMutation(objectId);
    await this.transaction.memberFieldPermission.deleteMany({
      where: {
        tenantId: this.tenantId,
        objectId,
        memberId,
        fieldId: { in: fields.map((field) => field.fieldId) },
      },
    });
    const data = fields.flatMap(({ fieldId, access }) =>
      access === 'INHERIT'
        ? []
        : [{ tenantId: this.tenantId, objectId, memberId, fieldId, access }],
    );
    if (data.length)
      await this.transaction.memberFieldPermission.createMany({ data });
  }

  findInvitation(id: string): Promise<{ id: string; status: string } | null> {
    return this.transaction.tenantInvitation.findUnique({
      where: { id },
      select: { id: true, status: true },
    });
  }

  async updateInvitation(
    id: string,
    input: Record<string, unknown>,
  ): Promise<void> {
    const changed = await this.transaction.tenantInvitation.updateMany({
      where: { id, tenantId: this.tenantId, status: 'PENDING' },
      data: input,
    });
    if (changed.count !== 1)
      throw new ApiException('INVITATION_NOT_FOUND', 409);
  }

  appendAudit(event: Parameters<AuditService['append']>[1]): Promise<void> {
    return this.audit.append(this.transaction, event);
  }
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    Reflect.get(error, 'code') === code
  );
}
