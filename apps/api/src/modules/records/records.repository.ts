import type { AttachmentDto } from '../attachments/attachments.dto';
import { escapeLikeText } from '../../infrastructure/database/like-pattern';
import { recordDateExpression, recordDatePredicate } from './record-date-query';
import {
  recordCallPredicate,
  recordCallProjection,
  resolveRecordCallScope,
  type RecordCallScope,
} from './record-call-query';
import type { CallStatusFilter, RecordCallSummary } from './record-call-status';
import type { RecordGroupCount, RecordListGroup } from './record-list-group';
import {
  recordOwnerFilter,
  recordOwnerMatches,
  type RecordOwnerFilter,
} from '../objects/record-read-scope';
import { recordOwnerSql } from '../objects/record-read-scope.sql';
import {
  runFieldAutomations,
  automationFailureAudit,
} from '../automations/automation-runner';
import { resolveRecordViewQuery } from '../views/record-views.service';
import type { RecordRequestMeta } from './record-command';
import { assertAssignableOwner } from './record-ownership-locks';
import { lockRuntimeObjectConfiguration } from '../objects/object-configuration-lock';
import {
  isReadable,
  type ResolvedObjectSchema,
} from '../objects/published-object.service';
import { resolvePublishedObjectInTransaction } from '../objects/published-object-transaction';
import {
  PUBLIC_POOL_STAGES,
  type PoolStageCounts,
  type PoolStage,
  type PoolOrigin,
  type PoolQuality,
} from './record-ownership';
import { ApiException } from '../../common/errors/api.exception';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@crm/database';

import { assertCurrentSession } from '../../common/tenancy/assert-current-session';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import {
  matchesLockedActor,
  type LockedMembership,
} from '../../common/tenancy/session-membership';
import { DatabaseContextRunner } from '../../infrastructure/database/context-runner';
import type { AuditEvent } from '../audit/audit-event';
import { AuditService } from '../audit/audit.service';
import {
  MEMBER_ACTIVITY_TYPES,
  type ActivityOutcome,
  type MemberActivityType,
  type RecordActivity,
} from './record-activity';

export interface DynamicRecord {
  lastCall?: RecordCallSummary;
  nextFollowUpAt?: string | null;
  poolStage?: PoolStage | null;
  poolOrigin?: PoolOrigin | null;
  poolClaimedAt?: string | null;
  poolLastFollowUpAt?: string | null;
  poolProtectedAt?: string | null;
  poolReason?: string | null;
  poolQuality?: PoolQuality | null;
  protectionNeedsReview?: boolean;
  inPublicPool?: boolean;
  ownershipExpiresAt?: string | null;
  id: string;
  objectId: string;
  recordNo: bigint;
  ownerMemberId: string | null;
  workflowStateKey: string | null;
  title: string;
  values: Record<string, unknown>;
  version: number;
  createdByMemberId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  movedOut?: boolean;
}

export type RecordListOptionFilter = {
  fieldKey: string;
  mode: 'EQUALS' | 'CONTAINS';
  values: string[];
};

export type RecordListDateFilter = {
  fieldKey: string;
  mode: 'DATE_RANGE';
  dateType?: 'DATE' | 'DATETIME' | 'DATE_TEXT';
  relative?: string;
  asOf?: string;
  from?: string;
  to?: string;
  before?: string;
};

export type RecordListNumericFilter = {
  fieldKey: string;
  mode: 'NUMBER_RANGE';
  min?: number | string;
  max?: number | string;
  gt?: number | string;
  lt?: number | string;
};

export type RecordListBooleanFilter = {
  fieldKey: string;
  mode: 'BOOLEAN_EQUALS';
  value: boolean;
};

export type RecordListMemberFilter = {
  fieldKey: string;
  mode: 'MEMBER_EQUALS';
  values: string[];
};

export type RecordListTextFilter = {
  fieldKey: string;
  mode: 'TEXT_CONTAINS';
  contains: string;
};

export type RecordListPresenceFilter = {
  fieldKey: string;
  mode: 'EMPTY' | 'NOT_EMPTY';
};

export type RecordListFilter =
  | { mode: 'GROUP'; match: 'all' | 'any'; conditions: RecordListFilter[] }
  | { mode: 'FOLLOW_UP'; assigneeMemberId: string | null; before: string }
  | { mode: 'NOT'; filter: RecordListFilter; fieldKey: string }
  | { mode: 'TEXT_EQUALS'; fieldKey: string; value: string }
  | RecordListOptionFilter
  | RecordListDateFilter
  | RecordListNumericFilter
  | RecordListBooleanFilter
  | RecordListMemberFilter
  | RecordListTextFilter
  | RecordListPresenceFilter;

export type RecordListSystemSort =
  'updatedAt' | 'createdAt' | 'recordNo' | 'nextFollowUpAt';
export type RecordListFieldSortKind =
  'TEXT' | 'NUMBER' | 'DATE' | 'DATETIME' | 'DATE_TEXT' | 'OPTION';
export type RecordListFieldSort = {
  fieldKey: string;
  kind: RecordListFieldSortKind;
  optionKeys?: string[];
};

export interface RecordListQuery {
  callScope?: RecordCallScope;
  callStatus?: CallStatusFilter;
  group?: RecordListGroup;
  followUpOwnerMemberId?: RecordOwnerFilter;
  poolStage?: PoolStage | 'LEGACY';
  poolQuality?: PoolQuality;
  inPublicPool?: boolean;
  objectId: string;
  page: number;
  limit: number;
  search?: string;
  additionalSearch?: string;
  searchFieldKeys: string[];
  ownerMemberId?: RecordOwnerFilter | null;
  filters: RecordListFilter[];
  sort: RecordListSystemSort | RecordListFieldSort;
  direction: 'asc' | 'desc';
}

export type RecordReadPredicate = Pick<
  RecordListQuery,
  | 'callScope'
  | 'callStatus'
  | 'objectId'
  | 'ownerMemberId'
  | 'filters'
  | 'followUpOwnerMemberId'
  | 'search'
  | 'additionalSearch'
  | 'searchFieldKeys'
  | 'inPublicPool'
  | 'poolStage'
  | 'poolQuality'
>;

export interface RecordAggregateQuery extends Pick<
  RecordReadPredicate,
  | 'search'
  | 'additionalSearch'
  | 'inPublicPool'
  | 'poolStage'
  | 'poolQuality'
  | 'followUpOwnerMemberId'
> {
  searchFieldKeys?: string[];
  objectId: string;
  ownerMemberId?: RecordOwnerFilter | null;
  filters: RecordListFilter[];
  aggregation: 'COUNT' | 'SUM' | 'AVG';
  valueFieldKey?: string;
  groupByFieldKey?: string;
  limit: number;
}

export interface RecordAggregateResult {
  value: string;
  groups: Array<{ key: string | null; value: string; count: number }>;
}

/**
 * §14 / §19: the accumulated Source Record changes a Transition applies once.
 * It is data, not a write: `prepareSourceRecordPatch` returns one without
 * touching the stored record, and `applyRecordPatch` / `applyTransition` are
 * the only places that persist it.
 */
export interface RecordSourcePatch {
  values: Record<string, unknown>;
  title: string;
  ownerMemberId: string | null;
  /** Next Workflow state; omitted to leave the current state unchanged. */
  workflowStateKey?: string;
}

/** §30: the Transition History row written together with the source patch. */
export interface SourceRecordPatchHistory {
  objectDefinitionId: string;
  objectPublicationId: string;
  transitionKey: string;
  transitionLabel: string;
  fromStateKey: string | null;
  fromStateLabel: string | null;
  toStateKey: string;
  toStateLabel: string;
  actorMemberId: string;
}

