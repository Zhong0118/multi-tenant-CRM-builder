import { lstat, realpath } from 'node:fs/promises';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@crm/database';
import { ApiException } from '../../common/errors/api.exception';
import { assertCurrentSession } from '../../common/tenancy/assert-current-session';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { escapeLikeText } from '../../infrastructure/database/like-pattern';
import {
  attachmentStorageKey,
  attachmentStoragePath,
  attachmentStorageRoot,
} from '../attachments/attachment-storage';
import { resolveReadablePublishedObjectInTransaction } from '../objects/published-object-transaction';
import type { ResolvedObjectSchema } from '../objects/published-object.service';
import { assertAssignableOwner, lockMembers } from './record-ownership-locks';
import type { RecordRequestMeta } from './record-command';
import type { RecordsRepository } from './records.repository';
import { RECORDS_REPOSITORY } from './records.service';
import type {
  DeletedRecordDto,
  DeletedRecordsQueryDto,
  RestoreRecordsDto,
  RestoreResultItemDto,
} from './dto/record-recovery.dto';

type Tx = Prisma.TransactionClient;
type Candidate = {
  recordId: string;
  title: string;
  recordNo: string;
  version: number;
  deletedAt: Date;
  ownerId: string | null;
  ownerName: string | null;
  inPublicPool: boolean;
  expiresAt: Date | null;
  poolStage: string | null;
  statusKey: string | null;
  deletedBy: string | null;
  deletionId: string | null;
  publicationId: string | null;
  openFollowUps: number;
  invalidAssignee: boolean;
  relations: number;
  hiddenRelations: number;
  protectionRisk: boolean;
};

async function requireAdmin(
  tx: Tx,
  context: TenantContext,
  sessionId: string,
  code: string,
) {
  if (context.role !== 'TENANT_ADMIN')
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
  await assertCurrentSession(tx, context, sessionId);
  const object = await resolveReadablePublishedObjectInTransaction(
    tx,
    context,
    code,
  );
  if (!object.access.canDelete || !object.access.canUpdate)
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
  return object;
}

// A handover changes the owner and version even in the recycle bin. The
// deletion still identifies both people, but only an exact version can restore.
async function candidates(
  tx: Tx,
  tenantId: string,
  objectId: string,
  objectCode: string,
  ids: string[],
) {
  return tx.$queryRaw<Candidate[]>`
    SELECT r.id AS "recordId", r.title, r.record_no::text AS "recordNo", r.version,
      r.deleted_at AS "deletedAt", r.owner_member_id AS "ownerId",
      coalesce(owner.display_name, ou.display_name) AS "ownerName",
      r.in_public_pool AS "inPublicPool", r.ownership_expires_at AS "expiresAt",
      r.pool_stage AS "poolStage", r.status_key AS "statusKey",
      CASE WHEN a.version=r.version::text THEN a.id END AS "deletionId", a.publication AS "publicationId",
      coalesce(actor.display_name, au.display_name) AS "deletedBy",
      f.total AS "openFollowUps", f.invalid AS "invalidAssignee",
      links.total AS relations, links.hidden AS "hiddenRelations", links.protection AS "protectionRisk"
    FROM records r
    LEFT JOIN LATERAL (
      SELECT id, actor_id, after->>'publicationId' AS publication,
        after->>'version' AS version, after->>'ownerMemberId' AS owner_id
      FROM audit_logs WHERE tenant_id=r.tenant_id AND resource_type='record'
        AND resource_id=r.id AND action='record.deleted' AND actor_type='USER'
        AND after->>'objectId'=r.object_id::text AND after->>'recordNo'=r.record_no::text
        AND after->>'deletedAt'=to_char(r.deleted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ORDER BY created_at DESC,id DESC LIMIT 1
    ) a ON true
    LEFT JOIN tenant_members owner ON owner.tenant_id=r.tenant_id AND owner.id::text=a.owner_id
    LEFT JOIN users ou ON ou.id=owner.user_id
    LEFT JOIN tenant_members actor ON actor.tenant_id=r.tenant_id AND actor.user_id=a.actor_id
    LEFT JOIN users au ON au.id=actor.user_id
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS total, coalesce(bool_or(m.status<>'ACTIVE' OR u.status<>'ACTIVE'),false) AS invalid
      FROM record_follow_ups task JOIN tenant_members m ON m.tenant_id=r.tenant_id AND m.id=task.assignee_member_id
      JOIN users u ON u.id=m.user_id
      WHERE task.tenant_id=r.tenant_id AND task.record_id=r.id AND task.status='OPEN'
    ) f
    CROSS JOIN LATERAL (
      -- Clearing deleted_at is a new evidence event for the pool trigger.
      -- Include deleted neighbours too: a batch might restore both endpoints.
      SELECT count(*)::int AS total, count(*) FILTER (WHERE other.deleted_at IS NOT NULL)::int AS hidden,
        coalesce(bool_or(
          ((target.pool_enabled AND target.pool_lifecycle_enabled) OR other.pool_stage='PROTECTED')
          AND r.status_key IS NOT NULL
          AND target.pool_protection_rules @> jsonb_build_array(jsonb_build_object(
            'sourceObjectCode', ${objectCode}::text, 'statusKeys', jsonb_build_array(r.status_key)))
        ),false) AS protection
      FROM record_relations rel JOIN records other ON other.tenant_id=rel.tenant_id
        AND other.id=CASE WHEN rel.source_record_id=r.id THEN rel.target_record_id ELSE rel.source_record_id END
      JOIN object_definitions target ON target.tenant_id=other.tenant_id AND target.id=other.object_id
      WHERE rel.tenant_id=r.tenant_id AND (rel.source_record_id=r.id OR rel.target_record_id=r.id)
    ) links
    WHERE r.tenant_id=${tenantId}::uuid AND r.object_id=${objectId}::uuid
      AND r.deleted_at IS NOT NULL AND r.id=ANY(${ids}::uuid[])`;
}

