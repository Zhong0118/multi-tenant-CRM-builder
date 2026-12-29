import { transferSettings } from '../objects/effective-access';
import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';

import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { PublishedFieldAccess } from '../objects/object-schema';
import type { AuditEvent } from '../audit/audit-event';
import { normalizeChineseMobile } from '../auth/phone-number';
import type { MemberRole } from '../invitations/invitations.service';

export const MEMBERSHIPS_REPOSITORY = Symbol('MEMBERSHIPS_REPOSITORY');
export const MEMBERSHIPS_CLOCK = Symbol('MEMBERSHIPS_CLOCK');
export const MEMBERSHIP_INVITATION_TOKEN = Symbol(
  'MEMBERSHIP_INVITATION_TOKEN',
);

export interface WorkspaceSummary {
  tenantCode: string;
  tenantId?: string;
  tenantName?: string;
  tenantStatus: 'DRAFT' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
  memberId?: string;
  memberStatus: 'ACTIVE' | 'DISABLED';
  role?: MemberRole;
}

export interface TenantMemberSummary {
  id: string;
  userId: string;
  tenantId: string;
  role: MemberRole;
  status: 'ACTIVE' | 'DISABLED';
  displayName?: string;
  phone?: string;
  jobTitle?: string | null;
  avatarUrl?: string | null;
  groupId?: string | null;
  groupName?: string | null;
  isGroupLeader?: boolean;
}

export interface MemberPageQuery {
  groupId?: string;
  q?: string;
  role?: MemberRole;
  status?: 'ACTIVE' | 'DISABLED';
  page: number;
  limit: number;
}

export interface TenantMemberPage {
  items: TenantMemberSummary[];
  page: number;
  limit: number;
  total: number;
  activeAdminCount: number;
}

export interface MemberObjectPolicy {
  groupFieldAccess?: Record<string, PublishedFieldAccess> | null;
  canImport?: boolean;
  canExport?: boolean;
  canCreate: boolean;
  canRead: boolean;
  canUpdate: boolean;
  canDelete: false;
  readScope: 'ALL' | 'OWN' | 'NONE' | 'GROUP';
  updateScope: 'ALL' | 'OWN' | 'NONE';
}

export interface MemberFieldAccess {
  isAttachment?: boolean;
  groupEffective?: PublishedFieldAccess;
  fieldId: string;
  fieldKey: string;
  label: string;
  isSystem: boolean;
  inherited: PublishedFieldAccess;
  effective: PublishedFieldAccess;
  override: PublishedFieldAccess | null;
}

export interface MemberFieldAccessChange {
  fieldId: string;
  access: PublishedFieldAccess | 'INHERIT';
}

export interface MemberObjectAccessSource {
  titleFieldKey?: string;
  fields: MemberFieldAccess[];
  objectId: string;
  objectCode: string;
  objectName: string;
  inherited: MemberObjectPolicy;
  override: MemberObjectPolicy | null;
}

export interface MemberObjectAccess extends MemberObjectAccessSource {
  mode: 'INHERIT' | 'OVERRIDE';
  effective: MemberObjectPolicy;
}

export type MemberObjectAccessInput =
  | {
      mode: 'INHERIT';
      groupFieldAccess?: Record<string, PublishedFieldAccess> | null;
    }
  | {
      mode: 'OVERRIDE';
      groupFieldAccess?: Record<string, PublishedFieldAccess> | null;
      canImport?: boolean;
      canExport?: boolean;
      canCreate: boolean;
      canRead: boolean;
      canUpdate: boolean;
      readScope: 'ALL' | 'OWN' | 'NONE' | 'GROUP';
      updateScope: 'ALL' | 'OWN' | 'NONE';
    };

export interface InvitationPageQuery {
  cursor?: string;
  limit: number;
}