export interface ApplySourceRecordPatchStoreInput {
  recordId: string;
  expectedVersion: number;
  patch: RecordSourcePatch;
  history?: SourceRecordPatchHistory;
}

export interface ImportDuplicateQuery {
  objectId: string;
  ownerMemberId?: RecordOwnerFilter | null;
  fields: string[];
  rows: Array<{
    rowNumber: number;
    values: Record<string, string | number | boolean>;
  }>;
}

export type FieldAttachment = Omit<AttachmentDto, 'createdAt' | 'fieldId'> & {
  recordId: string;
  fieldId: string;
  createdAt: Date;
};

export interface RecordsStore {
  assertSessionAndRecords(
    sessionId: string,
    records?: DynamicRecord[],
  ): Promise<void>;
  fieldAttachments(
    recordIds: string[],
    fieldIds: string[],
  ): Promise<FieldAttachment[]>;
  getTenantTimezone?(): Promise<string | null>;
  getRecordCallScope?(
    resolved: ResolvedObjectSchema,
  ): Promise<RecordCallScope | undefined>;
  resolveRecordView(
    resolved: ResolvedObjectSchema,
    viewId: string,
  ): ReturnType<typeof resolveRecordViewQuery>;
  runFieldAutomations?(
    resolved: ResolvedObjectSchema,
    before: DynamicRecord,
    after: DynamicRecord,
    meta: RecordRequestMeta,
  ): Promise<DynamicRecord>;
  withSavepoint?<T>(work: () => Promise<T>): Promise<T>;
  resolveCurrentObject(
    previous: ResolvedObjectSchema,
  ): Promise<ResolvedObjectSchema>;
  lockImportMatching(objectId: string): Promise<void>;
  findImportDuplicates(
    query: ImportDuplicateQuery,
  ): Promise<Map<number, string>>;
  lockImportBatch(objectId: string, batchId: string): Promise<void>;
  findImportedRows(
    objectId: string,
    batchId: string,
    rowNumbers: number[],
    hashes?: Map<number, string>,
  ): Promise<Set<number>>;
  saveImportedRecordId(
    objectId: string,
    batchId: string,
    rowNumber: number,
    recordId: string,
    hash?: string,
  ): Promise<void>;
  memberExists(memberId: string): Promise<boolean>;
  lockActiveOwners(ownerId: string | null, objectCode?: string): Promise<void>;
  /** The staged-pool settings of a table, or null when it does not run one. */
  findPoolLifecycle?(objectCode: string): Promise<{
    contactTtlHours: number;
    followUpTtlHours: number;
  } | null>;
  allocateRecordNo(objectId: string): Promise<bigint>;
  createRecord(record: DynamicRecord): Promise<DynamicRecord>;
  listRecords(
    query: RecordListQuery,
    stageTotal?: number,
  ): Promise<{
    groups?: RecordGroupCount[];
    items: DynamicRecord[];
    total: number;
  }>;
  countPoolStages(
    query: RecordReadPredicate,
    includePublic: boolean,
  ): Promise<Partial<PoolStageCounts>>;
  aggregateRecords(query: RecordAggregateQuery): Promise<RecordAggregateResult>;
  findRecord(objectId: string, recordId: string): Promise<DynamicRecord | null>;
  /**
   * §23 step 7 / §36: locks the Source Record row (`FOR UPDATE`) for the rest
   * of the caller's transaction and returns a fresh read of it. It is the write
   * path's counterpart of `findRecord`: a Transition must hold the row it is
   * about to move, not merely have read it.
   *
   * `ownerMemberId` narrows the row to that owner, which is how an OWN update
   * scope keeps the "you may only touch what you own" rule once the row is
   * locked instead of read. It returns null for a record that is missing,
   * soft-deleted or out of scope, so the caller raises RECORD_NOT_FOUND exactly
   * as the read path does.
   */
  lockRecord(input: {
    objectId: string;
    recordId: string;
    ownerMemberId: RecordOwnerFilter | null;
  }): Promise<DynamicRecord | null>;
  softDeleteRecord(
    recordId: string,
    expectedVersion: number,
    deletedAt: string,
  ): Promise<boolean>;
  latestActivities(recordIds: string[]): Promise<Map<string, RecordActivity>>;
  listActivities(
    recordId: string,
    query: { page: number; limit: number },
  ): Promise<{ items: RecordActivity[]; total: number }>;
  createActivity(activity: {
    id: string;
    recordId: string;
    activityType: MemberActivityType;
    content: string;
    nextActionAt: string | null;
    outcome: ActivityOutcome | null;
    actorMemberId: string;
    createdAt: string;
  }): Promise<RecordActivity>;
  listMemberNames(memberIds: string[]): Promise<Map<string, string>>;
  appendAudit(event: AuditEvent): Promise<string>;
  /**
   * §14 / §23: the ONE final Source Record write for an ORDINARY update. It
   * atomically writes values, title, owner, workflow state and `version + 1`
   * guarded by `expectedVersion`, so a caller that accumulates several changes
   * still moves the version exactly once. It returns null when the record is
   * gone or the version moved, so the caller can raise RECORD_VERSION_CONFLICT.
   *
   * It locks the ACTIVE member rows of the actor and of `patch.ownerMemberId`
   * first, which is why an ordinary update is rejected with OWNER_INVALID when
   * the record's CURRENT owner is no longer an ACTIVE member/user, and with
   * WORKSPACE_FORBIDDEN when the actor is not ACTIVE or changed role.
   */
  applyRecordPatch(
    input: ApplySourceRecordPatchStoreInput,
  ): Promise<DynamicRecord | null>;
  /**
   * §14 / §23: the ONE final Source Record write for a WORKFLOW TRANSITION.
   * Same statement and same guards as `applyRecordPatch`, deliberately WITHOUT
   * the ACTIVE-owner lock. See the implementation for why the two intents
   * differ; the difference is inherited from the pre-refactor store, not a new
   * policy decision.
   */
  applyTransition(
    input: ApplySourceRecordPatchStoreInput,
  ): Promise<DynamicRecord | null>;
  listTransitionHistory(
    recordId: string,
    query: { page: number; limit: number },
  ): Promise<{
    items: Array<{
      id: string;
      transitionKey: string;
      transitionLabel: string;
      fromStateKey: string | null;
      fromStateLabel: string | null;
      toStateKey: string;
      toStateLabel: string;
      actorMemberId: string;
      actorDisplayName: string | null;
      createdAt: string;
    }>;
    page: number;
    limit: number;
    total: number;
  }>;
}

/**
 * §24 / T8b: the tenant transaction itself, next to the `RecordsStore` bound to
 * it. The Workflow execute path needs both — the Action Engine takes a
 * `Prisma.TransactionClient` while the Source Record write goes through the
 * store — and they must be the SAME transaction, or a Transition could commit
 * its Actions and never its source write (§4).
 */
export interface RecordsTransaction {
  tx: Prisma.TransactionClient;
  store: RecordsStore;
}

export interface RecordsRepository {
  withTenant<T>(
    context: TenantContext,
    work: (store: RecordsStore) => Promise<T>,
  ): Promise<T>;
  /**
   * §4 / §24: the same single tenant transaction, handed over as
   * `{ tx, store }` so a caller that also drives transaction-taking commands
   * (the Action Engine) can run them and the store inside ONE transaction. It
   * never opens a second transaction, and never nests one.
   */
  withTenantTransaction<T>(
    context: TenantContext,
    work: (session: RecordsTransaction) => Promise<T>,
  ): Promise<T>;
}

