"use client";

import type { components, operations } from "@crm/contracts";

import { dataOrThrow } from "@/features/objects/object-api";
import { browserApiClient } from "@/lib/api/browser-client";

type Schemas = components["schemas"];
export type TelephonyCall = Schemas["TelephonyCallResponseDto"];
export type PhoneMatch = Schemas["TelephonyMatchDto"];
export type TelephonyCallPage = Schemas["TelephonyCallPageResponseDto"];
export type TelephonyRuntime = Schemas["TelephonyRuntimeResponseDto"];
export type TelephonySettings = Schemas["TelephonySettingsResponseDto"];
export type TelephonySettingsInput = Schemas["UpdateTelephonySettingsDto"];
export type TelephonyBinding = Schemas["TelephonyBindingResponseDto"];
export type TelephonyBindingInput = Schemas["UpdateTelephonyBindingDto"];
export type CreateTelephonyCall = Schemas["CreateTelephonyCallDto"];
export type CallTotals = Schemas["CallTotalsDto"];
export type TelephonyReportQuery = NonNullable<
  operations["TelephonyController_summary"]["parameters"]["query"]
>;
export type TeamCallQuery = NonNullable<
  operations["TelephonyController_team"]["parameters"]["query"]
>;
export type TelephonySummary = Schemas["TelephonySummaryDto"];
export type TeamCallReport = Schemas["TeamCallReportDto"];
export type TelephonyCallQuery = NonNullable<
  operations["TelephonyController_calls"]["parameters"]["query"]
>;

const BASE = "/api/v1/workspaces/{tenantCode}/telephony" as const;

/** Calls whose outcome is still coming from the supplier. */
export const OPEN_STATUSES = new Set(["REQUESTED", "ACCEPTED", "UNKNOWN"]);

/** Show older open calls consistently while the server's timeout job catches up. */
export function displayCallStatus(
  call: Pick<TelephonyCall, "mode" | "status" | "createdAt">,
  now = Date.now(),
) {
  return call.mode === "YUNSHENG" &&
    OPEN_STATUSES.has(call.status) &&
    now - Date.parse(call.createdAt) >= 5 * 60_000
    ? "UNKNOWN"
    : call.status;
}