export interface TenantInvitationSummary {
  displayName?: string | null;
  id: string;
  targetPhone: string;
  targetUserId: string | null;
  role: MemberRole;
  status: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface InvitationPage {
  items: TenantInvitationSummary[];
  nextCursor?: string;
}

export interface MembershipStore {
  lockMembers(ids: string[]): Promise<void>;
  isUsableMember(id: string): Promise<boolean>;
  isGroupLeader(id: string): Promise<boolean>;
  updateMemberName(
    id: string,
    displayName: string | undefined,
    jobTitle?: string | null,
  ): Promise<TenantMemberSummary>;
  updateMemberRole(
    id: string,
    role: MemberRole,
  ): Promise<TenantMemberSummary & { revokedTelephonyGroups?: number }>;
  offboardingCounts(
    id: string,
  ): Promise<{ records: number; openTasks: number }>;
  offboardingRecipients(id: string): Promise<TenantMemberSummary[]>;
  transferWork(
    source: string,
    recipient: string,
  ): Promise<{ records: number; openTasks: number }>;
  listMembers(page: MemberPageQuery): Promise<TenantMemberPage>;
  lockAdminRoster(): Promise<void>;
  listInvitations(page: InvitationPageQuery): Promise<InvitationPage>;
  createInvitation(input: {
    displayName?: string;
    tenantId: string;
    targetPhone: string;
    role: MemberRole;
    invitationCodeHash: string;
    createdByUserId: string;
    expiresAt: Date;
  }): Promise<{ id: string; status: 'PENDING' }>;
  findMember(id: string): Promise<TenantMemberSummary | null>;
  countActiveAdmins(): Promise<number>;
  wasOffboarded(id: string): Promise<boolean>;
  updateMemberStatus(
    id: string,
    status: 'ACTIVE' | 'DISABLED',
    resetAccess: boolean,
  ): Promise<{
    member: TenantMemberSummary;
    seatDisabled: boolean;
    blockedObjects: number;
    hiddenFields: number;
  }>;
  listPublishedObjectAccess(
    memberId: string,
    objectId?: string,
  ): Promise<MemberObjectAccessSource[]>;
  replaceMemberObjectAccess(
    memberId: string,
    objectId: string,
    policy: MemberObjectPolicy,
  ): Promise<void>;
  deleteMemberObjectAccess(memberId: string, objectId: string): Promise<void>;
  setMemberFieldAccess(
    memberId: string,
    objectId: string,
    fields: MemberFieldAccessChange[],
  ): Promise<void>;
  findInvitation(id: string): Promise<{ id: string; status: string } | null>;
  updateInvitation(id: string, input: Record<string, unknown>): Promise<void>;
  appendAudit(event: AuditEvent): Promise<void>;
}

export interface MembershipsRepository {
  withTenant<T>(
    context: TenantContext,
    work: (store: MembershipStore) => Promise<T>,
  ): Promise<T>;
  listWorkspaces(
    userId: string,
    sessionCreatedAt: Date,
  ): Promise<WorkspaceSummary[]>;
}

@Injectable()
export class MembershipsService {
  constructor(
    @Inject(MEMBERSHIPS_REPOSITORY)
    private readonly repository: MembershipsRepository,
    @Inject(MEMBERSHIPS_CLOCK) private readonly clock: () => Date,
    @Inject(MEMBERSHIP_INVITATION_TOKEN)
    private readonly tokenGenerator: () => string,
  ) {}

  listWorkspaces(
    userId: string,
    sessionCreatedAt: Date,
  ): Promise<WorkspaceSummary[]> {
    return this.repository.listWorkspaces(userId, sessionCreatedAt);
  }

  async listMembers(context: TenantContext, page: MemberPageQuery) {
    this.assertAdmin(context);
    return await this.repository.withTenant(context, (store) =>
      store.listMembers(page),
    );
  }

  listInvitations(context: TenantContext, page: InvitationPageQuery) {
    this.assertAdmin(context);
    return this.repository.withTenant(context, (store) =>
      store.listInvitations(page),
    );
  }

