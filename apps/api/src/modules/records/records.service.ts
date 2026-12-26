import {
  recordFieldAccess,
  recordTransferActions,
} from '../objects/effective-access';
import type { AttachmentDto } from '../attachments/attachments.dto';
import type { PublishedFieldAccess } from '../objects/object-schema';
import { parseListSort, queryFields } from './record-filter';
import {
  canReadPublicPool,
  resolveListOwner,
  resolveRecordReadPredicate,
  resolveStoredViewInput,
  type RecordListScope,
  type RecordViewQueryInput,
} from './record-list-query';
import { Inject, Injectable } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';

import { isPoolPreview } from './record-visibility';
import { initialPoolPlacement } from './record-pool-placement';
import {
  assertAssignableOwner,
  lockMembers,
  lockObject,
  lockRecordActivityTarget,
} from './record-ownership-locks';
import {
  PUBLIC_POOL_STAGES,
  type PoolStageCounts,
  type PoolStage,
  type PoolOrigin,
  type PoolQuality,
  ownershipDeadline,
} from './record-ownership';
import { runRecordImport } from './record-import';

import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { ResolvedObjectSchema } from '../objects/published-object.service';
import { PublishedObjectService } from '../objects/published-object.service';
import {
  createRecordCommand,
  createRecordActivityWithContactCommand,
  projectActivity,
  projectRecord,
  recordAudit,
  requireVisibleRecord,
  updateRecordCommand,
  validateRecordActivityInput,
  type RecordRequestMeta,
} from './record-command';
import {
  MEMBER_ACTIVITY_TYPES,
  type ActivityOutcome,
  type MemberActivityType,
} from './record-activity';
import { projectVisibleValues } from './record-value-engine';
import {
  RECORD_EXPORT_MAX_ROWS,
  buildRecordExportCsv,
  exportFileName,
} from './record-export';
import type {
  DynamicRecord,
  RecordAggregateResult,
  RecordListQuery,
  RecordsRepository,
  RecordsStore,
} from './records.repository';

export const RECORDS_REPOSITORY = Symbol('RECORDS_REPOSITORY');
export const RECORDS_CLOCK = Symbol('RECORDS_CLOCK');
export const RECORDS_ID_GENERATOR = Symbol('RECORDS_ID_GENERATOR');

type RequestMeta = RecordRequestMeta;

// Only explicit UI projections include file metadata. Internal reads (including
// AI tools) keep the record-only payload and do not query attachments.
type RecordProjection = { includeAttachments?: boolean };

export interface RecordResponse {
  attachmentFields?: Record<string, AttachmentDto[]>;
  latestActivity?: RecordActivityResponse | null;
  fieldAccess?: Record<string, PublishedFieldAccess>;
  canEditFields?: boolean;
  nextFollowUpAt?: string | null;
  poolStage?: PoolStage | null;
  poolOrigin?: PoolOrigin | null;
  poolClaimedAt?: string | null;
  poolLastFollowUpAt?: string | null;
  poolProtectedAt?: string | null;
  poolReason?: string | null;
  poolQuality?: PoolQuality | null;
  protectionNeedsReview?: boolean;
  inPublicPool: boolean;
  ownershipExpiresAt: string | null;
  id: string;
  recordNo: string;
  ownerMemberId: string | null;
  title: string;
  values: Record<string, unknown>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface RecordPageResponse {
  timeZone?: string;
  poolCounts?: PoolStageCounts;
  items: RecordResponse[];
  page: number;
  limit: number;
  total: number;
}

export interface RecordAggregateInput {
  viewId?: string;
  within?: RecordListScope;
  filters?: Record<string, unknown>;
  aggregation: 'COUNT' | 'SUM' | 'AVG';
  valueFieldKey?: string;
  groupByFieldKey?: string;
  limit: number;
}

export interface RecordActivityResponse {
  id: string;
  activityType: MemberActivityType;
  content: string;
  nextActionAt: string | null;
  outcome: ActivityOutcome | null;
  actorMemberId: string | null;
  actorDisplayName: string | null;
  createdAt: string;
}

export interface RecordActivityPageResponse {
  items: RecordActivityResponse[];
  page: number;
  limit: number;
  total: number;
}

export interface RecordExportFile {
  fileName: string;
  csv: string;
  rowCount: number;
}

export const RECORD_BATCH_MAX_ITEMS = 100;
export const RECORD_IMPORT_MAX_ROWS = 500;

export interface RecordBatchUpdateItemInput {
  recordId: string;
  version: number;
}

export interface RecordBatchUpdateResultItem {
  recordId: string;
  status: 'UPDATED' | 'FAILED';
  record?: RecordResponse;
  error?: { code: string; message: string };
}

export interface RecordBatchUpdateResponse {
  updated: number;
  failed: number;
  items: RecordBatchUpdateResultItem[];
}

export interface RecordImportRowInput {
  rowNumber: number;
  values: Record<string, unknown>;
}

export interface RecordImportResultItem {
  rowNumber: number;
  status: 'READY' | 'CREATED' | 'SKIPPED' | 'FAILED';
  reason?: string;
  matchKey?: string;
  record?: RecordResponse;
  error?: { code: string; message: string; fields?: string[] };
}

export interface RecordImportResponse {
  skipped?: number;
  created: number;
  failed: number;
  items: RecordImportResultItem[];
}

@Injectable()
export class RecordsService {
  constructor(
    @Inject(RECORDS_REPOSITORY)
    private readonly repository: RecordsRepository,
    private readonly publishedObjects: PublishedObjectService,
    @Inject(RECORDS_CLOCK) private readonly clock: () => Date,
    @Inject(RECORDS_ID_GENERATOR) private readonly idGenerator: () => string,
  ) {}

