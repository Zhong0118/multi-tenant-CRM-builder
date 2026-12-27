import { isISO8601 } from 'class-validator';
import { ApiException } from '../../common/errors/api.exception';
import { isValidFollowUpTimeZone } from '../follow-ups/follow-up-workbench-time';
import type { ResolvedObjectSchema } from '../objects/published-object.service';
import { queryFields } from './record-filter';
import { selectOptions } from './record-value-engine';

export interface RecordGroupInput {
  groupField?: string;
  groupMonth?: string;
  groupValue?: string;
}

export interface RecordGroupCount {
  key: string | null;
  count: number;
}

export type RecordListGroup =
  | { type: 'SINGLE_SELECT'; fieldKey: string; focus?: string | null }
  | {
      type: 'DATE' | 'DATETIME';
      fieldKey: string;
      month: string;
      timeZone: string;
      focus?: string;
    };

function invalidGroup(): never {
  throw new ApiException('RECORD_FILTER_INVALID', 400, {
    message: '请检查分组字段、月份及所选分组。',
  });
}

/** Counts must be safe for every record in the scope, not just the current page. */
export function resolveListGroup(
  { groupField, groupMonth, groupValue }: RecordGroupInput,
  resolved: ResolvedObjectSchema,
  timeZone: string | null,
): RecordListGroup | undefined {
  if (groupField === undefined) {
    if (groupMonth !== undefined || groupValue !== undefined) invalidGroup();
    return;
  }
  const field = queryFields(resolved).find((f) => f.fieldKey === groupField);
  if (!field) invalidGroup();
  const { fieldKey, type } = field;
  if (type === 'SINGLE_SELECT') {
    if (
      groupMonth !== undefined ||
      (groupValue && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(groupValue))
    )
      invalidGroup();
    return {
      type,
      fieldKey,
      focus: groupValue === '' ? null : groupValue,
    };
  }
  if (
    (type !== 'DATE' && type !== 'DATETIME') ||
    !groupMonth ||
    groupMonth.startsWith('0000') ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(groupMonth) ||
    (groupValue !== undefined &&
      (!groupValue.startsWith(groupMonth + '-') ||
        !/^\d{4}-\d{2}-\d{2}$/.test(groupValue) ||
        !isISO8601(groupValue, { strict: true })))
  )
    invalidGroup();
  if (!isValidFollowUpTimeZone(timeZone)) {
    throw new ApiException('INTERNAL_ERROR', 500, {
      message: '租户时区配置无效，请联系平台管理员。',
    });
  }
  return { type, fieldKey, month: groupMonth, timeZone, focus: groupValue };
}

/** Old options can still occur in visible data. An empty column must be a
 * published option (including inactive options) or the unfilled bucket. */
export function assertEmptyGroup(
  group: RecordListGroup | undefined,
  resolved: ResolvedObjectSchema,
) {
  if (group?.type !== 'SINGLE_SELECT' || !group.focus) return;
  const field = resolved.visibleSchema.fields.find(
    (f) => f.fieldKey === group.fieldKey,
  );
  if (!field || !selectOptions(field).some((o) => o.key === group.focus))
    invalidGroup();
}
