import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import {
  followUpApi,
  type FollowUp,
} from "@/features/follow-ups/follow-up-api";
import { FollowUpPanel } from "@/features/follow-ups/follow-up-panel";
import { recordApi } from "@/features/records/record-api";
import { PhoneDock } from "./call-dialog";
import { PhoneWorkspace } from "./phone-workspace";
import {
  telephonyApi,
  type TelephonyCall,
  type TelephonyRuntime,
} from "./telephony-api";

const first: FollowUp = {
  id: "one",
  recordId: "r1",
  recordTitle: "客户甲",
  objectName: "客户",
  objectCode: "leads",
  assigneeMemberId: "me",
  canManage: true,
  version: 3,
  title: "核对报价",
  dueAt: "2026-11-01T11:00:00Z",
  overdue: true,
  status: "OPEN",
};
const line: TelephonyRuntime = {
  mode: "MOCK",
  available: true,
  enabled: true,
  allowManual: false,
  seat: null,
  reason: null,
  hasHistory: true,
  liveEnabled: false,
  callerPhone: "13911110000",
  openCallId: null,
  fields: [
    { fieldKey: "phone", label: "联系电话" },
    { fieldKey: "backup", label: "备用电话" },
  ],
};
const result: TelephonyCall = {
  id: "call",
  requestId: "request",
  actorName: "陈阳",
  actorMemberId: "me",
  status: "CONNECTED",
  callerPhone: "13911110000",
  calleePhone: "13810000006",
  mode: "MOCK",
  recordTitle: first.recordTitle,
  recordId: first.recordId,
  objectCode: first.objectCode,
  fieldKey: "backup",
  createdAt: first.dueAt,
  beganAt: null,
  endedAt: null,
  durationSeconds: 8,
  failureReason: null,
  recordingUrl: null,
  unlinked: false,
  manual: false,
  note: null,
  canAnnotate: true,
};
afterEach(() => vi.restoreAllMocks());

function setup() {
  const items = [
    { ...first, id: "other", assigneeMemberId: "other" },
    first,
    { ...first, id: "read", canManage: false },
    {
      ...first,
      id: "two",
      recordId: "r2",
      recordTitle: "客户乙",
      title: "复核订单",
    },
  ];
  vi.spyOn(followUpApi, "list").mockResolvedValue({
    items,
    total: 4,
    openCount: 4,
    overdueCount: 4,
    page: 1,
    limit: 20,
  });
  vi.spyOn(followUpApi, "workbench").mockResolvedValue({
    timezone: "Asia/Shanghai",
    counts: { allOpen: 4, overdue: 4, today: 0, upcoming: 0 },
    preview: { overdue: [], today: [], upcoming: [] },
    pendingContacts: { count: 0, items: [] },
  });
  const update = vi
    .spyOn(followUpApi, "update")
    .mockResolvedValue({ ...first, status: "DONE" });
  const detail = vi
    .spyOn(recordApi, "detail")
    .mockImplementation(async (_, __, id) => ({
      id,
      title: id,
      recordNo: id,
      inPublicPool: false,
      version: 1,
      createdAt: first.dueAt,
      updatedAt: first.dueAt,
      ownershipExpiresAt: null,
      values:
        id === "r1" ? { phone: "13810000005", backup: "13810000006" } : {},
    }));
  const runtime = vi.spyOn(telephonyApi, "runtime").mockResolvedValue(line);
  const dial = vi.spyOn(telephonyApi, "createCall").mockResolvedValue(result);
  vi.spyOn(telephonyApi, "call").mockResolvedValue(result);
  vi.spyOn(telephonyApi, "updateNote").mockResolvedValue({
    ...result,
    note: "已报价",
  });
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PhoneWorkspace>
        <FollowUpPanel tenantCode="acme" memberId="me" />
        <PhoneDock tenantCode="acme" />
      </PhoneWorkspace>
    </QueryClientProvider>,
  );
  return { detail, update, dial, runtime };
}

it("loads one eligible task at a time, confirms each call and only completes the original task explicitly", async () => {
  const { detail, update, dial } = setup();
  fireEvent.click(
    await screen.findByRole("button", { name: /连续回访 · 本页 2 项/ }),
  );
  const dock = within(screen.getByLabelText("电话面板"));
  fireEvent.click(await dock.findByRole("radio", { name: /备用电话/ }));
  expect(detail).toHaveBeenCalledTimes(1);
  expect(dial).not.toHaveBeenCalled();
  fireEvent.click(dock.getByRole("button", { name: /呼\s*叫/ }));
  const finish = await dock.findByText("完成待办并继续");
  expect(dial).toHaveBeenCalledWith(
    "acme",
    expect.objectContaining({
      followUpId: "one",
      followUpVersion: 3,
      fieldKey: "backup",
      recordId: "r1",
    }),
  );
  expect(update).not.toHaveBeenCalled();
  fireEvent.change(dock.getByLabelText("通话纪要"), {
    target: { value: "已报价" },
  });
  expect(finish.closest("button")).toBeDisabled();
  fireEvent.click(dock.getByText("保存纪要"));
  await waitFor(() => expect(finish.closest("button")).toBeEnabled());
  fireEvent.click(finish);
  expect(
    await screen.findByText("这条记录没有可拨打的手机号。"),
  ).toBeInTheDocument();
  expect(update).toHaveBeenCalledWith("acme", "one", {
    status: "DONE",
    version: 3,
  });
  expect(detail).toHaveBeenLastCalledWith("acme", "leads", "r2");
  fireEvent.click(screen.getByText("保留待办并结束"));
  expect(update).toHaveBeenCalledTimes(1);
  expect(dial).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText("电话面板")).not.toBeInTheDocument();
});

it("makes moving on the main action when a record has no number, and keeps the task", async () => {
  const { detail, update, dial } = setup();
  const record = await detail.getMockImplementation()!("acme", "leads", "r1");
  detail.mockResolvedValueOnce({ ...record, values: {} });
  const start = await screen.findByRole("button", { name: /连续回访 · 本页/ });
  start.focus();
  fireEvent.click(start);
  const progress = await screen.findByRole("progressbar", {
    name: "回访进度",
  });
  expect(progress).toHaveAttribute("value", "1");
  fireEvent.click(await screen.findByRole("button", { name: "跳过，看下一条" }));
  await waitFor(() =>
    expect(detail).toHaveBeenLastCalledWith("acme", "leads", "r2"),
  );
  expect(screen.getByRole("progressbar")).toHaveAttribute("value", "2");
  fireEvent.click(await screen.findByText("保留待办并结束"));
  expect(update).not.toHaveBeenCalled();
  expect(dial).not.toHaveBeenCalled();
});

it("does not settle a task from a pre-existing call or after losing record access", async () => {
  const { detail, update, dial, runtime } = setup();
  runtime.mockResolvedValue({
    ...line,
    fields: [{ ...line.fields[0], openCallId: result.id }],
  });
  fireEvent.click(
    await screen.findByRole("button", { name: /连续回访 · 本页/ }),
  );
  expect(await screen.findByLabelText("通话纪要")).toBeInTheDocument();
  expect(screen.queryByText("完成待办并继续")).not.toBeInTheDocument();
  detail.mockRejectedValueOnce({
    code: "FORBIDDEN",
    message: "无权查看",
    requestId: "id",
    status: 403,
  });
  fireEvent.click(screen.getByText("跳过并保留"));
  expect(await screen.findByText("无权查看")).toBeInTheDocument();
  fireEvent.click(screen.getByText("保留待办并结束"));
  expect(update).not.toHaveBeenCalled();
  expect(dial).not.toHaveBeenCalled();
});