  async list(
    context: TenantContext,
    objectCode: string,
    request: RecordViewQueryInput & {
      page: number;
      limit: number;
      within?: RecordListScope;
    },
    projection: RecordProjection = {},
  ): Promise<RecordPageResponse> {
    let resolved = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    const page = Math.max(1, Math.trunc(request.page));
    const limit = Math.min(1000, Math.max(1, Math.trunc(request.limit)));
    return this.repository.withTenant(context, async (store) => {
      resolved = await store.resolveCurrentObject(resolved);
      const input =
        (await resolveStoredViewInput(store, resolved, request.viewId)) ??
        request;
      const timeZone = (await store.getTenantTimezone?.()) ?? null;
      const query: RecordListQuery = {
        ...(await resolveRecordReadPredicate(
          context,
          resolved,
          store,
          input,
          this.clock(),
          timeZone,
          request.within,
        )),
        page,
        limit,
        sort: parseListSort(input.sort, resolved),
        direction: input.direction,
      };
      let poolCounts: PoolStageCounts | undefined;
      // Pool badges deliberately span other stages. A scoped read must only return its matches.
      if (resolved.poolEnabled && !request.within) {
        // A pool page has no owner restriction. Reconstruct the caller's private
        // scope before including badges for owned and legacy records.
        const privateOwner = query.inPublicPool
          ? await resolveListOwner(
              context,
              resolved,
              store,
              input.ownerMemberId,
              input.scope === 'pool' ? undefined : input.scope,
            )
          : query.ownerMemberId;
        poolCounts = {
          LEAD_POOL: 0,
          CUSTOMER_POOL: 0,
          PENDING_CONTACT: 0,
          FOLLOWING: 0,
          PROTECTED: 0,
          LEGACY: 0,
          ...(await store.countPoolStages(
            {
              ...query,
              ownerMemberId: privateOwner,
              inPublicPool: undefined,
              poolStage: undefined,
            },
            canReadPublicPool(resolved),
          )),
        };
      }
      // A single stage badge already counts the exact filtered page scope.
      // An explicit public scope paired with a private stage is narrower.
      const stage = query.poolStage;
      const stageTotal =
        stage &&
        Boolean(query.inPublicPool) ===
          PUBLIC_POOL_STAGES.some((key) => key === stage)
          ? poolCounts?.[stage]
          : undefined;
      const result = await store.listRecords(query, stageTotal);
      // Public-pool previews do not expose the previous owner's communication history.
      const activityRecordIds = result.items
        .filter((record) => !isPoolPreview(context, record))
        .map((record) => record.id);
      const latest = await store.latestActivities(activityRecordIds);
      const attachments = projection.includeAttachments
        ? await fieldAttachments(store, context, resolved, result.items)
        : undefined;
      const activityVisible = new Set(activityRecordIds);
      return {
        ...(timeZone ? { timeZone } : {}),
        ...(poolCounts ? { poolCounts } : {}),
        items: result.items.map((record) => ({
          ...projectRecord(record, resolved),
          ...attachments?.get(record.id),
          ...(activityVisible.has(record.id)
            ? {
                latestActivity: latest.has(record.id)
                  ? projectActivity(latest.get(record.id)!)
                  : null,
              }
            : {}),
        })),
        page,
        limit,
        total: result.total,
      };
    });
  }