  async invite(
    context: TenantContext,
    input: {
      phone: string;
      role: MemberRole;
      displayName?: string;
      requestId: string;
      ip?: string;
    },
  ) {
    this.assertAdmin(context);
    const targetPhone = normalizeChineseMobile(input.phone);
    return await this.repository.withTenant(context, async (store) => {
      await store.lockAdminRoster();
      await this.requireCurrentAdmin(store, context, []);
      const invitation = await store.createInvitation({
        displayName: input.displayName,
        tenantId: context.tenantId,
        targetPhone,
        role: input.role,
        invitationCodeHash: createHash('sha256')
          .update(this.tokenGenerator())
          .digest('hex'),
        createdByUserId: context.userId,
        expiresAt: new Date(this.clock().getTime() + 7 * 24 * 60 * 60 * 1000),
      });
      await store.appendAudit({
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'invitation.created',
        resourceType: 'tenant_invitation',
        resourceId: invitation.id,
        after: { role: input.role },
        requestId: input.requestId,
        ip: input.ip,
      });
      return invitation;
    });
  }

  async changeMemberName(
    context: TenantContext,
    memberId: string,
    displayName: string | undefined,
    meta: { requestId: string; ip?: string },
    title?: string,
  ) {
    this.assertAdmin(context);
    return this.repository.withTenant(context, async (store) => {
      await store.lockAdminRoster();
      await this.requireCurrentAdmin(store, context, [memberId]);
      const member = await store.findMember(memberId);
      if (!member) throw new ApiException('MEMBERSHIP_INACTIVE', 404);
      const jobTitle = title === undefined ? undefined : title || null;
      const changed = await store.updateMemberName(
        memberId,
        displayName,
        jobTitle,
      );
      if (jobTitle !== undefined) {
        await store.appendAudit({
          tenantId: context.tenantId,
          actorType: 'USER',
          actorId: context.userId,
          resourceType: 'tenant_member',
          resourceId: memberId,
          action: 'membership.job_title_changed',
          before: { jobTitle: member.jobTitle ?? null },
          after: { jobTitle },
          ...meta,
        });
      }
      if (displayName !== undefined)
        await store.appendAudit({
          tenantId: context.tenantId,
          actorType: 'USER',
          actorId: context.userId,
          action: 'membership.name_changed',
          resourceType: 'tenant_member',
          resourceId: memberId,
          before: { displayName: member.displayName },
          after: { displayName },
          ...meta,
        });
      return changed;
    });
  }

  async changeMemberStatus(
    context: TenantContext,
    memberId: string,
    status: 'ACTIVE' | 'DISABLED',
    meta: { requestId: string; ip?: string },
  ) {
    this.assertAdmin(context);
    return await this.repository.withTenant(context, async (store) => {
      await store.lockAdminRoster();
      await this.requireCurrentAdmin(store, context, [memberId]);
      const member = await store.findMember(memberId);
      if (!member) throw new ApiException('MEMBERSHIP_INACTIVE', 404);
      if (member.status === status) return member;
      if (
        status === 'DISABLED' &&
        member.role === 'TENANT_ADMIN' &&
        (await store.isUsableMember(memberId)) &&
        (await store.countActiveAdmins()) <= 1
      ) {
        throw new ApiException('TENANT_ADMIN_REQUIRED', 409);
      }
      if (status === 'DISABLED') {
        const counts = await store.offboardingCounts(memberId);
        if (counts.records || counts.openTasks)
          throw new ApiException('WORKSPACE_FORBIDDEN', 409, {
            message: '成员仍有记录或待办，请先使用离职交接。',
          });
      }
      // Recheck older departures too. A temporary suspension keeps the member's role
      // and per-object configuration, while a leaver needs fresh authorization.
      const accessReset =
        status === 'ACTIVE' && (await store.wasOffboarded(memberId));
      const before = {
        status: member.status,
        role: member.role,
        groupId: member.groupId ?? null,
      };
      const { member: changed, ...effects } = await store.updateMemberStatus(
        memberId,
        status,
        accessReset,
      );
      await store.appendAudit({
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'membership.status_changed',
        resourceType: 'tenant_member',
        resourceId: memberId,
        before,
        after: { status, role: changed.role, accessReset, ...effects },
        requestId: meta.requestId,
        ip: meta.ip,
      });
      return changed;
    });
  }

