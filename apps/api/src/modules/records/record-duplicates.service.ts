import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@crm/database';
import { ApiException } from '../../common/errors/api.exception';
import { assertCurrentSession } from '../../common/tenancy/assert-current-session';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { resolveReadablePublishedObjectInTransaction } from '../objects/published-object-transaction';
import type {
  DuplicatePageDto,
  DuplicateScanDto,
  DuplicateSummaryDto,
  MergeRecordsDto,
} from './dto/record-duplicates.dto';
import {
  projectRecord,
  requireVisibleRecord,
  retireRecord,
  updateRecordCommand,
  type RecordRequestMeta,
} from './record-command';
import { queryFields } from './record-filter';
import { lockMembers, lockObject } from './record-ownership-locks';
import { projectVisibleValues } from './record-value-engine';
import type { RecordsRepository } from './records.repository';
import { RECORDS_CLOCK, RECORDS_REPOSITORY } from './records.service';

type Tx = Prisma.TransactionClient;
const PAGE_SIZE = 20;

function conflict(message: string): never {
  throw new ApiException('RECORD_VERSION_CONFLICT', 409, { message });
}

async function resolveAdmin(
  tx: Tx,
  context: TenantContext,
  sessionId: string,
  code: string,
  key: string,
) {
  if (context.role !== 'TENANT_ADMIN')
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
  await assertCurrentSession(tx, context, sessionId);
  const resolved = await resolveReadablePublishedObjectInTransaction(
    tx,
    context,
    code,
  );
  const { access } = resolved;
  if (
    !access.canDelete ||
    !access.canUpdate ||
    access.readScope !== 'ALL' ||
    access.updateScope !== 'ALL'
  )
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
  if (
    !queryFields(resolved).some(
      (f) =>
        f.fieldKey === key &&
        !f.isSystem &&
        ['TEXT', 'PHONE', 'EMAIL'].includes(f.type),
    )
  )
    throw new ApiException('VALIDATION_FAILED', 400, {
      message: '请选择可查询的单行文本、电话或邮箱字段。',
    });
  return resolved;
}

// The same test drives the preview and the final decision under row locks.
// Never return activity, call or file contents to the comparison screen.
async function blockers(tx: Tx, tenant: string, ids: string[]) {
  const rows = await tx.$queryRaw<{ id: string; reasons: string[] }[]>`
    SELECT id, array_remove(ARRAY[
      CASE WHEN EXISTS (SELECT FROM records d WHERE d.tenant_id=t AND d.id=r.id AND d.ownership_expires_at <= clock_timestamp()) THEN '归属期限已到' END,
      CASE WHEN EXISTS (SELECT FROM record_activities a WHERE a.tenant_id=t AND a.record_id=r.id) THEN '跟进动态' END,
      CASE WHEN EXISTS (SELECT FROM record_follow_ups f WHERE f.tenant_id=t AND f.record_id=r.id) THEN '跟进待办' END,
      CASE WHEN EXISTS (SELECT FROM record_attachments a WHERE a.tenant_id=t AND a.record_id=r.id) THEN '附件' END,
      CASE WHEN EXISTS (SELECT FROM telephony_calls c WHERE c.tenant_id=t AND c.record_id=r.id) THEN '通话' END,
      CASE WHEN EXISTS (SELECT FROM record_transition_histories h WHERE h.tenant_id=t AND h.record_id=r.id) THEN '流程历史' END,
      CASE WHEN EXISTS (SELECT FROM record_relations l WHERE l.tenant_id=t AND r.id IN(l.source_record_id,l.target_record_id)) THEN '关联记录' END,
      CASE WHEN EXISTS (SELECT FROM record_automation_executions e WHERE e.tenant_id=t AND r.id IN(e.source_record_id,e.target_record_id)) THEN '自动化' END
    ],NULL) AS reasons
    FROM (SELECT ${tenant}::uuid AS t, unnest(${ids}::uuid[]) AS id) r`;
  return new Map(rows.map((row) => [row.id, row.reasons]));
}

@Injectable()
export class RecordDuplicatesService {
  constructor(
    @Inject(RECORDS_REPOSITORY) private readonly repository: RecordsRepository,
    @Inject(RECORDS_CLOCK) private readonly clock: () => Date,
  ) {}