  async aggregate(
    context: TenantContext,
    objectCode: string,
    input: RecordAggregateInput,
  ): Promise<RecordAggregateResult> {
    let resolved = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 20) {
      throw invalidAggregate();
    }
    return this.repository.withTenant(context, async (store) => {
      resolved = await store.resolveCurrentObject(resolved);
      const valueFieldKey = resolveAggregateValueField(
        resolved,
        input.aggregation,
        input.valueFieldKey,
      );
      const groupByField = resolveAggregateGroupField(
        resolved,
        input.groupByFieldKey,
      );

      const view = await resolveStoredViewInput(store, resolved, input.viewId);
      const predicate = await resolveRecordReadPredicate(
        context,
        resolved,
        store,
        view ?? {
          filters: input.filters ? JSON.stringify(input.filters) : undefined,
        },
        this.clock(),
        undefined,
        input.within,
      );
      const result = await store.aggregateRecords({
        ...predicate,
        aggregation: input.aggregation,
        valueFieldKey,
        groupByFieldKey: groupByField?.fieldKey,
        limit: input.limit,
      });
      return {
        value: result.value,
        groups: await projectAggregateGroups(
          store,
          groupByField,
          result.groups,
        ),
      };
    });
  }

  async exportCsv(
    context: TenantContext,
    objectCode: string,
    request: RecordViewQueryInput,
    meta: RequestMeta & { sessionId: string },
  ): Promise<RecordExportFile> {
    const preflight = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    const { resolved, input, result, visibleFields, memberNames } =
      await this.repository.withTenant(context, async (store) => {
        await store.assertSessionAndRecords(meta.sessionId);
        const resolved = await store.resolveCurrentObject(preflight);
        if (!recordTransferActions(resolved.access).canExport)
          throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403, {
            message: '没有下载此业务表数据的权限。',
          });
        const input =
          (await resolveStoredViewInput(store, resolved, request.viewId)) ??
          request;
        const query: RecordListQuery = {
          ...(await resolveRecordReadPredicate(
            context,
            resolved,
            store,
            input,
            this.clock(),
          )),
          page: 1,
          limit: RECORD_EXPORT_MAX_ROWS + 1,
          sort: parseListSort(input.sort, resolved),
          direction: input.direction,
        };
        const result = await store.listRecords(query);
        if (result.total > RECORD_EXPORT_MAX_ROWS) {
          throw new ApiException('RECORD_EXPORT_LIMIT', 400, {
            fieldErrors: {
              export: [
                `当前 ${result.total} 条，超过 ${RECORD_EXPORT_MAX_ROWS} 条上限。`,
              ],
            },
          });
        }
        const visibleFields = resolveExportFields(
          resolved,
          input.columns,
          request.viewId !== undefined,
        );
        const memberIds = [
          ...new Set(
            result.items.flatMap((record) => {
              const ids = record.ownerMemberId ? [record.ownerMemberId] : [];
              for (const field of visibleFields) {
                if (field.type !== 'MEMBER') continue;
                const value = record.values[field.fieldKey];
                if (typeof value === 'string') ids.push(value);
              }
              return ids;
            }),
          ),
        ];
        const memberNames = await store.listMemberNames(memberIds);
        return { resolved, input, result, visibleFields, memberNames };
      });
    // Do not make a pending revocation wait for CSV rendering.
    const csv = buildRecordExportCsv({
      fields: visibleFields.map((field) => ({
        fieldKey: field.fieldKey,
        label: field.label,
        type: field.type,
        config: field.config,
      })),
      records: result.items.map((record) => ({
        recordNo: record.recordNo.toString(),
        ownerMemberId: record.ownerMemberId,
        values: projectVisibleValues(
          resolved.schema,
          {
            ...resolved.access,
            fields: recordFieldAccess(resolved.access, record),
          },
          record.values,
        ),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      })),
      memberNames,
    });
    return this.repository.withTenant(context, async (store) => {
      const current = await store.resolveCurrentObject(resolved);
      if (!isDeepStrictEqual(current.access, resolved.access)) {
        throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403, {
          message: '导出期间权限已变更，请刷新后重新导出。',
        });
      }
      if (
        current.schema.publication.id !== resolved.schema.publication.id ||
        current.poolEnabled !== resolved.poolEnabled ||
        (request.viewId &&
          !isDeepStrictEqual(
            input,
            await resolveStoredViewInput(store, current, request.viewId),
          ))
      ) {
        throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
          message: '导出期间业务表或视图已变更，请刷新后重新导出。',
        });
      }
      // The audit records authorization to return this file, not delivery
      // to a device. A failed final check rolls back the audit as well.
      await store.appendAudit({
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'record.exported',
        resourceType: 'object',
        resourceId: resolved.schema.object.id,
        after: {
          stage: 'generated',
          objectCode,
          rowCount: result.items.length,
          total: result.total,
        },
        requestId: meta.requestId,
        ip: meta.ip,
      });
      await store.assertSessionAndRecords(meta.sessionId, result.items);
      return {
        fileName: exportFileName(
          resolved.visibleSchema.object.name,
          resolved.visibleSchema.object.code,
        ),
        csv,
        rowCount: result.items.length,
      };
    });
  }

  async create(
    context: TenantContext,
    objectCode: string,
    input: {
      values: Record<string, unknown>;
      ownerMemberId?: string | null;
    },
    meta: RequestMeta,
  ): Promise<RecordResponse> {
    let resolved = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    return this.repository.withTenant(context, async (store) => {
      resolved = await store.resolveCurrentObject(resolved);
      const placement = await initialPoolPlacement(
        store,
        context,
        objectCode,
        input.ownerMemberId,
        this.clock(),
      );
      return projectRecord(
        await createRecordCommand({
          store,
          resolved,
          context,
          values: input.values,
          ownerMemberId: input.ownerMemberId,
          ...placement,
          meta,
          clock: this.clock,
          idGenerator: this.idGenerator,
        }),
        resolved,
      );
    });
  }

  async importRows(
    context: TenantContext,
    objectCode: string,
    input: {
      rows: RecordImportRowInput[];
      importToPool?: boolean;
      ownerMemberId?: string | null;
      batchId?: string;
      dryRun?: boolean;
      matchFields?: string[];
    },
    meta: RequestMeta,
  ): Promise<RecordImportResponse> {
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
    let resolved = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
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
    return this.repository.withTenantTransaction(
      context,
      async ({ store, tx }) => {
        resolved = await store.resolveCurrentObject(resolved);
        if (!recordTransferActions(resolved.access).canImport)
          throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403, {
            message: '没有导入此业务表数据的权限。',
          });
        if (
          matchFields.some(
            (key) =>
              !['EDIT', 'CREATE_ONLY'].includes(resolved.access.fields[key]) ||
              !queryFields(resolved).some((field) => field.fieldKey === key),
          )
        )
          throw new ApiException('RECORD_IMPORT_INVALID', 400);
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
            await assertAssignableOwner(
              tx,
              context,
              objectCode,
              input.ownerMemberId,
            );
            if (object.poolEnabled && object.poolLifecycleEnabled) {
              poolStage = 'PENDING_CONTACT';
              poolClaimedAt = this.clock().toISOString();
              ownershipExpiresAt = ownershipDeadline(
                object.poolContactTtlHours,
                this.clock(),
              )!.toISOString();
            }
          }
        }
        if (input.ownerMemberId && !poolStage) {
          if (input.dryRun) {
            const member = await tx.tenantMember.findFirst({
              where: {
                id: input.ownerMemberId,
                tenantId: context.tenantId,
                status: 'ACTIVE',
                user: { status: 'ACTIVE' },
              },
            });
            if (!member) throw new ApiException('OWNER_INVALID', 400);
          } else {
            await lockMembers(tx, context, input.ownerMemberId);
            const object = await lockObject(tx, context, objectCode);
            ownershipExpiresAt =
              ownershipDeadline(
                object.poolOwnershipTtlHours,
                this.clock(),
              )?.toISOString() ?? null;
          }
        }
        const placement =
          context.role === 'EMPLOYEE' && !input.dryRun
            ? await initialPoolPlacement(
                store,
                context,
                objectCode,
                undefined,
                this.clock(),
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
            clock: this.clock,
            idGenerator: this.idGenerator,
          },
          input,
        );
      },
    );
  }

  async detail(
    context: TenantContext,
    objectCode: string,
    recordId: string,
    projection: RecordProjection = {},
  ): Promise<RecordResponse> {
    let resolved = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    return this.repository.withTenant(context, async (store) => {
      resolved = await store.resolveCurrentObject(resolved);
      const record = await requireVisibleRecord(
        store,
        resolved,
        context,
        recordId,
        'READ',
      );
      const attachments = projection.includeAttachments
        ? await fieldAttachments(store, context, resolved, [record])
        : undefined;
      return {
        ...projectRecord(record, resolved),
        ...attachments?.get(record.id),
      };
    });
  }

  async update(
    context: TenantContext,
    objectCode: string,
    recordId: string,
    input: {
      version: number;
      values?: Record<string, unknown>;
      ownerMemberId?: string | null;
    },
    meta: RequestMeta,
  ): Promise<RecordResponse> {
    let resolved = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    return this.repository.withTenant(context, async (store) => {
      resolved = await store.resolveCurrentObject(resolved);
      const { record } = await updateRecordCommand({
        store,
        resolved,
        context,
        recordId,
        input,
        meta,
      });
      return record;
    });
  }

  async batchUpdate(
    context: TenantContext,
    objectCode: string,
    input: {
      items: RecordBatchUpdateItemInput[];
      values?: Record<string, unknown>;
      ownerMemberId?: string | null;
    },
    meta: RequestMeta,
  ): Promise<RecordBatchUpdateResponse> {
    let resolved = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    if (!resolved.access.canUpdate) {
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    }
    if (
      input.items.length === 0 ||
      input.items.length > RECORD_BATCH_MAX_ITEMS
    ) {
      throw new ApiException('RECORD_BATCH_INVALID', 400, {
        fieldErrors: {
          items: [`一次最多修改 ${RECORD_BATCH_MAX_ITEMS} 条记录。`],
        },
      });
    }
    const ids = input.items.map((item) => item.recordId);
    if (new Set(ids).size !== ids.length) {
      throw new ApiException('RECORD_BATCH_INVALID', 400, {
        fieldErrors: { items: ['同一批记录不能重复。'] },
      });
    }
    if (
      (input.values === undefined || Object.keys(input.values).length === 0) &&
      input.ownerMemberId === undefined
    ) {
      throw new ApiException('RECORD_BATCH_INVALID', 400, {
        fieldErrors: { values: ['请至少修改一个字段。'] },
      });
    }
    return this.repository.withTenant(context, async (store) => {
      resolved = await store.resolveCurrentObject(resolved);
      const items: RecordBatchUpdateResultItem[] = [];
      for (const item of input.items) {
        try {
          const update = () =>
            updateRecordCommand({
              store,
              resolved,
              context,
              recordId: item.recordId,
              input: {
                version: item.version,
                values: input.values,
                ownerMemberId: input.ownerMemberId,
              },
              meta,
            });
          const { record } = await (store.withSavepoint
            ? store.withSavepoint(update)
            : update());
          items.push({ recordId: item.recordId, status: 'UPDATED', record });
        } catch (error) {
          if (error instanceof ApiException) {
            items.push({
              recordId: item.recordId,
              status: 'FAILED',
              error: { code: error.code, message: error.message },
            });
            continue;
          }
          throw error;
        }
      }
      return {
        updated: items.filter((item) => item.status === 'UPDATED').length,
        failed: items.filter((item) => item.status === 'FAILED').length,
        items,
      };
    });
  }

  async remove(
    context: TenantContext,
    objectCode: string,
    recordId: string,
    input: { version: number },
    meta: RequestMeta & { sessionId: string },
  ): Promise<{ accepted: true }> {
    let resolved = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    if (context.role !== 'TENANT_ADMIN' || !resolved.access.canDelete) {
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    }
    return this.repository.withTenant(context, async (store) => {
      await store.assertSessionAndRecords(meta.sessionId);
      resolved = await store.resolveCurrentObject(resolved);
      const current = await requireVisibleRecord(
        store,
        resolved,
        context,
        recordId,
        'READ',
      );
      if (current.version !== input.version) {
        throw new ApiException('RECORD_VERSION_CONFLICT', 409);
      }
      const deletedAt = this.clock().toISOString();
      const deleted = await store.softDeleteRecord(
        recordId,
        input.version,
        deletedAt,
      );
      if (!deleted) throw new ApiException('RECORD_VERSION_CONFLICT', 409);
      const event = recordAudit(
        context,
        meta,
        'record.deleted',
        { ...current, deletedAt, version: current.version + 1 },
        current,
      );
      await store.appendAudit({
        ...event,
        after: {
          ...event.after,
          publicationId: resolved.schema.publication.id,
        },
      });
      return { accepted: true };
    });
  }

  async listActivities(
    context: TenantContext,
    objectCode: string,
    recordId: string,
    input: { page: number; limit: number },
  ): Promise<RecordActivityPageResponse> {
    let resolved = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    const page = Math.max(1, Math.trunc(input.page));
    const limit = Math.min(100, Math.max(1, Math.trunc(input.limit)));
    return this.repository.withTenant(context, async (store) => {
      resolved = await store.resolveCurrentObject(resolved);
      const record = await requireVisibleRecord(
        store,
        resolved,
        context,
        recordId,
        'READ',
      );
      if (isPoolPreview(context, record))
        throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403, {
          message: '请先领取公共池记录，再查看沟通历史。',
        });
      const result = await store.listActivities(recordId, { page, limit });
      return {
        items: result.items.map(projectActivity),
        page,
        limit,
        total: result.total,
      };
    });
  }

  async deleteActivity(
    context: TenantContext,
    objectCode: string,
    recordId: string,
    activityId: string,
    meta: RequestMeta,
  ): Promise<{ accepted: true }> {
    if (context.role !== 'TENANT_ADMIN')
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    const schema = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    return this.repository.withTenantTransaction(
      context,
      async ({ tx, store }) => {
        const resolved = await store.resolveCurrentObject(schema);
        await lockRecordActivityTarget(tx, context, resolved, recordId);
        await requireVisibleRecord(
          store,
          resolved,
          context,
          recordId,
          'UPDATE',
        );
        const tenantId = context.tenantId;
        // The follow-up stays completed when its result is removed.
        await tx.recordFollowUp.updateMany({
          where: { tenantId, recordId, completionActivityId: activityId },
          data: { completionActivityId: null, version: { increment: 1 } },
        });
        const deleted = await tx.recordActivity.deleteMany({
          where: {
            tenantId,
            recordId,
            id: activityId,
            actorMemberId: { not: null },
            activityType: { in: [...MEMBER_ACTIVITY_TYPES] },
          },
        });
        if (!deleted.count) throw new ApiException('RECORD_NOT_FOUND', 404);
        await store.appendAudit({
          tenantId: context.tenantId,
          actorType: 'USER',
          actorId: context.userId,
          action: 'record.activity_deleted',
          resourceType: 'record_activity',
          resourceId: activityId,
          before: { recordId },
          requestId: meta.requestId,
          ip: meta.ip,
        });
        return { accepted: true };
      },
    );
  }

  async createActivity(
    context: TenantContext,
    objectCode: string,
    recordId: string,
    input: {
      activityType: MemberActivityType;
      content: string;
      nextActionAt?: string | null;
      outcome?: ActivityOutcome | null;
    },
    meta: RequestMeta,
  ): Promise<RecordActivityResponse> {
    let resolved = await this.publishedObjects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    validateRecordActivityInput(input);
    return this.repository.withTenantTransaction(
      context,
      async ({ tx, store }) => {
        resolved = await store.resolveCurrentObject(resolved);
        const { activity } = await createRecordActivityWithContactCommand(tx, {
          store,
          resolved,
          context,
          recordId,
          input,
          meta,
          clock: this.clock,
          idGenerator: this.idGenerator,
        });
        return activity;
      },
    );
  }
}