  async changeMemberRole(
    context: TenantContext,
    memberId: string,
    role: MemberRole,
    meta: { requestId: string; ip?: string },
  ) {
    this.assertAdmin(context);
    return this.repository.withTenant(context, async (store) => {
      await store.lockAdminRoster();
      await this.requireCurrentAdmin(store, context, [memberId]);
      const member = await store.findMember(memberId);
      if (!member || !(await store.isUsableMember(memberId)))
        throw new ApiException('MEMBERSHIP_INACTIVE', 404);
      if (
        member.role === 'TENANT_ADMIN' &&
        role === 'EMPLOYEE' &&
        (await store.countActiveAdmins()) <= 1
      )
        throw new ApiException('TENANT_ADMIN_REQUIRED', 409);
      const { revokedTelephonyGroups, ...result } =
        await store.updateMemberRole(memberId, role);
      await store.appendAudit({
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'membership.role_changed',
        resourceType: 'tenant_member',
        resourceId: memberId,
        before: { role: member.role },
        after: { role, revokedTelephonyGroups },
        ...meta,
      });
      return result;
    });
  }

  async handoffAdmin(
    context: TenantContext,
    recipientMemberId: string,
    meta: { requestId: string; ip?: string },
  ) {
    this.assertAdmin(context);
    return this.repository.withTenant(context, async (store) => {
      await store.lockAdminRoster();
      await this.requireCurrentAdmin(store, context, [recipientMemberId]);
      const recipient = await store.findMember(recipientMemberId);
      if (
        !recipient ||
        !(await store.isUsableMember(recipient.id)) ||
        recipient.id === context.memberId
      )
        throw new ApiException('MEMBERSHIP_INACTIVE', 409);
      const { revokedTelephonyGroups } = await store.updateMemberRole(
        recipient.id,
        'TENANT_ADMIN',
      );
      await store.updateMemberRole(context.memberId, 'EMPLOYEE');
      await store.appendAudit({
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'membership.admin_handoff',
        resourceType: 'tenant_member',
        resourceId: context.memberId,
        before: { role: 'TENANT_ADMIN', recipientRole: recipient.role },
        after: { role: 'EMPLOYEE', recipientMemberId, revokedTelephonyGroups },
        ...meta,
      });
      return { accepted: true };
    });
  }

  async previewOffboarding(context: TenantContext, memberId: string) {
    this.assertAdmin(context);
    return this.repository.withTenant(context, async (store) => {
      await this.requireCurrentAdmin(store, context, [memberId]);
      if (!(await store.findMember(memberId)))
        throw new ApiException('MEMBERSHIP_INACTIVE', 404);
      return {
        ...(await store.offboardingCounts(memberId)),
        recipients: await store.offboardingRecipients(memberId),
      };
    });
  }

  async offboard(
    context: TenantContext,
    memberId: string,
    recipientMemberId: string,
    meta: { requestId: string; ip?: string },
  ) {
    this.assertAdmin(context);
    return this.repository.withTenant(context, async (store) => {
      await store.lockAdminRoster();
      await this.requireCurrentAdmin(store, context, [
        memberId,
        recipientMemberId,
      ]);
      const member = await store.findMember(memberId);
      const recipient = await store.findMember(recipientMemberId);
      if (
        !member ||
        !recipient ||
        recipient.id === member.id ||
        !(await store.isUsableMember(recipient.id)) ||
        recipient.role !== 'TENANT_ADMIN'
      )
        throw new ApiException('MEMBERSHIP_INACTIVE', 409, {
          message: '请选择另一位在职公司管理员接收全部记录和待办。',
        });
      if (
        member.role === 'TENANT_ADMIN' &&
        (await store.isUsableMember(memberId)) &&
        (await store.countActiveAdmins()) <= 1
      )
        throw new ApiException('TENANT_ADMIN_REQUIRED', 409);
      const counts = await store.transferWork(memberId, recipientMemberId);
      const before = {
        status: member.status,
        role: member.role,
        groupId: member.groupId ?? null,
      };
      const { member: changed, ...effects } = await store.updateMemberStatus(
        memberId,
        'DISABLED',
        true,
      );
      await store.appendAudit({
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'membership.offboarded',
        resourceType: 'tenant_member',
        resourceId: memberId,
        before,
        after: {
          status: 'DISABLED',
          role: changed.role,
          accessReset: true,
          recipientMemberId,
          ...counts,
          ...effects,
        },
        ...meta,
      });
      return counts;
    });
  }