  scan(
    context: TenantContext,
    sessionId: string,
    code: string,
    input: DuplicateScanDto,
  ): Promise<DuplicatePageDto> {
    return this.repository.withTenantTransaction(context, async ({ tx }) => {
      const { fieldKey: key, page } = input;
      const resolved = await resolveAdmin(tx, context, sessionId, code, key);
      const { schema, access } = resolved;
      if (schema.publication.number !== input.publicationNumber)
        conflict('业务表已重新发布，请刷新页面。');
      // Compare each additional match with the earliest record. Produces n-1
      // comparisons for a group of n instead of a quadratic self join.
      const rows = await tx.$queryRaw<
        { firstId: string; otherId: string; match: string }[]
      >`
        WITH candidates AS (
          SELECT id,record_no,data->>${key}::text AS match FROM records
          WHERE tenant_id=${context.tenantId}::uuid AND object_id=${schema.object.id}::uuid AND deleted_at IS NULL
            AND moved_by_execution_id IS NULL
            AND jsonb_typeof(data->${key}::text)='string'
        ), pairs AS (
          SELECT *,first_value(id) OVER(PARTITION BY match ORDER BY record_no) AS anchor
          FROM candidates WHERE match ~ '[^[:space:]]'
        )
        SELECT anchor AS "firstId", id AS "otherId", match FROM pairs WHERE anchor<>id
        ORDER BY record_no LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`;
      const slice = rows.slice(0, PAGE_SIZE);
      const ids = [...new Set(slice.flatMap((r) => [r.firstId, r.otherId]))];
      const items: DuplicatePageDto['items'] = [];
      if (ids.length) {
        const fields = queryFields(resolved).filter((f) => f.fieldKey !== key);
        const money = fields
          .filter((f) => f.type === 'MONEY')
          .map((f) => f.fieldKey);
        // Preserve legacy numeric MONEY as exact decimal text before Prisma
        // decodes JSON, just like a record detail. Load only this page once.
        const records = await tx.$queryRaw<
          Array<
            Omit<DuplicateSummaryDto, 'blockers'> & {
              data: Record<string, unknown>;
            }
          >
        >`
          SELECT id AS "recordId", record_no::text AS "recordNo", title, version,
            owner_member_id AS "ownerMemberId", in_public_pool AS "inPublicPool",
            data || COALESCE((
              SELECT jsonb_object_agg(k, data->>k) FROM unnest(${money}::text[]) AS k
              WHERE jsonb_typeof(data->k)='number'
            ), '{}'::jsonb) AS data
          FROM records WHERE tenant_id=${context.tenantId}::uuid AND object_id=${schema.object.id}::uuid
            AND deleted_at IS NULL AND moved_by_execution_id IS NULL AND id=ANY(${ids}::uuid[])`;
        const reasons = await blockers(tx, context.tenantId, ids);
        const summaries = new Map(
          records.map(({ data, ...row }) => [
            row.recordId,
            {
              summary: { ...row, blockers: reasons.get(row.recordId)! },
              values: projectVisibleValues(schema, access, data),
            },
          ]),
        );
        for (const pair of slice) {
          const first = summaries.get(pair.firstId),
            other = summaries.get(pair.otherId);
          if (
            !first ||
            !other ||
            first.values[key] !== pair.match ||
            other.values[key] !== pair.match
          )
            conflict('记录已变化，请重新查重。');
          const differenceCount = fields.filter(
            ({ fieldKey }) =>
              JSON.stringify(first.values[fieldKey]) !==
              JSON.stringify(other.values[fieldKey]),
          ).length;
          items.push({
            first: first.summary,
            other: other.summary,
            match: pair.match,
            differenceCount,
          });
        }
      }
      await assertCurrentSession(tx, context, sessionId);
      return {
        publicationId: schema.publication.id,
        hasMore: rows.length > PAGE_SIZE,
        items,
      };
    });
  }

