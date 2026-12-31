export const LAST_CALL_STATUSES = [
  'NEVER_DIALED',
  'CONNECTED',
  'NOT_CONNECTED',
  'PENDING',
  'FAILED',
] as const;
export const CALL_STATUS_FILTERS = [
  ...LAST_CALL_STATUSES,
  'NEVER_CONNECTED',
] as const;
export type LastCallStatus = (typeof LAST_CALL_STATUSES)[number];
export type CallStatusFilter = (typeof CALL_STATUS_FILTERS)[number];

export interface RecordCallSummary {
  lastCallStatus: LastCallStatus;
  lastCallAt: string | null;
}