async function fieldAttachments(
  store: RecordsStore,
  context: TenantContext,
  resolved: ResolvedObjectSchema,
  records: DynamicRecord[],
) {
  const result = new Map<
    string,
    { attachmentFields: Record<string, AttachmentDto[]> }
  >();
  const keys = new Map(
    resolved.visibleSchema.fields
      .filter((field) => field.type === 'ATTACHMENT')
      .map((field) => [field.id, field.fieldKey]),
  );
  if (!keys.size) return result;
  const access = new Map(
    records
      .filter((record) => !isPoolPreview(context, record))
      .map((record) => [record.id, recordFieldAccess(resolved.access, record)]),
  );
  if (!access.size) return result;
  const rows = await store.fieldAttachments(
    [...access.keys()],
    [...keys.keys()],
  );
  for (const { recordId, createdAt, ...item } of rows) {
    const key = keys.get(item.fieldId);
    const rights = access.get(recordId);
    if (
      !key ||
      !rights ||
      !Object.hasOwn(rights, key) ||
      rights[key] === 'HIDDEN'
    )
      continue;
    let row = result.get(recordId);
    if (!row) {
      row = {
        attachmentFields: Object.create(null) as Record<
          string,
          AttachmentDto[]
        >,
      };
      result.set(recordId, row);
    }
    (row.attachmentFields[key] ??= []).push({
      ...item,
      createdAt: createdAt.toISOString(),
    });
  }
  return result;
}

