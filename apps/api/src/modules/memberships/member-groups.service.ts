import { Injectable } from '@nestjs/common';
import type { Prisma } from '@crm/database';
import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import { AuditService } from '../audit/audit.service';
import { lockObjectConfiguration } from '../objects/object-configuration-lock';
import type {
  CreateMemberGroupDto,
  MemberGroupDto,
  MemberGroupListDto,
  ReportingLineDto,
  UpdateMemberGroupDto,
} from './dto/member-groups.dto';

const include = {
  telephonyManagers: {
    select: { memberId: true, canViewRecordings: true },
    orderBy: { memberId: 'asc' },
  },
  members: {
    select: { id: true, supervisorMemberId: true },
    orderBy: { id: 'asc' },
  },
} as const;
type Group = Prisma.MemberGroupGetPayload<{ include: typeof include }>;
type Meta = { requestId: string; ip?: string };

@Injectable()
export class MemberGroupsService {
  constructor(
    private readonly runner: DatabaseContextRunner,
    private readonly audit: AuditService,
  ) {}

  list(context: TenantContext): Promise<MemberGroupListDto> {
    return this.withAdmin(context, async (tx) => {
      const [groups, members] = await Promise.all([
        tx.memberGroup.findMany({
          where: { tenantId: context.tenantId },
          include,
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
        }),
        tx.tenantMember.findMany({
          where: { tenantId: context.tenantId },
          include: { user: { select: { displayName: true, status: true } } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
      ]);
      return {
        items: groups.map(present),
        members: members.map((member) => ({
          id: member.id,
          displayName: member.displayName ?? member.user.displayName ?? '成员',
          status: member.user.status === 'ACTIVE' ? member.status : 'DISABLED',
          role: member.role,
          groupId: member.groupId,
        })),
      };
    });
  }

  create(context: TenantContext, input: CreateMemberGroupDto, meta: Meta) {
    return this.save(context, undefined, input, meta);
  }

  update(
    context: TenantContext,
    id: string,
    input: UpdateMemberGroupDto,
    meta: Meta,
  ) {
    return this.save(context, id, input, meta);
  }

  private save(
    context: TenantContext,
    id: string | undefined,
    input: CreateMemberGroupDto | UpdateMemberGroupDto,
    meta: Meta,
  ) {
    return this.withAdmin(context, async (tx) => {
      const before = id
        ? await tx.memberGroup.findFirst({
            where: { tenantId: context.tenantId, id },
            include,
          })
        : null;
      if (id && !before) throw missingGroup();
      if (
        before &&
        (!('expectedVersion' in input) ||
          before.version !== input.expectedVersion)
      )
        throw new ApiException('RECORD_VERSION_CONFLICT', 409);
      const tenantId = context.tenantId;
      const parentId =
        input.parentId === undefined
          ? (before?.parentId ?? null)
          : (input.parentId?.toLowerCase() ?? null);
      if (
        parentId &&
        (parentId === before?.id ||
          !(await tx.memberGroup.count({
            where: { tenantId, id: parentId, parentId: null },
          })) ||
          (before &&
            (await tx.memberGroup.count({
              where: { tenantId, parentId: before.id },
            }))))
      )
        throw new ApiException('VALIDATION_FAILED', 400, {
          message: '小组最多两层，请选择其他顶级分组，并先移出已有子小组。',
        });
      const managers = input.telephonyManagers?.map((m) => ({
        memberId: m.memberId.toLowerCase(),
        canViewRecordings: m.canViewRecordings ?? false,
      }));
      if (
        managers?.length &&
        (await tx.tenantMember.count({
          where: {
            tenantId,
            id: { in: managers.map((m) => m.memberId) },
            status: 'ACTIVE',
            role: 'EMPLOYEE',
            user: { status: 'ACTIVE' },
          },
        })) !== managers.length
      )
        throw new ApiException('VALIDATION_FAILED', 400, {
          message: '外呼主管须为本公司在职员工，且不能重复。',
        });
      const name = input.name.trim();
      if (
        !name ||
        name.length > 100 ||
        input.memberIds.length > 1000 ||
        new Set(input.memberIds).size !== input.memberIds.length
      )
        throw invalidMembers();
      if (
        await tx.memberGroup.count({
          where: {
            tenantId: context.tenantId,
            name,
            ...(id ? { id: { not: id } } : {}),
          },
        })
      )
        throw duplicateName();

      const selected = await tx.tenantMember.findMany({
        where: { tenantId: context.tenantId, id: { in: input.memberIds } },
        include: { user: { select: { status: true } } },
      });
      if (
        selected.length !== input.memberIds.length ||
        selected.some(
          (member) =>
            member.role !== 'EMPLOYEE' ||
            ((member.status !== 'ACTIVE' || member.user.status !== 'ACTIVE') &&
              (!before || member.groupId !== before.id)),
        )
      )
        throw invalidMembers();
      if (
        input.leaderMemberId &&
        !selected.some(
          (member) =>
            member.id === input.leaderMemberId &&
            member.status === 'ACTIVE' &&
            member.user.status === 'ACTIVE',
        )
      )
        throw new ApiException('VALIDATION_FAILED', 400, {
          message: '组长必须是本组内的在职员工。',
        });
      if (
        await tx.memberGroup.count({
          where: {
            tenantId: context.tenantId,
            leaderMemberId: { in: input.memberIds },
            ...(id ? { id: { not: id } } : {}),
          },
        })
      )
        throw new ApiException('VALIDATION_FAILED', 409, {
          message: '所选员工是其他小组的组长，请先为原小组更换组长。',
        });

      const members = buildRoster(selected, before, input.reportingLines);
      const sourceGroupIds = [
        ...new Set(
          selected.flatMap((member) =>
            member.groupId && member.groupId !== id ? [member.groupId] : [],
          ),
        ),
      ];
      // All roster changes share the tenant lock. Invalidate source-group forms
      // when a move changes their membership so stale forms cannot move it back.
      if (sourceGroupIds.length) {
        await tx.memberGroup.updateMany({
          where: { tenantId: context.tenantId, id: { in: sourceGroupIds } },
          data: { version: { increment: 1 } },
        });
        // Moving a supervisor revokes their old reports even if they remain in the old group.
        await tx.tenantMember.updateMany({
          where: {
            tenantId: context.tenantId,
            groupId: { in: sourceGroupIds },
            supervisorMemberId: { in: input.memberIds },
          },
          data: { supervisorMemberId: null, supervisorSince: null },
        });
      }
      const group = before
        ? await tx.memberGroup.update({
            where: { id: before.id, tenantId: context.tenantId },
            data: {
              name,
              parentId,
              leaderMemberId: input.leaderMemberId,
              version: { increment: 1 },
            },
          })
        : await tx.memberGroup.create({
            data: {
              tenantId: context.tenantId,
              name,
              parentId,
              leaderMemberId: input.leaderMemberId,
            },
          });
      await tx.tenantMember.updateMany({
        where: {
          tenantId: context.tenantId,
          groupId: group.id,
          id: { notIn: input.memberIds },
        },
        data: {
          groupId: null,
          supervisorMemberId: null,
          supervisorSince: null,
        },
      });
      // Apply up to 1,000 assignments together. Do not backdate a new grant
      // to transaction start: the roster lock may have waited for a prior edit.
      if (members.length)
        await tx.$executeRaw`
          UPDATE tenant_members AS m SET
            group_id = ${group.id}::uuid,
            supervisor_member_id = line."supervisorMemberId",
            supervisor_since = CASE
              WHEN line."supervisorMemberId" IS NULL THEN NULL
              WHEN m.group_id = ${group.id}::uuid AND m.supervisor_member_id = line."supervisorMemberId"
                THEN m.supervisor_since
              ELSE statement_timestamp() END,
            updated_at = statement_timestamp()
          FROM jsonb_to_recordset(${JSON.stringify(members)}::jsonb) AS line(id uuid, "supervisorMemberId" uuid)
          WHERE m.tenant_id = ${context.tenantId}::uuid AND m.id = line.id`;
      if (managers) {
        await tx.memberGroupTelephonyManager.deleteMany({
          where: {
            tenantId,
            groupId: group.id,
            memberId: { notIn: managers.map((m) => m.memberId) },
          },
        });
        if (managers.length)
          await tx.$executeRaw`
          INSERT INTO member_group_telephony_managers AS current_grant
            (tenant_id,group_id,member_id,can_view_recordings,granted_at,recordings_granted_at)
          SELECT ${tenantId}::uuid,${group.id}::uuid,"memberId","canViewRecordings",
            statement_timestamp(),CASE WHEN "canViewRecordings" THEN statement_timestamp() END
          FROM jsonb_to_recordset(${JSON.stringify(managers)}::jsonb) AS grants("memberId" uuid,"canViewRecordings" boolean)
          ON CONFLICT (tenant_id,group_id,member_id) DO UPDATE
            SET can_view_recordings=excluded.can_view_recordings,recordings_granted_at=excluded.recordings_granted_at
            WHERE current_grant.can_view_recordings<>excluded.can_view_recordings`;
      }
      const after = present({
        ...group,
        members,
        telephonyManagers: managers ?? before?.telephonyManagers ?? [],
      });
      await this.audit.append(tx, {
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: before ? 'member_group.updated' : 'member_group.created',
        resourceType: 'member_group',
        resourceId: group.id,
        before: before ? { ...present(before) } : undefined,
        after: { ...after, movedFromGroupIds: sourceGroupIds },
        ...meta,
      });
      return after;
    });
  }

  delete(
    context: TenantContext,
    id: string,
    expectedVersion: number,
    meta: Meta,
  ) {
    return this.withAdmin(context, async (tx) => {
      const before = await tx.memberGroup.findFirst({
        where: { tenantId: context.tenantId, id },
        include,
      });
      if (!before) throw missingGroup();
      if (before.version !== expectedVersion)
        throw new ApiException('RECORD_VERSION_CONFLICT', 409);
      if (
        await tx.memberGroup.count({
          where: { tenantId: context.tenantId, parentId: id },
        })
      )
        throw new ApiException('VALIDATION_FAILED', 409, {
          message: '请先移出或解散子小组。',
        });
      await tx.memberGroup.update({
        where: { id, tenantId: context.tenantId },
        data: { leaderMemberId: null },
      });
      await tx.tenantMember.updateMany({
        where: { tenantId: context.tenantId, groupId: id },
        data: {
          groupId: null,
          supervisorMemberId: null,
          supervisorSince: null,
        },
      });
      await tx.memberGroup.delete({
        where: { id, tenantId: context.tenantId },
      });
      await this.audit.append(tx, {
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'member_group.deleted',
        resourceType: 'member_group',
        resourceId: id,
        before: { ...present(before) },
        ...meta,
      });
      return { ok: true };
    });
  }

  private withAdmin<T>(
    context: TenantContext,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (context.role !== 'TENANT_ADMIN')
      throw new ApiException('WORKSPACE_FORBIDDEN', 403);
    return this.runner
      .withTenant(context, async (tx) => {
        await lockObjectConfiguration(tx, context.tenantId);
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${context.tenantId}, 0))::text`;
        await tx.$queryRaw`SELECT id FROM tenant_members WHERE tenant_id = ${context.tenantId}::uuid AND id = ${context.memberId}::uuid FOR NO KEY UPDATE`;
        if (
          !(await tx.tenantMember.count({
            where: {
              id: context.memberId,
              tenantId: context.tenantId,
              userId: context.userId,
              role: 'TENANT_ADMIN',
              status: 'ACTIVE',
              user: { status: 'ACTIVE' },
            },
          }))
        )
          throw new ApiException('WORKSPACE_FORBIDDEN', 403);
        return work(tx);
      })
      .catch((error: unknown) => {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'P2002'
        )
          throw duplicateName();
        throw error;
      });
  }
}

function buildRoster(
  members: { id: string; status: string; user: { status: string } }[],
  before: Group | null,
  lines?: ReportingLineDto[],
): Group['members'] {
  const active = new Set(
    members
      .filter((m) => m.status === 'ACTIVE' && m.user.status === 'ACTIVE')
      .map((m) => m.id),
  );
  const parents = new Map<string, string>();
  if (lines === undefined) {
    // Older clients only edit group membership. Never import another group's grants.
    for (const { id, supervisorMemberId } of before?.members ?? [])
      if (
        supervisorMemberId &&
        active.has(id) &&
        active.has(supervisorMemberId)
      )
        parents.set(id, supervisorMemberId);
  } else {
    for (const { memberId, supervisorMemberId } of lines) {
      if (
        !active.has(memberId) ||
        !active.has(supervisorMemberId) ||
        parents.has(memberId)
      )
        throw new ApiException('VALIDATION_FAILED', 400, {
          message: '每位员工只能指定一位直属主管，双方必须是本组在职员工。',
        });
      parents.set(memberId, supervisorMemberId);
    }
  }
  const checked = new Set<string>();
  for (const member of parents.keys()) {
    const path = new Set<string>();
    let current: string | undefined = member;
    while (current && !checked.has(current)) {
      if (path.has(current))
        throw new ApiException('VALIDATION_FAILED', 400, {
          message: '直属主管不能是本人，也不能形成循环汇报关系。',
        });
      path.add(current);
      current = parents.get(current);
    }
    for (const id of path) checked.add(id);
  }
  return members
    .map(({ id }) => ({ id, supervisorMemberId: parents.get(id) ?? null }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function present(group: Group): MemberGroupDto {
  return {
    id: group.id,
    parentId: group.parentId,
    telephonyManagers: group.telephonyManagers,
    name: group.name,
    version: group.version,
    leaderMemberId: group.leaderMemberId,
    memberIds: group.members.map((member) => member.id),
    reportingLines: group.members.flatMap(({ id, supervisorMemberId }) =>
      supervisorMemberId ? [{ memberId: id, supervisorMemberId }] : [],
    ),
  };
}
function invalidMembers() {
  return new ApiException('VALIDATION_FAILED', 400, {
    message: '请选择本公司的在职员工；已停用成员只能保留在原小组或移出。',
  });
}
function missingGroup() {
  return new ApiException('VALIDATION_FAILED', 404, {
    message: '小组不存在或已被解散。',
  });
}
function duplicateName() {
  return new ApiException('VALIDATION_FAILED', 409, {
    message: '本公司已存在同名小组，请使用其他名称。',
  });
}
