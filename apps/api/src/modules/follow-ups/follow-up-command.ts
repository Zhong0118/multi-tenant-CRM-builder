import {
  recordOwnerIds,
  type RecordOwnerFilter,
} from '../objects/record-read-scope';
import { randomUUID } from 'node:crypto';

import type { Prisma } from '@crm/database';

import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import {
  matchesLockedActor,
  type LockedMembership,
} from '../../common/tenancy/session-membership';
import { isPoolPreview } from '../records/record-visibility';
import type { AuditEvent, DomainAuditCorrelation } from '../audit/audit-event';
import type { AuditService } from '../audit/audit.service';

/**
 * §22 / §24: the transaction-aware `CREATE_FOLLOW_UP` command.
 *
 * The command never opens a transaction: the caller owns the tenant
 * transaction and hands in the `Prisma.TransactionClient`, so a Transition, its
 * Actions, its History and its Audit commit or roll back together (§4). The
 * ordinary HTTP repository opens the same command inside its existing
 * `runner.withTenant(…)` boundary.
 *
 * The projection, the two `FOR UPDATE` locks and the audit event live here
 * because the ordinary read paths (`find`, `list`, `update`) and the command
 * must not drift into two copies.
 */

export const followUpInclude = {
  record: { include: { object: true } },
  assignee: { include: { user: { select: { displayName: true } } } },
  completionActivity: {
    include: {
      actor: { include: { user: { select: { displayName: true } } } },
    },
  },
} as const;

export type FollowUpTask = Prisma.RecordFollowUpGetPayload<{
  include: typeof followUpInclude;
}>;

export interface FollowUpMeta {
  requestId: string;
  ip?: string;
  /**
   * Correlates the follow-up audit to a Workflow Action or confirmed AI
   * operation. The ordinary HTTP path leaves it unset.
   */
  actionAudit?: DomainAuditCorrelation;
}

export interface FollowUpRecordScope {
  objectId: string;
  recordId: string;
  requiredOwnerMemberId?: RecordOwnerFilter;
  expectedRole?: TenantContext['role'];
}

export function presentFollowUp(
  context: TenantContext,
  task: FollowUpTask,
  canManage = true,
  now = new Date(),
) {
  // An assigned task may still be visible after release. Its result belongs
  // to the record's communication history and follows that stricter boundary.
  const preview = isPoolPreview(context, task.record);
  return {
    id: task.id,
    assigneeMemberId: task.assigneeMemberId,
    assigneeName:
      task.assignee.displayName ??
      task.assignee.user.displayName ??
      task.assignee.employeeNo ??
      '成员',
    recordId: task.recordId,
    recordTitle: task.record.title,
    objectCode: task.record.object.code,
    objectName: task.record.object.name,
    title: task.title,
    dueAt: task.dueAt.toISOString(),
    status: task.status,
    version: task.version,
    overdue: task.status === 'OPEN' && task.dueAt < now,
    canManage: !preview && canManage,
    completionResult:
      !preview && task.completionActivity
        ? {
            activityId: task.completionActivity.id,
            activityType: task.completionActivity.activityType,
            content: task.completionActivity.content,
            outcome: task.completionActivity.resultKey,
            actorDisplayName:
              task.completionActivity.actor?.displayName ??
              task.completionActivity.actor?.user.displayName ??
              null,
            completedAt: task.completedAt!.toISOString(),
          }
        : null,
  };
}

/**
 * Re-checks the acting member under lock before a follow-up is written. The
 * error code is `OBJECT_ACTION_FORBIDDEN` (403) on this path — `update()`
 * deliberately uses `WORKSPACE_FORBIDDEN` instead.
 */
export async function lockFollowUpActor(
  tx: Prisma.TransactionClient,
  context: TenantContext,
): Promise<void> {
  const members = await tx.$queryRaw<
    LockedMembership[]
  >`SELECT role, sessions_valid_after AS cutoff FROM tenant_members WHERE tenant_id=${context.tenantId}::uuid AND id=${context.memberId}::uuid AND status='ACTIVE' FOR NO KEY UPDATE`;
  if (!members.length || !matchesLockedActor(context, members[0]))
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
}

/**
 * Locks the target record (and re-checks visibility and the optional owner
 * requirement) for both the create and the update path.
 */
