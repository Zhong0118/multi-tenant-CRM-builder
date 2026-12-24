import { ApiException } from '../../../common/errors/api.exception';
import type { TenantContext } from '../../../common/tenancy/tenant-context';
import type { ResolvedObjectSchema } from '../../objects/published-object.service';
import {
  projectRecord,
  requireVisibleRecord,
} from '../../records/record-command';
import { queryFields } from '../../records/record-filter';
import { resolveRecordReadPredicate } from '../../records/record-list-query';
import { isPoolPreview } from '../../records/record-visibility';
import type { RecordsStore } from '../../records/records.repository';
import type {
  LinkTelephonyCallDto,
  TelephonyMatchesDto,
  TelephonyPhoneFieldsDto,
} from './telephony.dto';

export function requireManual(
  binding: { enabled: boolean; allowManual: boolean } | null,
) {
  if (!binding?.enabled || !binding.allowManual)
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403, {
      message: '请联系公司管理员为你的坐席开启手动拨号。',
    });
}

/** Both click-to-call and post-call linking must read the current field, never a client snapshot. */
export async function readPhoneTarget(
  store: RecordsStore,
  initial: ResolvedObjectSchema,
  context: TenantContext,
  { recordId, fieldKey, objectCode }: LinkTelephonyCallDto,
  action: 'READ' | 'UPDATE' = 'READ',
) {
  const resolved = await store.resolveCurrentObject(initial);
  const record = projectRecord(
    await requireVisibleRecord(
      store,
      resolved,
      context,
      recordId,
      action,
      true,
    ),
    resolved,
  );
  const field = resolved.schema.fields.find(
    (entry) => entry.fieldKey === fieldKey,
  );
  if (
    !field ||
    !['PHONE', 'TEXT'].includes(field.type) ||
    isPoolPreview(context, record) ||
    !Object.hasOwn(record.values, fieldKey)
  )
    throw new ApiException('FIELD_HIDDEN', 403);
  return {
    objectId: resolved.schema.object.id,
    objectCode,
    recordId,
    fieldKey,
    value: record.values[fieldKey],
  };
}

export function requireConfigured(
  settings: TelephonyPhoneFieldsDto[],
  target: LinkTelephonyCallDto,
) {
  if (
    !settings.some(
      (entry) =>
        entry.objectCode === target.objectCode &&
        entry.fieldKeys.includes(target.fieldKey),
    )
  )
    throw new ApiException('FIELD_HIDDEN', 403);
}

export async function matchPhoneRecords(
  store: RecordsStore,
  initial: ResolvedObjectSchema,
  context: TenantContext,
  { objectCode, fieldKeys }: TelephonyPhoneFieldsDto,
  phone: string,
  limit: number,
): Promise<TelephonyMatchesDto> {
  const resolved = await store.resolveCurrentObject(initial);
  const keys = queryFields(resolved)
    .filter(
      (field) =>
        fieldKeys.includes(field.fieldKey) &&
        ['PHONE', 'TEXT'].includes(field.type),
    )
    .map((field) => field.fieldKey);
  if (
    !keys.length ||
    !resolved.access.canRead ||
    resolved.access.readScope === 'NONE'
  )
    return { items: [], createTargets: [] };
  const createTargets = resolved.access.canCreate
    ? resolved.visibleSchema.fields
        .filter(
          (field) => keys.includes(field.fieldKey) && field.access === 'EDIT',
        )
        .map((field) => ({
          objectCode,
          objectName: resolved.schema.object.name,
          fieldKey: field.fieldKey,
          fieldLabel: field.label,
        }))
    : [];
  if (limit === 0) return { items: [], createTargets };
  const scope = await resolveRecordReadPredicate(
    context,
    resolved,
    store,
    {},
    new Date(),
  );
  const numbers = [phone, '+86' + phone];
  const { items } = await store.listRecords({
    ...scope,
    page: 1,
    limit,
    sort: 'updatedAt',
    direction: 'desc',
    filters: [
      ...scope.filters,
      {
        mode: 'GROUP',
        match: 'any',
        conditions: keys.flatMap((fieldKey) =>
          numbers.map((value) => ({
            mode: 'TEXT_EQUALS' as const,
            fieldKey,
            value,
          })),
        ),
      },
    ],
  });
  return {
    createTargets,
    items: items.flatMap((row) => {
      if (isPoolPreview(context, row)) return [];
      const record = projectRecord(row, resolved);
      const fieldKey = keys.find((key) =>
        numbers.some((value) => value === record.values[key]),
      );
      return fieldKey
        ? [
            {
              objectCode,
              objectName: resolved.schema.object.name,
              recordId: record.id,
              recordNo: record.recordNo,
              title: record.title,
              fieldKey,
            },
          ]
        : [];
    }),
  };
}
