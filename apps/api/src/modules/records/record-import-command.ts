import type { TenantContext } from '../../common/tenancy/tenant-context';
import { ApiException } from '../../common/errors/api.exception';
import { recordTransferActions } from '../objects/effective-access';
import type { ResolvedObjectSchema } from '../objects/published-object.service';
import { queryFields } from './record-filter';
import type { RecordRequestMeta } from './record-command';
import { runRecordImport } from './record-import';
import { initialPoolPlacement } from './record-pool-placement';
import {
  assertAssignableOwner,
  lockMembers,
  lockObject,
} from './record-ownership-locks';
import { ownershipDeadline, type PoolStage } from './record-ownership';
import type { RecordsTransaction } from './records.repository';
import type { RecordImportRowInput } from './records.service';

const RECORD_IMPORT_MAX_ROWS = 500;
export type ImportBatchInput = {
  rows: RecordImportRowInput[];
  importToPool?: boolean;
  ownerMemberId?: string | null;
  batchId?: string;
  verifyReplay?: boolean;
  dryRun?: boolean;
  matchFields?: string[];
};

// Both interactive and durable batches run against the caller's locked tenant
// configuration. The caller commits the receipt alongside the business writes.
export async function importRecordBatch(
  { store, tx }: RecordsTransaction,
  context: TenantContext,
  resolved: ResolvedObjectSchema,
  input: ImportBatchInput,
  meta: RecordRequestMeta,
  clock: () => Date,
  idGenerator: () => string,
) {
  const objectCode = resolved.schema.object.code;
  if (
    input.importToPool !== undefined &&
    typeof input.importToPool !== 'boolean'
  )
    throw new ApiException('VALIDATION_FAILED', 400);
  if (input.importToPool && input.ownerMemberId !== undefined)
    throw new ApiException('VALIDATION_FAILED', 400, {
      message: '导入公共池和指定负责人不能同时选择。',
    });
  if (
    context.role !== 'TENANT_ADMIN' &&
    (input.ownerMemberId !== undefined || input.importToPool)
  ) {
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
  }
  if (!recordTransferActions(resolved.access).canImport) {
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403, {
      message: '没有导入此业务表数据的权限。',
    });
  }
  if (input.rows.length === 0 || input.rows.length > RECORD_IMPORT_MAX_ROWS) {
    throw new ApiException('RECORD_IMPORT_INVALID', 400, {
      fieldErrors: {
        rows: [`一次最多导入 ${RECORD_IMPORT_MAX_ROWS} 行。`],
      },
    });
  }
  const matchFields = input.matchFields ?? [];
  if (
    matchFields.length > 3 ||
    new Set(matchFields).size !== matchFields.length ||
    matchFields.some((key) => {
      const field = resolved.schema.fields.find(
        (candidate) => candidate.fieldKey === key,
      );
      return (
        !field ||
        !['EDIT', 'CREATE_ONLY'].includes(resolved.access.fields[key]) ||
        !queryFields(resolved).some(
          (candidate) => candidate.fieldKey === key,
        ) ||
        field.type === 'MEMBER' ||
        field.type === 'MULTI_SELECT' ||
        input.rows.some(
          (row) => !Object.prototype.hasOwnProperty.call(row.values, key),
        )
      );
    })
  ) {
    throw new ApiException('RECORD_IMPORT_INVALID', 400, {
      fieldErrors: {
        matchFields: ['请选择最多三个已映射的新建时可填写的标量字段。'],
      },
    });
  }
  // Acquire member locks before import advisory locks and record counters,
  // matching ordinary creates and ownership assignment.
  if (!input.dryRun) {
    await store.lockActiveOwners(
      context.role === 'EMPLOYEE'
        ? context.memberId
        : (input.ownerMemberId ?? null),
    );
  }
  let ownershipExpiresAt: string | null = null;
  let poolStage: PoolStage | undefined;
  let poolClaimedAt: string | null = null;
  if (input.importToPool || input.ownerMemberId) {
    await lockMembers(tx, context, input.ownerMemberId ?? undefined);
    const object = await lockObject(tx, context, objectCode);
    if (
      input.importToPool &&
      (!object.poolEnabled || !object.poolLifecycleEnabled)
    )
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403, {
        message: '请先为此业务表启用新版公共池流转。',
      });
    if (input.importToPool) poolStage = 'LEAD_POOL';
    if (input.ownerMemberId) {
      await assertAssignableOwner(tx, context, objectCode, input.ownerMemberId);
      if (object.poolEnabled && object.poolLifecycleEnabled) {
        poolStage = 'PENDING_CONTACT';
        const now = clock();
        poolClaimedAt = now.toISOString();
        ownershipExpiresAt = ownershipDeadline(
          object.poolContactTtlHours,
          now,
        )!.toISOString();
      } else if (!input.dryRun) {
        ownershipExpiresAt =
          ownershipDeadline(
            object.poolOwnershipTtlHours,
            clock(),
          )?.toISOString() ?? null;
      }
    }
  }
  const placement =
    context.role === 'EMPLOYEE' && !input.dryRun
      ? await initialPoolPlacement(
          store,
          context,
          objectCode,
          undefined,
          clock(),
        )
      : {
          ownershipExpiresAt,
          poolStage,
          poolOrigin: poolStage ? ('LEAD_POOL' as const) : undefined,
          poolClaimedAt,
          inPublicPool: input.importToPool,
        };
  return runRecordImport(
    {
      store,
      resolved,
      context,
      ownerMemberId: input.ownerMemberId,
      ...placement,
      meta,
      clock,
      idGenerator,
    },
    input,
  );
}
