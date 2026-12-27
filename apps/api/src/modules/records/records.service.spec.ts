import { recordOwnerMatches } from '../objects/record-read-scope';
import type { Prisma } from '@crm/database';

import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { AuditEvent } from '../audit/audit-event';
import type { PublishedObjectSchema } from '../objects/object-schema';
import type {
  PublishedObjectRecord,
  PublishedObjectRepository,
} from '../objects/published-object.repository';
import {
  PublishedObjectService,
  resolvePublishedObjectRecord,
} from '../objects/published-object.service';
import {
  emptyRecordViewRule,
  resolveViewSettings,
} from '../views/record-view-settings';
import type { MemberActivityType, RecordActivity } from './record-activity';
import {
  poolQueryScope,
  resolveListOwner,
  resolveRecordReadPredicate,
} from './record-list-query';
import type {
  ApplySourceRecordPatchStoreInput,
  DynamicRecord,
  ImportDuplicateQuery,
  RecordAggregateQuery,
  RecordListQuery,
  RecordReadPredicate,
  RecordsRepository,
  RecordsStore,
  RecordsTransaction,
} from './records.repository';
import type { PoolStageCounts } from './record-ownership';
import { RecordsService } from './records.service';

const admin: TenantContext = {
  userId: 'user-admin',
  tenantId: 'tenant-a',
  tenantCode: 'baijie',
  memberId: '018f47a2-4b5c-7d8e-9f01-111111111111',
  role: 'TENANT_ADMIN',
};

const employee: TenantContext = {
  ...admin,
  userId: 'user-employee',
  memberId: '018f47a2-4b5c-7d8e-9f01-222222222222',
  role: 'EMPLOYEE',
};

const otherMemberId = '018f47a2-4b5c-7d8e-9f01-333333333333';
const meta = { requestId: 'req-record', ip: '127.0.0.1', sessionId: 'session' };

function publishedSchema(): PublishedObjectSchema {
  return {
    publication: {
      id: 'publication-leads',
      number: 1,
      sourceDraftVersion: 4,
      publishedAt: '2026-08-21T10:00:00.000Z',
    },
    object: {
      id: 'object-leads',
      code: 'leads',
      name: '销售线索',
      description: null,
      titleFieldKey: 'name',
      icon: 'contacts',
      sortOrder: 10,
    },
    fields: [
      {
        id: 'field-name',
        fieldKey: 'name',
        label: '姓名',
        type: 'TEXT',
        required: true,
        defaultValue: null,
        validation: { maxLength: 100 },
        config: {},
        sortOrder: 10,
        isSystem: false,
      },
      {
        id: 'field-email',
        fieldKey: 'email',
        label: '邮箱',
        type: 'EMAIL',
        required: false,
        defaultValue: null,
        validation: {},
        config: {},
        sortOrder: 20,
        isSystem: false,
      },
      {
        id: 'field-status',
        fieldKey: 'lead_status',
        label: '线索状态',
        type: 'SINGLE_SELECT',
        required: false,
        defaultValue: null,
        validation: {},
        config: {
          options: [
            { key: 'new', label: '待联系', status: 'ACTIVE' },
            { key: 'following', label: '跟进中', status: 'ACTIVE' },
          ],
        },
        sortOrder: 25,
        isSystem: false,
      },
      {
        id: 'field-secret',
        fieldKey: 'secret',
        label: '内部备注',
        type: 'TEXTAREA',
        required: false,
        defaultValue: null,
        validation: {},
        config: {},
        sortOrder: 30,
        isSystem: false,
      },
      {
        id: 'field-tags',
        fieldKey: 'tags',
        label: '标签',
        type: 'MULTI_SELECT',
        required: false,
        defaultValue: null,
        validation: {},
        config: {
          options: [
            { key: 'hot', label: '重点', status: 'ACTIVE' },
            { key: 'nurture', label: '培育', status: 'ACTIVE' },
          ],
        },
        sortOrder: 40,
        isSystem: false,
      },
      {
        id: 'field-follow-up',
        fieldKey: 'follow_up_on',
        label: '下次跟进日',
        type: 'DATE',
        required: false,
        defaultValue: null,
        validation: {},
        config: {},
        sortOrder: 50,
        isSystem: false,
      },
      {
        id: 'field-score',
        fieldKey: 'score',
        label: '评分',
        type: 'NUMBER',
        required: false,
        defaultValue: null,
        validation: {},
        config: {},
        sortOrder: 60,
        isSystem: false,
      },
      {
        id: 'field-quote',
        fieldKey: 'quote',
        label: '报价',
        type: 'MONEY',
        required: false,
        defaultValue: null,
        validation: { scale: 2 },
        config: {},
        sortOrder: 70,
        isSystem: false,
      },
      {
        id: 'field-vip',
        fieldKey: 'is_vip',
        label: '重点客户',
        type: 'BOOLEAN',
        required: false,
        defaultValue: null,
        validation: {},
        config: {},
        sortOrder: 80,
        isSystem: false,
      },
      {
        id: 'field-assignee',
        fieldKey: 'assignee',
        label: '跟进人',
        type: 'MEMBER',
        required: false,
        defaultValue: null,
        validation: {},
        config: {},
        sortOrder: 90,
        isSystem: false,
      },
    ],
    defaultView: {
      code: 'default',
      name: '全部线索',
      columnFieldKeys: ['name', 'email'],
      sort: { field: 'updatedAt', direction: 'desc' },
    },
    employeeAccess: {
      canCreate: true,
      canRead: true,
      canUpdate: true,
      canDelete: false,
      readScope: 'OWN',
      updateScope: 'OWN',
      fields: {
        name: 'EDIT',
        email: 'EDIT',
        lead_status: 'EDIT',
        secret: 'HIDDEN',
        tags: 'EDIT',
        follow_up_on: 'EDIT',
        score: 'EDIT',
        quote: 'EDIT',
        is_vip: 'EDIT',
        assignee: 'EDIT',
      },
    },
  };
}

class MemoryPublishedRepository implements PublishedObjectRepository {
  readonly record: PublishedObjectRecord = {
    id: 'object-leads',
    code: 'leads',
    status: 'ACTIVE',
    sortOrder: 10,
    configuration: publishedSchema(),
  };

  list(): Promise<PublishedObjectRecord[]> {
    return Promise.resolve([structuredClone(this.record)]);
  }

  findByCode(_context: TenantContext, code: string) {
    return Promise.resolve(
      code === this.record.code ? structuredClone(this.record) : null,
    );
  }
}

class MemoryRecordsStore implements RecordsStore {
  async assertSessionAndRecords() {}
  fieldAttachments() {
    return Promise.resolve([]);
  }

  resolveRecordView: RecordsStore['resolveRecordView'] = jest.fn();
  resolveCurrentObject(
    previous: import('../objects/published-object.service').ResolvedObjectSchema,
  ) {
    return Promise.resolve(previous);
  }

  imports = new Map<string, string>();
  async lockImportBatch() {}
  async lockImportMatching() {}
  findImportDuplicates(query: ImportDuplicateQuery) {
    const matches = new Map<number, string>();
    for (const row of query.rows) {
      const found = this.records.find(
        (record) =>
          record.objectId === query.objectId &&
          !record.deletedAt &&
          recordOwnerMatches(query.ownerMemberId, record.ownerMemberId) &&
          query.fields.every((key) => record.values[key] === row.values[key]),
      );
      if (found) matches.set(row.rowNumber, found.id);
    }
    return Promise.resolve(matches);
  }
  findImportedRows(objectId: string, batchId: string, rowNumbers: number[]) {
    return Promise.resolve(
      new Set(
        rowNumbers.filter((rowNumber) =>
          this.imports.has(`${objectId}:${batchId}:${rowNumber}`),
        ),
      ),
    );
  }
  saveImportedRecordId(
    objectId: string,
    batchId: string,
    rowNumber: number,
    recordId: string,
  ) {
    this.imports.set(`${objectId}:${batchId}:${rowNumber}`, recordId);
    return Promise.resolve();
  }

  getTenantTimezone() {
    return Promise.resolve('UTC');
  }
  records: DynamicRecord[] = [];
  activities: RecordActivity[] = [];
  members = new Set([admin.memberId, employee.memberId, otherMemberId]);
  audits: AuditEvent[] = [];
  nextRecordNo = 1n;
  /**
   * Per-intent call logs. The two intents are NOT interchangeable: only
   * `applyRecordPatch` takes the ACTIVE-owner lock, so which intent a caller
   * uses is observable behaviour rather than an in-memory detail (pinned by
   * "routes an ordinary HTTP update through the locking write intent").
   */
  recordPatchCalls: ApplySourceRecordPatchStoreInput[] = [];
  transitionCalls: ApplySourceRecordPatchStoreInput[] = [];

  memberExists(memberId: string): Promise<boolean> {
    return Promise.resolve(this.members.has(memberId));
  }

  lockActiveOwners(): Promise<void> {
    return Promise.resolve();
  }

  allocateRecordNo(): Promise<bigint> {
    const allocated = this.nextRecordNo;
    this.nextRecordNo += 1n;
    return Promise.resolve(allocated);
  }

  createRecord(record: DynamicRecord): Promise<DynamicRecord> {
    this.records.push(structuredClone(record));
    return Promise.resolve(structuredClone(record));
  }

  listRecords(query: RecordListQuery) {
    const filtered = this.records
      .filter(
        (record) =>
          record.objectId === query.objectId &&
          record.deletedAt === null &&
          (query.ownerMemberId === undefined ||
            (typeof query.ownerMemberId === 'object' &&
            query.ownerMemberId !== null
              ? query.ownerMemberId.in.includes(record.ownerMemberId ?? '')
              : record.ownerMemberId === query.ownerMemberId)) &&
          (!('inPublicPool' in query) ||
            query.inPublicPool === undefined ||
            (record.inPublicPool ?? false) === query.inPublicPool) &&
          matchesSearch(record, query) &&
          query.filters.every((filter) => matchesListFilter(record, filter)),
      )
      .sort((left, right) => compareRecords(left, right, query));
    return Promise.resolve({
      items: structuredClone(
        filtered.slice(
          (query.page - 1) * query.limit,
          query.page * query.limit,
        ),
      ),
      total: filtered.length,
    });
  }

  countPoolStages(query: RecordReadPredicate, includePublic: boolean) {
    const counts: Partial<PoolStageCounts> = {};
    for (const record of this.records) {
      const stage = record.poolStage ?? 'LEGACY';
      const visible =
        poolQueryScope(stage) === 'pool'
          ? includePublic && record.inPublicPool
          : recordOwnerMatches(query.ownerMemberId, record.ownerMemberId);
      if (
        visible &&
        record.objectId === query.objectId &&
        !record.deletedAt &&
        (!query.poolQuality || record.poolQuality === query.poolQuality) &&
        matchesSearch(record, query) &&
        query.filters.every((filter) => matchesListFilter(record, filter))
      )
        counts[stage] = (counts[stage] ?? 0) + 1;
    }
    return Promise.resolve(counts);
  }

  lastAggregateQuery?: RecordAggregateQuery;

  aggregateRecords(query: RecordAggregateQuery) {
    this.lastAggregateQuery = structuredClone(query);
    const filtered = this.records.filter(
      (record) =>
        record.objectId === query.objectId &&
        record.deletedAt === null &&
        (query.ownerMemberId === undefined ||
          (typeof query.ownerMemberId === 'object' &&
          query.ownerMemberId !== null
            ? query.ownerMemberId.in.includes(record.ownerMemberId ?? '')
            : record.ownerMemberId === query.ownerMemberId)) &&
        query.filters.every((filter) => matchesListFilter(record, filter)),
    );
    const numericOf = (record: DynamicRecord): number | null => {
      if (!query.valueFieldKey) return null;
      const raw = record.values[query.valueFieldKey];
      const numeric =
        typeof raw === 'number'
          ? raw
          : typeof raw === 'string'
            ? Number(raw)
            : Number.NaN;
      return Number.isFinite(numeric) ? numeric : null;
    };
    const numbers = filtered
      .map(numericOf)
      .filter((value): value is number => value !== null);
    const totalValue =
      query.aggregation === 'COUNT'
        ? filtered.length
        : query.aggregation === 'SUM'
          ? numbers.reduce((sum, value) => sum + value, 0)
          : numbers.length === 0
            ? 0
            : numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
    const buckets = new Map<
      string | null,
      { value: number; count: number; numbers: number[] }
    >();
    if (query.groupByFieldKey) {
      for (const record of filtered) {
        const raw = record.values[query.groupByFieldKey];
        const key = raw === null || raw === undefined ? null : fieldText(raw);
        const current = buckets.get(key) ?? { value: 0, count: 0, numbers: [] };
        current.count += 1;
        const numeric = numericOf(record);
        if (numeric !== null) current.numbers.push(numeric);
        buckets.set(key, current);
      }
    }
    const groups = [...buckets.entries()]
      .map(([key, bucket]) => {
        const value =
          query.aggregation === 'COUNT'
            ? bucket.count
            : query.aggregation === 'SUM'
              ? bucket.numbers.reduce((sum, item) => sum + item, 0)
              : bucket.numbers.length === 0
                ? 0
                : bucket.numbers.reduce((sum, item) => sum + item, 0) /
                  bucket.numbers.length;
        return { key, value: String(value), count: bucket.count };
      })
      .sort(
        (left, right) =>
          right.count - left.count ||
          String(left.key ?? '').localeCompare(String(right.key ?? '')),
      )
      .slice(0, Math.min(query.limit, 20));
    return Promise.resolve({
      value: String(totalValue),
      groups,
    });
  }