  private async requireCurrentAdmin(
    store: MembershipStore,
    context: TenantContext,
    ids: string[],
  ) {
    await store.lockMembers([...new Set([context.memberId, ...ids])].sort());
    const actor = await store.findMember(context.memberId);
    if (
      !actor ||
      !(await store.isUsableMember(actor.id)) ||
      actor.role !== 'TENANT_ADMIN'
    )
      throw new ApiException('WORKSPACE_FORBIDDEN', 403);
  }

  async listMemberObjectAccess(
    context: TenantContext,
    memberId: string,
  ): Promise<MemberObjectAccess[]> {
    this.assertAdmin(context);
    return this.repository.withTenant(context, async (store) => {
      await store.lockAdminRoster();
      await this.requireCurrentAdmin(store, context, [memberId]);
      await requireActiveEmployee(store, memberId);
      const objects = await store.listPublishedObjectAccess(memberId);
      const isLeader = await store.isGroupLeader(memberId);
      return objects.map((object) =>
        resolveMemberObjectAccess(object, isLeader),
      );
    });
  }

  async setMemberObjectAccess(
    context: TenantContext,
    memberId: string,
    objectId: string,
    input: MemberObjectAccessInput,
    meta: { requestId: string; ip?: string },
  ): Promise<MemberObjectAccess> {
    this.assertAdmin(context);
    return this.repository.withTenant(context, async (store) => {
      await store.lockAdminRoster();
      await this.requireCurrentAdmin(store, context, [memberId]);
      await requireActiveEmployee(store, memberId);
      const objects = await store.listPublishedObjectAccess(memberId);
      const object = objects.find(
        (candidate) => candidate.objectId === objectId,
      );
      if (!object) throw new ApiException('OBJECT_NOT_FOUND', 404);
      const isLeader = await store.isGroupLeader(memberId);
      if (input.mode === 'OVERRIDE' && input.readScope === 'GROUP' && !isLeader)
        throw new ApiException('VALIDATION_FAILED', 400, {
          message: '请先将该员工设为在职小组组长，再授予本组数据查看权限。',
        });
      if (input.groupFieldAccess != null) {
        if (
          input.mode !== 'OVERRIDE' ||
          input.readScope !== 'GROUP' ||
          !isLeader
        )
          throw new ApiException('VALIDATION_FAILED', 400);
        validateGroupFieldAccess(input.groupFieldAccess, object.fields);
      }
      const before = resolveMemberObjectAccess(object, isLeader);

      if (input.mode === 'INHERIT') {
        await store.deleteMemberObjectAccess(memberId, objectId);
        object.override = null;
      } else {
        const override: MemberObjectPolicy = {
          ...(input.groupFieldAccess !== undefined
            ? { groupFieldAccess: input.groupFieldAccess }
            : object.override?.groupFieldAccess !== undefined
              ? { groupFieldAccess: object.override.groupFieldAccess }
              : {}),
          ...transferSettings(input, object.override),
          canCreate: input.canCreate,
          canRead: input.canRead,
          canUpdate: input.canUpdate,
          canDelete: false,
          readScope: input.readScope,
          updateScope: input.updateScope,
        };
        await store.replaceMemberObjectAccess(memberId, objectId, override);
        object.override = override;
      }

      const after = resolveMemberObjectAccess(object, isLeader);
      await store.appendAudit({
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'membership.object_access_changed',
        resourceType: 'object_permission',
        resourceId: objectId,
        before: accessAuditValue(memberId, before),
        after: accessAuditValue(memberId, after),
        requestId: meta.requestId,
        ip: meta.ip,
      });
      return after;
    });
  }