  merge(
    context: TenantContext,
    sessionId: string,
    code: string,
    input: MergeRecordsDto,
    meta: RecordRequestMeta,
  ) {
    return this.repository.withTenantTransaction(
      context,
      async ({ tx, store }) => {
        const { fieldKey: key, keep, duplicate, takeFields } = input;
        const keepId = keep.recordId.toLowerCase(),
          dropId = duplicate.recordId.toLowerCase();
        if (keepId === dropId)
          throw new ApiException('VALIDATION_FAILED', 400, {
            message: '请选择两条不同记录。',
          });
        const { schema } = await resolveAdmin(
          tx,
          context,
          sessionId,
          code,
          key,
        );
        if (schema.publication.id !== input.publicationId)
          conflict('业务表已重新发布，请重新查重。');
        const tenant = context.tenantId;
        const ids = [keepId, dropId];
        const observed = await tx.record.findMany({
          where: {
            tenantId: tenant,
            objectId: schema.object.id,
            deletedAt: null,
            id: { in: ids },
          },
          select: { id: true, ownerMemberId: true },
        });
        if (observed.length !== 2)
          throw new ApiException('RECORD_NOT_FOUND', 404);
        // Match ownership and handover lock order, then lock both records in
        // stable order so an opposite merge cannot retire both records.
        const owners = [
          context.memberId,
          ...observed.flatMap((r) =>
            r.ownerMemberId ? [r.ownerMemberId] : [],
          ),
        ];
        await tx.$queryRaw`SELECT id FROM tenant_members WHERE tenant_id=${tenant}::uuid AND id=ANY(${owners}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
        await lockMembers(tx, context);
        await lockObject(tx, context, code);
        await tx.$queryRaw`SELECT id FROM records WHERE tenant_id=${tenant}::uuid AND object_id=${schema.object.id}::uuid AND id=ANY(${ids}::uuid[]) AND deleted_at IS NULL ORDER BY id FOR UPDATE`;
        const resolved = await resolveAdmin(tx, context, sessionId, code, key);
        if (resolved.schema.publication.id !== input.publicationId)
          conflict('业务表已重新发布，请重新查重。');
        const primary = await requireVisibleRecord(
          store,
          resolved,
          context,
          keepId,
          'UPDATE',
        );
        const extra = await requireVisibleRecord(
          store,
          resolved,
          context,
          dropId,
          'UPDATE',
        );
        const match = primary.values[key];
        if (primary.movedOut || extra.movedOut)
          conflict('记录已转出，请重新查重。');
        if (
          primary.version !== keep.version ||
          extra.version !== duplicate.version ||
          typeof match !== 'string' ||
          !match.trim() ||
          match !== extra.values[key]
        )
          conflict('记录已变化或查重值不再相同，请重新核对。');
        const ensureMergeable = async () => {
          const reasons = (await blockers(tx, tenant, [dropId])).get(dropId)!;
          if (reasons.includes('归属期限已到'))
            conflict('重复项归属期限已到，请等待公海回收后重新查重。');
          if (reasons.length)
            conflict('重复项存在' + reasons.join('、') + '，无法合并。');
        };
        await ensureMergeable();
        const fields = new Map(
          resolved.schema.fields.map((field) => [field.fieldKey, field]),
        );
        const entries = takeFields.map((k): [string, unknown] => {
          const field = fields.get(k);
          const value = extra.values[k];
          if (
            !field ||
            field.isSystem ||
            field.type === 'ATTACHMENT' ||
            resolved.access.fields[k] !== 'EDIT' ||
            k === key ||
            !Object.hasOwn(extra.values, k) ||
            value == null ||
            value === '' ||
            (Array.isArray(value) && value.length === 0)
          )
            throw new ApiException('VALIDATION_FAILED', 400, {
              message: '只能选择重复项中有值且可编辑的业务字段。',
            });
          return [k, value];
        });
        let result = projectRecord(primary, resolved);
        if (entries.length) {
          result = (
            await updateRecordCommand({
              store,
              resolved,
              context,
              recordId: keepId,
              input: {
                version: keep.version,
                values: Object.fromEntries(entries),
              },
              meta,
            })
          ).record;
          if (result.movedOut)
            conflict('合并所选字段会触发转出，请先调整字段选择。');
          await ensureMergeable();
        }
        await assertCurrentSession(tx, context, sessionId);
        await retireRecord(
          store,
          context,
          resolved,
          extra,
          this.clock(),
          meta,
          keepId,
        );
        await store.appendAudit({
          tenantId: tenant,
          actorType: 'USER',
          actorId: context.userId,
          action: 'record.merged',
          resourceType: 'record',
          resourceId: keepId,
          reason: input.reason.trim(),
          requestId: meta.requestId,
          ip: meta.ip,
          after: {
            objectId: schema.object.id,
            duplicateId: dropId,
            duplicateNo: String(extra.recordNo),
            recordNo: String(primary.recordNo),
            fieldKey: key,
            matchFieldLabel: fields.get(key)!.label,
            takeFields,
            takeFieldLabels: takeFields.map((k) => fields.get(k)!.label),
            version: result.version,
          },
        });
        return result;
      },
    );
  }
}