async function originalChecks(tx: Tx, tenantId: string, ids: string[]) {
  const files = await tx.$queryRaw<
    {
      id: string;
      recordId: string;
      size: number;
      key: string | null;
      inline: boolean;
    }[]
  >`
    SELECT id,record_id AS "recordId", byte_size AS size, storage_key AS key,
      coalesce(octet_length(content)=byte_size,false) AS inline
    FROM record_attachments WHERE tenant_id=${tenantId}::uuid AND record_id=ANY(${ids}::uuid[]) AND deleted_at IS NULL`;
  const counts = new Map<string, number>();
  const missing = new Set<string>();
  const storage = files.some((f) => f.key !== null)
    ? attachmentStorageRoot()
    : undefined;
  const root = storage ? await realpath(storage).catch(() => null) : null;
  for (const file of files) {
    counts.set(file.recordId, (counts.get(file.recordId) ?? 0) + 1);
    if (file.key === null && file.inline) continue;
    if (root && file.key === attachmentStorageKey(tenantId, file.id)) {
      const path = attachmentStoragePath(root, file.key);
      const info = await lstat(path).catch(() => null);
      if (
        info?.isFile() &&
        info.size === file.size &&
        (await realpath(path).catch(() => null)) === path
      )
        continue;
    }
    missing.add(file.recordId);
  }
  return { counts, missing };
}

async function inspect(
  tx: Tx,
  context: TenantContext,
  object: ResolvedObjectSchema,
  ids: string[],
) {
  const result = new Map<string, DeletedRecordDto>();
  if (!ids.length) return result;
  const rows = await candidates(
    tx,
    context.tenantId,
    object.schema.object.id,
    object.schema.object.code,
    ids,
  );
  const files = await originalChecks(
    tx,
    context.tenantId,
    rows.map((r) => r.recordId),
  );
  const invalidOwners = new Set<string>();
  for (const id of new Set(rows.map((row) => row.ownerId))) {
    if (!id || id === context.memberId) continue;
    try {
      await assertAssignableOwner(tx, context, object.schema.object.code, id);
    } catch (error) {
      if (!(error instanceof ApiException) || error.code !== 'OWNER_INVALID')
        throw error;
      invalidOwners.add(id);
    }
  }
  for (const row of rows) {
    const {
      ownerId,
      publicationId,
      expiresAt,
      poolStage,
      invalidAssignee,
      protectionRisk,
      statusKey,
      deletedAt,
      ...item
    } = row;
    const published = object.schema.publication;
    let conflict: string | null = null;
    if (!item.deletionId) conflict = '记录已变更或缺少匹配的删除审计';
    else if (
      publicationId
        ? publicationId !== published.id
        : Date.parse(published.publishedAt) > deletedAt.getTime()
    )
      conflict = '删除后业务表已重新发布';
    else if (
      object.schema.workflow &&
      !object.schema.workflow.states.some((state) => state.key === statusKey)
    )
      conflict = '原业务状态已不可用';
    else if (ownerId && invalidOwners.has(ownerId))
      conflict = '原负责人已停用或无处理权限';
    else if (
      (item.inPublicPool && !object.poolEnabled) ||
      (poolStage && !object.poolLifecycleEnabled)
    )
      conflict = '公共池配置已变化';
    else if (expiresAt && expiresAt.getTime() <= Date.now())
      conflict = '归属期限已到，需核对公共池';
    else if (protectionRisk)
      conflict = '恢复可能改变关联记录的公海保护，需人工核对';
    else if (invalidAssignee) conflict = '待办负责人已停用';
    else if (files.missing.has(row.recordId))
      conflict = '附件原件缺失或大小不符';
    result.set(row.recordId, {
      ...item,
      deletedAt: deletedAt.toISOString(),
      attachments: files.counts.get(row.recordId) ?? 0,
      conflict,
    });
  }
  return result;
}

@Injectable()
export class RecordRecoveryService {
  constructor(
    @Inject(RECORDS_REPOSITORY) private readonly repository: RecordsRepository,
  ) {}