export const telephonyApi = {
  settings: async (tenantCode: string) =>
    dataOrThrow(
      await browserApiClient.GET(`${BASE}/settings`, {
        params: { path: { tenantCode } },
      }),
    ),
  updateSettings: async (tenantCode: string, body: TelephonySettingsInput) =>
    dataOrThrow(
      await browserApiClient.PATCH(`${BASE}/settings`, {
        params: { path: { tenantCode } },
        body,
      }),
    ),
  teamSeats: async (tenantCode: string, groupId?: string) =>
    dataOrThrow(
      await browserApiClient.GET(`${BASE}/team/seats`, {
        params: { path: { tenantCode }, query: { groupId } },
      }),
    ),
  members: async (tenantCode: string, groupId?: string) =>
    dataOrThrow(
      await browserApiClient.GET(`${BASE}/members`, {
        params: { path: { tenantCode }, query: { groupId } },
      }),
    ),
  updateMember: async (
    tenantCode: string,
    memberId: string,
    body: TelephonyBindingInput,
  ) =>
    dataOrThrow(
      await browserApiClient.PATCH(`${BASE}/members/{memberId}`, {
        params: { path: { tenantCode, memberId } },
        body,
      }),
    ),
  verifiedPhones: async (tenantCode: string) =>
    dataOrThrow(
      await browserApiClient.GET(`${BASE}/my-seat/verified-phones`, {
        params: { path: { tenantCode } },
      }),
    ),
  syncNote: async (
    tenantCode: string,
    callId: string,
    body: Schemas["SyncCallNoteDto"],
  ) =>
    dataOrThrow(
      await browserApiClient.POST(`${BASE}/calls/{callId}/follow-up`, {
        params: { path: { tenantCode, callId } },
        body,
      }),
    ),
  requestSeatCode: async (
    tenantCode: string,
    body: Schemas["SeatPhoneCodeDto"],
  ) =>
    dataOrThrow(
      await browserApiClient.POST(`${BASE}/my-seat/verification`, {
        params: { path: { tenantCode } },
        body,
      }),
    ),
  changeSeatPhone: async (
    tenantCode: string,
    body: Schemas["ChangeSeatPhoneDto"],
  ) =>
    dataOrThrow(
      await browserApiClient.PATCH(`${BASE}/my-seat/phone`, {
        params: { path: { tenantCode } },
        body,
      }),
    ),
  runtime: async (
    tenantCode: string,
    query: { objectCode?: string; recordId?: string } = {},
  ) =>
    dataOrThrow(
      await browserApiClient.GET(`${BASE}/runtime`, {
        params: { path: { tenantCode }, query },
      }),
    ),
  callCounts: async (
    tenantCode: string,
    objectCode: string,
    recordIds: string[],
  ) =>
    dataOrThrow(
      await browserApiClient.POST(`${BASE}/call-counts`, {
        params: { path: { tenantCode } },
        body: { objectCode, recordIds },
      }),
    ),
  createCall: async (tenantCode: string, body: CreateTelephonyCall) =>
    dataOrThrow(
      await browserApiClient.POST(`${BASE}/calls`, {
        params: { path: { tenantCode } },
        body,
      }),
    ),
  manualCall: async (
    tenantCode: string,
    body: Schemas["ManualTelephonyCallDto"],
  ) =>
    dataOrThrow(
      await browserApiClient.POST(`${BASE}/calls/manual`, {
        params: { path: { tenantCode } },
        body,
      }),
    ),
  matches: async (tenantCode: string, phone: string) =>
    dataOrThrow(
      await browserApiClient.POST(`${BASE}/matches`, {
        params: { path: { tenantCode } },
        body: { phone },
      }),
    ),
  linkCall: async (
    tenantCode: string,
    callId: string,
    body: Schemas["LinkTelephonyCallDto"],
  ) =>
    dataOrThrow(
      await browserApiClient.POST(`${BASE}/calls/{callId}/link`, {
        params: { path: { tenantCode, callId } },
        body,
      }),
    ),
  updateNote: async (
    tenantCode: string,
    callId: string,
    body: Schemas["TelephonyNoteDto"],
  ) =>
    dataOrThrow(
      await browserApiClient.PATCH(`${BASE}/calls/{callId}/note`, {
        params: { path: { tenantCode, callId } },
        body,
      }),
    ),
  closeCall: async (tenantCode: string, callId: string) =>
    dataOrThrow(
      await browserApiClient.POST(`${BASE}/calls/{callId}/close`, {
        params: { path: { tenantCode, callId } },
      }),
    ),
  reconcileCall: async (tenantCode: string, callId: string) =>
    dataOrThrow(
      await browserApiClient.POST(`${BASE}/calls/{callId}/reconcile`, {
        params: { path: { tenantCode, callId } },
      }),
    ),
  periods: async (
    tenantCode: string,
    query: operations["TelephonyController_periods"]["parameters"]["query"],
  ) =>
    dataOrThrow(
      await browserApiClient.GET(`${BASE}/periods`, {
        params: { path: { tenantCode }, query },
      }),
    ),
  exportCalls: async (tenantCode: string, query: TelephonyCallQuery) =>
    dataOrThrow(
      await browserApiClient.GET(`${BASE}/calls/export`, {
        params: { path: { tenantCode }, query },
        parseAs: "blob",
      }),
    ),
  summary: async (tenantCode: string, query: TelephonyReportQuery) =>
    dataOrThrow(
      await browserApiClient.GET(`${BASE}/summary`, {
        params: { path: { tenantCode }, query },
      }),
    ),
  team: async (tenantCode: string, query: TeamCallQuery) =>
    dataOrThrow(
      await browserApiClient.GET(`${BASE}/team`, {
        params: { path: { tenantCode }, query },
      }),
    ),
  calls: async (tenantCode: string, query: TelephonyCallQuery) =>
    dataOrThrow(
      await browserApiClient.GET(`${BASE}/calls`, {
        params: { path: { tenantCode }, query },
      }),
    ),
  call: async (tenantCode: string, callId: string) =>
    dataOrThrow(
      await browserApiClient.GET(`${BASE}/calls/{callId}`, {
        params: { path: { tenantCode, callId } },
      }),
    ),
};
export type TelephonyApi = typeof telephonyApi;

/** "13812345678" → "138 1234 5678", the way people read a mobile number. */
export function formatPhone(phone: string | null | undefined) {
  if (!phone) return "";
  const digits = phone.replace(/^\+86/, "");
  return /^1\d{10}$/.test(digits)
    ? `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7)}`
    : phone;
}

/** Seconds as "1 分 05 秒" / "45 秒". */
export function formatDuration(seconds: number | null | undefined) {
  if (!seconds) return "";
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes
    ? `${minutes} 分 ${String(rest).padStart(2, "0")} 秒`
    : `${rest} 秒`;
}

export const CALL_STATUS: Record<
  string,
  { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" }
> = {
  REQUESTED: { label: "正在提交", tone: "info" },
  ACCEPTED: { label: "已受理", tone: "info" },
  UNKNOWN: { label: "待核实", tone: "warning" },
  CONNECTED: { label: "已接通", tone: "success" },
  NOT_CONNECTED: { label: "未接通", tone: "neutral" },
  ENDED: { label: "已结束", tone: "neutral" },
  FAILED: { label: "线路拒绝", tone: "danger" },
};

/** Why the current member cannot dial, in one short line. */
export const UNAVAILABLE_REASON: Record<string, string> = {
  NOT_ENABLED: "公司未开通电话外呼",
  PLATFORM_NOT_READY: "通话线路暂不可用，请联系管理员",
  MINUTES_EXHAUSTED: "本月通话分钟已用完，请联系管理员",
  MEMBER_NOT_CONFIGURED: "外呼坐席尚未就绪，请联系管理员",
};

/** A value the line can dial: a mainland mobile, optionally with +86. */
export function dialable(value: unknown): value is string {
  return typeof value === "string" && /^(\+86)?1[3-9]\d{9}$/.test(value);
}