function invalidAggregate(): ApiException {
  return new ApiException('VALIDATION_FAILED', 400);
}

const AGGREGATE_VALUE_TYPES = new Set(['NUMBER', 'MONEY']);
const AGGREGATE_GROUP_TYPES = new Set(['SINGLE_SELECT', 'MEMBER', 'BOOLEAN']);

function visibleAggregateField(
  resolved: ResolvedObjectSchema,
  fieldKey: string | undefined,
) {
  if (!fieldKey) return undefined;
  return queryFields(resolved).find((field) => field.fieldKey === fieldKey);
}

function resolveAggregateValueField(
  resolved: ResolvedObjectSchema,
  aggregation: RecordAggregateInput['aggregation'],
  fieldKey: string | undefined,
): string | undefined {
  if (aggregation === 'COUNT') return undefined;
  const field = visibleAggregateField(resolved, fieldKey);
  if (!field || !AGGREGATE_VALUE_TYPES.has(field.type)) {
    throw invalidAggregate();
  }
  return field.fieldKey;
}

function resolveAggregateGroupField(
  resolved: ResolvedObjectSchema,
  fieldKey: string | undefined,
) {
  if (!fieldKey) return undefined;
  const field = visibleAggregateField(resolved, fieldKey);
  if (!field || !AGGREGATE_GROUP_TYPES.has(field.type)) {
    throw invalidAggregate();
  }
  return field;
}

