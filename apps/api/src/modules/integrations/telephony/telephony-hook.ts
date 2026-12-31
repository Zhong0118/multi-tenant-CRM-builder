import { ApiException } from '../../../common/errors/api.exception';

// Node 24 exposes the original JSON token. A 19-digit binding can already
// be rounded by the time an ordinary JSON.parse returns a JS number.
export function reviveTelephonyId(
  key: string,
  value: unknown,
  context?: { source?: string },
): unknown {
  if (
    (key === 'bindId' || key === 'id') &&
    typeof value === 'number' &&
    context?.source &&
    /^\d+$/.test(context.source)
  )
    return context.source;
  return value;
}

export function parseSupplierTime(
  value?: string,
  field: 'startTime' | 'endTime' = 'startTime',
): Date | null {
  if (!value) return null;
  // Supplier's timezone-free examples are China local time; do not use the server timezone.
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(value)
    ? value.replace(' ', 'T') + '+08:00'
    : value;
  const date = new Date(normalized);
  if (
    !Number.isFinite(date.getTime()) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      normalized,
    )
  )
    throw new ApiException('VALIDATION_FAILED', 400, {
      fieldErrors: { [field]: ['INVALID_TIME'] },
    });
  return date;
}