export async function lockFollowUpRecord(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  scope: FollowUpRecordScope,
): Promise<void> {
  const ownerIds = recordOwnerIds(scope.requiredOwnerMemberId);
  const rows = await tx.$queryRaw<Array<{ id: string; inPublicPool: boolean }>>`
      SELECT id, in_public_pool AS "inPublicPool" FROM records WHERE tenant_id = ${context.tenantId}::uuid
        AND object_id = ${scope.objectId}::uuid AND id = ${scope.recordId}::uuid AND deleted_at IS NULL
        AND (${ownerIds}::uuid[] IS NULL OR owner_member_id = ANY(${ownerIds}::uuid[]))
      FOR UPDATE
    `;
  if (!rows.length) throw new ApiException('RECORD_NOT_FOUND', 404);
  if (isPoolPreview(context, rows[0]))
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
}

export function appendFollowUpAudit(
  tx: Prisma.TransactionClient,
  audit: AuditService,
  context: TenantContext,
  id: string,
  action: string,
  meta: FollowUpMeta,
  after: Record<string, unknown>,
  before?: Record<string, unknown>,
): Promise<void> {
  return audit.append(
    tx,
    followUpAuditEvent(context, id, action, meta, after, before),
  );
}

function followUpAuditEvent(
  context: TenantContext,
  id: string,
  action: string,
  meta: FollowUpMeta,
  after: Record<string, unknown>,
  before?: Record<string, unknown>,
): AuditEvent {
  return {
    tenantId: context.tenantId,
    actorType: 'USER',
    actorId: context.userId,
    resourceType: 'record_follow_up',
    resourceId: id,
    action,
    after,
    before,
    requestId: meta.requestId,
    ip: meta.ip,
  };
}

export interface CreateFollowUpCommandInput {
  recordId: string;
  /** Already trimmed by the caller; this command adds no title policy. */
  title: string;
  /** Validated by the caller; the command maps it with `new Date()`. */
  dueAt: string;
  /**
   * §22 / A2: the explicit assignee (`ACTOR` or `SOURCE_OWNER`, already
   * resolved to a member id by the caller). Omitted keeps the historical
   * behaviour of assigning to the acting member, which is what the HTTP path
   * does. A named member is re-checked ACTIVE inside the caller's transaction.
   */
  assigneeMemberId?: string;
}

export interface CreateFollowUpCommandDeps {
  audit: AuditService;
  onAuditId?: (id: string) => void;
}

/**
 * Re-checks a named assignee under lock: an ACTIVE member of this tenant whose
 * user is ACTIVE. The acting member is skipped because `lockFollowUpActor`
 * just proved the same thing (including the role match) for them.
 */
export async function lockFollowUpAssignee(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  assigneeMemberId: string,
): Promise<void> {
  if (assigneeMemberId === context.memberId) return;
  const rows = await tx.$queryRaw<
    Array<{ id: string }>
  >`SELECT m.id FROM tenant_members m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=${context.tenantId}::uuid AND m.id=${assigneeMemberId}::uuid AND m.status='ACTIVE' AND u.status='ACTIVE' FOR NO KEY UPDATE OF m`;
  if (!rows.length) {
    throw new ApiException('VALIDATION_FAILED', 400, {
      message: '请选择在职成员。',
    });
  }
}

/**
 * Creates one follow-up for the acting member by default, or for the explicit
 * assignee an Action resolved (§22 / A2). No assignee is ever silently
 * substituted: a named member that is not ACTIVE fails here.
 */
export async function createFollowUpCommand(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  input: CreateFollowUpCommandInput,
  meta: FollowUpMeta,
  scope: FollowUpRecordScope,
  deps: CreateFollowUpCommandDeps,
) {
  const assigneeMemberId = input.assigneeMemberId ?? context.memberId;
  await lockFollowUpActor(tx, context);
  await lockFollowUpAssignee(tx, context, assigneeMemberId);
  await lockFollowUpRecord(tx, context, scope);
  const item = await tx.recordFollowUp.create({
    data: {
      id: randomUUID(),
      tenantId: context.tenantId,
      assigneeMemberId,
      recordId: input.recordId,
      title: input.title,
      dueAt: new Date(input.dueAt),
    },
    include: followUpInclude,
  });
  const after = {
    title: item.title,
    dueAt: item.dueAt.toISOString(),
    recordId: item.recordId,
    ...(meta.actionAudit ?? {}),
  };
  if (deps.onAuditId) {
    const auditId = await deps.audit.appendReturningId(
      tx,
      followUpAuditEvent(context, item.id, 'follow_up.created', meta, after),
    );
    deps.onAuditId(auditId);
  } else {
    await appendFollowUpAudit(
      tx,
      deps.audit,
      context,
      item.id,
      'follow_up.created',
      meta,
      after,
    );
  }
  return presentFollowUp(context, item);
}