  async bulkMemberAccess(
    context: TenantContext,
    objectId: string,
    input: {
      memberIds: string[];
      objectAccess?: MemberObjectAccessInput;
      fields?: MemberFieldAccessChange[];
    },
    meta: { requestId: string; ip?: string },
  ): Promise<{ updated: number }> {
    this.assertAdmin(context);
    if (
      input.objectAccess?.mode === 'OVERRIDE' &&
      (input.objectAccess.readScope === 'GROUP' ||
        input.objectAccess.groupFieldAccess != null)
    )
      throw new ApiException('VALIDATION_FAILED', 400, {
        message: '请在组长的个人访问权限中逐表授予本组数据查看权限。',
      });
    if (
      !input.memberIds.length ||
      input.memberIds.length > 100 ||
      new Set(input.memberIds).size !== input.memberIds.length ||
      (!input.objectAccess && !input.fields?.length) ||
      new Set(input.fields?.map((field) => field.fieldId)).size !==
        (input.fields?.length ?? 0)
    ) {
      throw new ApiException('VALIDATION_FAILED', 400);
    }
    return this.repository.withTenant(context, async (store) => {
      await store.lockAdminRoster();
      await this.requireCurrentAdmin(store, context, input.memberIds);
      // Validate the whole batch before writing, then commit changes and audits together.
      const targets: Array<{
        memberId: string;
        object: MemberObjectAccessSource;
      }> = [];
      for (const memberId of [...input.memberIds].sort()) {
        await requireActiveEmployee(store, memberId);
        const object = (
          await store.listPublishedObjectAccess(memberId, objectId)
        ).find((candidate) => candidate.objectId === objectId);
        if (!object) throw new ApiException('OBJECT_NOT_FOUND', 404);
        for (const change of input.fields ?? []) {
          const field = object.fields.find(
            (candidate) => candidate.fieldId === change.fieldId,
          );
          if (!field || field.isSystem)
            throw new ApiException('VALIDATION_FAILED', 400, {
              message: '请选择当前已发布的非系统字段。',
            });
          if (field.isAttachment && change.access === 'CREATE_ONLY')
            throw new ApiException('VALIDATION_FAILED', 400, {
              message: '附件在记录保存后上传，不能设置为仅新建时可填写。',
            });
        }
        targets.push({ memberId, object });
      }
      for (const { memberId, object } of targets) {
        const before = accessAuditValue(
          memberId,
          resolveMemberObjectAccess(object),
        );
        if (input.objectAccess?.mode === 'INHERIT') {
          await store.deleteMemberObjectAccess(memberId, objectId);
          object.override = null;
        } else if (input.objectAccess?.mode === 'OVERRIDE') {
          const policy = input.objectAccess;
          object.override = {
            ...(policy.groupFieldAccess !== undefined
              ? { groupFieldAccess: policy.groupFieldAccess }
              : object.override?.groupFieldAccess !== undefined
                ? { groupFieldAccess: object.override.groupFieldAccess }
                : {}),
            ...transferSettings(policy, object.override),
            canCreate: policy.canCreate,
            canRead: policy.canRead,
            canUpdate: policy.canUpdate,
            readScope: policy.readScope,
            updateScope: policy.updateScope,
            canDelete: false,
          };
          await store.replaceMemberObjectAccess(
            memberId,
            objectId,
            object.override,
          );
        }
        if (input.fields?.length) {
          await store.setMemberFieldAccess(memberId, objectId, input.fields);
          object.fields = object.fields.map((field) => {
            const change = input.fields?.find(
              (item) => item.fieldId === field.fieldId,
            );
            if (!change) return field;
            const override = change.access === 'INHERIT' ? null : change.access;
            return {
              ...field,
              override,
              effective: override ?? field.inherited,
            };
          });
        }
        await store.appendAudit({
          tenantId: context.tenantId,
          actorType: 'USER',
          actorId: context.userId,
          action: 'membership.object_access_changed',
          resourceType: 'object_permission',
          resourceId: objectId,
          before,
          after: accessAuditValue(memberId, resolveMemberObjectAccess(object)),
          ...meta,
        });
      }
      return { updated: targets.length };
    });
  }

  async resendInvitation(
    context: TenantContext,
    invitationId: string,
    meta: { requestId: string; ip?: string },
  ) {
    this.assertAdmin(context);
    return await this.repository.withTenant(context, async (store) => {
      const invitation = await store.findInvitation(invitationId);
      if (!invitation || invitation.status !== 'PENDING') {
        throw new ApiException('INVITATION_NOT_FOUND', 404);
      }
      const expiresAt = new Date(
        this.clock().getTime() + 7 * 24 * 60 * 60 * 1000,
      );
      await store.updateInvitation(invitationId, {
        invitationCodeHash: createHash('sha256')
          .update(this.tokenGenerator())
          .digest('hex'),
        expiresAt,
      });
      await store.appendAudit({
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'invitation.resent',
        resourceType: 'tenant_invitation',
        resourceId: invitationId,
        after: { expiresAt: expiresAt.toISOString() },
        requestId: meta.requestId,
        ip: meta.ip,
      });
      return { accepted: true, expiresAt };
    });
  }

