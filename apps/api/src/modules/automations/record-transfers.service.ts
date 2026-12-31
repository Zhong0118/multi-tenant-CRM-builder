import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@crm/database';
import { ApiException } from '../../common/errors/api.exception';
import { assertCurrentSession } from '../../common/tenancy/assert-current-session';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { AuditService } from '../audit/audit.service';
import { resolveReadablePublishedObjectInTransaction } from '../objects/published-object-transaction';
import type { RecordRequestMeta } from '../records/record-command';
import { lockMembers, lockObject } from '../records/record-ownership-locks';
import type { RecordsRepository } from '../records/records.repository';
import { RECORDS_REPOSITORY } from '../records/records.service';
import type {
  TransferredRecordDto,
  TransferredRecordQueryDto,
} from './automation.dto';

async function transferObject(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  sessionId: string,
  code: string,
) {
  if (context.role !== 'TENANT_ADMIN')
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
  await assertCurrentSession(tx, context, sessionId);
  const { schema, access } = await resolveReadablePublishedObjectInTransaction(
    tx,
    context,
    code,
  );
  if (
    !access.canUpdate ||
    access.readScope !== 'ALL' ||
    access.updateScope !== 'ALL'
  )
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
  return schema.object.id;
}

@Injectable()
export class RecordTransfersService {
  constructor(
    @Inject(RECORDS_REPOSITORY) private readonly records: RecordsRepository,
    private readonly audit: AuditService,
  ) {}

  list(
    context: TenantContext,
    sessionId: string,
    code: string,
    { page, limit }: TransferredRecordQueryDto,
  ) {
    return this.records.withTenantTransaction(context, async ({ tx }) => {
      const objectId = await transferObject(tx, context, sessionId, code);
      const total = await tx.record.count({
        where: {
          tenantId: context.tenantId,
          objectId,
          deletedAt: null,
          movedByExecutionId: { not: null },
        },
      });
      const items = await tx.$queryRaw<TransferredRecordDto[]>`
        SELECT r.id, r.record_no::text AS "recordNo", r.title,
          e.id AS "executionId", e.result->>'ruleLabel' AS "ruleLabel", e.created_at AS "transferredAt"
        FROM records r JOIN record_automation_executions e
          ON e.tenant_id=r.tenant_id AND e.source_record_id=r.id AND e.id=r.moved_by_execution_id
        WHERE r.tenant_id=${context.tenantId}::uuid AND r.object_id=${objectId}::uuid
          AND r.deleted_at IS NULL AND r.moved_by_execution_id IS NOT NULL
        ORDER BY e.created_at DESC,e.id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`;
      return { items, total, page, limit };
    });
  }

  restore(
    context: TenantContext,
    sessionId: string,
    code: string,
    id: string,
    executionId: string,
    meta: RecordRequestMeta,
  ) {
    return this.records.withTenantTransaction(context, async ({ tx }) => {
      if (context.role !== 'TENANT_ADMIN')
        throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
      await lockMembers(tx, context);
      await lockObject(tx, context, code);
      const objectId = await transferObject(tx, context, sessionId, code);
      const where = {
        tenantId: context.tenantId,
        objectId,
        id,
        deletedAt: null,
      };
      // Only undo the transfer the administrator saw. A newer move must survive an old restore request.
      const result = await tx.record.updateMany({
        where: { ...where, movedByExecutionId: executionId },
        data: { movedByExecutionId: null, version: { increment: 1 } },
      });
      if (!result.count) {
        const current = await tx.record.findFirst({
          where,
          select: { movedByExecutionId: true },
        });
        if (!current) throw new ApiException('RECORD_NOT_FOUND', 404);
        if (current.movedByExecutionId)
          throw new ApiException('RECORD_VERSION_CONFLICT', 409, {
            message: '转出记录已变化，请刷新后重试。',
          });
        return { restored: false };
      }
      await this.audit.append(tx, {
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'automation.source_restored',
        resourceType: 'record',
        resourceId: id,
        before: { executionId, objectId },
        after: { movedOut: false },
        requestId: meta.requestId,
        ip: meta.ip,
      });
      return { restored: true };
    });
  }
}
