import { createHash } from 'node:crypto';
import { ApiException } from '../../common/errors/api.exception';
import {
  assertRecordMutation,
  createRecordCommand,
  projectRecord,
  type CreateRecordCommandInput,
} from './record-command';
import { resolveListOwner } from './record-list-query';
import type { ImportDuplicateQuery } from './records.repository';
import type {
  RecordImportResponse,
  RecordImportResultItem,
  RecordImportRowInput,
} from './records.service';

type Candidate = ImportDuplicateQuery['rows'][number];
type Pending = { row: RecordImportRowInput; key?: string };

function failure(rowNumber: number, error: unknown): RecordImportResultItem {
  if (!(error instanceof ApiException)) throw error;
  return {
    rowNumber,
    status: 'FAILED',
    error: {
      code: error.code,
      message: error.message,
      fields: Object.keys(error.fieldErrors),
    },
  };
}

// Called inside the tenant transaction after authorization and placement.
// The ledger and database matches must be read after the corresponding locks.
export async function runRecordImport(
  command: Omit<CreateRecordCommandInput, 'values'>,
  input: {
    rows: RecordImportRowInput[];
    batchId?: string;
    verifyReplay?: boolean;
    dryRun?: boolean;
    matchFields?: string[];
  },
): Promise<RecordImportResponse> {
  const { store, context, resolved } = command;
  const { rows, batchId, dryRun } = input;
  const objectId = resolved.schema.object.id;
  const fields = [...(input.matchFields ?? [])].sort();
  // The import ledger stores source row numbers as PostgreSQL INTEGER.
  const rowNumbers = rows.map((row) => row.rowNumber);
  if (
    new Set(rowNumbers).size !== rows.length ||
    rowNumbers.some((n) => n > 2_147_483_647)
  ) {
    throw new ApiException('RECORD_IMPORT_INVALID', 400);
  }
  const ownerMemberId = fields.length
    ? await resolveListOwner(context, resolved, store, undefined)
    : undefined;
  if (!dryRun) {
    if (fields.length) await store.lockImportMatching(objectId);
    if (batchId) await store.lockImportBatch(objectId, batchId);
  }
  const hashes = batchId
    ? new Map(
        rows.map(({ rowNumber, values }) => [
          rowNumber,
          inputHash({
            values,
            owner: command.ownerMemberId ?? null,
            pool: command.inPublicPool ?? false,
            fields,
          }),
        ]),
      )
    : undefined;
  const imported = batchId
    ? await store.findImportedRows(
        objectId,
        batchId,
        rowNumbers,
        input.verifyReplay ? hashes : undefined,
      )
    : undefined;
  const candidates = new Map<string, Candidate>();
  const planned: (RecordImportResultItem | Pending)[] = [];
  for (const row of rows) {
    const { rowNumber } = row;
    if (imported?.has(rowNumber)) {
      planned.push({ rowNumber, status: 'SKIPPED', reason: '该行已导入。' });
      continue;
    }
    try {
      const normalized = await assertRecordMutation({
        mode: 'CREATE',
        resolved,
        submitted: row.values,
        memberExists: (id) => store.memberExists(id),
      });
      if (!fields.length) {
        planned.push({ row });
        continue;
      }
      const values: Candidate['values'] = {};
      for (const field of fields) {
        const value = normalized.values[field];
        if (value === null || value === undefined || value === '') {
          throw new ApiException('FIELD_REQUIRED', 400, {
            fieldErrors: { [field]: ['查重字段不能为空。'] },
          });
        }
        values[field] = value as string | number | boolean;
      }
      const key = JSON.stringify(fields.map((field) => [field, values[field]]));
      if (!candidates.has(key)) candidates.set(key, { rowNumber, values });
      planned.push({ row, key });
    } catch (error) {
      planned.push(failure(rowNumber, error));
    }
  }
  // Match each distinct normalized tuple once. Only a successful create may
  // suppress later rows in the same file. Preview never writes a ledger entry.
  const known = new Map<string, string | null>();
  if (candidates.size) {
    const matches = await store.findImportDuplicates({
      objectId,
      ownerMemberId,
      fields,
      rows: [...candidates.values()],
    });
    for (const [key, candidate] of candidates) {
      const id = matches.get(candidate.rowNumber);
      if (id) known.set(key, id);
    }
  }
  const items: RecordImportResultItem[] = [];
  for (const entry of planned) {
    if ('status' in entry) {
      items.push(entry);
      continue;
    }
    const { row, key } = entry;
    const { rowNumber } = row;
    const duplicateId = key ? known.get(key) : undefined;
    if (duplicateId !== undefined) {
      if (!dryRun && batchId && duplicateId)
        await store.saveImportedRecordId(
          objectId,
          batchId,
          rowNumber,
          duplicateId,
          hashes?.get(rowNumber),
        );
      items.push({
        rowNumber,
        status: 'SKIPPED',
        reason: '查重字段与已有记录或文件内其他行重复。',
      });
      continue;
    }
    if (dryRun) {
      if (key) known.set(key, null);
      items.push({
        rowNumber,
        status: 'READY',
        ...(key
          ? { matchKey: createHash('sha256').update(key).digest('hex') }
          : {}),
      });
      continue;
    }
    try {
      const record = await createRecordCommand({
        ...command,
        values: row.values,
      });
      if (batchId)
        await store.saveImportedRecordId(
          objectId,
          batchId,
          rowNumber,
          record.id,
          hashes?.get(rowNumber),
        );
      if (key) known.set(key, record.id);
      items.push({
        rowNumber,
        status: 'CREATED',
        record: projectRecord(record, resolved),
      });
    } catch (error) {
      items.push(failure(rowNumber, error));
    }
  }
  return {
    skipped: items.filter((item) => item.status === 'SKIPPED').length,
    created: items.filter((item) => item.status === 'CREATED').length,
    failed: items.filter((item) => item.status === 'FAILED').length,
    items,
  };
}

// Keys may change order after JSONB persistence. Keep array order significant.
export function inputHash(value: unknown) {
  return createHash('sha256')
    .update(
      JSON.stringify(value, (_, v: unknown): unknown =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(
              Object.entries(v).sort(([a], [b]) =>
                a < b ? -1 : a > b ? 1 : 0,
              ),
            )
          : v,
      ),
    )
    .digest('hex');
}
