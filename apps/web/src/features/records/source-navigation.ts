const SOURCE_RETURN_FOCUS_KEY = "crm:source-return-focus";

export function markSourceReturnFocus(tenantCode: string, source: unknown): void {
  const path = validatedReturnTo(tenantCode, source);
  if (!path) return;
  try {
    window.sessionStorage.setItem(SOURCE_RETURN_FOCUS_KEY, path);
  } catch {
    // Storage can be blocked; returning to the source must still work.
  }
}

export function consumeSourceReturnFocus(tenantCode: string, source: string): boolean {
  if (!validatedReturnTo(tenantCode, source)) return false;
  try {
    if (window.sessionStorage.getItem(SOURCE_RETURN_FOCUS_KEY) !== source) return false;
    window.sessionStorage.removeItem(SOURCE_RETURN_FOCUS_KEY);
    return true;
  } catch {
    return false;
  }
}

// Accept only known read surfaces; retain the original query encoding and order.
export function validatedReturnTo(tenantCode: string, value: unknown): string | undefined {
  if (typeof value !== "string" || /[\\#\s\x00-\x1f]/.test(value)) return undefined;
  const [path, search = ""] = value.split("?");
  const base = `/workspace/${encodeURIComponent(tenantCode)}`;
  const statistics = path === `${base}/statistics`;
  const followUps = path === `${base}/follow-ups`;
  const dashboard = path.startsWith(`${base}/dashboards/`) &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(path.slice(`${base}/dashboards/`.length));
  if (path !== base && !followUps && !dashboard && !statistics) return undefined;
  if (value.split("?").length > 2) return undefined;
  const params = new URLSearchParams(search);
  const allowed = followUps ? ["status", "page"] : statistics ? ["dashboardCode", "from", "to", "compare"] : ["from", "to"];
  for (const [key, entry] of params) {
    if (!allowed.includes(key) || params.getAll(key).length !== 1) return undefined;
    if (key === "dashboardCode" && !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(entry)) return undefined;
    if (key === "compare" && entry !== "1") return undefined;
    if (key === "status" && !["OPEN", "OVERDUE", "DONE", "CANCELLED"].includes(entry)) return undefined;
    if (key === "page" && (!/^[1-9]\d*$/.test(entry) || !Number.isSafeInteger(Number(entry)))) return undefined;
    if ((key === "from" || key === "to") && !Number.isFinite(Date.parse(entry))) return undefined;
  }
  return value;
}

export function sourceRecordHref(tenantCode: string, objectCode: string, recordId: string, source?: string, followUpId?: string): string {
  const path = `/workspace/${encodeURIComponent(tenantCode)}/objects/${encodeURIComponent(objectCode)}/${encodeURIComponent(recordId)}`;
  const params = new URLSearchParams();
  if (followUpId) params.set("followUp", followUpId);
  const returnTo = validatedReturnTo(tenantCode, source);
  if (returnTo) params.set("returnTo", returnTo);
  return `${path}${params.size ? `?${params}` : ""}`;
}