@Injectable()
export class PrismaRecordsRepository implements RecordsRepository {
  constructor(
    private readonly runner: DatabaseContextRunner,
    private readonly audit: AuditService,
  ) {}

  withTenant<T>(
    context: TenantContext,
    work: (store: RecordsStore) => Promise<T>,
  ): Promise<T> {
    return this.withTenantTransaction(context, (session) =>
      work(session.store),
    );
  }

  withTenantTransaction<T>(
    context: TenantContext,
    work: (session: RecordsTransaction) => Promise<T>,
  ): Promise<T> {
    return this.runner
      .withTenant(context, async (transaction) => {
        await lockRuntimeObjectConfiguration(transaction, context.tenantId);
        return work({
          tx: transaction,
          store: new PrismaRecordsStore(transaction, this.audit, context),
        });
      })
      .catch(async (error: unknown) => {
        const failure = automationFailureAudit(error);
        if (failure)
          await this.runner
            .withTenant(context, (tx) => this.audit.append(tx, failure))
            .catch(() => undefined);
        throw error;
      });
  }
}

class PrismaRecordsStore implements RecordsStore {
  constructor(
    private readonly transaction: Prisma.TransactionClient,
    private readonly audit: AuditService,
    private readonly context: TenantContext,
  ) {}

  getRecordCallScope(resolved: ResolvedObjectSchema) {
    return resolveRecordCallScope(this.transaction, this.context, resolved);
  }

  /**
   * Prisma decodes JSON numbers as doubles. Read legacy MONEY directly as
   * PostgreSQL text before a response, action snapshot or full JSON update can
   * make that rounding permanent. Include retired fields because updates also
   * retain their stored values. Published field types cannot be changed.
   */
  private async preserveStoredMoney(
    records: DynamicRecord[],
  ): Promise<DynamicRecord[]> {
    const candidates = records.filter((record) =>
      Object.values(record.values).some((value) => typeof value === 'number'),
    );
    if (!candidates.length) return records;
    const rows = await this.transaction.$queryRaw<
      Array<{ id: string; values: Record<string, string> }>
    >(Prisma.sql`
      WITH requested(id, object_id, version) AS (
        VALUES ${Prisma.join(
          candidates.map(
            (record) =>
              Prisma.sql`(${record.id}::uuid, ${record.objectId}::uuid, ${record.version}::int)`,
          ),
        )}
      )
      SELECT r.id, COALESCE(
        jsonb_object_agg(f.field_key, r.data ->> f.field_key)
          FILTER (WHERE f.field_key IS NOT NULL),
        '{}'::jsonb
      ) AS values
      FROM requested q
      JOIN records r ON r.id = q.id AND r.object_id = q.object_id
        AND r.version = q.version AND r.tenant_id = ${this.context.tenantId}::uuid
      LEFT JOIN field_definitions f ON f.tenant_id = r.tenant_id
        AND f.object_id = r.object_id AND f.type = 'MONEY'
        AND jsonb_typeof(r.data -> f.field_key) = 'number'
      GROUP BY r.id
    `);
    // READ COMMITTED may see a later row on the second query. Never combine
    // that row's amount with the earlier version/owner, or fall back to doubles.
    if (rows.length !== candidates.length) {
      throw new ApiException('RECORD_VERSION_CONFLICT', 409, {
        message: '记录在读取期间已变更，请刷新后重试。',
      });
    }
    const byId = new Map(rows.map((row) => [row.id, row.values]));
    return records.map((record) => ({
      ...record,
      values: { ...record.values, ...byId.get(record.id) },
    }));
  }

  resolveRecordView(resolved: ResolvedObjectSchema, viewId: string) {
    return resolveRecordViewQuery(
      this.transaction,
      this.context,
      resolved,
      viewId,
    );
  }

  runFieldAutomations(
    resolved: ResolvedObjectSchema,
    before: DynamicRecord,
    after: DynamicRecord,
    meta: RecordRequestMeta,
  ): Promise<DynamicRecord> {
    return runFieldAutomations(
      {
        tx: this.transaction,
        store: this,
        context: this.context,
        audit: this.audit,
        resolved,
        source: after,
      },
      before,
      meta,
    );
  }

  async withSavepoint<T>(work: () => Promise<T>): Promise<T> {
    await this.transaction.$executeRawUnsafe('SAVEPOINT record_batch_item');
    try {
      const result = await work();
      await this.transaction.$executeRawUnsafe(
        'RELEASE SAVEPOINT record_batch_item',
      );
      return result;
    } catch (error) {
      await this.transaction.$executeRawUnsafe(
        'ROLLBACK TO SAVEPOINT record_batch_item',
      );
      await this.transaction.$executeRawUnsafe(
        'RELEASE SAVEPOINT record_batch_item',
      );
      const failure = automationFailureAudit(error);
      if (failure) await this.audit.append(this.transaction, failure);
      throw error;
    }
  }

  async resolveCurrentObject(
    previous: ResolvedObjectSchema,
  ): Promise<ResolvedObjectSchema> {
    const resolved = await resolvePublishedObjectInTransaction(
      this.transaction,
      this.context,
      previous.schema.object.code,
    );
    if (!isReadable(resolved.schema, resolved.access))
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    return resolved;
  }