  preview(
    context: TenantContext,
    sessionId: string,
    code: string,
    query: DeletedRecordsQueryDto,
  ) {
    return this.repository.withTenantTransaction(context, async ({ tx }) => {
      const object = await requireAdmin(tx, context, sessionId, code);
      const search = query.search?.trim();
      const where: Prisma.RecordWhereInput = {
        tenantId: context.tenantId,
        objectId: object.schema.object.id,
        deletedAt: { not: null },
        ...(search
          ? {
              OR: [
                {
                  title: {
                    contains: escapeLikeText(search),
                    mode: 'insensitive',
                  },
                },
                ...(/^\d{1,18}$/.test(search)
                  ? [{ recordNo: BigInt(search) }]
                  : []),
              ],
            }
          : {}),
      };
      const total = await tx.record.count({ where });
      const page = await tx.record.findMany({
        where,
        select: { id: true },
        orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      });
      const ids = page.map((row) => row.id);
      const checked = await inspect(tx, context, object, ids);
      return {
        publicationId: object.schema.publication.id,
        total,
        items: ids.flatMap((id) => checked.get(id) ?? []),
      };
    });
  }

  restore(
    context: TenantContext,
    sessionId: string,
    code: string,
    input: RestoreRecordsDto,
    meta: RecordRequestMeta,
  ) {
    return this.repository.withTenantTransaction(
      context,
      async ({ tx, store }) => {
        const object = await requireAdmin(tx, context, sessionId, code);
        await lockMembers(tx, context);
        const { tenantId } = context;
        const objectId = object.schema.object.id;
        const ids = input.items.map((i) => i.recordId);
        // Hold the runtime configuration gate and take record locks in a stable
        // order. Concurrent repeats can only observe the committed restore.
        const locked = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM records WHERE tenant_id=${tenantId}::uuid
        AND object_id=${objectId}::uuid AND deleted_at IS NOT NULL AND id=ANY(${ids}::uuid[])
        ORDER BY id FOR NO KEY UPDATE`;
        const checked = await inspect(
          tx,
          context,
          object,
          locked.map(({ id }) => id),
        );
        const eligible: DeletedRecordDto[] = [];
        const items = input.items.map<RestoreResultItemDto>(
          ({ recordId, deletionId, version }) => {
            const row = checked.get(recordId);
            if (!row)
              return {
                recordId,
                status: 'SKIPPED',
                message: '已恢复或不在本次回收范围',
              };
            if (
              row.deletionId !== deletionId ||
              row.version !== version ||
              object.schema.publication.id !== input.publicationId
            )
              return {
                recordId,
                status: 'CONFLICT',
                message: '记录或业务表已变化，请刷新核对',
              };
            if (row.conflict)
              return { recordId, status: 'CONFLICT', message: row.conflict };
            eligible.push(row);
            return { recordId, status: 'RESTORED' };
          },
        );
        await assertCurrentSession(tx, context, sessionId);
        if (eligible.length) {
          const restoredIds = eligible.map((r) => r.recordId);
          const changed = await tx.record.updateMany({
            where: {
              tenantId,
              objectId,
              deletedAt: { not: null },
              id: { in: restoredIds },
            },
            data: { deletedAt: null, version: { increment: 1 } },
          });
          if (changed.count !== eligible.length)
            throw new ApiException('RECORD_VERSION_CONFLICT', 409);
          for (const row of eligible) {
            await store.appendAudit({
              tenantId,
              actorType: 'USER',
              actorId: context.userId,
              action: 'record.restored',
              resourceType: 'record',
              resourceId: row.recordId,
              before: { deletedAt: row.deletedAt, version: row.version },
              after: {
                objectId,
                recordNo: row.recordNo,
                deletionId: row.deletionId,
                publicationId: input.publicationId,
                version: row.version + 1,
                deletedAt: null,
              },
              reason: input.reason.trim(),
              requestId: meta.requestId,
              ip: meta.ip,
            });
          }
          // The deletion trigger only refreshes neighbours. Once visible, the
          // target can recheck its own evidence and audit any review change.
          // Permanent protections without rules keep their original state.
          if (object.poolEnabled && object.poolLifecycleEnabled) {
            await tx.$queryRaw`
              SELECT public.refresh_record_pool_protection(r.tenant_id, r.id, false)::text
              FROM records r
              JOIN object_definitions o ON o.tenant_id=r.tenant_id AND o.id=r.object_id
              WHERE r.tenant_id=${tenantId}::uuid AND r.object_id=${objectId}::uuid
                AND r.id=ANY(${restoredIds}::uuid[]) AND r.pool_stage='PROTECTED'
                AND jsonb_array_length(o.pool_protection_rules)>0
              ORDER BY r.id`;
          }
        }
        return {
          items,
          restored: eligible.length,
          skipped: items.filter((i) => i.status === 'SKIPPED').length,
          conflicts: items.filter((i) => i.status === 'CONFLICT').length,
        };
      },
    );
  }
}