  async revokeInvitation(
    context: TenantContext,
    invitationId: string,
    meta: { requestId: string; ip?: string },
  ) {
    this.assertAdmin(context);
    return await this.repository.withTenant(context, async (store) => {
      const invitation = await store.findInvitation(invitationId);
      if (!invitation || invitation.status !== 'PENDING') {
        throw new ApiException('INVITATION_NOT_FOUND', 404);
      }
      await store.updateInvitation(invitationId, { status: 'REVOKED' });
      await store.appendAudit({
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'invitation.revoked',
        resourceType: 'tenant_invitation',
        resourceId: invitationId,
        requestId: meta.requestId,
        ip: meta.ip,
      });
      return { accepted: true };
    });
  }

  private assertAdmin(context: TenantContext): void {
    if (context.role !== 'TENANT_ADMIN') {
      throw new ApiException('WORKSPACE_FORBIDDEN', 403);
    }
  }
}

async function requireActiveEmployee(
  store: MembershipStore,
  memberId: string,
): Promise<TenantMemberSummary> {
  const member = await store.findMember(memberId);
  if (
    !member ||
    member.status !== 'ACTIVE' ||
    member.role !== 'EMPLOYEE' ||
    !(await store.isUsableMember(memberId))
  ) {
    throw new ApiException('MEMBERSHIP_INACTIVE', 404);
  }
  return member;
}

function resolveMemberObjectAccess(
  source: MemberObjectAccessSource,
  isLeader = false,
): MemberObjectAccess {
  const policy = source.override
    ? {
        ...source.override,
        ...transferSettings(source.override, source.inherited),
      }
    : source.inherited;
  return {
    ...source,
    ...(isLeader && policy.readScope === 'GROUP'
      ? {
          fields: source.fields.map((field) => {
            const configured =
              policy.groupFieldAccess &&
              Object.hasOwn(policy.groupFieldAccess, field.fieldKey)
                ? policy.groupFieldAccess[field.fieldKey]
                : undefined;
            const fallback =
              field.effective === 'HIDDEN' ? 'HIDDEN' : 'READ_ONLY';
            let groupEffective =
              policy.groupFieldAccess != null
                ? (configured ?? fallback)
                : field.effective;
            if (
              groupEffective === 'EDIT' &&
              (field.isSystem ||
                !policy.canUpdate ||
                (policy.groupFieldAccess == null &&
                  policy.updateScope !== 'ALL'))
            )
              groupEffective = 'READ_ONLY';
            return { ...field, groupEffective };
          }),
        }
      : {}),
    mode: source.override ? 'OVERRIDE' : 'INHERIT',
    effective:
      policy.readScope === 'GROUP' && !isLeader
        ? { ...policy, readScope: 'OWN' }
        : policy,
  };
}

function accessAuditValue(
  memberId: string,
  access: MemberObjectAccess,
): Record<string, unknown> {
  return {
    memberId,
    mode: access.mode,
    policy: access.override,
    fields: access.fields.map(
      ({ fieldId, inherited, effective, override }) => ({
        fieldId,
        inherited,
        effective,
        override,
      }),
    ),
  };
}

function validateGroupFieldAccess(
  value: Record<string, PublishedFieldAccess>,
  fields: MemberFieldAccess[],
): void {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ApiException('VALIDATION_FAILED', 400);
  for (const [key, access] of Object.entries(value)) {
    const field = fields.find((item) => item.fieldKey === key);
    if (
      !field ||
      !['EDIT', 'READ_ONLY', 'HIDDEN'].includes(access) ||
      (field.isSystem && access === 'EDIT')
    )
      throw new ApiException('VALIDATION_FAILED', 400, {
        message: '请选择当前已发布的字段，系统字段不可编辑。',
      });
  }
}
