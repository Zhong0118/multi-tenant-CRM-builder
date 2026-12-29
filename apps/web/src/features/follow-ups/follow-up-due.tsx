import { describeDue } from "@/lib/format/due";

import rows from "./follow-up-rows.module.css";

/**
 * When a row is due. An overdue item also says which day it was due, a later
 * one its date beside the weekday. Settled items keep the original date.
 */
export function FollowUpDue({
  dueAt,
  timeZone,
  now,
  settled = false,
}: {
  dueAt: string;
  /** Unknown until the company's time zone has loaded. */
  timeZone?: string;
  now: number;
  settled?: boolean;
}) {
  if (!timeZone)
    return (
      <time dateTime={dueAt} className={rows.due}>
        <span>
          {new Date(dueAt).toLocaleString("zh-CN", { timeZone: "UTC" })} UTC
        </span>
      </time>
    );
  const due = describeDue(dueAt, timeZone, settled ? 0 : now);
  if (settled)
    return (
      <time dateTime={dueAt} title={due.full} className={rows.due}>
        <span>原定 {due.full.replace(/（.*）$/, "")}</span>
      </time>
    );
  const date = formatTenantDue(dueAt, timeZone);
  return (
    <time
      dateTime={dueAt}
      title={due.full}
      className={rows.due}
      data-tone={due.tone}
    >
      {/今天|明天/.test(due.label) ? null : (
        <span className={rows.dueDate}>
          {due.overdue ? date : date.slice(0, 5)}
        </span>
      )}
      <span>{due.label}</span>
    </time>
  );
}

/**
 * Due times are rendered in the tenant's timezone, never the browser's: the
 * buckets were computed on the tenant calendar, so a locally-formatted time
 * could contradict the section it appears in.
 */
function formatTenantDue(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}