  findRecord(
    objectId: string,
    recordId: string,
  ): Promise<DynamicRecord | null> {
    return Promise.resolve(
      structuredClone(
        this.records.find(
          (record) =>
            record.objectId === objectId &&
            record.id === recordId &&
            record.deletedAt === null,
        ) ?? null,
      ),
    );
  }

  /**
   * §23 step 7: the Workflow transition lock. This spec never drives the
   * execute path, so the in-memory store only mirrors the owner-scope filter of
   * the real `FOR UPDATE` statement — there is no row lock to model here.
   */
  async lockRecord(input: {
    objectId: string;
    recordId: string;
    ownerMemberId: string | null;
  }): Promise<DynamicRecord | null> {
    const record = await this.findRecord(input.objectId, input.recordId);
    if (!record) return null;
    if (
      input.ownerMemberId !== null &&
      record.ownerMemberId !== input.ownerMemberId
    ) {
      return null;
    }
    return record;
  }

  softDeleteRecord(
    recordId: string,
    expectedVersion: number,
    deletedAt: string,
  ): Promise<boolean> {
    const record = this.records.find(
      (candidate) => candidate.id === recordId && candidate.deletedAt === null,
    );
    if (!record || record.version !== expectedVersion)
      return Promise.resolve(false);
    record.deletedAt = deletedAt;
    record.version += 1;
    return Promise.resolve(true);
  }

  appendAudit(event: AuditEvent): Promise<string> {
    this.audits.push(structuredClone(event));
    return Promise.resolve(`audit-${this.audits.length}`);
  }

  /**
   * The ordinary-update intent. In the real store it takes the ACTIVE-owner
   * lock before the write; here it is logged under its own heading so a caller
   * that switches to the Transition intent is visible to a test.
   */
  applyRecordPatch(
    input: ApplySourceRecordPatchStoreInput,
  ): Promise<DynamicRecord | null> {
    this.recordPatchCalls.push(structuredClone(input));
    return this.applyWrite(input);
  }

  /**
   * The Transition intent. It shares this in-memory write body with
   * `applyRecordPatch` — the real store differs only by that ACTIVE-owner lock,
   * which `records.repository.spec.ts` pins — but it is logged separately.
   */
  applyTransition(
    input: ApplySourceRecordPatchStoreInput,
  ): Promise<DynamicRecord | null> {
    this.transitionCalls.push(structuredClone(input));
    return this.applyWrite(input);
  }

  private applyWrite(
    input: ApplySourceRecordPatchStoreInput,
  ): Promise<DynamicRecord | null> {
    const record = this.records.find(
      (candidate) =>
        candidate.id === input.recordId && candidate.deletedAt === null,
    );
    if (!record || record.version !== input.expectedVersion)
      return Promise.resolve(null);
    record.values = structuredClone(input.patch.values);
    record.title = input.patch.title;
    record.ownerMemberId = input.patch.ownerMemberId;
    if (input.patch.workflowStateKey !== undefined) {
      record.workflowStateKey = input.patch.workflowStateKey;
    }
    record.version += 1;
    record.updatedAt = '2026-08-21T11:00:00.000Z';
    return Promise.resolve(structuredClone(record));
  }

  listTransitionHistory() {
    return Promise.resolve({ items: [], page: 1, limit: 20, total: 0 });
  }

  async latestActivities(
    recordIds: string[],
  ): Promise<Map<string, RecordActivity>> {
    const result = new Map<string, RecordActivity>();
    for (const id of recordIds) {
      const { items } = await this.listActivities(id, { page: 1, limit: 1 });
      if (items[0])
        result.set(id, {
          ...items[0],
          content: items[0].content.slice(0, 240),
        });
    }
    return result;
  }

  listActivities(
    recordId: string,
    query: { page: number; limit: number },
  ): Promise<{ items: RecordActivity[]; total: number }> {
    const filtered = this.activities
      .filter((activity) => activity.recordId === recordId)
      .sort(
        (left, right) =>
          right.createdAt.localeCompare(left.createdAt) ||
          right.id.localeCompare(left.id),
      );
    return Promise.resolve({
      items: structuredClone(
        filtered.slice(
          (query.page - 1) * query.limit,
          query.page * query.limit,
        ),
      ),
      total: filtered.length,
    });
  }

  listMemberNames(memberIds: string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>([
      [admin.memberId, '管理员'],
      [employee.memberId, '员工'],
      [otherMemberId, '其他成员'],
    ]);
    return Promise.resolve(
      new Map(
        memberIds.flatMap((memberId) => {
          const name = names.get(memberId);
          return name ? [[memberId, name] as const] : [];
        }),
      ),
    );
  }

  createActivity(activity: {
    id: string;
    recordId: string;
    activityType: MemberActivityType;
    content: string;
    nextActionAt: string | null;
    outcome?: RecordActivity['outcome'];
    actorMemberId: string;
    createdAt: string;
  }): Promise<RecordActivity> {
    const created: RecordActivity = {
      id: activity.id,
      recordId: activity.recordId,
      activityType: activity.activityType,
      content: activity.content,
      nextActionAt: activity.nextActionAt,
      outcome: activity.outcome ?? null,
      actorMemberId: activity.actorMemberId,
      actorDisplayName:
        activity.actorMemberId === admin.memberId ? '管理员' : '员工',
      createdAt: activity.createdAt,
    };
    this.activities.push(structuredClone(created));
    return Promise.resolve(structuredClone(created));
  }
}

class MemoryRecordsRepository implements RecordsRepository {
  constructor(readonly store: MemoryRecordsStore) {}

  withTenant<T>(
    context: TenantContext,
    work: (store: RecordsStore) => Promise<T>,
  ): Promise<T> {
    return this.withTenantTransaction(context, (session) =>
      work(session.store),
    );
  }

  /**
   * §24/T8b: this spec drives the ordinary record services, which never reach
   * for the transaction itself, so the in-memory session hands over a `tx`
   * placeholder alongside the store.
   */
  withTenantTransaction<T>(
    _context: TenantContext,
    work: (session: RecordsTransaction) => Promise<T>,
  ): Promise<T> {
    return work({
      tx: {} as Prisma.TransactionClient,
      store: this.store,
    });
  }
}

function fieldText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function matchesSearch(
  record: DynamicRecord,
  query: RecordReadPredicate,
): boolean {
  if (!query.search) return true;
  const needle = query.search.toLowerCase();
  if (record.title.toLowerCase().includes(needle)) return true;
  return query.searchFieldKeys.some((fieldKey) =>
    fieldText(record.values[fieldKey]).toLowerCase().includes(needle),
  );
}

function matchesListFilter(
  record: DynamicRecord,
  filter: RecordListQuery['filters'][number],
): boolean {
  if (filter.mode === 'GROUP') {
    const matches = (child: RecordListQuery['filters'][number]) =>
      matchesListFilter(record, child);
    return filter.match === 'all'
      ? filter.conditions.every(matches)
      : filter.conditions.some(matches);
  }
  if (filter.mode === 'FOLLOW_UP') return false;
  const value =
    filter.fieldKey === '$owner'
      ? record.ownerMemberId
      : record.values[filter.fieldKey];
  if (filter.mode === 'TEXT_EQUALS') return value === filter.value;
  if (filter.mode === 'NOT')
    return (
      !isEmptyFieldValue(value) && !matchesListFilter(record, filter.filter)
    );
  if (filter.mode === 'DATE_RANGE') {
    if (typeof value !== 'string') return false;
    if (filter.from && value < filter.from) return false;
    if (filter.to && value > filter.to) return false;
    if (filter.before && value >= filter.before) return false;
    return true;
  }
  if (filter.mode === 'NUMBER_RANGE') {
    const numeric =
      typeof value === 'number'
        ? value
        : typeof value === 'string'
          ? Number(value)
          : Number.NaN;
    if (!Number.isFinite(numeric)) return false;
    if (filter.gt !== undefined && numeric <= Number(filter.gt)) return false;
    if (filter.lt !== undefined && numeric >= Number(filter.lt)) return false;
    if (filter.min !== undefined && numeric < Number(filter.min)) return false;
    if (filter.max !== undefined && numeric > Number(filter.max)) return false;
    return true;
  }
  if (filter.mode === 'BOOLEAN_EQUALS') {
    return value === filter.value;
  }
  if (filter.mode === 'MEMBER_EQUALS') {
    return filter.values.includes(String(value));
  }
  if (filter.mode === 'TEXT_CONTAINS') {
    return fieldText(value)
      .toLowerCase()
      .includes(filter.contains.toLowerCase());
  }
  if (filter.mode === 'EMPTY') return isEmptyFieldValue(value);
  if (filter.mode === 'NOT_EMPTY') return !isEmptyFieldValue(value);
  if (filter.mode === 'CONTAINS') {
    return (
      Array.isArray(value) &&
      filter.values.some((candidate) => value.includes(candidate))
    );
  }
  if (filter.mode === 'EQUALS') {
    return filter.values.includes(String(value));
  }
  return false;
}

function compareRecords(
  left: DynamicRecord,
  right: DynamicRecord,
  query: RecordListQuery,
): number {
  const direction = query.direction === 'asc' ? 1 : -1;
  const compared =
    typeof query.sort === 'string'
      ? compareSystemSort(left, right, query.sort)
      : compareFieldSort(left, right, query.sort);
  if (compared !== 0) return compared * direction;
  return left.id.localeCompare(right.id) * direction;
}

function compareSystemSort(
  left: DynamicRecord,
  right: DynamicRecord,
  sort: 'updatedAt' | 'createdAt' | 'recordNo' | 'nextFollowUpAt',
): number {
  const leftValue = sort === 'recordNo' ? left.recordNo : (left[sort] ?? '');
  const rightValue = sort === 'recordNo' ? right.recordNo : (right[sort] ?? '');
  if (leftValue < rightValue) return -1;
  if (leftValue > rightValue) return 1;
  return 0;
}

function compareFieldSort(
  left: DynamicRecord,
  right: DynamicRecord,
  sort: Extract<RecordListQuery['sort'], { fieldKey: string }>,
): number {
  const leftValue = left.values[sort.fieldKey];
  const rightValue = right.values[sort.fieldKey];
  if (sort.kind === 'NUMBER') {
    return numericSortValue(leftValue) - numericSortValue(rightValue);
  }
  if (sort.kind === 'OPTION') {
    const keys = sort.optionKeys ?? [];
    return optionSortIndex(leftValue, keys) - optionSortIndex(rightValue, keys);
  }
  return fieldText(leftValue).localeCompare(fieldText(rightValue));
}

function isEmptyFieldValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  if (Array.isArray(value) && value.length === 0) return true;
  return false;
}

function numericSortValue(value: unknown): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(numeric) ? numeric : Number.NEGATIVE_INFINITY;
}

function optionSortIndex(value: unknown, keys: string[]): number {
  const index = keys.indexOf(String(value));
  return index === -1 ? keys.length : index;
}

function fixture() {
  const publishedRepository = new MemoryPublishedRepository();
  const publishedObjects = new PublishedObjectService(publishedRepository);
  const store = new MemoryRecordsStore();
  const repository = new MemoryRecordsRepository(store);
  let id = 0;
  const service = new RecordsService(
    repository,
    publishedObjects,
    () => new Date('2026-08-21T10:30:00.000Z'),
    () => `record-${++id}`,
  );
  return { service, store, publishedRepository };
}

async function create(
  service: RecordsService,
  context: TenantContext,
  name: string,
  ownerMemberId?: string,
  extraValues: Record<string, unknown> = {},
) {
  return service.create(
    context,
    'leads',
    { values: { name, ...extraValues }, ownerMemberId },
    meta,
  );
}