  async assertSessionAndRecords(
    sessionId: string,
    records: DynamicRecord[] = [],
  ) {
    if (records.length) {
      const expected = records.map(
        ({ id, version, ownerMemberId, inPublicPool }) => ({
          id,
          version,
          owner: ownerMemberId,
          pool: inPublicPool ?? false,
        }),
      );
      // Match the selected rows in one read, without loading their values twice
      // or holding locks on up to 5,000 customers throughout CSV rendering.
      const [matched] = await this.transaction.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count
        FROM jsonb_to_recordset(${JSON.stringify(expected)}::jsonb)
          AS e(id uuid, version int, owner uuid, pool boolean)
        JOIN records r ON r.id = e.id AND r.version = e.version
          AND r.owner_member_id IS NOT DISTINCT FROM e.owner
          AND r.in_public_pool = e.pool
        WHERE r.tenant_id = ${this.context.tenantId}::uuid
          AND r.object_id = ${records[0].objectId}::uuid AND r.deleted_at IS NULL`;
      if (matched?.count !== expected.length) {
        throw new ApiException('RECORD_VERSION_CONFLICT', 409, {
          message: '导出期间记录已变更，请刷新后重新导出。',
        });
      }
    }
    await assertCurrentSession(this.transaction, this.context, sessionId);
  }

  async lockImportMatching(objectId: string): Promise<void> {
    const key = `record-import:${this.context.tenantId}:${objectId}`;
    await this.transaction
      .$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
  }

  async findImportDuplicates(
    query: ImportDuplicateQuery,
  ): Promise<Map<number, string>> {
    if (!query.fields.length || !query.rows.length) return new Map();
    // Join on typed JSONB scalars. Text casts would conflate false with "false".
    // Multiple records can match. Only one stable ID per source row is needed for replay.
    const matches = Prisma.join(
      query.fields.map(
        (key) =>
          Prisma.sql`(r.data -> ${key}::text) = (candidate.values -> ${key}::text)`,
      ),
      ' AND ',
    );
    const rows = await this.transaction.$queryRaw<
      Array<{ rowNumber: number; recordId: string }>
    >(Prisma.sql`
      SELECT candidate."rowNumber", min(r.id::text) AS "recordId"
      FROM jsonb_to_recordset(${JSON.stringify(query.rows)}::jsonb)
        AS candidate("rowNumber" integer, values jsonb)
      JOIN records r ON ${matches}
      WHERE r.tenant_id = ${this.context.tenantId}::uuid AND r.object_id = ${query.objectId}::uuid
        AND r.deleted_at IS NULL AND ${recordOwnerSql(query.ownerMemberId, Prisma.sql`r.owner_member_id`)}
      GROUP BY candidate."rowNumber"
    `);
    return new Map(rows.map((row) => [row.rowNumber, row.recordId]));
  }

  async lockImportBatch(objectId: string, batchId: string): Promise<void> {
    const key = `${this.context.tenantId}:${objectId}:${this.context.memberId}:${batchId}`;
    await this.transaction
      .$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
  }

  async findImportedRows(
    objectId: string,
    batchId: string,
    rowNumbers: number[],
    hashes?: Map<number, string>,
  ): Promise<Set<number>> {
    const rows = await this.transaction.$queryRaw<
      Array<{ rowNumber: number; hash: string | null }>
    >`
      SELECT row_number AS "rowNumber",input_hash AS hash FROM record_import_rows
      WHERE tenant_id = ${this.context.tenantId}::uuid AND object_id = ${objectId}::uuid
        AND member_id = ${this.context.memberId}::uuid AND batch_id = ${batchId}::uuid
        AND row_number = ANY(${rowNumbers}::int[])
    `;
    // Pre-0083 receipts only identify the source line. Current Web and
    // Worker requests also verify the input before reusing a receipt.
    if (
      hashes &&
      rows.some((row) => row.hash && hashes.get(row.rowNumber) !== row.hash)
    ) {
      throw new ApiException('RECORD_IMPORT_INVALID', 409, {
        message:
          '同一文件中已处理行的内容或归属发生变化，请保留原对照或仅导入未处理行。',
      });
    }
    return new Set(rows.map((row) => row.rowNumber));
  }

  async saveImportedRecordId(
    objectId: string,
    batchId: string,
    rowNumber: number,
    recordId: string,
    hash?: string,
  ): Promise<void> {
    await this.transaction.$executeRaw`
      INSERT INTO record_import_rows (tenant_id, object_id, member_id, batch_id, row_number, record_id, input_hash)
      VALUES (${this.context.tenantId}::uuid, ${objectId}::uuid, ${this.context.memberId}::uuid, ${batchId}::uuid, ${rowNumber}, ${recordId}::uuid, ${hash ?? null})
    `;
  }

  async getTenantTimezone(): Promise<string | null> {
    return (
      (
        await this.transaction.tenant.findUnique({
          where: { id: this.context.tenantId },
          select: { timezone: true },
        })
      )?.timezone ?? null
    );
  }

  async memberExists(memberId: string): Promise<boolean> {
    const member = await this.transaction.tenantMember.findFirst({
      where: {
        id: memberId,
        tenantId: this.context.tenantId,
        status: 'ACTIVE',
        user: { status: 'ACTIVE' },
      },
      select: { id: true },
    });
    return member !== null;
  }

  async allocateRecordNo(objectId: string): Promise<bigint> {
    const rows = await this.transaction.$queryRaw<Array<{ recordNo: bigint }>>`
      INSERT INTO record_counters (tenant_id, object_id, next_record_no)
      VALUES (${this.context.tenantId}::uuid, ${objectId}::uuid, 2)
      ON CONFLICT (tenant_id, object_id)
      DO UPDATE SET next_record_no = record_counters.next_record_no + 1
      RETURNING next_record_no - 1 AS "recordNo"
    `;
    const recordNo = rows[0]?.recordNo;
    if (recordNo === undefined)
      throw new Error('Record counter did not return');
    return recordNo;
  }

  async lockActiveOwners(ownerId: string | null, objectCode?: string) {
    for (const id of [
      ...new Set([this.context.memberId, ...(ownerId ? [ownerId] : [])]),
    ].sort()) {
      const rows = await this.transaction.$queryRaw<
        LockedMembership[]
      >`SELECT m.role, m.sessions_valid_after AS cutoff FROM tenant_members m JOIN users u ON u.id=m.user_id WHERE m.tenant_id = ${this.context.tenantId}::uuid AND m.id = ${id}::uuid AND m.status = 'ACTIVE' AND u.status='ACTIVE' FOR NO KEY UPDATE OF m`;
      if (!rows.length) throw new ApiException('OWNER_INVALID', 400);
      if (
        id === this.context.memberId &&
        !matchesLockedActor(this.context, rows[0])
      )
        throw new ApiException('WORKSPACE_FORBIDDEN', 403);
    }
    if (ownerId && objectCode)
      await assertAssignableOwner(
        this.transaction,
        this.context,
        objectCode,
        ownerId,
      );
  }

  async findPoolLifecycle(objectCode: string) {
    const object = await this.transaction.objectDefinition.findFirst({
      where: {
        tenantId: this.context.tenantId,
        code: objectCode,
        deletedAt: null,
      },
      select: {
        poolEnabled: true,
        poolLifecycleEnabled: true,
        poolContactTtlHours: true,
        poolFollowUpTtlHours: true,
      },
    });
    return object?.poolEnabled && object.poolLifecycleEnabled
      ? {
          contactTtlHours: object.poolContactTtlHours,
          followUpTtlHours: object.poolFollowUpTtlHours,
        }
      : null;
  }

  async createRecord(record: DynamicRecord): Promise<DynamicRecord> {
    await this.lockActiveOwners(record.ownerMemberId);
    const created = await this.transaction.record.create({
      data: {
        id: record.id,
        tenantId: this.context.tenantId,
        objectId: record.objectId,
        recordNo: record.recordNo,
        ownerMemberId: record.ownerMemberId,
        inPublicPool: record.inPublicPool ?? false,
        poolStage: record.poolStage,
        poolOrigin: record.poolOrigin,
        poolClaimedAt: record.poolClaimedAt
          ? new Date(record.poolClaimedAt)
          : null,
        poolLastFollowUpAt: record.poolLastFollowUpAt
          ? new Date(record.poolLastFollowUpAt)
          : null,
        poolProtectedAt: record.poolProtectedAt
          ? new Date(record.poolProtectedAt)
          : null,
        poolReason: record.poolReason,
        poolQuality: record.poolQuality,
        ownershipExpiresAt: record.ownershipExpiresAt
          ? new Date(record.ownershipExpiresAt)
          : null,
        statusKey: record.workflowStateKey,
        title: record.title,
        data: toPrismaJson(record.values),
        source: 'MANUAL',
        createdByMemberId: record.createdByMemberId,
        version: record.version,
        createdAt: new Date(record.createdAt),
        updatedAt: new Date(record.updatedAt),
      },
    });
    return (await this.preserveStoredMoney([fromPrismaRecord(created)]))[0];
  }

  async listRecords(
    query: RecordListQuery,
    stageTotal?: number,
  ): Promise<{
    groups?: RecordGroupCount[];
    items: DynamicRecord[];
    total: number;
  }> {
    const direction =
      query.direction === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
    const base = listWhereSql(this.context.tenantId, query);
    const group = query.group && recordGroupSql(base, query.group);
    const where = group?.pageWhere ?? base;
    // A group query replaces the ordinary total count. Pool stage counts span
    // all months and columns and cannot stand in for a focused page total.
    const groups = group
      ? await this.transaction.$queryRaw<RecordGroupCount[]>(group.counts)
      : undefined;
    const focus = query.group?.focus;
    const knownTotal = groups
      ? groups.reduce(
          (sum, row) =>
            sum + (focus === undefined || row.key === focus ? row.count : 0),
          0,
        )
      : stageTotal;
    const anyAssignee =
      this.context.role === 'TENANT_ADMIN' && query.filters.some(teamFollowUps);
    const tasks = openTasksSql(
      anyAssignee ? null : this.context.memberId,
      query.followUpOwnerMemberId,
    );
    const sort = recordSortExpression(query.sort);
    // DESC NULLS LAST prevents ordered scans on the existing DESC indexes.
    // Only task dates and dynamic fields can be missing.
    const nulls =
      typeof query.sort === 'string' && query.sort !== 'nextFollowUpAt'
        ? Prisma.empty
        : Prisma.sql`NULLS LAST`;
    const [rows, total] = await Promise.all([
      this.transaction.$queryRaw<
        Array<{
          id: string;
          version: number;
          nextFollowUpAt: Date | null;
          lastCall?: RecordCallSummary | null;
        }>
      >(Prisma.sql`
        SELECT r.id, r.version, (SELECT MIN(f.due_at) FROM record_follow_ups f WHERE ${tasks}) AS "nextFollowUpAt"
          ${recordCallProjection(query.callScope)}
        FROM records r WHERE ${where}
        ORDER BY ${sort} ${direction} ${nulls}, r.id ${direction}
        OFFSET ${(query.page - 1) * query.limit} LIMIT ${query.limit}
      `),
      knownTotal ??
        this.transaction
          .$queryRaw<Array<{ count: number }>>(
            Prisma.sql`SELECT COUNT(*)::int AS count FROM records r WHERE ${where}`,
          )
          .then(([row]) => row.count),
    ]);
    if (rows.length === 0) return { items: [], total, groups };
    const records = await this.transaction.record.findMany({
      where: {
        tenantId: this.context.tenantId,
        objectId: query.objectId,
        deletedAt: null,
        movedByExecutionId: null,
        ownerMemberId: query.ownerMemberId,
        inPublicPool: query.inPublicPool,
        ...(query.poolStage === undefined
          ? {}
          : {
              poolStage: query.poolStage === 'LEGACY' ? null : query.poolStage,
            }),
        ...(query.poolQuality === undefined
          ? {}
          : { poolQuality: query.poolQuality }),
        OR: rows.map(({ id, version }) => ({ id, version })),
      },
    });
    // A transfer, deletion or edit between page selection and loading must
    // not expose a new owner's data or silently return an incomplete page.
    if (records.length !== rows.length) {
      throw new ApiException('RECORD_VERSION_CONFLICT', 409, {
        message: '记录在读取期间已变更，请刷新后重试。',
      });
    }
    const byId = new Map(records.map((record) => [record.id, record]));
    return {
      items: await this.preserveStoredMoney(
        rows.flatMap((row) => {
          const record = byId.get(row.id);
          return record
            ? [
                {
                  ...fromPrismaRecord(record),
                  ...(row.lastCall && {
                    lastCall: {
                      lastCallStatus: row.lastCall.lastCallStatus,
                      lastCallAt: row.lastCall.lastCallAt
                        ? new Date(row.lastCall.lastCallAt).toISOString()
                        : null,
                    },
                  }),
                  nextFollowUpAt: row.nextFollowUpAt?.toISOString() ?? null,
                },
              ]
            : [];
        }),
      ),
      total,
      groups,
    };
  }

  async countPoolStages(
    { ownerMemberId, ...query }: RecordReadPredicate,
    includePublic: boolean,
  ): Promise<Partial<PoolStageCounts>> {
    // Public stages and all private stages (including legacy NULL) are
    // disjoint. Give each branch its own indexable predicate, in one snapshot.
    const base = listWhereSql(this.context.tenantId, query);
    const isPublic = Prisma.sql`r.pool_stage IN (${Prisma.join(PUBLIC_POOL_STAGES)})`;
    const counts = (scope: Prisma.Sql) => Prisma.sql`
      SELECT r.pool_stage AS stage, COUNT(*)::int AS count
      FROM records r WHERE ${base} AND ${scope} GROUP BY r.pool_stage`;
    const owner = recordOwnerSql(ownerMemberId, Prisma.sql`r.owner_member_id`);
    // Text, JSON and quality filters need heap data. Splitting those scans
    // reads the same pages twice, so aggregate them in one pass.
    const filtered =
      query.search ||
      query.additionalSearch ||
      query.callStatus ||
      query.filters.length ||
      query.poolQuality;
    const statement = !includePublic
      ? counts(Prisma.sql`(${isPublic}) IS NOT TRUE AND ${owner}`)
      : filtered
        ? counts(
            Prisma.sql`CASE WHEN ${isPublic} THEN r.in_public_pool ELSE ${owner} END`,
          )
        : Prisma.sql`${counts(Prisma.sql`(${isPublic}) IS NOT TRUE AND ${owner}`)}
          UNION ALL ${counts(Prisma.sql`${isPublic} AND r.in_public_pool`)}`;
    const rows =
      await this.transaction.$queryRaw<
        Array<{ stage: PoolStage | null; count: number }>
      >(statement);
    return Object.fromEntries(
      rows.map(({ stage, count }) => [stage ?? 'LEGACY', count]),
    );
  }

  async aggregateRecords(
    query: RecordAggregateQuery,
  ): Promise<RecordAggregateResult> {
    const limit = Math.min(20, Math.max(1, Math.trunc(query.limit)));
    const predicate: RecordReadPredicate = {
      ...query,
      searchFieldKeys: query.searchFieldKeys ?? [],
    };
    const filterSql = listWhereSql(this.context.tenantId, predicate);
    const valueSql = aggregateValueSql(query);
    const totals = await this.transaction.$queryRaw<Array<{ value: string }>>(
      Prisma.sql`
        SELECT ${valueSql} AS value
        FROM records r
        WHERE ${filterSql}
      `,
    );
    const value = totals[0]?.value ?? '0';
    if (!query.groupByFieldKey) {
      return { value, groups: [] };
    }
    const groups = await this.transaction.$queryRaw<
      Array<{ key: string | null; value: string; count: number }>
    >(Prisma.sql`
      SELECT
        r.data ->> ${query.groupByFieldKey} AS key,
        ${valueSql} AS value,
        COUNT(*)::int AS count
      FROM records r
      WHERE ${filterSql}
      GROUP BY 1
      ORDER BY count DESC, key ASC
      LIMIT ${limit}
    `);
    return { value, groups };
  }

  async findRecord(
    objectId: string,
    recordId: string,
  ): Promise<DynamicRecord | null> {
    const record = await this.transaction.record.findFirst({
      where: {
        id: recordId,
        tenantId: this.context.tenantId,
        objectId,
        deletedAt: null,
      },
    });
    return record
      ? (await this.preserveStoredMoney([fromPrismaRecord(record)]))[0]
      : null;
  }

  /**
   * §23 step 7 / §36: `SELECT … FOR UPDATE` on the Source Record, then a fresh
   * read of it. The lock is what stops two concurrent Transitions on the same
   * record from both passing the `expectedVersion` check; the read is the
   * immutable snapshot the Transition then works from.
   *
   * The owner predicate is deliberately part of the lock statement: an OWN
   * update scope must not be able to lock — or even learn about — another
   * member's record.
   *
   * The owner's member row is locked first. Pool actions lock members, the
   * table and then the record, and the later patch of this path locks the
   * owner too; taking the record first would let a transition wait on the
   * owner's row while that owner's pool action waits on this record.
   */
  async lockRecord(input: {
    objectId: string;
    recordId: string;
    ownerMemberId: RecordOwnerFilter | null;
  }): Promise<DynamicRecord | null> {
    await this.transaction.$queryRaw`
      SELECT m.id FROM tenant_members m
      JOIN records r ON r.tenant_id = m.tenant_id AND r.owner_member_id = m.id
      WHERE r.tenant_id = ${this.context.tenantId}::uuid
        AND r.object_id = ${input.objectId}::uuid
        AND r.id = ${input.recordId}::uuid
        AND r.deleted_at IS NULL
        AND ${recordOwnerSql(input.ownerMemberId ?? undefined, Prisma.sql`r.owner_member_id`)}
      FOR NO KEY UPDATE OF m
    `;
    const rows = await this.transaction.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM records
      WHERE tenant_id = ${this.context.tenantId}::uuid
        AND object_id = ${input.objectId}::uuid
        AND id = ${input.recordId}::uuid
        AND deleted_at IS NULL
        AND ${recordOwnerSql(input.ownerMemberId ?? undefined)}
      FOR UPDATE
    `;
    if (rows.length === 0) return null;
    return this.findRecord(input.objectId, input.recordId);
  }

  /**
   * Ordinary edits always lock the actor and the resulting owner, including
   * an unchanged owner who may have been disabled since the page loaded.
   */
  async applyRecordPatch(
    input: ApplySourceRecordPatchStoreInput,
  ): Promise<DynamicRecord | null> {
    await this.lockActiveOwners(input.patch.ownerMemberId);
    return this.applyPatchBody(input);
  }

  /**
   * A transition may advance a record whose owner was disabled. Explicit
   * owner changes are validated when preparing the source patch.
   */
  applyTransition(
    input: ApplySourceRecordPatchStoreInput,
  ): Promise<DynamicRecord | null> {
    return this.applyPatchBody(input);
  }

  /**
   * The shared write body of both intents: one `updateMany` guarded by
   * `expectedVersion`, the optional Transition History row, and the reload.
   * Keeping it here is what stops the two intents from drifting apart; only
   * the lock above them differs.
   */
  private async applyPatchBody(
    input: ApplySourceRecordPatchStoreInput,
  ): Promise<DynamicRecord | null> {
    const { patch, history } = input;
    const result = await this.transaction.record.updateMany({
      where: {
        id: input.recordId,
        tenantId: this.context.tenantId,
        version: input.expectedVersion,
        ...(this.context.role === 'EMPLOYEE' ? { inPublicPool: false } : {}),
        deletedAt: null,
      },
      data: {
        data: toPrismaJson(patch.values),
        title: patch.title,
        ownerMemberId: patch.ownerMemberId,
        ...(patch.workflowStateKey === undefined
          ? {}
          : { statusKey: patch.workflowStateKey }),
        version: { increment: 1 },
      },
    });
    if (result.count !== 1) return null;
    if (history) {
      await this.transaction.recordTransitionHistory.create({
        data: {
          tenantId: this.context.tenantId,
          objectDefinitionId: history.objectDefinitionId,
          recordId: input.recordId,
          objectPublicationId: history.objectPublicationId,
          transitionKey: history.transitionKey,
          transitionLabel: history.transitionLabel,
          fromStateKey: history.fromStateKey,
          fromStateLabel: history.fromStateLabel,
          toStateKey: history.toStateKey,
          toStateLabel: history.toStateLabel,
          actorMemberId: history.actorMemberId,
          recordVersionBefore: input.expectedVersion,
          recordVersionAfter: input.expectedVersion + 1,
        },
      });
    }
    const record = await this.transaction.record.findUnique({
      where: { id: input.recordId },
    });
    return record
      ? (await this.preserveStoredMoney([fromPrismaRecord(record)]))[0]
      : null;
  }

  async listTransitionHistory(
    recordId: string,
    query: { page: number; limit: number },
  ) {
    const where = {
      tenantId: this.context.tenantId,
      recordId,
    };
    const [rows, total] = await Promise.all([
      this.transaction.recordTransitionHistory.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          actor: { include: { user: { select: { displayName: true } } } },
        },
      }),
      this.transaction.recordTransitionHistory.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        transitionKey: row.transitionKey,
        transitionLabel: row.transitionLabel,
        fromStateKey: row.fromStateKey,
        fromStateLabel: row.fromStateLabel,
        toStateKey: row.toStateKey,
        toStateLabel: row.toStateLabel,
        actorMemberId: row.actorMemberId,
        actorDisplayName: row.actor.displayName ?? row.actor.user.displayName,
        createdAt: row.createdAt.toISOString(),
      })),
      page: query.page,
      limit: query.limit,
      total,
    };
  }

  fieldAttachments(
    recordIds: string[],
    fieldIds: string[],
  ): Promise<FieldAttachment[]> {
    // One metadata query per page. Neither originals nor thumbnails travel in list JSON.
    return this.transaction.$queryRaw<FieldAttachment[]>`
      SELECT id, record_id AS "recordId", field_id AS "fieldId", filename,
        byte_size AS "byteSize", created_at AS "createdAt", thumbnail IS NOT NULL AS "isImage"
      FROM record_attachments
      WHERE tenant_id=${this.context.tenantId}::uuid AND deleted_at IS NULL
        AND record_id = ANY(${recordIds}::uuid[]) AND field_id = ANY(${fieldIds}::uuid[])
      ORDER BY record_id, field_id, position, created_at DESC, id`;
  }

  async latestActivities(
    recordIds: string[],
  ): Promise<Map<string, RecordActivity>> {
    if (!recordIds.length) return new Map();
    // One indexed lookup per visible record inside one SQL statement, not one HTTP/DB request per row.
    const rows = await this.transaction.$queryRaw<
      Array<
        Omit<RecordActivity, 'createdAt' | 'nextActionAt'> & {
          createdAt: Date;
          nextActionAt: Date | null;
        }
      >
    >(Prisma.sql`
      SELECT a.id, a.record_id AS "recordId", a.activity_type AS "activityType",
        left(a.content, 240) AS content, a.result_key AS outcome,
        a.next_action_at AS "nextActionAt", a.actor_member_id AS "actorMemberId",
        coalesce(m.display_name, u.display_name) AS "actorDisplayName", a.created_at AS "createdAt"
      FROM unnest(${recordIds}::uuid[]) AS target(id)
      JOIN LATERAL (
        SELECT * FROM record_activities
        WHERE tenant_id = ${this.context.tenantId}::uuid AND record_id = target.id
          AND activity_type IN ('CALL', 'MESSAGE', 'MEETING', 'NOTE')
        ORDER BY created_at DESC, id DESC LIMIT 1
      ) a ON true
      LEFT JOIN tenant_members m ON m.tenant_id = a.tenant_id AND m.id = a.actor_member_id
      LEFT JOIN users u ON u.id = m.user_id
    `);
    return new Map(
      rows.map((row) => [
        row.recordId,
        {
          ...row,
          createdAt: row.createdAt.toISOString(),
          nextActionAt: row.nextActionAt?.toISOString() ?? null,
        },
      ]),
    );
  }

  async listActivities(
    recordId: string,
    query: { page: number; limit: number },
  ): Promise<{ items: RecordActivity[]; total: number }> {
    const where = {
      tenantId: this.context.tenantId,
      recordId,
      activityType: { in: [...MEMBER_ACTIVITY_TYPES] },
    };
    const [items, total] = await Promise.all([
      this.transaction.recordActivity.findMany({
        where,
        include: { actor: { include: { user: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.transaction.recordActivity.count({ where }),
    ]);
    return { items: items.map(fromPrismaActivity), total };
  }

  async createActivity(activity: {
    id: string;
    recordId: string;
    activityType: MemberActivityType;
    content: string;
    nextActionAt: string | null;
    outcome: ActivityOutcome | null;
    actorMemberId: string;
    createdAt: string;
  }): Promise<RecordActivity> {
    // Activity commands also run from AI/workflows: recheck current access in
    // this transaction before an insertion can renew a private lease.
    const record = await this.transaction.record.findFirstOrThrow({
      where: {
        tenantId: this.context.tenantId,
        id: activity.recordId,
        deletedAt: null,
      },
      include: { object: { select: { code: true } } },
    });
    const resolved = await resolvePublishedObjectInTransaction(
      this.transaction,
      this.context,
      record.object.code,
    );
    if (
      !isReadable(resolved.schema, resolved.access) ||
      !resolved.access.canUpdate ||
      resolved.access.readScope === 'NONE' ||
      resolved.access.updateScope === 'NONE' ||
      !recordOwnerMatches(
        recordOwnerFilter(resolved.access, this.context.memberId, true),
        record.ownerMemberId,
      ) ||
      (this.context.role !== 'TENANT_ADMIN' &&
        record.poolStage &&
        record.ownerMemberId !== this.context.memberId)
    )
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    const created = await this.transaction.recordActivity.create({
      data: {
        id: activity.id,
        tenantId: this.context.tenantId,
        recordId: activity.recordId,
        activityType: activity.activityType,
        content: activity.content,
        nextActionAt: activity.nextActionAt
          ? new Date(activity.nextActionAt)
          : null,
        resultKey: activity.outcome,
        actorMemberId: activity.actorMemberId,
        metadata: {},
        createdAt: new Date(activity.createdAt),
      },
      include: { actor: { include: { user: true } } },
    });
    return fromPrismaActivity(created);
  }

  async softDeleteRecord(
    recordId: string,
    expectedVersion: number,
    deletedAt: string,
  ): Promise<boolean> {
    const result = await this.transaction.record.updateMany({
      where: {
        id: recordId,
        tenantId: this.context.tenantId,
        version: expectedVersion,
        deletedAt: null,
      },
      data: {
        deletedAt: new Date(deletedAt),
        version: { increment: 1 },
      },
    });
    return result.count === 1;
  }

  async listMemberNames(memberIds: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(memberIds.filter(Boolean))];
    if (unique.length === 0) return new Map();
    const members = await this.transaction.tenantMember.findMany({
      where: {
        tenantId: this.context.tenantId,
        id: { in: unique },
      },
      select: {
        id: true,
        displayName: true,
        user: { select: { displayName: true } },
      },
    });
    return new Map(
      members.map((member) => [
        member.id,
        member.displayName ?? member.user.displayName,
      ]),
    );
  }

  appendAudit(event: AuditEvent): Promise<string> {
    return this.audit.appendReturningId(this.transaction, event);
  }
}

function fromPrismaActivity(activity: {
  id: string;
  recordId: string;
  activityType: string;
  content: string;
  nextActionAt: Date | null;
  resultKey?: string | null;
  actorMemberId: string | null;
  createdAt: Date;
  actor?: { displayName?: string | null; user: { displayName: string } } | null;
}): RecordActivity {
  return {
    id: activity.id,
    recordId: activity.recordId,
    activityType: activity.activityType as MemberActivityType,
    content: activity.content,
    nextActionAt: activity.nextActionAt?.toISOString() ?? null,
    outcome: (activity.resultKey as ActivityOutcome | null | undefined) ?? null,
    actorMemberId: activity.actorMemberId,
    actorDisplayName:
      activity.actor?.displayName ?? activity.actor?.user.displayName ?? null,
    createdAt: activity.createdAt.toISOString(),
  };
}

function fromPrismaRecord(record: {
  movedByExecutionId?: string | null;
  poolStage?: string | null;
  poolOrigin?: string | null;
  poolClaimedAt?: Date | null;
  poolLastFollowUpAt?: Date | null;
  poolProtectedAt?: Date | null;
  poolReason?: string | null;
  poolQuality?: string | null;
  protectionNeedsReview?: boolean;
  inPublicPool?: boolean;
  ownershipExpiresAt?: Date | null;
  id: string;
  objectId: string;
  recordNo: bigint;
  ownerMemberId: string | null;
  statusKey: string | null;
  title: string;
  data: Prisma.JsonValue;
  version: number;
  createdByMemberId: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}): DynamicRecord {
  return {
    id: record.id,
    objectId: record.objectId,
    recordNo: record.recordNo,
    ownerMemberId: record.ownerMemberId,
    inPublicPool: record.inPublicPool ?? false,
    poolStage: (record.poolStage ?? null) as PoolStage | null,
    poolOrigin: (record.poolOrigin ?? null) as PoolOrigin | null,
    poolClaimedAt: record.poolClaimedAt?.toISOString() ?? null,
    poolLastFollowUpAt: record.poolLastFollowUpAt?.toISOString() ?? null,
    poolProtectedAt: record.poolProtectedAt?.toISOString() ?? null,
    poolReason: record.poolReason ?? null,
    poolQuality: (record.poolQuality ?? null) as PoolQuality | null,
    protectionNeedsReview: record.protectionNeedsReview ?? false,
    ownershipExpiresAt: record.ownershipExpiresAt?.toISOString() ?? null,
    workflowStateKey: record.statusKey,
    title: record.title,
    values: jsonRecord(record.data),
    version: record.version,
    createdByMemberId: record.createdByMemberId,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    deletedAt: record.deletedAt?.toISOString() ?? null,
    ...(record.movedByExecutionId && { movedOut: true }),
  };
}

function aggregateValueSql(query: RecordAggregateQuery): Prisma.Sql {
  if (query.aggregation === 'COUNT') return Prisma.sql`COUNT(*)::text`;
  const numeric = Prisma.sql`
    CASE
      WHEN r.data ->> ${query.valueFieldKey} ~ '^-?[0-9]+([.][0-9]+)?$'
      THEN (r.data ->> ${query.valueFieldKey})::numeric
      ELSE NULL
    END
  `;
  return query.aggregation === 'AVG'
    ? Prisma.sql`COALESCE(AVG(${numeric}), 0)::text`
    : Prisma.sql`COALESCE(SUM(${numeric}), 0)::text`;
}

function openTasksSql(
  assignee: string | null,
  owner?: RecordOwnerFilter,
): Prisma.Sql {
  const conditions = [
    Prisma.sql`f.tenant_id = r.tenant_id AND f.record_id = r.id AND f.status = 'OPEN'`,
  ];
  if (assignee)
    conditions.push(Prisma.sql`f.assignee_member_id = ${assignee}::uuid`);
  if (owner !== undefined)
    conditions.push(recordOwnerSql(owner, Prisma.sql`r.owner_member_id`));
  return Prisma.join(conditions, ' AND ');
}

function teamFollowUps(filter: RecordListFilter): boolean {
  return filter.mode === 'GROUP'
    ? filter.conditions.some(teamFollowUps)
    : filter.mode === 'FOLLOW_UP' && filter.assigneeMemberId === null;
}

function listWhereSql(
  tenantId: string,
  query: RecordReadPredicate,
): Prisma.Sql {
  const parts = [
    Prisma.sql`r.tenant_id = ${tenantId}::uuid`,
    Prisma.sql`r.object_id = ${query.objectId}::uuid`,
    Prisma.sql`r.deleted_at IS NULL`,
    Prisma.sql`r.moved_by_execution_id IS NULL`,
  ];
  if (query.ownerMemberId !== undefined)
    parts.push(
      recordOwnerSql(query.ownerMemberId, Prisma.sql`r.owner_member_id`),
    );
  if (query.inPublicPool !== undefined)
    parts.push(Prisma.sql`r.in_public_pool = ${query.inPublicPool}`);
  if (query.poolStage === 'LEGACY')
    parts.push(Prisma.sql`r.pool_stage IS NULL`);
  else if (query.poolStage)
    parts.push(Prisma.sql`r.pool_stage = ${query.poolStage}`);
  if (query.poolQuality)
    parts.push(Prisma.sql`r.pool_quality = ${query.poolQuality}`);
  if (query.callStatus)
    parts.push(recordCallPredicate(query.callScope, query.callStatus));
  for (const search of [query.search, query.additionalSearch]) {
    if (!search) continue;
    const pattern = '%' + escapeLikeText(search) + '%';
    const fields = [
      Prisma.sql`r.title`,
      ...query.searchFieldKeys.map((key) => Prisma.sql`(r.data ->> ${key})`),
    ];
    parts.push(
      Prisma.sql`(${Prisma.join(
        fields.map((field) => Prisma.sql`${field} ILIKE ${pattern}`),
        ' OR ',
      )})`,
    );
  }
  for (const filter of query.filters)
    parts.push(filterSql(filter, tenantId, query.followUpOwnerMemberId));
  return Prisma.join(parts, ' AND ');
}

function filterSql(
  filter: RecordListFilter,
  tenantId: string,
  followUpOwner?: RecordOwnerFilter,
): Prisma.Sql {
  if (filter.mode === 'GROUP') {
    const children = filter.conditions.map((c) =>
      filterSql(c, tenantId, followUpOwner),
    );
    return Prisma.sql`(${Prisma.join(children, filter.match === 'all' ? ' AND ' : ' OR ')})`;
  }
  if (filter.mode === 'FOLLOW_UP')
    return Prisma.sql`EXISTS (SELECT 1 FROM record_follow_ups f WHERE ${openTasksSql(filter.assigneeMemberId, followUpOwner)} AND f.due_at < ${filter.before}::timestamptz)`;
  const key = filter.fieldKey;
  const text =
    key === '$owner'
      ? Prisma.sql`r.owner_member_id::text`
      : Prisma.sql`(r.data ->> ${key})`;
  const json = Prisma.sql`(r.data -> ${key})`;
  if (filter.mode === 'DATE_RANGE')
    return recordDatePredicate(text, filter, tenantId);
  if (filter.mode === 'NUMBER_RANGE') {
    const numeric = Prisma.sql`(CASE WHEN ${text} ~ '^-?[0-9]+([.][0-9]+)?$' THEN ${text}::numeric END)`;
    const bounds: Prisma.Sql[] = [];
    if (filter.min !== undefined)
      bounds.push(Prisma.sql`${numeric} >= ${String(filter.min)}::numeric`);
    if (filter.max !== undefined)
      bounds.push(Prisma.sql`${numeric} <= ${String(filter.max)}::numeric`);
    if (filter.gt !== undefined)
      bounds.push(Prisma.sql`${numeric} > ${String(filter.gt)}::numeric`);
    if (filter.lt !== undefined)
      bounds.push(Prisma.sql`${numeric} < ${String(filter.lt)}::numeric`);
    return Prisma.sql`(${Prisma.join(bounds, ' AND ')})`;
  }
  if (filter.mode === 'BOOLEAN_EQUALS')
    return Prisma.sql`${json} = ${String(filter.value)}::jsonb`;
  if (filter.mode === 'MEMBER_EQUALS' || filter.mode === 'EQUALS')
    return Prisma.sql`${text} IN (${Prisma.join(filter.values)})`;
  if (filter.mode === 'CONTAINS')
    return Prisma.sql`(jsonb_typeof(${json}) = 'array' AND ${json} ?| ARRAY[${Prisma.join(filter.values)}]::text[])`;
  if (filter.mode === 'TEXT_EQUALS')
    return Prisma.sql`${text} = ${filter.value}`;
  if (filter.mode === 'TEXT_CONTAINS')
    return Prisma.sql`STRPOS(LOWER(${text}), LOWER(${filter.contains}::text)) > 0`;
  const empty =
    key === '$owner'
      ? Prisma.sql`(r.owner_member_id IS NULL)`
      : Prisma.sql`(${text} IS NULL OR BTRIM(${text}) = '' OR ${json} = '[]'::jsonb)`;
  if (filter.mode === 'NOT')
    return Prisma.sql`(NOT ${empty} AND NOT (${filterSql(filter.filter, tenantId, followUpOwner)}))`;
  return filter.mode === 'EMPTY' ? empty : Prisma.sql`NOT ${empty}`;
}

function recordGroupSql(base: Prisma.Sql, group: RecordListGroup) {
  const value = Prisma.sql`r.data ->> ${group.fieldKey}`;
  let key = Prisma.sql`NULLIF(${value}, '')`;
  let scope = base;
  if (group.type !== 'SINGLE_SELECT') {
    const date = recordDateExpression(value, group.type);
    const local =
      group.type === 'DATETIME'
        ? Prisma.sql`(${date} AT TIME ZONE ${group.timeZone})`
        : date;
    key = Prisma.sql`to_char(${local}, 'YYYY-MM-DD')`;
    scope = Prisma.sql`${base} AND starts_with(${key}, ${group.month + '-'})`;
  }
  // A validated day focus already includes the requested month.
  const pageWhere =
    group.focus === undefined
      ? scope
      : Prisma.sql`${base} AND ${key} IS NOT DISTINCT FROM ${group.focus}::text`;
  return {
    pageWhere,
    counts: Prisma.sql`
      SELECT ${key} AS key, count(*)::int AS count
      FROM records r WHERE ${scope}
      GROUP BY 1 ORDER BY 1 NULLS LAST`,
  };
}

function recordSortExpression(sort: RecordListQuery['sort']): Prisma.Sql {
  if (typeof sort === 'string') {
    return {
      updatedAt: Prisma.sql`r.updated_at`,
      createdAt: Prisma.sql`r.created_at`,
      recordNo: Prisma.sql`r.record_no`,
      nextFollowUpAt: Prisma.sql`"nextFollowUpAt"`,
    }[sort];
  }
  const value = Prisma.sql`r.data ->> ${sort.fieldKey}`;
  if (sort.kind === 'NUMBER') {
    return Prisma.sql`
      CASE
        WHEN ${value} ~ '^-?[0-9]+([.][0-9]+)?$' THEN (${value})::numeric
        ELSE NULL
      END
    `;
  }
  if (
    sort.kind === 'DATE' ||
    sort.kind === 'DATETIME' ||
    sort.kind === 'DATE_TEXT'
  ) {
    return recordDateExpression(value, sort.kind);
  }
  if (sort.kind === 'OPTION' && sort.optionKeys && sort.optionKeys.length > 0) {
    return Prisma.sql`
      CASE ${value}
        ${Prisma.join(
          sort.optionKeys.map(
            (key, index) => Prisma.sql`WHEN ${key} THEN ${index}`,
          ),
          ' ',
        )}
        ELSE ${sort.optionKeys.length}
      END
    `;
  }
  return value;
}

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function jsonRecord(value: Prisma.JsonValue): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}