async function projectAggregateGroups(
  store: RecordsStore,
  field: NonNullable<ReturnType<typeof resolveAggregateGroupField>> | undefined,
  groups: RecordAggregateResult['groups'],
): Promise<RecordAggregateResult['groups']> {
  if (!field) return groups;
  if (field.type === 'BOOLEAN') {
    return groups.map((group) => ({
      ...group,
      key: group.key === null ? '未填写' : group.key,
    }));
  }
  if (field.type === 'MEMBER') {
    const names = await store.listMemberNames(
      groups.flatMap((group) => (group.key ? [group.key] : [])),
    );
    return groups.map((group) => ({
      ...group,
      key: group.key ? (names.get(group.key) ?? '未填写') : '未填写',
    }));
  }
  const labels = new Map(
    Array.isArray(field.config.options)
      ? field.config.options.flatMap((option) => {
          if (!isPlainObject(option) || typeof option.key !== 'string') {
            return [];
          }
          const label =
            typeof option.label === 'string' ? option.label : option.key;
          return [[option.key, label] as const];
        })
      : [],
  );
  return groups.map((group) => ({
    ...group,
    key: group.key === null ? '未填写' : (labels.get(group.key) ?? group.key),
  }));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function resolveExportFields(
  resolved: ResolvedObjectSchema,
  requested: string[] | undefined,
  namedView: boolean,
) {
  const visible = new Map(
    resolved.visibleSchema.fields.map((field) => [field.fieldKey, field]),
  );
  const selected = (requested ?? []).filter((key) => visible.has(key));
  const keys =
    namedView || selected.length
      ? selected
      : resolved.visibleSchema.defaultView.columnFieldKeys;
  return keys.flatMap((key) => {
    const field = visible.get(key);
    return field && field.type !== 'ATTACHMENT' ? [field] : [];
  });
}