describe('RecordsService', () => {
  it('returns the same tenant timezone used for follow-up boundaries with a single lookup', async () => {
    const { service, store } = fixture();
    const zone = jest
      .spyOn(store, 'getTenantTimezone')
      .mockResolvedValue('America/New_York');
    const page = await service.list(employee, 'leads', {
      page: 1,
      limit: 10,
      direction: 'asc',
      sort: 'nextFollowUpAt',
      filters: JSON.stringify({
        version: 1,
        match: 'all',
        conditions: [{ fieldKey: '$followUp', operator: 'dueThroughToday' }],
      }),
    });
    expect(page).toHaveProperty('timeZone', 'America/New_York');
    expect(zone).toHaveBeenCalledTimes(1);
  });

  it('adds only the newest activity to visible list rows, without exposing another owner or public-pool history', async () => {
    const { service, store, publishedRepository } = fixture();
    const mine = await create(service, employee, '本人');
    const other = await create(service, admin, '他人', admin.memberId);
    await service.createActivity(
      employee,
      'leads',
      mine.id,
      { activityType: 'NOTE', content: '旧记录' },
      meta,
    );
    const latest = await service.createActivity(
      employee,
      'leads',
      mine.id,
      { activityType: 'MESSAGE', content: '最新沟通', outcome: 'CONNECTED' },
      meta,
    );
    await service.createActivity(
      admin,
      'leads',
      other.id,
      { activityType: 'NOTE', content: '其他负责人秘密' },
      meta,
    );
    const query = {
      page: 1,
      limit: 1000,
      sort: 'recordNo',
      direction: 'asc' as const,
    };
    const listed = await service.list(employee, 'leads', query);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      latestActivity: { id: latest.id, content: '最新沟通' },
    });
    expect(JSON.stringify(listed)).not.toContain('其他负责人秘密');
    Object.assign(publishedRepository.record, { poolEnabled: true });
    store.records.find((r) => r.id === other.id)!.inPublicPool = true;
    const pool = await service.list(employee, 'leads', {
      ...query,
      scope: 'pool',
    });
    expect(pool.items).toHaveLength(1);
    expect(pool.items[0]).not.toHaveProperty('latestActivity');
    expect(JSON.stringify(pool)).not.toContain('其他负责人秘密');
  });

  it('applies the stored view inside the transaction for list, CSV and aggregate', async () => {
    const { service, store } = fixture();
    const selected = await create(
      service,
      admin,
      'Saved view match',
      employee.memberId,
    );
    await create(service, admin, 'Different record', employee.memberId);
    const resolveRecordView = jest.fn().mockResolvedValue({
      filterRule: { version: 1, match: 'all', conditions: [] },
      queryOptions: { search: 'Saved view match' },
      sort: { field: 'recordNo', direction: 'asc' },
      columnFieldKeys: ['name'],
    });
    Object.assign(store, { resolveRecordView });
    const request = {
      viewId: '00000000-0000-4000-8000-000000000999',
      page: 1,
      limit: 10,
      search: 'Different record',
      sort: 'updatedAt',
      direction: 'desc' as const,
    };
    const list = await service.list(admin, 'leads', request);
    expect(list.items.map((row) => row.id)).toEqual([selected.id]);
    const csv = await service.exportCsv(admin, 'leads', request, meta);
    expect(csv.csv).toContain('Saved view match');
    expect(csv.csv).not.toContain('Different record');
    await service.aggregate(admin, 'leads', {
      viewId: request.viewId,
      aggregation: 'COUNT',
      limit: 10,
    });
    expect(store.lastAggregateQuery).toMatchObject({
      search: 'Saved view match',
    });
    expect(resolveRecordView).toHaveBeenCalledTimes(4);
  });

  it('resolves follow-up scope at the transaction and shares one DST cutoff across nested rules', async () => {
    const { store, service } = fixture();
    Object.assign(store, {
      getTenantTimezone: () => Promise.resolve('America/New_York'),
    });
    const dbQuery = jest.spyOn(store, 'listRecords');
    const filters = JSON.stringify({
      version: 1,
      match: 'all',
      conditions: [
        {
          fieldKey: '$followUp',
          operator: 'dueThroughToday',
          value: { assignee: 'any' },
        },
      ],
    });
    for (const actor of [employee, admin]) {
      await service.list(actor, 'leads', {
        page: 1,
        limit: 1,
        sort: 'nextFollowUpAt',
        direction: 'desc',
        filters,
      });
      expect(dbQuery.mock.lastCall?.[0]).toMatchObject({
        filters: [
          {
            mode: 'FOLLOW_UP',
            assigneeMemberId:
              actor.role === 'TENANT_ADMIN' ? null : actor.memberId,
            before: '2026-08-22T04:00:00.000Z',
          },
        ],
      });
    }
  });
  it('preserves nested OR within the actor scope for the list, aggregate and CSV', async () => {
    const { service } = fixture();
    await create(service, admin, '报价', employee.memberId, { score: 9 });
    await create(service, admin, '备选', employee.memberId, { score: 3 });
    await create(service, admin, '排除', employee.memberId, { score: 10 });
    await create(service, admin, '权限外', admin.memberId, { score: 9 });
    const rule = {
      version: 1,
      match: 'any',
      conditions: [
        { fieldKey: 'name', operator: 'eq', value: '备选' },
        {
          match: 'all',
          conditions: [
            { fieldKey: 'score', operator: 'gt', value: 8 },
            { fieldKey: 'score', operator: 'lt', value: 10 },
            { fieldKey: '$owner', operator: 'in', value: ['$me'] },
          ],
        },
      ],
    };
    const query = {
      filters: JSON.stringify(rule),
      sort: 'recordNo',
      direction: 'asc' as const,
    };
    const page = await service.list(employee, 'leads', {
      ...query,
      page: 1,
      limit: 20,
    });
    expect(page.items.map((row) => row.title)).toEqual(['报价', '备选']);
    expect(
      await service.aggregate(employee, 'leads', {
        aggregation: 'COUNT',
        filters: rule,
        limit: 5,
      }),
    ).toMatchObject({ value: '2' });
    const csv = await service.exportCsv(employee, 'leads', query, meta);
    expect(csv.rowCount).toBe(2);
    expect(csv.csv).toContain('报价');
    expect(csv.csv).not.toMatch(/排除|权限外/);
  });

  it('rejects inaccessible leaves even inside any groups, and inactive options', async () => {
    const { service, publishedRepository } = fixture();
    const schema = publishedRepository.record
      .configuration as PublishedObjectSchema;
    const status = schema.fields.find(
      (field) => field.fieldKey === 'lead_status',
    )!;
    status.config.options = [{ key: 'old', label: '旧', status: 'INACTIVE' }];
    for (const condition of [
      { fieldKey: 'secret', operator: 'eq', value: '敏感' },
      { fieldKey: 'lead_status', operator: 'in', value: ['old'] },
      {
        fieldKey: 'assignee',
        operator: 'in',
        value: ['10000000-0000-4000-8000-000000000009'],
      },
    ]) {
      const query = {
        version: 1,
        match: 'any',
        conditions: [{ fieldKey: 'name', operator: 'notEmpty' }, condition],
      };
      await expect(
        service.list(employee, 'leads', {
          page: 1,
          limit: 2,
          filters: JSON.stringify(query),
          sort: 'recordNo',
          direction: 'asc',
        }),
      ).rejects.toMatchObject({ code: 'RECORD_FILTER_INVALID' });
    }
  });

  it('uses the tenant calendar equally for legacy and v1 date filters', async () => {
    const { service, store } = fixture();
    Object.assign(store, {
      getTenantTimezone: () => Promise.resolve('Pacific/Kiritimati'),
    });
    await create(service, admin, 'UTC昨天', admin.memberId, {
      follow_up_on: '2026-08-21',
    });
    await create(service, admin, '本地今天', admin.memberId, {
      follow_up_on: '2026-08-22',
    });
    for (const filters of [
      { follow_up_on: { relative: 'today' } },
      {
        version: 1,
        match: 'all',
        conditions: [
          { fieldKey: 'follow_up_on', operator: 'relative', value: 'today' },
        ],
      },
    ]) {
      const page = await service.list(admin, 'leads', {
        page: 1,
        limit: 10,
        filters: JSON.stringify(filters),
        sort: 'recordNo',
        direction: 'asc',
      });
      expect(page.items.map((row) => row.title)).toEqual(['本地今天']);
    }
  });

  it('filters and exports unassigned records without including assigned rows or changing pool membership', async () => {
    const { service, store, publishedRepository } = fixture();
    Object.assign(publishedRepository.record, { poolEnabled: true });
    const legacy = await create(service, admin, '待分配');
    const pooled = await create(service, admin, '待领取');
    store.records[1].inPublicPool = true;
    await create(service, admin, '已分配', employee.memberId);
    const query = {
      page: 1,
      limit: 20,
      sort: 'recordNo',
      direction: 'asc' as const,
      ownerMemberId: 'unassigned',
    };
    const result = await service.list(admin, 'leads', query);
    expect(result.total).toBe(2);
    expect(result.items.map((item) => item.id)).toEqual([legacy.id, pooled.id]);
    expect(store.records[0].inPublicPool ?? false).toBe(false);
    const file = await service.exportCsv(admin, 'leads', query, meta);
    expect(file.rowCount).toBe(2);
    expect(file.csv).toContain('待分配');
    expect(file.csv).toContain('待领取');
    expect(file.csv).not.toContain('已分配');
    expect(
      (
        await service.list(admin, 'leads', {
          ...query,
          ownerMemberId: undefined,
        })
      ).total,
    ).toBe(3);
  });

  it('does not let the unassigned filter widen an employee OWN scope or override mine', async () => {
    const { service } = fixture();
    await create(service, admin, '未分配');
    const mine = await create(service, employee, '本人');
    const query = {
      page: 1,
      limit: 20,
      sort: 'recordNo',
      direction: 'asc' as const,
      ownerMemberId: 'unassigned',
    };
    const result = await service.list(employee, 'leads', query);
    expect(result.items.map((item) => item.id)).toEqual([mine.id]);
    expect(
      (await service.list(admin, 'leads', { ...query, scope: 'mine' })).items,
    ).toEqual([]);
    await expect(
      service.list(employee, 'leads', { ...query, scope: 'all' }),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
  });

  it('rechecks pool read-only status after waiting for the activity source row lock', async () => {
    const { service, store, publishedRepository } = fixture();
    const schema = publishedSchema();
    schema.employeeAccess.updateScope = 'ALL';
    publishedRepository.record.configuration = schema;
    const created = await create(service, employee, 'Mine');
    let unlock!: () => void;
    const barrier = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const lock = store.lockRecord.bind(store);
    jest.spyOn(store, 'lockRecord').mockImplementation(async (input) => {
      await barrier;
      return lock(input);
    });
    const pending = service
      .createActivity(
        employee,
        'leads',
        created.id,
        { activityType: 'NOTE', content: 'Late note' },
        meta,
      )
      .then(
        (activity) => ({ activity }),
        (error: unknown) => ({ error }),
      );
    await new Promise<void>((resolve) => setImmediate(resolve));
    Object.assign(store.records[0], {
      ownerMemberId: null,
      inPublicPool: true,
    });
    unlock();
    expect(await pending).toMatchObject({
      error: { code: 'OBJECT_ACTION_FORBIDDEN' },
    });
    expect(store.activities).toHaveLength(0);
    expect(
      store.audits.filter(
        (event) => event.action === 'record.activity_created',
      ),
    ).toHaveLength(0);
  });

  it('separates mine and pool scopes without including historical unassigned rows', async () => {
    const { service, store, publishedRepository } = fixture();
    Object.assign(publishedRepository.record, { poolEnabled: true });
    await create(service, admin, 'Legacy');
    const pooled = await create(service, admin, 'Pool');
    Object.assign(store.records[1], {
      inPublicPool: true,
      poolStage: 'LEAD_POOL',
    });
    const mine = await create(service, employee, 'Mine');
    const pages = jest.spyOn(store, 'listRecords');
    const query = {
      page: 1,
      limit: 20,
      sort: 'updatedAt',
      direction: 'desc' as const,
      scope: 'pool' as 'pool' | 'mine' | 'all',
    };
    const page = await service.list(employee, 'leads', query);
    expect(page.items.map((item) => item.id)).toEqual([pooled.id]);
    expect(pages).toHaveBeenCalledTimes(1);
    expect(page.poolCounts).toMatchObject({
      LEAD_POOL: 1,
      LEGACY: 1,
      FOLLOWING: 0,
    });
    expect(
      (
        await service.list(admin, 'leads', {
          ...query,
          scope: 'mine',
        })
      ).items,
    ).toEqual([]);
    expect(
      (
        await service.list(employee, 'leads', {
          ...query,
          scope: 'mine',
        })
      ).items.map((item) => item.id),
    ).toEqual([mine.id]);
  });

  it('rejects pool scope when disabled and all scope for OWN readers', async () => {
    const { service, publishedRepository } = fixture();
    const query = {
      page: 1,
      limit: 20,
      sort: 'updatedAt',
      direction: 'desc' as const,
      scope: 'pool' as 'pool' | 'mine' | 'all',
    };
    await expect(service.list(employee, 'leads', query)).rejects.toThrow(
      ApiException,
    );
    Object.assign(publishedRepository.record, { poolEnabled: true });
    await expect(
      service.list(employee, 'leads', {
        ...query,
        scope: 'all',
      }),
    ).rejects.toThrow(ApiException);
  });

  it('lets OWN employees read explicitly pooled records without hidden values', async () => {
    const { service, store, publishedRepository } = fixture();
    Object.assign(publishedRepository.record, { poolEnabled: true });
    const created = await create(service, admin, 'Pool', undefined, {
      secret: 'hidden',
    });
    Object.assign(store.records[0], {
      inPublicPool: true,
      ownershipExpiresAt: null,
    });
    const result = await service.detail(employee, 'leads', created.id);
    expect(result).toMatchObject({
      inPublicPool: true,
      ownershipExpiresAt: null,
    });
    expect(result.values).not.toHaveProperty('secret');
  });

  it('keeps public pool records read-only even for employees with ALL update access', async () => {
    const { service, store, publishedRepository } = fixture();
    const schema = publishedSchema();
    schema.employeeAccess.updateScope = 'ALL';
    publishedRepository.record.configuration = schema;
    Object.assign(publishedRepository.record, { poolEnabled: true });
    const created = await create(service, admin, 'Pool');
    Object.assign(store.records[0], { inPublicPool: true });
    await expect(
      service.update(
        employee,
        'leads',
        created.id,
        { version: 1, values: { name: 'Bypass claim' } },
        meta,
      ),
    ).rejects.toThrow();
    expect(store.records[0].title).toBe('Pool');
  });

  it('projects legacy unowned records as unassigned rather than public', async () => {
    const { service } = fixture();
    const created = await create(service, admin, 'Legacy');
    expect(created).toMatchObject({
      inPublicPool: false,
      ownershipExpiresAt: null,
    });
  });

  it.each([true, false])(
    'rechecks read permission inside the import transaction before matching (dryRun=%s)',
    async (dryRun) => {
      const { service, store } = fixture();
      const match = jest.spyOn(store, 'findImportDuplicates');
      const ledger = jest.spyOn(store, 'findImportedRows');
      jest.spyOn(store, 'resolveCurrentObject').mockImplementation((previous) =>
        Promise.resolve({
          ...previous,
          access: { ...previous.access, canRead: false },
        }),
      );
      await expect(
        service.importRows(
          employee,
          'leads',
          {
            dryRun,
            batchId: 'file',
            matchFields: ['name'],
            rows: [{ rowNumber: 2, values: { name: 'Example' } }],
          },
          meta,
        ),
      ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
      expect(match).not.toHaveBeenCalled();
      expect(ledger).not.toHaveBeenCalled();
      expect(store.records).toHaveLength(0);
    },
  );

  it('queries the ledger once and only matches valid, distinct, normalized pending rows', async () => {
    const { service, store } = fixture();
    const input = {
      batchId: 'file',
      matchFields: ['email'],
      rows: [
        { rowNumber: 11, values: { name: 'Failed', email: 'invalid' } },
        { rowNumber: 7, values: { name: 'First', email: 'ONE@example.com' } },
        { rowNumber: 3, values: { name: 'Same', email: 'one@example.com' } },
        { rowNumber: 5, values: { name: 'Other', email: 'two@example.com' } },
      ],
    };
    const ledger = jest.spyOn(store, 'findImportedRows');
    const matches = jest.spyOn(store, 'findImportDuplicates');
    const result = await service.importRows(employee, 'leads', input, meta);
    expect(result.items.map((item) => [item.rowNumber, item.status])).toEqual([
      [11, 'FAILED'],
      [7, 'CREATED'],
      [3, 'SKIPPED'],
      [5, 'CREATED'],
    ]);
    expect(ledger).toHaveBeenCalledTimes(1);
    expect(matches).toHaveBeenCalledTimes(1);
    expect(matches.mock.calls[0][0].rows).toEqual([
      { rowNumber: 7, values: { email: 'one@example.com' } },
      { rowNumber: 5, values: { email: 'two@example.com' } },
    ]);
    expect(
      await service.importRows(employee, 'leads', input, meta),
    ).toMatchObject({ failed: 1, skipped: 3, created: 0 });
    expect(ledger).toHaveBeenCalledTimes(2);
    expect(matches).toHaveBeenCalledTimes(1);
  });

  it('does not mark a tuple as seen if the first create fails after validation', async () => {
    const { service, store } = fixture();
    jest
      .spyOn(store, 'createRecord')
      .mockRejectedValueOnce(new ApiException('OWNER_INVALID', 400));
    const result = await service.importRows(
      employee,
      'leads',
      {
        batchId: 'file',
        matchFields: ['name'],
        rows: [2, 3, 4].map((rowNumber) => ({
          rowNumber,
          values: { name: 'Same' },
        })),
      },
      meta,
    );
    expect(result.items.map((item) => item.status)).toEqual([
      'FAILED',
      'CREATED',
      'SKIPPED',
    ]);
    expect(store.audits).toHaveLength(1);
    expect(store.imports.size).toBe(2);
    expect([...store.imports.values()]).toEqual([
      store.records[0].id,
      store.records[0].id,
    ]);
  });

  it('places employee imports in the contact stage and audits creation only once on retry', async () => {
    const { service, store } = fixture();
    Object.assign(store, {
      findPoolLifecycle: () =>
        Promise.resolve({ contactTtlHours: 24, followUpTtlHours: 720 }),
    });
    const input = {
      batchId: 'employee-import',
      rows: [{ rowNumber: 2, values: { name: '导入线索' } }],
    };
    await service.importRows(employee, 'leads', input, meta);
    const placement = {
      ownerMemberId: employee.memberId,
      inPublicPool: false,
      poolStage: 'PENDING_CONTACT',
      poolOrigin: 'LEAD_POOL',
      poolClaimedAt: '2026-08-21T10:30:00.000Z',
      ownershipExpiresAt: '2026-08-22T10:30:00.000Z',
    };
    expect(store.records).toHaveLength(1);
    expect(store.records[0]).toMatchObject(placement);
    expect(
      await service.importRows(employee, 'leads', input, meta),
    ).toMatchObject({
      created: 0,
      skipped: 1,
    });
    expect(store.audits).toHaveLength(1);
    expect(store.audits[0]).toMatchObject({
      tenantId: employee.tenantId,
      actorId: employee.userId,
      action: 'record.created',
      after: placement,
    });
  });

  it('reuses successful import rows after a lost response while corrected failures can succeed', async () => {
    const { service, store } = fixture();
    const batchId = '2a7a955c-bf19-4a1d-8cdf-4a94a20bb082';
    const first = await service.importRows(
      admin,
      'leads',
      {
        batchId,
        rows: [
          { rowNumber: 2, values: { name: 'One' } },
          { rowNumber: 3, values: {} },
        ],
      },
      meta,
    );
    expect(first.created).toBe(1);
    const retry = await service.importRows(
      admin,
      'leads',
      {
        batchId,
        rows: [
          { rowNumber: 2, values: { name: 'Changed successful row' } },
          { rowNumber: 3, values: { name: 'Corrected' } },
        ],
      },
      meta,
    );
    expect(retry.items[0]).toEqual({
      rowNumber: 2,
      status: 'SKIPPED',
      reason: '该行已导入。',
    });
    expect(retry.created).toBe(1);
    expect(retry).toMatchObject({ skipped: 1 });
    expect(store.records).toHaveLength(2);
    expect(retry.failed).toBe(0);
  });

  it.each([false, true])(
    'remembers skipped business duplicates when retrying the same file without match fields (existing=%s)',
    async (existing) => {
      const { service, store } = fixture();
      if (existing)
        await create(service, employee, 'Original', undefined, {
          email: 'same@example.com',
        });
      const rows = [
        { rowNumber: 2, values: { name: 'One', email: 'same@example.com' } },
        { rowNumber: 3, values: { name: 'Two', email: 'same@example.com' } },
      ];
      const first = await service.importRows(
        employee,
        'leads',
        { batchId: 'same-file', matchFields: ['email'], rows },
        meta,
      );
      expect(first.items.map((item) => item.status)).toEqual([
        existing ? 'SKIPPED' : 'CREATED',
        'SKIPPED',
      ]);
      store.records[0].deletedAt = '2026-10-14T00:00:00.000Z';
      const retry = await service.importRows(
        employee,
        'leads',
        { batchId: 'same-file', rows },
        meta,
      );
      expect(retry).toMatchObject({ created: 0, skipped: 2, failed: 0 });
      expect(retry.items.map((item) => item.status)).toEqual([
        'SKIPPED',
        'SKIPPED',
      ]);
      expect(store.records).toHaveLength(1);
      expect(store.audits).toHaveLength(1);
      expect(store.imports.size).toBe(2);
      expect(retry.items.every((item) => item.record === undefined)).toBe(true);
    },
  );

  it('does not remember preview duplicate rows in the import ledger', async () => {
    const { service, store } = fixture();
    await create(service, employee, 'Existing');
    const result = await service.importRows(
      employee,
      'leads',
      {
        dryRun: true,
        batchId: 'preview-duplicates',
        matchFields: ['name'],
        rows: [
          { rowNumber: 2, values: { name: 'Existing' } },
          { rowNumber: 3, values: { name: 'Ready' } },
          { rowNumber: 4, values: { name: 'Ready' } },
        ],
      },
      meta,
    );
    expect(result.items.map((item) => item.status)).toEqual([
      'SKIPPED',
      'READY',
      'SKIPPED',
    ]);
    expect(store.imports.size).toBe(0);
    expect(store.records).toHaveLength(1);
    expect(store.audits).toHaveLength(1);
  });

  it('previews valid and invalid rows without records, audits, counters or import ledger writes', async () => {
    const { service, store } = fixture();
    const input = {
      dryRun: true,
      batchId: 'preview-batch',
      rows: [
        { rowNumber: 2, values: { name: 'Preview' } },
        { rowNumber: 3, values: { name: 'Invalid', email: 'bad' } },
      ],
    };
    const result = await service.importRows(employee, 'leads', input, meta);
    expect(result).toMatchObject({
      created: 0,
      failed: 1,
      items: [
        { rowNumber: 2, status: 'READY' },
        { rowNumber: 3, status: 'FAILED', error: { fields: ['email'] } },
      ],
    });
    expect(store.records).toHaveLength(0);
    expect(store.audits).toHaveLength(0);
    expect(store.nextRecordNo).toBe(1n);
    expect(store.imports.size).toBe(0);
  });

  it('skips retry ledger rows without reading a now-invisible record', async () => {
    const { service, store } = fixture();
    const input = {
      batchId: 'retry-batch',
      rows: [{ rowNumber: 2, values: { name: 'Original' } }],
    };
    await service.importRows(employee, 'leads', input, meta);
    store.records[0].ownerMemberId = otherMemberId;
    const find = jest.spyOn(store, 'findRecord');
    const result = await service.importRows(employee, 'leads', input, meta);
    expect(result).toMatchObject({ created: 0, skipped: 1, failed: 0 });
    expect(result.items[0]).not.toHaveProperty('record');
    expect(find).not.toHaveBeenCalled();
    expect(store.audits).toHaveLength(1);
  });

  it.each([true, false])(
    'deduplicates normalized composite keys within a batch (dryRun=%s)',
    async (dryRun) => {
      const { service, store } = fixture();
      const input = {
        dryRun,
        matchFields: ['email', 'quote'],
        rows: [
          {
            rowNumber: 2,
            values: { name: 'First', email: 'SAME@example.com', quote: '01' },
          },
          {
            rowNumber: 3,
            values: {
              name: 'Second',
              email: 'same@example.com',
              quote: '1.00',
            },
          },
          {
            rowNumber: 4,
            values: { name: 'Third', email: 'same@example.com', quote: '2' },
          },
        ],
      };
      const result = await service.importRows(employee, 'leads', input, meta);
      expect(result.items.map((item) => item.status)).toEqual([
        dryRun ? 'READY' : 'CREATED',
        'SKIPPED',
        dryRun ? 'READY' : 'CREATED',
      ]);
      expect(store.records).toHaveLength(dryRun ? 0 : 2);
    },
  );

  it('returns stable opaque matching keys across preview chunks after normalization and field reordering', async () => {
    const { service, store } = fixture();
    const first = await service.importRows(
      employee,
      'leads',
      {
        dryRun: true,
        matchFields: ['email', 'quote'],
        rows: [
          {
            rowNumber: 2,
            values: { name: 'First', email: 'SAME@example.com', quote: '01' },
          },
        ],
      },
      meta,
    );
    const second = await service.importRows(
      employee,
      'leads',
      {
        dryRun: true,
        matchFields: ['quote', 'email'],
        rows: [
          {
            rowNumber: 502,
            values: {
              name: 'Second',
              email: 'same@example.com',
              quote: '1.00',
            },
          },
        ],
      },
      meta,
    );
    const different = await service.importRows(
      employee,
      'leads',
      {
        dryRun: true,
        matchFields: ['email', 'quote'],
        rows: [
          {
            rowNumber: 503,
            values: { name: 'Third', email: 'same@example.com', quote: '2.00' },
          },
        ],
      },
      meta,
    );
    expect(first.items[0]).toHaveProperty('status', 'READY');
    const key: unknown = Reflect.get(first.items[0], 'matchKey');
    expect(key).toEqual(expect.stringMatching(/^[a-f0-9]{64}$/));
    expect(second.items[0]).toHaveProperty('matchKey', key);
    expect(different.items[0]).not.toHaveProperty('matchKey', key);
    expect(store.records).toHaveLength(0);
    expect(first.items[0]).not.toHaveProperty('record');
  });

  it('emits matching keys only for READY rows with matching enabled', async () => {
    const { service } = fixture();
    const rows = [{ rowNumber: 2, values: { name: 'Same' } }];
    const unmatched = await service.importRows(
      employee,
      'leads',
      { dryRun: true, rows },
      meta,
    );
    expect(unmatched.items[0]).not.toHaveProperty('matchKey');
    const created = await service.importRows(
      employee,
      'leads',
      { matchFields: ['name'], rows },
      meta,
    );
    expect(created.items[0]).not.toHaveProperty('matchKey');
    const skipped = await service.importRows(
      employee,
      'leads',
      { dryRun: true, matchFields: ['name'], rows },
      meta,
    );
    expect(skipped.items[0]).toHaveProperty('status', 'SKIPPED');
    expect(skipped.items[0]).not.toHaveProperty('matchKey');
    const failed = await service.importRows(
      employee,
      'leads',
      {
        dryRun: true,
        matchFields: ['name'],
        rows: [{ rowNumber: 3, values: { name: null } }],
      },
      meta,
    );
    expect(failed.items[0]).toHaveProperty('status', 'FAILED');
    expect(failed.items[0]).not.toHaveProperty('matchKey');
  });

  it('matches across requests only in readable non-deleted records and checks actual import again', async () => {
    const { service, store } = fixture();
    await create(service, admin, 'Hidden', otherMemberId, {
      email: 'hidden@example.com',
    });
    const rows = [
      {
        rowNumber: 2,
        values: { name: 'Incoming', email: 'hidden@example.com' },
      },
    ];
    const input = { rows, matchFields: ['email'], dryRun: true };
    expect(
      (await service.importRows(employee, 'leads', input, meta)).items[0]
        .status,
    ).toBe('READY');
    expect(
      (
        await service.importRows(
          employee,
          'leads',
          { ...input, dryRun: false, batchId: 'one' },
          meta,
        )
      ).created,
    ).toBe(1);
    const duplicate = await service.importRows(
      employee,
      'leads',
      { ...input, dryRun: false, batchId: 'two' },
      meta,
    );
    expect(duplicate).toMatchObject({ created: 0, skipped: 1 });
    expect(duplicate.items[0]).not.toHaveProperty('record');
    store.records[1].deletedAt = '2026-10-14T00:00:00.000Z';
    expect(
      (await service.importRows(employee, 'leads', input, meta)).items[0]
        .status,
    ).toBe('READY');
  });

  it.each([
    ['secret'],
    ['assignee'],
    ['tags'],
    ['missing'],
    ['name', 'name'],
    ['name', 'email', 'score', 'quote'],
  ])(
    'rejects invalid matching fields %j before writing',
    async (...matchFields) => {
      const { service, store } = fixture();
      const input = {
        matchFields,
        rows: [{ rowNumber: 2, values: { name: 'Test' } }],
      };
      await expect(
        service.importRows(employee, 'leads', input, meta),
      ).rejects.toMatchObject({ code: 'RECORD_IMPORT_INVALID' });
      expect(store.records).toHaveLength(0);
    },
  );

  it('requires submitted match fields and rejects empty match values per row', async () => {
    const { service } = fixture();
    const unmapped = {
      matchFields: ['email'],
      rows: [{ rowNumber: 2, values: { name: 'Missing' } }],
    };
    await expect(
      service.importRows(employee, 'leads', unmapped, meta),
    ).rejects.toMatchObject({ code: 'RECORD_IMPORT_INVALID' });
    const empty = {
      matchFields: ['email'],
      rows: [{ rowNumber: 2, values: { name: 'Empty', email: null } }],
    };
    expect(
      (await service.importRows(employee, 'leads', empty, meta)).items[0],
    ).toMatchObject({ status: 'FAILED', error: { fields: ['email'] } });
  });

  it('revalidates after preview when another import creates the matching record', async () => {
    const { service } = fixture();
    const input = {
      rows: [{ rowNumber: 2, values: { name: 'Same' } }],
      matchFields: ['name'],
    };
    expect(
      (
        await service.importRows(
          employee,
          'leads',
          { ...input, dryRun: true },
          meta,
        )
      ).items[0].status,
    ).toBe('READY');
    await create(service, employee, 'Same');
    expect(
      (await service.importRows(employee, 'leads', input, meta)).items[0]
        .status,
    ).toBe('SKIPPED');
  });

  it('rejects read-only match fields even when submitted', async () => {
    const { service, publishedRepository } = fixture();
    (
      publishedRepository.record.configuration as PublishedObjectSchema
    ).employeeAccess.fields.email = 'READ_ONLY';
    await expect(
      service.importRows(
        employee,
        'leads',
        {
          matchFields: ['email'],
          rows: [
            { rowNumber: 2, values: { name: 'Test', email: 'a@example.com' } },
          ],
        },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'RECORD_IMPORT_INVALID' });
  });

  it('keeps zero and false as match values instead of treating them as empty', async () => {
    const { service } = fixture();
    const input = {
      dryRun: true,
      matchFields: ['score', 'is_vip'],
      rows: [
        { rowNumber: 2, values: { name: 'One', score: 0, is_vip: false } },
        { rowNumber: 3, values: { name: 'Two', score: 0, is_vip: false } },
      ],
    };
    expect(
      (await service.importRows(employee, 'leads', input, meta)).items.map(
        (item) => item.status,
      ),
    ).toEqual(['READY', 'SKIPPED']);
  });

  it('rejects row numbers outside the import ledger range before any writes', async () => {
    const { service, store } = fixture();
    const rows = [{ rowNumber: 2_147_483_648, values: { name: 'Test' } }];
    await expect(
      service.importRows(employee, 'leads', { rows, batchId: 'file' }, meta),
    ).rejects.toMatchObject({ code: 'RECORD_IMPORT_INVALID' });
    expect(store.records).toHaveLength(0);
  });

  it('rejects over 500 rows before any writes', async () => {
    const { service, store } = fixture();
    const rows = Array.from({ length: 501 }, (_, index) => ({
      rowNumber: index + 2,
      values: { name: 'Test' },
    }));
    await expect(
      service.importRows(employee, 'leads', { rows }, meta),
    ).rejects.toMatchObject({ code: 'RECORD_IMPORT_INVALID' });
    expect(store.records).toHaveLength(0);
  });

  it('forbids matching without read access', async () => {
    const { service, publishedRepository } = fixture();
    const config = publishedRepository.record
      .configuration as PublishedObjectSchema;
    config.employeeAccess.canRead = false;
    config.employeeAccess.readScope = 'NONE';
    const input = {
      matchFields: ['name'],
      rows: [{ rowNumber: 2, values: { name: 'Test' } }],
    };
    await expect(
      service.importRows(employee, 'leads', input, meta),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
  });

  it('preserves another owner when an employee with UPDATE ALL edits values', async () => {
    const { service, publishedRepository } = fixture();
    const configuration = publishedRepository.record
      .configuration as PublishedObjectSchema;
    configuration.employeeAccess.readScope = 'ALL';
    configuration.employeeAccess.updateScope = 'ALL';
    const record = await create(service, admin, 'Original', otherMemberId);
    const updated = await service.update(
      employee,
      'leads',
      record.id,
      { version: record.version, values: { name: 'Edited' } },
      meta,
    );
    expect(updated.ownerMemberId).toBe(otherMemberId);
  });

  it('routes an ordinary HTTP update through the locking write intent, never the transition intent', async () => {
    const { service, store } = fixture();
    const record = await create(service, admin, '原始线索');

    await service.update(
      admin,
      'leads',
      record.id,
      { version: record.version, values: { name: '普通更新' } },
      meta,
    );

    // An ordinary update must take the ACTIVE-owner lock, which only
    // `applyRecordPatch` does. Rewiring `record-command.ts` to the Transition
    // intent would flip both counts and silently drop the lock from every
    // ordinary update, so these assertions are the guard for exactly that.
    expect(store.recordPatchCalls).toHaveLength(1);
    expect(store.transitionCalls).toHaveLength(0);

    // An ordinary update never carries Transition history either.
    expect(store.recordPatchCalls[0]?.history).toBeUndefined();
    expect(store.recordPatchCalls[0]?.patch).toMatchObject({
      title: '普通更新',
    });
  });

  it('routes a batch update through the locking write intent as well', async () => {
    const { service, store } = fixture();
    const first = await create(service, admin, '甲线索');
    const second = await create(service, admin, '乙线索');

    await service.batchUpdate(
      admin,
      'leads',
      {
        items: [
          { recordId: first.id, version: first.version },
          { recordId: second.id, version: second.version },
        ],
        values: { name: '批量改名' },
      },
      meta,
    );

    expect(store.recordPatchCalls).toHaveLength(2);
    expect(store.transitionCalls).toHaveLength(0);
  });

  it('denies runtime access and navigation when an existing title is hidden', async () => {
    const { service, publishedRepository } = fixture();
    const configuration = publishedRepository.record
      .configuration as PublishedObjectSchema;
    configuration.employeeAccess.fields.name = 'HIDDEN';
    await expect(
      service.list(employee, 'leads', {
        page: 1,
        limit: 20,
        sort: 'updatedAt',
        direction: 'desc',
        search: 'secret',
      }),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
    await expect(
      new PublishedObjectService(publishedRepository).listAccessible(employee),
    ).resolves.toEqual([]);
  });

  it('starts single records in the staged pool instead of leaving them as 旧记录', async () => {
    const { service, store } = fixture();
    Object.assign(store, {
      findPoolLifecycle: () =>
        Promise.resolve({ contactTtlHours: 24, followUpTtlHours: 720 }),
    });

    // An administrator who names no owner puts the customer in the lead pool.
    await create(service, admin, '公海客户');
    expect(store.records[0]).toMatchObject({
      ownerMemberId: null,
      inPublicPool: true,
      poolStage: 'LEAD_POOL',
      poolOrigin: 'LEAD_POOL',
      ownershipExpiresAt: null,
    });

    // Naming an owner assigns it: 待联系 with the contact deadline.
    await create(service, admin, '指派客户', employee.memberId);
    expect(store.records[1]).toMatchObject({
      ownerMemberId: employee.memberId,
      inPublicPool: false,
      poolStage: 'PENDING_CONTACT',
      poolClaimedAt: '2026-08-21T10:30:00.000Z',
      ownershipExpiresAt: '2026-08-22T10:30:00.000Z',
    });

    // An employee's own record is theirs but not yet contacted: 待联系 with
    // the contact deadline, exactly like a claimed lead.
    await create(service, employee, '自拓客户');
    expect(store.records[2]).toMatchObject({
      ownerMemberId: employee.memberId,
      inPublicPool: false,
      poolStage: 'PENDING_CONTACT',
      poolClaimedAt: '2026-08-21T10:30:00.000Z',
      ownershipExpiresAt: '2026-08-22T10:30:00.000Z',
    });
    expect(store.records[2].poolLastFollowUpAt ?? null).toBeNull();
  });

  it('leaves single records unstaged on tables without the staged pool', async () => {
    const { service, store } = fixture();
    Object.assign(store, { findPoolLifecycle: () => Promise.resolve(null) });
    await create(service, admin, '普通客户');
    expect(store.records[0]).toMatchObject({
      ownerMemberId: null,
      ownershipExpiresAt: null,
    });
    expect(store.records[0].poolStage ?? null).toBeNull();
  });

  it('initializes new records with the published workflow initial state', async () => {
    const { service, store, publishedRepository } = fixture();
    const configuration = publishedRepository.record
      .configuration as PublishedObjectSchema;
    configuration.workflow = {
      initialStateKey: 'new',
      states: [{ key: 'new', label: '新建', sortOrder: 10, isTerminal: false }],
      transitions: [],
    };

    await create(service, admin, '新线索');
    expect(store.records[0]?.workflowStateKey).toBe('new');
  });

  it('leaves workflow state empty when the object has no workflow', async () => {
    const { service, store } = fixture();
    await create(service, admin, '普通线索');
    expect(store.records[0]?.workflowStateKey).toBeNull();
  });

  it('ignores a client-supplied workflowStateKey on create', async () => {
    const { service, store, publishedRepository } = fixture();
    const configuration = publishedRepository.record
      .configuration as PublishedObjectSchema;
    configuration.workflow = {
      initialStateKey: 'new',
      states: [
        { key: 'new', label: '新建', sortOrder: 10, isTerminal: false },
        { key: 'won', label: '赢单', sortOrder: 20, isTerminal: true },
      ],
      transitions: [],
    };

    await expect(
      service.create(
        admin,
        'leads',
        {
          values: { name: '恶意状态', workflowStateKey: 'won' },
        },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'FIELD_UNKNOWN' });
    expect(store.records).toEqual([]);
  });

  it.each([301, 320])(
    'rejects a %i-character derived EMAIL title before writing a record',
    async (length) => {
      const { service, store, publishedRepository } = fixture();
      const configuration = publishedRepository.record
        .configuration as PublishedObjectSchema;
      configuration.object.titleFieldKey = 'email';
      configuration.fields = configuration.fields.map((field) =>
        field.fieldKey === 'email'
          ? { ...field, required: true }
          : field.fieldKey === 'name'
            ? { ...field, required: false }
            : field,
      );
      const domain = '@example.com';
      const email = `${'a'.repeat(length - domain.length)}${domain}`;

      await expect(
        service.create(admin, 'leads', { values: { email } }, meta),
      ).rejects.toMatchObject({ code: 'FIELD_INVALID' });
      expect(store.records).toEqual([]);
      expect(store.audits).toEqual([]);
    },
  );

  it('enforces CREATE action permission', async () => {
    const { service, publishedRepository } = fixture();
    const configuration = publishedRepository.record
      .configuration as PublishedObjectSchema;
    configuration.employeeAccess.canCreate = false;

    await expect(create(service, employee, '张三')).rejects.toMatchObject({
      code: 'OBJECT_ACTION_FORBIDDEN',
    });
  });

  it('validates an admin-selected owner and forces employee ownership to self', async () => {
    const { service } = fixture();

    await expect(
      create(
        service,
        admin,
        '无效负责人',
        '018f47a2-4b5c-7d8e-9f01-999999999999',
      ),
    ).rejects.toMatchObject({ code: 'OWNER_INVALID' });
    await expect(
      create(service, employee, '员工线索', otherMemberId),
    ).resolves.toMatchObject({ ownerMemberId: employee.memberId });
  });

  it('enforces OWN scope for list, detail, and update', async () => {
    const { service } = fixture();
    const own = await create(
      service,
      admin,
      '员工自己的线索',
      employee.memberId,
    );
    const other = await create(service, admin, '其他人的线索', otherMemberId);

    const page = await service.list(employee, 'leads', {
      page: 1,
      limit: 20,
      sort: 'updatedAt',
      direction: 'desc',
    });
    expect(page.items.map((record) => record.id)).toEqual([own.id]);
    await expect(
      service.detail(employee, 'leads', own.id),
    ).resolves.toMatchObject({
      id: own.id,
    });
    await expect(
      service.detail(employee, 'leads', other.id),
    ).rejects.toMatchObject({
      code: 'RECORD_NOT_FOUND',
    });
    await expect(
      service.update(
        employee,
        'leads',
        other.id,
        { version: other.version, values: { name: '伪造修改' } },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
  });

  it('uses stable pagination, title search, owner filter, and requested sort', async () => {
    const { service } = fixture();
    await create(service, admin, 'Beta', employee.memberId);
    await create(service, admin, 'Alpha', employee.memberId);
    await create(service, admin, 'Other', otherMemberId);

    const page = await service.list(admin, 'leads', {
      page: 1,
      limit: 1,
      search: 'a',
      ownerMemberId: employee.memberId,
      sort: 'recordNo',
      direction: 'asc',
    });
    expect(page).toMatchObject({ page: 1, limit: 1, total: 2 });
    expect(page.items.map((record) => record.title)).toEqual(['Beta']);
  });

  it('filters real records by a visible published single-select field', async () => {
    const { service } = fixture();
    await create(service, admin, '甲线索', employee.memberId, {
      lead_status: 'new',
    });
    await create(service, admin, '乙线索', employee.memberId, {
      lead_status: 'following',
    });

    const page = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: '{"lead_status":["following"]}',
      sort: 'updatedAt',
      direction: 'desc',
    });

    expect(page.total).toBe(1);
    expect(page.items.map((record) => record.title)).toEqual(['乙线索']);
  });

  it('searches visible default-view text fields without scanning hidden values', async () => {
    const { service } = fixture();
    await create(service, admin, '公开标题', employee.memberId, {
      email: 'alpha@example.com',
      secret: '机密标记',
    });
    await create(service, admin, '另一条', employee.memberId, {
      email: 'beta@example.com',
      secret: '无关',
    });

    const byEmail = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      search: 'alpha@',
      sort: 'updatedAt',
      direction: 'desc',
    });
    expect(byEmail.items.map((record) => record.title)).toEqual(['公开标题']);

    const hidden = await service.list(employee, 'leads', {
      page: 1,
      limit: 20,
      search: '机密标记',
      sort: 'updatedAt',
      direction: 'desc',
    });
    expect(hidden.total).toBe(0);
  });

  it('searches extra default-view text fields that are not list columns, without scanning hidden values', async () => {
    const { service, publishedRepository } = fixture();
    const configuration = publishedRepository.record
      .configuration as PublishedObjectSchema;
    configuration.fields.push({
      id: 'field-phone',
      fieldKey: 'phone',
      label: '联系电话',
      type: 'PHONE',
      required: false,
      defaultValue: null,
      validation: {},
      config: {},
      sortOrder: 22,
      isSystem: false,
    });
    configuration.employeeAccess.fields.phone = 'EDIT';
    Object.assign(configuration.defaultView, {
      searchFieldKeys: ['phone', 'secret'],
    });

    await create(service, admin, '公开标题', employee.memberId, {
      phone: '13800138000',
      secret: '机密标记',
    });
    await create(service, admin, '另一条', employee.memberId, {
      phone: '13900139000',
      secret: '无关',
    });

    const byPhone = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      search: '13800138',
      sort: 'updatedAt',
      direction: 'desc',
    });
    expect(byPhone.items.map((record) => record.title)).toEqual(['公开标题']);

    const hidden = await service.list(employee, 'leads', {
      page: 1,
      limit: 20,
      search: '机密标记',
      sort: 'updatedAt',
      direction: 'desc',
    });
    expect(hidden.total).toBe(0);
  });

  it('filters records by a visible published multi-select field', async () => {
    const { service } = fixture();
    await create(service, admin, '重点线索', employee.memberId, {
      tags: ['hot'],
    });
    await create(service, admin, '培育线索', employee.memberId, {
      tags: ['nurture'],
    });

    const page = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: '{"tags":["hot"]}',
      sort: 'updatedAt',
      direction: 'desc',
    });

    expect(page.items.map((record) => record.title)).toEqual(['重点线索']);
  });

  it('filters records by a visible published date range', async () => {
    const { service } = fixture();
    await create(service, admin, '八月跟进', employee.memberId, {
      follow_up_on: '2026-08-10',
    });
    await create(service, admin, '九月跟进', employee.memberId, {
      follow_up_on: '2026-09-01',
    });

    const page = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: '{"follow_up_on":{"from":"2026-08-01","to":"2026-08-31"}}',
      sort: 'updatedAt',
      direction: 'desc',
    });

    expect(page.items.map((record) => record.title)).toEqual(['八月跟进']);
  });

  it('filters records by a visible published number range', async () => {
    const { service } = fixture();
    await create(service, admin, '低分', employee.memberId, { score: 12 });
    await create(service, admin, '高分', employee.memberId, { score: 88 });

    const page = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: '{"score":{"min":50,"max":100}}',
      sort: 'updatedAt',
      direction: 'desc',
    });

    expect(page.items.map((record) => record.title)).toEqual(['高分']);
  });

  it('filters records by a visible published money range', async () => {
    const { service } = fixture();
    await create(service, admin, '小额', employee.memberId, { quote: '80.00' });
    await create(service, admin, '大额', employee.memberId, {
      quote: '320.50',
    });

    const page = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: '{"quote":{"min":100,"max":400}}',
      sort: 'updatedAt',
      direction: 'desc',
    });

    expect(page.items.map((record) => record.title)).toEqual(['大额']);
  });

  it('filters records by a visible published boolean field', async () => {
    const { service } = fixture();
    await create(service, admin, '重点', employee.memberId, { is_vip: true });
    await create(service, admin, '普通', employee.memberId, { is_vip: false });

    const page = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: '{"is_vip":true}',
      sort: 'updatedAt',
      direction: 'desc',
    });

    expect(page.items.map((record) => record.title)).toEqual(['重点']);
  });

  it('filters records by a visible published member field', async () => {
    const { service } = fixture();
    await create(service, admin, '员工跟进', employee.memberId, {
      assignee: employee.memberId,
    });
    await create(service, admin, '他人跟进', employee.memberId, {
      assignee: otherMemberId,
    });

    const page = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: `{"assignee":["${employee.memberId}"]}`,
      sort: 'updatedAt',
      direction: 'desc',
    });

    expect(page.items.map((record) => record.title)).toEqual(['员工跟进']);
  });

  it('filters records by a visible published text contains value', async () => {
    const { service } = fixture();
    await create(service, admin, '甲线索', employee.memberId, {
      email: 'alpha@corp.com',
    });
    await create(service, admin, '乙线索', employee.memberId, {
      email: 'beta@other.com',
    });

    const page = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: '{"email":{"contains":"corp.com"}}',
      sort: 'updatedAt',
      direction: 'desc',
    });

    expect(page.items.map((record) => record.title)).toEqual(['甲线索']);
  });

  it('filters records by empty or not-empty published fields', async () => {
    const { service } = fixture();
    await create(service, admin, '有邮箱', employee.memberId, {
      email: 'alpha@corp.com',
    });
    await create(service, admin, '无邮箱', employee.memberId);

    const filled = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: '{"email":{"presence":"not_empty"}}',
      sort: 'updatedAt',
      direction: 'desc',
    });
    const empty = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: '{"email":{"presence":"empty"}}',
      sort: 'updatedAt',
      direction: 'desc',
    });

    expect(filled.items.map((record) => record.title)).toEqual(['有邮箱']);
    expect(empty.items.map((record) => record.title)).toEqual(['无邮箱']);
  });

  it('resolves relative calendar windows from the fixed instant in the tenant timezone', async () => {
    const { service, store } = fixture();
    const listed = jest.spyOn(store, 'listRecords');
    await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: '{"follow_up_on":{"relative":"past_7_days"}}',
      sort: 'updatedAt',
      direction: 'desc',
    });
    expect(listed.mock.calls[0][0].filters).toEqual([
      {
        fieldKey: 'follow_up_on',
        mode: 'DATE_RANGE',
        dateType: 'DATE',
        from: '2026-08-15',
        before: '2026-08-22',
      },
    ]);
  });

  it('applies published filters while sorting by a typed field', async () => {
    const { service } = fixture();
    await create(service, admin, '低分重点', employee.memberId, {
      score: 12,
      is_vip: true,
    });
    await create(service, admin, '高分普通', employee.memberId, {
      score: 88,
      is_vip: false,
    });
    await create(service, admin, '高分重点', employee.memberId, {
      score: 90,
      is_vip: true,
    });

    const page = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      filters: '{"is_vip":true}',
      sort: 'score',
      direction: 'desc',
    });

    expect(page.items.map((record) => record.title)).toEqual([
      '高分重点',
      '低分重点',
    ]);
  });

  it('sorts records by a visible published number field', async () => {
    const { service } = fixture();
    await create(service, admin, '低分', employee.memberId, { score: 12 });
    await create(service, admin, '高分', employee.memberId, { score: 88 });

    const page = await service.list(admin, 'leads', {
      page: 1,
      limit: 20,
      sort: 'score',
      direction: 'desc',
    });

    expect(page.items.map((record) => record.title)).toEqual(['高分', '低分']);
  });

  it('rejects sorting on a hidden or unsortable field', async () => {
    const { service } = fixture();

    await expect(
      service.list(employee, 'leads', {
        page: 1,
        limit: 20,
        sort: 'secret',
        direction: 'asc',
      }),
    ).rejects.toMatchObject({ code: 'RECORD_SORT_INVALID' });
    await expect(
      service.list(employee, 'leads', {
        page: 1,
        limit: 20,
        sort: 'tags',
        direction: 'asc',
      }),
    ).rejects.toMatchObject({ code: 'RECORD_SORT_INVALID' });
  });

  it('rejects filters on hidden or non-select fields', async () => {
    const { service } = fixture();

    await expect(
      service.list(employee, 'leads', {
        page: 1,
        limit: 20,
        filters: '{"secret":["anything"]}',
        sort: 'updatedAt',
        direction: 'desc',
      }),
    ).rejects.toMatchObject({ code: 'RECORD_FILTER_INVALID' });
    await expect(
      service.list(employee, 'leads', {
        page: 1,
        limit: 20,
        filters: '{"name":["甲线索"]}',
        sort: 'updatedAt',
        direction: 'desc',
      }),
    ).rejects.toMatchObject({ code: 'RECORD_FILTER_INVALID' });
  });

  it('normalizes writes, hides response fields, and retains server values in audit', async () => {
    const { service, store } = fixture();
    const created = await create(service, admin, '张三', employee.memberId, {
      email: 'USER@EXAMPLE.COM',
      secret: '仅管理员可见',
    });
    expect(created.values).toEqual({
      name: '张三',
      email: 'user@example.com',
      secret: '仅管理员可见',
    });

    const visible = await service.detail(employee, 'leads', created.id);
    expect(visible.values).toEqual({ name: '张三', email: 'user@example.com' });
    const updated = await service.update(
      employee,
      'leads',
      created.id,
      { version: created.version, values: { name: '张三（更新）' } },
      meta,
    );
    expect(updated.values).toEqual({
      name: '张三（更新）',
      email: 'user@example.com',
    });
    const updateAudit = store.audits.find(
      (event) => event.action === 'record.updated',
    );
    expect(updateAudit?.after).toMatchObject({
      values: {
        name: '张三（更新）',
        email: 'user@example.com',
        secret: '仅管理员可见',
      },
    });
  });

  it('batch-updates selected records and reports per-row failures', async () => {
    const { service } = fixture();
    const first = await create(service, employee, '甲线索');
    const second = await create(service, employee, '乙线索');
    const foreign = await create(service, admin, '别人的线索', otherMemberId);

    const result = await service.batchUpdate(
      employee,
      'leads',
      {
        items: [
          { recordId: first.id, version: first.version },
          { recordId: second.id, version: second.version + 1 },
          { recordId: foreign.id, version: foreign.version },
        ],
        values: { lead_status: 'following' },
      },
      meta,
    );

    expect(result.updated).toBe(1);
    expect(result.failed).toBe(2);
    expect(result.items[0]).toMatchObject({
      recordId: first.id,
      status: 'UPDATED',
    });
    expect(result.items[1]).toMatchObject({
      recordId: second.id,
      status: 'FAILED',
      error: { code: 'RECORD_VERSION_CONFLICT' },
    });
    expect(result.items[2]).toMatchObject({
      recordId: foreign.id,
      status: 'FAILED',
      error: { code: 'RECORD_NOT_FOUND' },
    });
    await expect(
      service.detail(employee, 'leads', first.id),
    ).resolves.toMatchObject({
      values: { lead_status: 'following' },
    });
    await expect(
      service.detail(employee, 'leads', second.id),
    ).resolves.toMatchObject({
      title: '乙线索',
    });
  });

  it('imports mapped rows and reports per-row validation failures', async () => {
    const { service } = fixture();

    const result = await service.importRows(
      employee,
      'leads',
      {
        rows: [
          {
            rowNumber: 2,
            values: { name: '导入甲', email: 'alpha@example.com' },
          },
          {
            rowNumber: 3,
            values: { name: '导入乙', email: 'not-an-email' },
          },
        ],
      },
      meta,
    );

    expect(result.created).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.items[0]).toMatchObject({
      rowNumber: 2,
      status: 'CREATED',
    });
    expect(result.items[1]).toMatchObject({
      rowNumber: 3,
      status: 'FAILED',
      error: { code: 'FIELD_INVALID', fields: ['email'] },
    });
    await expect(
      service.list(employee, 'leads', {
        page: 1,
        limit: 20,
        sort: 'updatedAt',
        direction: 'desc',
      }),
    ).resolves.toMatchObject({
      total: 1,
      items: [expect.objectContaining({ title: '导入甲' })],
    });
  });

  it('never names a hidden required field in an import row failure', async () => {
    const { service, publishedRepository } = fixture();
    const configuration = publishedRepository.record
      .configuration as PublishedObjectSchema;
    const secret = configuration.fields.find(
      (candidate) => candidate.fieldKey === 'secret',
    );
    if (!secret) throw new Error('Expected the secret fixture field');
    secret.required = true;

    const result = await service.importRows(
      employee,
      'leads',
      {
        rows: [
          {
            rowNumber: 2,
            values: { name: '导入甲', email: 'alpha@example.com' },
          },
        ],
      },
      meta,
    );

    // `secret` is HIDDEN for the employee, so a row can never fill it in. It
    // must be created, and no failure body may carry that key.
    expect(
      result.items.flatMap((item) => item.error?.fields ?? []),
    ).not.toContain('secret');
    expect(result).toMatchObject({ created: 1, failed: 0 });
    expect(result.items[0]).toMatchObject({ rowNumber: 2, status: 'CREATED' });
  });

  it('rejects stale updates with 409 without changing the record or auditing a write', async () => {
    const { service, store } = fixture();
    const record = await create(service, employee, '张三');

    const staleUpdate = service.update(
      employee,
      'leads',
      record.id,
      { version: record.version + 1, values: { name: '过期写入' } },
      meta,
    );
    await expect(staleUpdate).rejects.toMatchObject({
      code: 'RECORD_VERSION_CONFLICT',
    });
    await staleUpdate.catch((error: unknown) => {
      expect(error).toBeInstanceOf(ApiException);
      expect((error as ApiException).getStatus()).toBe(409);
    });
    expect(await service.detail(employee, 'leads', record.id)).toMatchObject({
      title: '张三',
      version: record.version,
    });
    expect(
      store.audits.filter((event) => event.action === 'record.updated'),
    ).toHaveLength(0);
  });

  it.each(['HIDDEN', 'READ_ONLY'] as const)(
    'denies updating a %s field without changing the record or auditing a write',
    async (permission) => {
      const { service, store, publishedRepository } = fixture();
      const record = await create(service, admin, '张三', employee.memberId, {
        secret: '原值',
      });
      const configuration = publishedRepository.record
        .configuration as PublishedObjectSchema;
      configuration.employeeAccess.fields.secret = permission;

      await expect(
        service.update(
          employee,
          'leads',
          record.id,
          { version: record.version, values: { secret: '不应写入' } },
          meta,
        ),
      ).rejects.toMatchObject({ code: `FIELD_${permission}` });
      expect(store.records[0]?.values.secret).toBe('原值');
      expect(store.records[0]?.version).toBe(record.version);
      expect(
        store.audits.filter((event) => event.action === 'record.updated'),
      ).toHaveLength(0);
    },
  );

  it('allows only admins to soft delete and never returns deleted records', async () => {
    const { service } = fixture();
    const record = await create(service, admin, '待删除', employee.memberId);

    await expect(
      service.remove(
        employee,
        'leads',
        record.id,
        { version: record.version },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
    await expect(
      service.remove(
        admin,
        'leads',
        record.id,
        { version: record.version },
        meta,
      ),
    ).resolves.toEqual({ accepted: true });
    await expect(
      service.detail(admin, 'leads', record.id),
    ).rejects.toMatchObject({
      code: 'RECORD_NOT_FOUND',
    });
  });

  it('uses RECORD_NOT_FOUND without revealing missing record existence', async () => {
    const { service } = fixture();
    await expect(
      service.detail(employee, 'leads', 'record-missing'),
    ).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
  });

  it('exports the current filter as a UTF-8 BOM CSV of visible columns', async () => {
    const { service } = fixture();
    await create(service, admin, '公开标题', employee.memberId, {
      email: 'alpha@example.com',
      secret: '机密标记',
    });
    await create(service, admin, '另一条', otherMemberId, {
      email: 'beta@example.com',
    });

    const file = await service.exportCsv(
      admin,
      'leads',
      {
        search: 'alpha@',
        sort: 'updatedAt',
        direction: 'desc',
      },
      meta,
    );

    expect(file.fileName).toBe('销售线索.csv');
    expect(file.rowCount).toBe(1);
    expect(file.csv.startsWith('\uFEFF')).toBe(true);
    expect(file.csv).toContain('业务编号,负责人,姓名,邮箱,创建时间,最近更新');
    expect(file.csv).toContain('员工');
    expect(file.csv).toContain('alpha@example.com');
    expect(file.csv).not.toContain('机密标记');
    expect(file.csv).not.toContain('beta@example.com');
  });

  it('exports only the requested visible personal columns', async () => {
    const { service } = fixture();
    await create(service, admin, '公开标题', employee.memberId, {
      email: 'alpha@example.com',
      secret: '机密标记',
    });

    const file = await service.exportCsv(
      employee,
      'leads',
      {
        sort: 'updatedAt',
        direction: 'desc',
        columns: ['email', 'secret'],
      },
      meta,
    );

    expect(file.csv).toContain('业务编号,负责人,邮箱,创建时间,最近更新');
    expect(file.csv).toContain('alpha@example.com');
    expect(file.csv).not.toContain('机密标记');
    expect(file.csv.split('\r\n')[0]).not.toContain('姓名');
  });

  it('withholds a prepared CSV when field access changes before release', async () => {
    const { service, store } = fixture();
    await create(service, admin, '客户', employee.memberId, {
      email: 'alpha@example.com',
    });
    jest.spyOn(store, 'listMemberNames').mockImplementationOnce(() => {
      jest.spyOn(store, 'resolveCurrentObject').mockImplementation((previous) =>
        Promise.resolve({
          ...previous,
          access: {
            ...previous.access,
            fields: { ...previous.access.fields, email: 'HIDDEN' },
          },
        }),
      );
      return Promise.resolve(new Map<string, string>());
    });
    await expect(
      service.exportCsv(
        employee,
        'leads',
        { sort: 'updatedAt', direction: 'desc' },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
    expect(store.audits.some((a) => a.action === 'record.exported')).toBe(
      false,
    );
  });

  it.each([
    { total: 5001, rows: 3, code: 'RECORD_EXPORT_LIMIT' },
    { total: 5000, rows: 5001, code: 'RECORD_EXPORT_LIMIT' },
    { total: 4, rows: 3, code: 'RECORD_VERSION_CONFLICT' },
  ])(
    'rejects an oversized or inconsistent export with count $total and fetched rows $rows',
    async ({ total, rows, code }) => {
      const { service, store } = fixture();
      for (let index = 0; index < 3; index += 1) {
        await create(service, admin, `线索${index}`, employee.memberId);
      }
      store.listRecords = async (query) => {
        const result = await MemoryRecordsStore.prototype.listRecords.call(
          store,
          query,
        );
        return {
          ...result,
          total,
          items: Array.from(
            { length: rows },
            (_, i) => result.items[i % result.items.length],
          ),
        };
      };

      await expect(
        service.exportCsv(
          admin,
          'leads',
          { sort: 'updatedAt', direction: 'desc' },
          meta,
        ),
      ).rejects.toMatchObject({ code });
      expect(store.audits.some((a) => a.action === 'record.exported')).toBe(
        false,
      );
    },
  );

  it('appends a member activity to a visible record without rewriting history', async () => {
    const { service, store } = fixture();
    const record = await create(service, employee, '张三');

    const created = await service.createActivity(
      employee,
      'leads',
      record.id,
      { activityType: 'CALL', content: '  已电话确认需求  ' },
      meta,
    );

    expect(created).toMatchObject({
      activityType: 'CALL',
      content: '已电话确认需求',
      actorMemberId: employee.memberId,
    });
    const page = await service.listActivities(employee, 'leads', record.id, {
      page: 1,
      limit: 20,
    });
    expect(page.total).toBe(1);
    expect(page.items[0].content).toBe('已电话确认需求');
    expect(store.audits.map((event) => event.action)).toContain(
      'record.activity_created',
    );
  });

  it('trims a NOTE, retains it in activity history and records its audit', async () => {
    const { service, store } = fixture();
    const record = await create(service, employee, '张三');
    const note = await service.createActivity(
      employee,
      'leads',
      record.id,
      { activityType: 'NOTE', content: '  下周联系  ' },
      meta,
    );

    expect(note).toMatchObject({
      activityType: 'NOTE',
      content: '下周联系',
      actorMemberId: employee.memberId,
    });
    expect(
      (
        await service.listActivities(employee, 'leads', record.id, {
          page: 1,
          limit: 20,
        })
      ).items,
    ).toContainEqual(note);
    expect(
      store.audits.filter(
        (event) => event.action === 'record.activity_created',
      ),
    ).toMatchObject([
      {
        actorId: employee.userId,
        resourceId: note.id,
        after: {
          recordId: record.id,
          activityType: 'NOTE',
        },
      },
    ]);
  });

  it('accepts exactly 4000 NOTE characters in the unchanged HTTP projection', async () => {
    const { service, store } = fixture();
    const record = await create(service, employee, '张三');
    const note = await service.createActivity(
      employee,
      'leads',
      record.id,
      { activityType: 'NOTE', content: 'x'.repeat(4000) },
      meta,
    );
    expect(note.content).toHaveLength(4000);
    expect(note).not.toHaveProperty('auditId');
    expect(
      store.audits.filter(
        (event) => event.action === 'record.activity_created',
      ),
    ).toHaveLength(1);
  });

  it.each(['   ', 'x'.repeat(4001)])(
    'rejects invalid NOTE content without appending history or an audit',
    async (content) => {
      const { service, store } = fixture();
      const record = await create(service, employee, '张三');
      await expect(
        service.createActivity(
          employee,
          'leads',
          record.id,
          { activityType: 'NOTE', content },
          meta,
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(
        (
          await service.listActivities(employee, 'leads', record.id, {
            page: 1,
            limit: 20,
          })
        ).total,
      ).toBe(0);
      expect(
        store.audits.filter(
          (event) => event.action === 'record.activity_created',
        ),
      ).toHaveLength(0);
    },
  );

  it('hides activities of records the employee cannot read', async () => {
    const { service } = fixture();
    const record = await create(service, admin, '别人的线索', otherMemberId);

    await expect(
      service.listActivities(employee, 'leads', record.id, {
        page: 1,
        limit: 20,
      }),
    ).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
    await expect(
      service.createActivity(
        employee,
        'leads',
        record.id,
        { activityType: 'NOTE', content: '不该写入' },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
  });

  it('requires update access to append an activity', async () => {
    const { service, publishedRepository } = fixture();
    const record = await create(service, admin, '只读线索', employee.memberId);
    const configuration = publishedRepository.record
      .configuration as PublishedObjectSchema;
    configuration.employeeAccess.canUpdate = false;
    configuration.employeeAccess.updateScope = 'NONE';

    await expect(
      service.createActivity(
        employee,
        'leads',
        record.id,
        { activityType: 'NOTE', content: '备注' },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
  });

  it('counts visible records without a value field', async () => {
    const { service } = fixture();
    await create(service, admin, '自己的线索', employee.memberId);
    await create(service, admin, '别人的线索', otherMemberId);

    await expect(
      service.aggregate(employee, 'leads', {
        aggregation: 'COUNT',
        limit: 20,
      }),
    ).resolves.toMatchObject({ value: '1', groups: [] });
  });

  it('requires a visible NUMBER or MONEY field for SUM and AVG', async () => {
    const { service } = fixture();

    await expect(
      service.aggregate(employee, 'leads', {
        aggregation: 'SUM',
        limit: 20,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.aggregate(employee, 'leads', {
        aggregation: 'AVG',
        valueFieldKey: 'name',
        limit: 20,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.aggregate(employee, 'leads', {
        aggregation: 'SUM',
        valueFieldKey: 'secret',
        limit: 20,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('accepts only visible SINGLE_SELECT, MEMBER, or BOOLEAN groupBy fields', async () => {
    const { service } = fixture();

    await expect(
      service.aggregate(employee, 'leads', {
        aggregation: 'COUNT',
        groupByFieldKey: 'name',
        limit: 20,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.aggregate(employee, 'leads', {
        aggregation: 'COUNT',
        groupByFieldKey: 'secret',
        limit: 20,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('fails hidden groupBy and value fields with a generic aggregate-validation error', async () => {
    const { service } = fixture();

    await expect(
      service.aggregate(employee, 'leads', {
        aggregation: 'SUM',
        valueFieldKey: 'secret',
        groupByFieldKey: 'secret',
        limit: 20,
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: '提交内容有误，请检查后重试。',
    });
  });

  it('injects the actor member id for OWN aggregate and fails NONE closed', async () => {
    const { service, store, publishedRepository } = fixture();
    await create(service, admin, '自己的线索', employee.memberId, {
      quote: '10.50',
    });
    await create(service, admin, '别人的线索', otherMemberId, {
      quote: '99.00',
    });

    await expect(
      service.aggregate(employee, 'leads', {
        aggregation: 'SUM',
        valueFieldKey: 'quote',
        limit: 20,
      }),
    ).resolves.toMatchObject({ value: '10.5' });
    expect(store.lastAggregateQuery?.ownerMemberId).toBe(employee.memberId);

    const configuration = publishedRepository.record
      .configuration as PublishedObjectSchema;
    configuration.employeeAccess.readScope = 'NONE';
    configuration.employeeAccess.canRead = false;
    await expect(
      service.aggregate(employee, 'leads', {
        aggregation: 'COUNT',
        limit: 20,
      }),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
  });

  it('caps grouped aggregate results at 20', async () => {
    const { service } = fixture();

    await expect(
      service.aggregate(employee, 'leads', {
        aggregation: 'COUNT',
        groupByFieldKey: 'lead_status',
        limit: 21,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('projects group labels for select, member, boolean, and empty values', async () => {
    const { service } = fixture();
    await create(service, admin, '待联系', employee.memberId, {
      lead_status: 'new',
      assignee: employee.memberId,
      is_vip: true,
    });
    await create(service, admin, '未填写', employee.memberId, {
      lead_status: null,
      assignee: null,
      is_vip: false,
    });

    for (const [groupByFieldKey, labels] of [
      ['lead_status', ['待联系', '未填写']],
      ['assignee', ['员工', '未填写']],
      ['is_vip', ['true', 'false']],
    ] as const) {
      const result = await service.aggregate(employee, 'leads', {
        aggregation: 'COUNT',
        groupByFieldKey,
        limit: 20,
      });
      for (const key of labels)
        expect(result.groups).toContainEqual(
          expect.objectContaining({ key, count: 1 }),
        );
    }
  });
});

describe('aggregate transaction permission refresh', () => {
  it.each(['quote', 'is_vip'])(
    'rejects field %s revoked between preflight and actual transaction',
    async (fieldKey) => {
      const { service, store } = fixture();
      jest.spyOn(store, 'resolveCurrentObject').mockImplementation((previous) =>
        Promise.resolve({
          ...previous,
          access: {
            ...previous.access,
            fields: { ...previous.access.fields, [fieldKey]: 'HIDDEN' },
          },
          visibleSchema: {
            ...previous.visibleSchema,
            fields: previous.visibleSchema.fields.filter(
              (field) => field.fieldKey !== fieldKey,
            ),
          },
        }),
      );
      await expect(
        service.aggregate(employee, 'leads', {
          aggregation: fieldKey === 'quote' ? 'SUM' : 'COUNT',
          ...(fieldKey === 'quote'
            ? { valueFieldKey: fieldKey }
            : { groupByFieldKey: fieldKey }),
          limit: 20,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    },
  );
});

describe('GROUP list, aggregate, export and membership changes', () => {
  const query = {
    page: 1,
    limit: 20,
    sort: 'recordNo',
    direction: 'asc' as const,
  };
  async function teamFixture() {
    const f = fixture();
    const mine = await create(f.service, employee, '组长记录');
    const teammate = await create(f.service, admin, '组员记录', otherMemberId);
    await create(f.service, admin, '其他组记录', admin.memberId);
    await create(f.service, admin, '未分配记录');
    f.publishedRepository.record.memberOverride = {
      canCreate: true,
      canRead: true,
      canUpdate: true,
      canDelete: false,
      readScope: 'GROUP',
      updateScope: 'OWN',
    };
    f.publishedRepository.record.groupOwnerMemberIds = [
      employee.memberId,
      otherMemberId,
    ];
    return { ...f, mine, teammate };
  }
  async function fieldsFixture() {
    const f = await teamFixture();
    f.publishedRepository.record.memberId = employee.memberId;
    f.publishedRepository.record.memberOverride!.groupFieldAccess = {
      email: 'HIDDEN',
      lead_status: 'EDIT',
    };
    await f.service.update(
      admin,
      'leads',
      f.mine.id,
      { version: 1, values: { email: 'mine@example.com' } },
      meta,
    );
    await f.service.update(
      admin,
      'leads',
      f.teammate.id,
      { version: 1, values: { email: 'peer@example.com' } },
      meta,
    );
    return f;
  }
  it('does not use hidden peer fields for import matching', async () => {
    const { service } = await fieldsFixture();
    await expect(
      service.importRows(
        employee,
        'leads',
        {
          dryRun: true,
          matchFields: ['email'],
          rows: [
            {
              rowNumber: 1,
              values: { name: 'import probe', email: 'peer@example.com' },
            },
          ],
        },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'RECORD_IMPORT_INVALID' });
  });
  it('explicit peer EDIT works with NONE while own records and non-field writes remain denied', async () => {
    const { service, publishedRepository, mine, teammate } =
      await fieldsFixture();
    publishedRepository.record.memberOverride!.updateScope = 'NONE';
    expect(
      (
        await service.update(
          employee,
          'leads',
          teammate.id,
          { version: 2, values: { lead_status: 'following' } },
          meta,
        )
      ).values.lead_status,
    ).toBe('following');
    await expect(
      service.update(
        employee,
        'leads',
        mine.id,
        { version: 2, values: { name: 'blocked' } },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
    publishedRepository.record.memberOverride!.canUpdate = false;
    await expect(
      service.update(
        employee,
        'leads',
        teammate.id,
        { version: 3, values: { lead_status: 'new' } },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
  });
  it('can read peer records when only the own title is hidden', async () => {
    const { service, publishedRepository, mine, teammate } =
      await fieldsFixture();
    publishedRepository.record.memberFieldOverrides = { name: 'HIDDEN' };
    publishedRepository.record.memberOverride!.groupFieldAccess = {
      name: 'READ_ONLY',
    };
    expect(
      (await service.list(employee, 'leads', query)).items.map((r) => r.id),
    ).toEqual([teammate.id]);
    await expect(
      service.detail(employee, 'leads', mine.id),
    ).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
  });
  it('does not recover hidden own titles through mine scope or block readable peers with pool counters', async () => {
    const { service, publishedRepository, teammate } = await fieldsFixture();
    publishedRepository.record.memberFieldOverrides = { name: 'HIDDEN' };
    publishedRepository.record.memberOverride!.groupFieldAccess = {
      name: 'READ_ONLY',
    };
    expect(
      (await service.list(employee, 'leads', { ...query, scope: 'mine' }))
        .items,
    ).toEqual([]);
    publishedRepository.record.poolEnabled = true;
    const page = await service.list(employee, 'leads', query);
    expect(page.items.map((row) => row.id)).toEqual([teammate.id]);
    expect(page.poolCounts?.LEAD_POOL).toBe(0);
    expect(page.poolCounts?.CUSTOMER_POOL).toBe(0);
    await expect(
      service.list(employee, 'leads', { ...query, scope: 'pool' }),
    ).rejects.toMatchObject({ code: 'OBJECT_ACTION_FORBIDDEN' });
  });
  it('applies the same public-pool eligibility to saved views and direct reads while preserving peer stages', async () => {
    const { store, publishedRepository, teammate, service } =
      await fieldsFixture();
    const record = publishedRepository.record;
    record.poolEnabled = true;
    record.memberFieldOverrides = { name: 'HIDDEN' };
    record.memberOverride!.groupFieldAccess = { name: 'READ_ONLY' };
    const resolved = resolvePublishedObjectRecord(record, employee.role);
    expect(resolved.access).toMatchObject({
      readScope: 'GROUP',
      ownTitleHidden: true,
      groupTitleHidden: false,
    });
    const settings = (queryOptions: Record<string, string>) =>
      resolveViewSettings(
        {
          filterRule: emptyRecordViewRule,
          queryOptions,
          sort: null,
          columnFieldKeys: ['recordNo'],
          columnWidths: {},
        },
        resolved,
        employee,
        (id) => store.memberExists(id),
      );
    const forbidden = { status: 403, code: 'OBJECT_ACTION_FORBIDDEN' };
    const invalid = { status: 400, code: 'VALIDATION_FAILED' };
    await expect(
      resolveListOwner(employee, resolved, store, undefined, 'pool'),
    ).rejects.toMatchObject(forbidden);
    await expect(settings({ scope: 'pool' })).rejects.toMatchObject(invalid);
    for (const poolStage of ['LEAD_POOL', 'CUSTOMER_POOL'] as const) {
      await expect(settings({ poolStage })).rejects.toMatchObject(invalid);
      await expect(
        resolveRecordReadPredicate(
          employee,
          resolved,
          store,
          { poolStage },
          new Date(),
        ),
      ).rejects.toMatchObject(forbidden);
    }
    for (const poolStage of [
      'PENDING_CONTACT',
      'FOLLOWING',
      'PROTECTED',
      'LEGACY',
    ] as const) {
      await expect(settings({ poolStage })).resolves.toMatchObject({
        queryOptions: { poolStage },
      });
      await expect(
        resolveRecordReadPredicate(
          employee,
          resolved,
          store,
          { poolStage },
          new Date(),
        ),
      ).resolves.toMatchObject({ poolStage, ownerMemberId: otherMemberId });
    }
    await expect(
      service.detail(employee, 'leads', teammate.id),
    ).resolves.toMatchObject({ id: teammate.id });
  });
  it('projects each row and CSV with its own field permissions', async () => {
    const { service, mine, teammate } = await fieldsFixture();
    const page = await service.list(employee, 'leads', query);
    expect(page.items.find((r) => r.id === mine.id)?.values.email).toBe(
      'mine@example.com',
    );
    expect(
      page.items.find((r) => r.id === teammate.id)?.values,
    ).not.toHaveProperty('email');
    expect(
      (await service.detail(employee, 'leads', teammate.id)).fieldAccess?.email,
    ).toBe('HIDDEN');
    const csv = await service.exportCsv(employee, 'leads', query, meta);
    expect(csv.csv).toContain('mine@example.com');
    expect(csv.csv).not.toContain('peer@example.com');
  });
  it('grants only explicitly editable peer values under OWN update scope', async () => {
    const { service, teammate, store } = await fieldsFixture();
    const changed = await service.update(
      employee,
      'leads',
      teammate.id,
      { version: 2, values: { lead_status: 'following' } },
      meta,
    );
    expect(changed.values.lead_status).toBe('following');
    await expect(
      service.update(
        employee,
        'leads',
        teammate.id,
        {
          version: 3,
          values: { lead_status: 'new', email: 'bad@example.com' },
        },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'FIELD_HIDDEN' });
    expect(
      store.records.find((r) => r.id === teammate.id)?.values.lead_status,
    ).toBe('following');
    await expect(
      service.update(
        employee,
        'leads',
        teammate.id,
        { version: 3, ownerMemberId: employee.memberId },
        meta,
      ),
    ).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
  });
  it('rejects queries over fields hidden in either scope and excludes hidden-title peers', async () => {
    const { service, publishedRepository, mine, teammate } =
      await fieldsFixture();
    await expect(
      service.list(employee, 'leads', {
        ...query,
        filters: JSON.stringify({ email: { contains: 'peer' } }),
      }),
    ).rejects.toBeDefined();
    await expect(
      service.list(employee, 'leads', { ...query, sort: 'email' }),
    ).rejects.toBeDefined();
    publishedRepository.record.memberOverride!.groupFieldAccess = {
      lead_status: 'HIDDEN',
    };
    await expect(
      service.list(employee, 'leads', { ...query, groupField: 'lead_status' }),
    ).rejects.toMatchObject({ code: 'RECORD_FILTER_INVALID' });
    publishedRepository.record.memberOverride!.groupFieldAccess = {
      name: 'HIDDEN',
    };
    expect(
      (await service.list(employee, 'leads', query)).items.map((r) => r.id),
    ).toEqual([mine.id]);
    await expect(
      service.detail(employee, 'leads', teammate.id),
    ).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
  });
  it('returns only current group owners through list, search, aggregate and export', async () => {
    const { service, mine, teammate } = await teamFixture();
    const page = await service.list(employee, 'leads', query);
    expect(page.items.map((item) => item.id)).toEqual([mine.id, teammate.id]);
    expect(page.total).toBe(2);
    const searched = await service.list(employee, 'leads', {
      ...query,
      search: '组员',
    });
    expect(searched.items.map((item) => item.id)).toEqual([teammate.id]);
    expect(
      await service.aggregate(employee, 'leads', {
        aggregation: 'COUNT',
        limit: 10,
      }),
    ).toMatchObject({ value: '2' });
    const file = await service.exportCsv(employee, 'leads', query, meta);
    expect(file.rowCount).toBe(2);
    expect(file.csv).toContain('组员记录');
    expect(file.csv).not.toContain('其他组记录');
    expect(file.csv).not.toContain('未分配记录');
  });
  it('removes a moved member immediately without touching any records', async () => {
    const { service, store, publishedRepository, mine, teammate } =
      await teamFixture();
    const before = structuredClone(store.records);
    publishedRepository.record.groupOwnerMemberIds = [employee.memberId];
    expect(
      (await service.list(employee, 'leads', query)).items.map(
        (item) => item.id,
      ),
    ).toEqual([mine.id]);
    await expect(
      service.detail(employee, 'leads', teammate.id),
    ).rejects.toMatchObject({ code: 'RECORD_NOT_FOUND' });
    expect(store.records).toEqual(before);
  });
  it('falls back to own records after leadership is removed and denies an empty team', async () => {
    const { service, publishedRepository, mine } = await teamFixture();
    publishedRepository.record.groupOwnerMemberIds = undefined;
    expect(
      (await service.list(employee, 'leads', query)).items.map(
        (item) => item.id,
      ),
    ).toEqual([mine.id]);
    publishedRepository.record.groupOwnerMemberIds = [];
    expect((await service.list(employee, 'leads', query)).items).toEqual([]);
  });
});
