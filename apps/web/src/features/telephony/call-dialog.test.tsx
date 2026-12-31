import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { recordPoolApi } from "@/features/records/record-pool-api";
import { useRecordCalling } from "./use-record-calling";
import type { RecordSummary } from "@/features/objects/object-types";
import { followUpApi } from "@/features/follow-ups/follow-up-api";
import { extractNumbers } from "./manual-number";
import { PhoneWorkspace, useWorkspacePhone } from "./phone-workspace";
import { CallDialog, PhoneDock, type CallTarget } from "./call-dialog";
import {
  dialable,
  formatDuration,
  formatPhone,
  telephonyApi,
  type TelephonyCall,
  type TelephonyRuntime,
  UNAVAILABLE_REASON,
} from "./telephony-api";
import { CallInsights } from "./call-insights";
import { CallsPage } from "./calls-page";
import { RecordCallsPanel } from "./record-calls-panel";
import { serviceStatus } from "./telephony-settings";

const runtime: TelephonyRuntime = {
  enabled: true,
  allowManual: false,
  seat: null,
  hasHistory: false,
  available: true,
  reason: null,
  mode: "YUNSHENG",
  liveEnabled: true,
  callerPhone: "13900001005",
  openCallId: null,
  fields: [
    { fieldKey: "phone", label: "联系电话" },
    { fieldKey: "backup", label: "备用电话" },
  ],
};
const target: CallTarget = {
  objectCode: "leads",
  recordId: "11111111-1111-4111-8111-111111111111",
  recordTitle: "华东客户",
  values: { phone: "13810000005", backup: "+8613810000006" },
  fieldKey: "backup",
};
const call = (overrides: Partial<TelephonyCall> = {}): TelephonyCall => ({
  id: "22222222-2222-4222-8222-222222222222",
  requestId: "r",
  actorMemberId: "m",
  canAnnotate: true,
  unlinked: false,
  manual: false,
  note: null,
  actorName: "孙悦",
  mode: "YUNSHENG",
  status: "ACCEPTED",
  callerPhone: "13900001005",
  calleePhone: "13810000006",
  objectCode: "leads",
  recordId: target.recordId,
  recordTitle: "华东客户",
  fieldKey: "backup",
  beganAt: null,
  endedAt: null,
  durationSeconds: null,
  failureReason: null,
  recordingUrl: null,
  createdAt: new Date().toISOString(),
  ...overrides,
});

function show(overrides: Partial<TelephonyRuntime> = {}) {
  vi.spyOn(telephonyApi, "runtime").mockResolvedValue({
    ...runtime,
    ...overrides,
  });
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <CallDialog tenantCode="acme" target={target} onClose={() => {}} />
    </QueryClientProvider>,
  );
}
afterEach(() => vi.restoreAllMocks());

const counters = {
  total: 1,
  connected: 1,
  missed: 0,
  connectedSeconds: 46,
  avgConnectedSeconds: 46,
  billedMinutes: 1,
  requested: 0,
  accepted: 0,
  unknown: 0,
  failed: 0,
  ended: 0,
};
const overview = {
  timezone: "Asia/Shanghai",
  today: counters,
  thisMonth: counters,
  trend: Array.from({ length: 7 }, (_, i) => ({
    ...counters,
    date: "2026-11-0" + (i + 1),
  })),
};

describe("call duration metrics", () => {
  it.each([
    [null, "—"],
    [0, "0 秒"],
    [12, "12 秒"],
    [64.8, "1 分 05 秒"],
  ] as const)(
    "formats average %s separately from total talk time",
    (avgConnectedSeconds, expected) => {
      const today = {
        ...counters,
        connectedSeconds: 3665,
        avgConnectedSeconds,
      };
      render(
        <CallInsights
          data={{
            ...overview,
            today,
            mode: "YUNSHENG",
            totals: counters,
            members: [],
          }}
          status={undefined}
          selectStatus={vi.fn()}
          filtered={false}
          trendKey="trend"
        />,
      );
      const shown = screen
        .getAllByText("今日")
        .map((label) => label.parentElement?.textContent);
      expect(shown).toContain("今日 01:01:05");
      expect(shown).toContain(`今日 ${expected}`);
    },
  );
});

describe("call trend", () => {
  const show = () =>
    render(
      <CallInsights
        data={{ ...overview, mode: "MOCK", totals: counters, members: [] }}
        status={undefined}
        selectStatus={vi.fn()}
        filtered={false}
        trendKey="trend"
      />,
    );
  const toggle = () => screen.getByRole("button", { name: /近 7 天趋势/ });
  afterEach(() => localStorage.clear());

  it("is open on a computer and remembers that a member closed it", () => {
    const first = show();
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("img", { name: "11-07，呼叫总数 1，已接通 1" }),
    ).toBeInTheDocument();
    fireEvent.click(toggle());
    expect(screen.queryAllByRole("img", { name: /呼叫总数/ })).toHaveLength(0);
    first.unmount();
    show();
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("starts closed on a phone", () => {
    const media = vi
      .spyOn(window, "matchMedia")
      .mockReturnValue({ matches: true } as MediaQueryList);
    show();
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    media.mockRestore();
  });
});

describe("manual phone workspace", () => {
  it("separates a supervisor's team results from personal call actions", async () => {
    const totals = counters;
    vi.spyOn(telephonyApi, "runtime").mockResolvedValue({
      ...runtime,
      hasDirectReports: true,
      teamGroups: [{ id: "east", name: "华东" }],
    });
    vi.spyOn(telephonyApi, "summary").mockResolvedValue({
      ...overview,
      mode: "YUNSHENG",
      totals,
      members: [],
    });
    vi.spyOn(telephonyApi, "calls").mockResolvedValue({
      page: 1,
      limit: 20,
      total: 1,
      items: [call()],
    });
    const seats = vi.spyOn(telephonyApi, "teamSeats").mockResolvedValue([
      {
        memberId: "direct",
        displayName: "张岚",
        groupName: "一组",
        maskedPhone: "138****5678",
        enabled: true,
        seatStatus: "READY",
      },
    ]);
    const team = vi.spyOn(telephonyApi, "team").mockResolvedValue({
      ...overview,
      mode: "YUNSHENG",
      totals,
      total: 1,
      members: [
        {
          ...totals,
          memberId: "direct",
          displayName: "张岚",
          since: "2026-11-01T08:00:00Z",
        },
      ],
      items: [
        {
          memberId: "direct",
          status: "CONNECTED",
          createdAt: "2026-11-03T08:00:00Z",
          durationSeconds: 46,
          groupName: "一组",
          billedMinutes: 1,
        },
      ],
    });
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <PhoneWorkspace>
          <CallsPage tenantCode="acme" memberId="m" isAdmin={false} />
        </PhoneWorkspace>
      </QueryClientProvider>,
    );
    expect((await screen.findAllByText("华东客户")).length).toBeGreaterThan(0);
    expect(team).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("团队通话"));
    expect(
      await screen.findByRole("table", { name: "团队外呼明细" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("华东客户")).not.toBeInTheDocument();
    expect(screen.queryByText("回访建议")).not.toBeInTheDocument();
    expect(seats).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByLabelText("按小组筛选"));
    fireEvent.click(await screen.findByText("华东", {
      selector: ".ant-select-item-option-content",
    }));
    await waitFor(() =>
      expect(team).toHaveBeenLastCalledWith(
        "acme",
        expect.objectContaining({ groupId: "east" }),
      ),
    );
    fireEvent.click(await screen.findByText("团队坐席状态（只读）"));
    expect(await screen.findByText("138****5678")).toBeInTheDocument();
    expect(seats).toHaveBeenCalledWith("acme", "east");
    fireEvent.click(screen.getByRole("button", { name: "张岚" }));
    await waitFor(() =>
      expect(team).toHaveBeenLastCalledWith(
        "acme",
        expect.objectContaining({ memberId: "direct", mode: "YUNSHENG" }),
      ),
    );
    fireEvent.click(await screen.findByText("我的通话"));
    expect(await screen.findByText("回访建议")).toBeInTheDocument();
    expect(screen.queryByText("张岚")).not.toBeInTheDocument();
  });

  it("labels mock history even when the current line could not be loaded", async () => {
    vi.spyOn(telephonyApi, "runtime").mockRejectedValue(new Error("offline"));
    vi.spyOn(telephonyApi, "calls").mockResolvedValue({
      items: [],
      page: 1,
      limit: 20,
      total: 0,
    });
    vi.spyOn(telephonyApi, "summary").mockResolvedValue({
      ...overview,
      mode: "YUNSHENG",
      totals: counters,
      members: [],
    });
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CallsPage tenantCode="acme" memberId="m" isAdmin={false} />
      </QueryClientProvider>,
    );
    await screen.findByText("近 7 天趋势");
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "模拟话单" }));
    expect(container).toHaveTextContent("模拟话单");
  });

  it("uses the company date for ranking, switches periods and exports the drilled-down filters", async () => {
    vi.spyOn(telephonyApi, "runtime").mockResolvedValue(runtime);
    vi.spyOn(telephonyApi, "members").mockResolvedValue({ members: [] });
    const member = { ...counters, memberId: "sales", displayName: "林经理" };
    const summary = vi
      .spyOn(telephonyApi, "summary")
      .mockResolvedValue({
        ...overview,
        mode: "YUNSHENG",
        totals: counters,
        members: [member],
      });
    const periods = vi
      .spyOn(telephonyApi, "periods")
      .mockResolvedValue({
        totals: counters,
        items: [{ ...member, period: "2026-11" }],
      });
    const calls = vi
      .spyOn(telephonyApi, "calls")
      .mockResolvedValue({ items: [], page: 1, limit: 20, total: 0 });
    const download = vi
      .spyOn(telephonyApi, "exportCalls")
      .mockResolvedValue(new Blob(["test"]));
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL() {
          return "blob:test";
        }
        static revokeObjectURL() {}
      },
    );
    try {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <PhoneWorkspace>
            <CallsPage tenantCode="acme" memberId="admin" isAdmin />
          </PhoneWorkspace>
        </QueryClientProvider>,
      );
      expect(await screen.findByText("近 7 天趋势")).toBeInTheDocument();
      expect(screen.queryByText("模拟话单")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "更多" }));
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "模拟话单" }),
      );
      await waitFor(() =>
        expect(calls).toHaveBeenLastCalledWith(
          "acme",
          expect.objectContaining({ mode: "MOCK" }),
        ),
      );
      expect(screen.getAllByText("模拟话单")).toHaveLength(2);
      fireEvent.click(screen.getByRole("menuitem", { name: "真实话单" }));
      fireEvent.click(screen.getByText("日/月统计"));
      expect(await screen.findByText("全量合计")).toBeInTheDocument();
      fireEvent.click(screen.getByText("按月"));
      await waitFor(() =>
        expect(periods).toHaveBeenLastCalledWith(
          "acme",
          expect.objectContaining({ granularity: "month" }),
        ),
      );
      fireEvent.click(screen.getByText("外呼排行"));
      fireEvent.click(await screen.findByRole("button", { name: /上\s*周/ }));
      const range = { dateFrom: "2026-10-26", dateTo: "2026-11-01" };
      await waitFor(() =>
        expect(summary).toHaveBeenLastCalledWith(
          "acme",
          expect.objectContaining(range),
        ),
      );
      fireEvent.click(await screen.findByRole("button", { name: /平均时长/ }));
      await waitFor(() =>
        expect(summary).toHaveBeenLastCalledWith(
          "acme",
          expect.objectContaining({
            ...range,
            sortBy: "avgConnectedSeconds",
            order: "desc",
          }),
        ),
      );
      fireEvent.click(await screen.findByRole("button", { name: "林经理" }));
      fireEvent.click(screen.getByText("≥60 秒"));
      const detail = expect.objectContaining({
        ...range,
        memberId: "sales",
        minDurationSeconds: 60,
      });
      await waitFor(() =>
        expect(calls).toHaveBeenLastCalledWith("acme", detail),
      );
      fireEvent.click(screen.getByText("导出 CSV"));
      await waitFor(() => expect(click).toHaveBeenCalledOnce());
      expect(download).toHaveBeenCalledWith("acme", detail);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the rate stable when drilling down and confirms a callback before dialing", async () => {
    vi.spyOn(telephonyApi, "runtime").mockResolvedValue({
      ...runtime,
      allowManual: true,
    });
    vi.spyOn(telephonyApi, "summary").mockResolvedValue({
      ...overview,
      mode: "YUNSHENG",
      totals: {
        total: 5,
        connected: 1,
        missed: 3,
        connectedSeconds: 63,
        avgConnectedSeconds: 63,
        billedMinutes: 2,
        requested: 0,
        accepted: 1,
        unknown: 0,
        failed: 0,
        ended: 0,
      },
      members: [],
    });
    const calls = vi.spyOn(telephonyApi, "calls").mockResolvedValue({
      items: [
        call({
          manual: true,
          unlinked: true,
          recordId: null,
          objectCode: null,
          fieldKey: null,
          recordTitle: null,
          status: "NOT_CONNECTED",
        }),
      ],
      total: 1,
      page: 1,
      limit: 20,
    });
    vi.spyOn(telephonyApi, "matches").mockResolvedValue({
      items: [],
      createTargets: [],
    });
    const dial = vi.spyOn(telephonyApi, "manualCall").mockResolvedValue(call());
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <PhoneWorkspace>
          <CallsPage tenantCode="acme" memberId="m" isAdmin={false} />
          <PhoneDock tenantCode="acme" />
        </PhoneWorkspace>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("25.0%")).toBeInTheDocument();
    expect(screen.queryByText("导出 CSV")).toBeNull();
    expect(screen.queryByText("外呼排行")).toBeNull();
    fireEvent.click(screen.getByText("≥30 秒"));
    await waitFor(() =>
      expect(calls).toHaveBeenLastCalledWith(
        "acme",
        expect.objectContaining({ minDurationSeconds: 30 }),
      ),
    );
    expect(screen.getByText("25.0%")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /未接通/ }));
    await waitFor(() =>
      expect(calls).toHaveBeenLastCalledWith(
        "acme",
        expect.objectContaining({ mode: "YUNSHENG", status: "NOT_CONNECTED" }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "回访建议" }));
    await waitFor(() =>
      expect(calls).toHaveBeenLastCalledWith(
        "acme",
        expect.objectContaining({ status: "LAST_MISSED" }),
      ),
    );
    expect(screen.getByText("25.0%")).toBeInTheDocument();
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /^回\s*访$/ }))[0],
    );
    expect(await screen.findByLabelText("客户手机号")).toHaveValue(
      "13810000006",
    );
    expect(dial).not.toHaveBeenCalled();
  });

  it("extracts complete numbers from pasted text without picking one by accident", () => {
    expect(
      extractNumbers(
        "张经理 +86 138-1000-0006，备选 13911112222，重复 １３９１１１１２２２２",
      ),
    ).toEqual(["13810000006", "13911112222"]);
    expect(extractNumbers("工单 12313810000006 / 138100000060")).toEqual([]);
  });

  it("fetches one page of counts and displays only positive record-field pairs", async () => {
    vi.spyOn(telephonyApi, "runtime").mockResolvedValue(runtime);
    const counts = vi
      .spyOn(telephonyApi, "callCounts")
      .mockResolvedValue([{ recordId: "a", fieldKey: "phone", count: 3 }]);
    function Rows({ version }: { version: number }) {
      const calling = useRecordCalling("acme", "leads", [
        { id: "a", version },
        { id: "b", version: 1 },
      ]);
      return (
        <>
          {["a", "b"].map((id) => (
            <div key={id}>
              {runtime.fields.map((field) => (
                <span key={field.fieldKey}>
                  {calling.renderButton(
                    { id, values: target.values } as RecordSummary,
                    field,
                  )}
                </span>
              ))}
            </div>
          ))}
        </>
      );
    }
    const client = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <Rows version={1} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("3次")).toBeTruthy();
    expect(screen.getAllByText(/次$/)).toHaveLength(1);
    expect(counts).toHaveBeenCalledTimes(1);
    expect(counts).toHaveBeenCalledWith("acme", "leads", ["a", "b"]);
    counts.mockResolvedValue([]);
    rerender(
      <QueryClientProvider client={client}>
        <Rows version={2} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(counts).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("3次")).toBeNull();
  });

  it("prefills a recent number and separates same-number targets until explicit confirmation", async () => {
    vi.spyOn(telephonyApi, "runtime").mockResolvedValue({
      ...runtime,
      allowManual: true,
    });
    const history = vi
      .spyOn(telephonyApi, "calls")
      .mockResolvedValue({
        items: [
          call(),
          call({
            id: "hidden",
            calleePhone: null,
            recordTitle: null,
            canAnnotate: false,
          }),
        ],
        total: 2,
        page: 1,
        limit: 5,
      });
    vi.spyOn(telephonyApi, "matches").mockResolvedValue({
      items: ["甲", "乙"].map((title, i) => ({
        title,
        objectCode: "leads",
        objectName: "线索",
        fieldKey: "backup",
        recordId: title,
        recordNo: String(i + 1),
      })),
      createTargets: [],
    });
    const create = vi
      .spyOn(telephonyApi, "createCall")
      .mockRejectedValue({ status: 400, message: "请重新确认" });
    const manual = vi
      .spyOn(telephonyApi, "manualCall")
      .mockRejectedValue({ status: 400, message: "手动确认" });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CallDialog tenantCode="acme" target="manual" onClose={() => {}} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByText(/138 1000 0006 华东客户/));
    expect(history).toHaveBeenCalledWith("acme", {
      mode: "YUNSHENG",
      mine: "true",
      page: 1,
      limit: 5,
    });
    expect(screen.getByLabelText("客户手机号")).toHaveValue("13810000006");
    const dial = async () =>
      fireEvent.click(await screen.findByRole("button", { name: /呼\s?叫/ }));
    for (const title of ["甲", "乙"]) {
      fireEvent.click(await screen.findByText(new RegExp("线索 · " + title)));
      await screen.findByText("拨给 " + title);
      expect(create).toHaveBeenCalledTimes(title === "甲" ? 0 : 1);
      await dial();
      await screen.findByText("请重新确认");
      expect(create).toHaveBeenLastCalledWith(
        "acme",
        expect.objectContaining({
          recordId: title,
          objectCode: "leads",
          fieldKey: "backup",
        }),
      );
    }
    expect(create.mock.calls[0][1].requestId).not.toBe(
      create.mock.calls[1][1].requestId,
    );
    fireEvent.change(screen.getByLabelText("客户手机号"), {
      target: { value: "13810000007" },
    });
    await dial();
    await waitFor(() => expect(manual).toHaveBeenCalledTimes(1));
  });

  it("resolves a blocked manual dial without losing the input or dialing again", async () => {
    const prior = call({
      createdAt: new Date(Date.now() - 86_400_000).toISOString(),
      canManageCall: true,
      canAnnotate: false,
      calleePhone: null,
      recordId: null,
      recordTitle: null,
      fieldKey: null,
      objectCode: null,
    });
    vi.spyOn(telephonyApi, "runtime").mockResolvedValue({
      ...runtime,
      allowManual: true,
    });
    vi.spyOn(telephonyApi, "matches").mockResolvedValue({
      items: [],
      createTargets: [],
    });
    const dial = vi.spyOn(telephonyApi, "manualCall").mockRejectedValue({
      status: 409,
      message: "这个号码还有一通未结束的电话，请在通话记录中查看。",
      fieldErrors: { call: ["TELEPHONY_CALL_OPEN"], openCallId: [prior.id] },
    });
    const read = vi.spyOn(telephonyApi, "call").mockResolvedValue(prior);
    const close = vi.spyOn(telephonyApi, "closeCall").mockResolvedValue({
      ...prior,
      status: "ENDED",
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CallDialog
          tenantCode="acme"
          target={{ manualPhone: "13810000006" }}
          onClose={() => {}}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /呼\s?叫/ }));
    await screen.findByText("上一通电话");
    await screen.findByText("还没有收到有效话单，待核实");
    expect(read).toHaveBeenCalledWith("acme", prior.id);
    expect(screen.queryByLabelText("通话纪要")).toBeNull();
    expect(screen.queryByText("华东客户")).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: "已挂断，结束等待" }),
    );
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "确认结束" }));
    await screen.findByText("已结束");
    expect(close).toHaveBeenCalledWith("acme", prior.id);
    fireEvent.click(screen.getByRole("button", { name: "返回拨号" }));
    expect(await screen.findByLabelText("客户手机号")).toHaveValue(
      "13810000006",
    );
    expect(dial).toHaveBeenCalledOnce();
  });

  it("lets the original caller manage a hidden record's call and check a late outcome", async () => {
    const ended = call({
      status: "ENDED",
      createdAt: new Date(Date.now() - 120_000).toISOString(),
      canManageCall: true,
      canAnnotate: false,
      calleePhone: null,
      recordId: null,
      recordTitle: null,
      fieldKey: null,
      objectCode: null,
    });
    vi.spyOn(telephonyApi, "runtime").mockResolvedValue(runtime);
    vi.spyOn(telephonyApi, "summary").mockResolvedValue({
      ...overview,
      mode: "YUNSHENG",
      totals: counters,
      members: [],
    });
    vi.spyOn(telephonyApi, "calls").mockResolvedValue({
      items: [
        ended,
        {
          ...ended,
          id: "pending",
          status: "ACCEPTED",
          createdAt: new Date(Date.now() - 301_000).toISOString(),
        },
      ],
      total: 2,
      page: 1,
      limit: 20,
    });
    vi.spyOn(telephonyApi, "call").mockResolvedValue(ended);
    const check = vi
      .spyOn(telephonyApi, "reconcileCall")
      .mockRejectedValueOnce({
        code: "CONFIG_VERSION_CONFLICT",
        status: 409,
        requestId: "x",
        message: "未找到唯一匹配的话单",
        fieldErrors: {},
      })
      .mockResolvedValue({
        ...ended,
        status: "CONNECTED",
        durationSeconds: 14,
      });
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 30_000 } },
    });
    client.setQueryData(["telephony-call", "acme", ended.id], call());
    render(
      <QueryClientProvider client={client}>
        <PhoneWorkspace>
          <CallsPage tenantCode="acme" memberId="m" isAdmin={false} />
          <PhoneDock tenantCode="acme" />
        </PhoneWorkspace>
      </QueryClientProvider>,
    );
    await screen.findAllByText("处理通话");
    expect(screen.getAllByText("待核实").length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByText("查看 / 补查")[0]);
    const button = await screen.findByRole("button", { name: "补查话单" });
    expect(check).not.toHaveBeenCalled();
    expect(screen.queryByText("138 1000 0006")).toBeNull();
    fireEvent.click(button);
    expect(await screen.findByText("未找到唯一匹配的话单")).toBeTruthy();
    expect(check).toHaveBeenCalledWith("acme", ended.id);
    fireEvent.click(button);
    expect(await screen.findByText("已接通 · 14 秒")).toBeTruthy();
    expect(screen.queryByText("补查话单")).toBeNull();
    expect(screen.queryByLabelText("通话纪要")).toBeNull();
  });

  it("refreshes a conflicted call and waits for explicit confirmation to retry", async () => {
    const pending = (version: number) =>
      call({
        status: "CONNECTED",
        protection: {
          stage: "PENDING_CONTACT",
          version,
          expiresAt: "2030-01-01T00:00:00Z",
        },
      });
    const initial = pending(1);
    vi.spyOn(telephonyApi, "runtime").mockResolvedValue(runtime);
    const read = vi
      .spyOn(telephonyApi, "call")
      .mockResolvedValueOnce(initial)
      .mockResolvedValue(pending(2));
    const confirm = vi
      .spyOn(recordPoolApi, "changeOwnership")
      .mockRejectedValueOnce({
        code: "RECORD_VERSION_CONFLICT",
        status: 409,
        requestId: "conflict",
        message: "记录已更新",
      })
      .mockResolvedValue({ recordId: target.recordId, version: 3 });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CallDialog
          tenantCode="acme"
          target={{ resumeId: initial.id }}
          onClose={() => {}}
        />
      </QueryClientProvider>,
    );
    const button = await screen.findByText("确认建立联系");
    fireEvent.click(button);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await screen.findByText("记录已更新");
    expect(confirm).toHaveBeenCalledTimes(1);
    fireEvent.click(button);
    await waitFor(() =>
      expect(confirm).toHaveBeenLastCalledWith(
        "acme",
        "leads",
        target.recordId,
        { action: "CONFIRM_CONTACT", version: 2 },
      ),
    );
  });

  it("saves a journal separately, confirms contact then explicitly syncs the saved note", async () => {
    const pending = call({
      status: "CONNECTED",
      protection: {
        stage: "PENDING_CONTACT",
        version: 1,
        expiresAt: "2030-01-01T00:00:00Z",
      },
    });
    let latest = pending;
    vi.spyOn(telephonyApi, "runtime").mockResolvedValue(runtime);
    vi.spyOn(telephonyApi, "call").mockImplementation(async () => latest);
    vi.spyOn(telephonyApi, "updateNote").mockImplementation(
      async () => (latest = { ...pending, note: "确认需求" }),
    );
    const confirm = vi
      .spyOn(recordPoolApi, "changeOwnership")
      .mockImplementation(async () => {
        latest = {
          ...latest,
          protection: {
            ...pending.protection!,
            stage: "FOLLOWING",
            version: 2,
          },
        };
        return {} as Awaited<ReturnType<typeof recordPoolApi.changeOwnership>>;
      });
    const sync = vi
      .spyOn(telephonyApi, "syncNote")
      .mockResolvedValue({ accepted: true });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CallDialog
          tenantCode="acme"
          target={{ resumeId: pending.id }}
          onClose={() => {}}
        />
      </QueryClientProvider>,
    );
    fireEvent.change(await screen.findByLabelText("通话纪要"), {
      target: { value: "确认需求" },
    });
    fireEvent.click(screen.getByText("保存纪要"));
    await screen.findByText("纪要已保存，客户保护期限未改变");
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("确认建立联系"));
    const follow = await screen.findByText("同步记为人工跟进以延长保护期");
    expect(confirm).toHaveBeenCalledWith("acme", "leads", target.recordId, {
      action: "CONFIRM_CONTACT",
      version: 1,
    });
    expect(sync).not.toHaveBeenCalled();
    fireEvent.click(follow);
    await screen.findByText("已同步为人工跟进");
    expect(sync).toHaveBeenCalledWith("acme", pending.id, {
      version: 2,
      note: "确认需求",
    });
  });

  it("keeps a draft when minimized, requires an explicit dial and attaches the selected call", async () => {
    const manual = call({
      manual: true,
      unlinked: true,
      objectCode: null,
      recordId: null,
      fieldKey: null,
      recordTitle: null,
      status: "CONNECTED",
    });
    vi.spyOn(telephonyApi, "runtime").mockResolvedValue({
      ...runtime,
      allowManual: true,
    });
    const matches = vi.spyOn(telephonyApi, "matches").mockResolvedValue({
      items: [
        {
          objectCode: "leads",
          objectName: "线索",
          fieldKey: "backup",
          title: "华东客户",
          recordId: target.recordId,
          recordNo: "22",
        },
      ],
      createTargets: [],
    });
    const dial = vi.spyOn(telephonyApi, "manualCall").mockResolvedValue(manual);
    vi.spyOn(telephonyApi, "call").mockResolvedValue(manual);
    const note = vi
      .spyOn(telephonyApi, "updateNote")
      .mockResolvedValue({ ...manual, note: "下周报价" });
    const link = vi
      .spyOn(telephonyApi, "linkCall")
      .mockResolvedValue(
        call({ manual: true, status: "CONNECTED", note: "下周报价" }),
      );
    function Trigger() {
      const phone = useWorkspacePhone();
      return <button onClick={() => phone?.open("manual")}>手动拨号</button>;
    }
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <PhoneWorkspace>
          <Trigger />
          <PhoneDock tenantCode="acme" />
        </PhoneWorkspace>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText("手动拨号"));
    const input = await screen.findByLabelText("客户手机号");
    fireEvent.paste(input, {
      clipboardData: {
        getData: () => "张经理 +86 138-1000-0006，备选 13911112222",
      },
    });
    expect(screen.getByRole("button", { name: /呼\s?叫/ })).toBeDisabled();
    fireEvent.click(screen.getByText("138 1000 0006"));
    await screen.findByText(/通话后可关联/);
    expect(matches).toHaveBeenCalledWith("acme", "13810000006");
    expect(dial).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /呼\s?叫/ }));
    const editor = await screen.findByLabelText("通话纪要");
    expect(dial).toHaveBeenCalledWith(
      "acme",
      expect.objectContaining({
        confirmation: {
          callerPhone: runtime.callerPhone,
          calleePhone: "13810000006",
          mode: "YUNSHENG",
        },
      }),
    );
    fireEvent.change(editor, { target: { value: "下周报价" } });
    // An unsaved note stops the panel from closing until the member decides.
    fireEvent.click(screen.getByLabelText("关闭拨号面板"));
    fireEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
    expect(editor).toHaveValue("下周报价");
    fireEvent.click(screen.getByLabelText("收起拨号面板"));
    fireEvent.click(screen.getByRole("button", { name: "手动拨号" }));
    expect(editor).toHaveValue("下周报价");
    fireEvent.click(screen.getByText("保存纪要"));
    await screen.findByText("已保存");
    expect(note).toHaveBeenCalledWith("acme", manual.id, {
      note: "下周报价",
      previousNote: "",
    });
    expect(link).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("确认关联"));
    const reminder = vi
      .spyOn(followUpApi, "create")
      .mockImplementation(async (_tenant, input) => ({
        ...input,
        id: "task-1",
        recordTitle: target.recordTitle,
        objectName: "线索",
        status: "OPEN",
        version: 1,
        overdue: false,
        canManage: true,
      }));
    fireEvent.click(await screen.findByText("安排下次跟进"));
    fireEvent.click(await screen.findByText("明早九点"));
    fireEvent.click(screen.getByText("创建待办"));
    await screen.findByText(/已安排 · 电话回访/);
    expect(reminder).toHaveBeenCalledWith(
      "acme",
      expect.objectContaining({
        objectCode: target.objectCode,
        recordId: target.recordId,
        title: "电话回访",
      }),
    );
    fireEvent.click(screen.getByText("下一通"));
    expect(await screen.findByLabelText("客户手机号")).toHaveValue("");
    expect(link).toHaveBeenCalledTimes(1);
    expect(dial).toHaveBeenCalledTimes(1);
  });
});

describe("call dialog", () => {
  it("returns the keyboard to the button that opened the panel", async () => {
    vi.spyOn(telephonyApi, "runtime").mockResolvedValue({
      ...runtime,
      allowManual: true,
    });
    vi.spyOn(telephonyApi, "calls").mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 5,
    });
    function Trigger() {
      const phone = useWorkspacePhone();
      return <button onClick={() => phone?.open("manual")}>打开</button>;
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PhoneWorkspace>
          <Trigger />
          <PhoneDock tenantCode="acme" />
        </PhoneWorkspace>
      </QueryClientProvider>,
    );
    const trigger = screen.getByText("打开");
    trigger.focus();
    fireEvent.click(trigger);
    await waitFor(() =>
      expect(screen.getByLabelText("客户手机号")).toHaveFocus(),
    );
    fireEvent.click(screen.getByLabelText("关闭拨号面板"));
    expect(trigger).toHaveFocus();
  });

  it("shows the chosen number and the member's phone, and dials exactly what it showed", async () => {
    const create = vi
      .spyOn(telephonyApi, "createCall")
      .mockResolvedValue(call());
    vi.spyOn(telephonyApi, "call").mockResolvedValue(
      call({ status: "CONNECTED", durationSeconds: 65 }),
    );
    show();
    // Both allowed numbers are offered; the one clicked on is selected.
    expect(await screen.findByText("138 1000 0006")).toBeTruthy();
    expect(screen.getByText("138 1000 0005")).toBeTruthy();
    expect(screen.getByText("139 0000 1005")).toBeTruthy();
    expect(screen.getByText("接听手机")).toBeTruthy();
    expect(screen.getByText(/回拨小号.*接听手机.*接听后.*客户/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /呼\s?叫/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][1]).toMatchObject({
      objectCode: "leads",
      recordId: target.recordId,
      fieldKey: "backup",
      confirmation: {
        mode: "YUNSHENG",
        callerPhone: "13900001005",
        calleePhone: "+8613810000006",
      },
    });
    expect(await screen.findByText("已接通 · 1 分 05 秒")).toBeTruthy();
  });

  it("shows the customer field even when it is the only dialable one", async () => {
    show({ fields: runtime.fields.slice(0, 1) });
    expect(await screen.findByText("138 1000 0005")).toBeTruthy();
    expect(screen.getByText("联系电话")).toBeTruthy();
    expect(screen.queryByText("备用电话")).toBeNull();
  });

  it("uses a new request when the member selects another number after a lost response", async () => {
    const create = vi
      .spyOn(telephonyApi, "createCall")
      .mockRejectedValue(new TypeError("Failed to fetch"));
    show();
    fireEvent.click(await screen.findByRole("button", { name: /呼\s?叫/ }));
    await screen.findByText(/不确定是否已拨出/);
    fireEvent.click(screen.getByRole("radio", { name: /138 1000 0005/ }));
    fireEvent.click(screen.getByRole("button", { name: /呼\s?叫/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    const [first, second] = create.mock.calls.map(([, body]) => body);
    expect(second.confirmation.calleePhone).not.toBe(
      first.confirmation.calleePhone,
    );
    expect(second.requestId).not.toBe(first.requestId);
  });

  it("can dial the selected number while another field has an open call", async () => {
    const read = vi.spyOn(telephonyApi, "call").mockResolvedValue(call());
    show({
      openCallId: call().id,
      fields: [
        { ...runtime.fields[0], openCallId: call().id },
        runtime.fields[1],
      ],
    });
    expect(await screen.findByRole("button", { name: /呼\s?叫/ })).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
  });

  it("describes simulated calls without promising a real callback", async () => {
    show({ mode: "MOCK", liveEnabled: false });
    expect(await screen.findByText(/不会拨出真实电话/)).toBeTruthy();
    expect(screen.queryByText(/回拨小号/)).toBeNull();
  });

  it("identifies a completed mock call as simulated", async () => {
    vi.spyOn(telephonyApi, "call").mockResolvedValue(
      call({ mode: "MOCK", status: "CONNECTED", durationSeconds: 65 }),
    );
    show({
      mode: "MOCK",
      liveEnabled: false,
      fields: [{ ...runtime.fields[1], openCallId: call().id }],
    });
    expect(
      await screen.findByText("模拟通话 · 已接通 · 1 分 05 秒"),
    ).toBeTruthy();
  });

  it("asks for the same call again after a lost response, so the line never dials twice", async () => {
    const create = vi
      .spyOn(telephonyApi, "createCall")
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(call());
    vi.spyOn(telephonyApi, "call").mockResolvedValue(call());
    show();
    fireEvent.click(await screen.findByRole("button", { name: /呼\s?叫/ }));
    expect(await screen.findByText(/不确定是否已拨出/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /呼\s?叫/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    const ids = create.mock.calls.map(([, body]) => body.requestId);
    expect(ids[0]).toBe(ids[1]);
    expect(await screen.findByText("线路已受理，等待话单")).toBeTruthy();
  });

  it("shows the line's refusal reason", async () => {
    vi.spyOn(telephonyApi, "createCall").mockResolvedValue(
      call({ status: "FAILED", failureReason: "未获取到您的可用套餐" }),
    );
    vi.spyOn(telephonyApi, "call").mockResolvedValue(
      call({ status: "FAILED", failureReason: "未获取到您的可用套餐" }),
    );
    show();
    fireEvent.click(await screen.findByRole("button", { name: /呼\s?叫/ }));
    expect(await screen.findByText("线路拒绝")).toBeTruthy();
    expect(screen.getByText("未获取到您的可用套餐")).toBeTruthy();
  });

  it.each([
    ["recent", "YUNSHENG", true, 5_000],
    ["review only", "YUNSHENG", false, 120_000],
    ["simulation", "MOCK", true, 120_000],
  ] as const)(
    "does not request a provider check for %s calls",
    async (_, mode, canManageCall, age) => {
      const previous = call({
        mode,
        canManageCall,
        canAnnotate: false,
        createdAt: new Date(Date.now() - age).toISOString(),
      });
      vi.spyOn(telephonyApi, "call").mockResolvedValue(previous);
      show({ fields: [{ ...runtime.fields[1], openCallId: previous.id }] });
      await screen.findByText("你还有一通电话没有结束：");
      expect(screen.queryByText("补查话单")).toBeNull();
      if (!canManageCall)
        expect(screen.queryByText("已挂断，结束等待")).toBeNull();
    },
  );

  it("lets the caller stop waiting immediately after hanging up on the phone", async () => {
    const accepted = call({ canManageCall: true });
    const dial = vi
      .spyOn(telephonyApi, "createCall")
      .mockResolvedValue(accepted);
    vi.spyOn(telephonyApi, "call").mockResolvedValue(accepted);
    const close = vi
      .spyOn(telephonyApi, "closeCall")
      .mockResolvedValue({ ...accepted, status: "ENDED" });
    show();
    fireEvent.click(await screen.findByRole("button", { name: /呼\s?叫/ }));
    await screen.findByText("线路已受理，等待话单");
    expect(screen.getByRole("button", { name: "后台等待" })).toBeEnabled();
    expect(screen.queryByText("补查话单")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "已挂断，结束等待" }));
    expect(close).not.toHaveBeenCalled();
    expect(await screen.findByText(/不会挂断电话/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "确认结束" }));
    await screen.findByText("已结束");
    expect(close).toHaveBeenCalledWith("acme", accepted.id);
    expect(close).toHaveBeenCalledOnce();
    expect(dial).toHaveBeenCalledOnce();
    expect(screen.queryByText("未接通")).toBeNull();
    expect(screen.queryByText("补查话单")).toBeNull();
  });

  it("offers a supplier check as well as manual close after a minute", async () => {
    const old = new Date(Date.now() - 61_000).toISOString();
    vi.spyOn(telephonyApi, "call").mockResolvedValue(
      call({ status: "UNKNOWN", createdAt: old, canManageCall: true }),
    );
    const close = vi
      .spyOn(telephonyApi, "closeCall")
      .mockResolvedValue(call({ status: "ENDED", createdAt: old }));
    show({ fields: [{ ...runtime.fields[1], openCallId: call().id }] });
    expect(await screen.findByText("你还有一通电话没有结束：")).toBeTruthy();
    expect(screen.getByText("还没有收到有效话单，待核实")).toBeTruthy();
    expect(screen.getByRole("button", { name: "补查话单" })).toBeEnabled();
    expect(screen.getByRole("timer", { name: "已等待" })).toHaveTextContent(
      /^1:0\d$/,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "已挂断，结束等待" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "确认结束" }));
    await waitFor(() => expect(close).toHaveBeenCalledWith("acme", call().id));
    expect(await screen.findByText("已结束")).toBeTruthy();
  });

  it("says why calling is off instead of offering the button", async () => {
    const create = vi.spyOn(telephonyApi, "createCall");
    show({ available: false, reason: "MEMBER_NOT_CONFIGURED" });
    expect(
      await screen.findByText("外呼坐席尚未就绪，请联系管理员"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /呼\s?叫/ })).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("says the month's minutes are used up", async () => {
    show({ available: false, reason: "MINUTES_EXHAUSTED" });
    expect(
      await screen.findByText("本月通话分钟已用完，请联系管理员"),
    ).toBeTruthy();
  });
});

describe("record call recordings", () => {
  const recordingUrl = "https://example.org/recording";
  const renderRecordings = (items: TelephonyCall[]) =>
    render(
      <RecordCallsPanel
        calls={{ items, total: items.length, page: 1, limit: 20 }}
      />,
    );

  it("offers the provider's pre-generated recording link with its retry times", () => {
    renderRecordings([call({ recordingUrl, status: "CONNECTED" })]);
    expect(screen.getByRole("link", { name: "录音链接" })).toHaveAttribute(
      "href",
      recordingUrl,
    );
    expect(document.querySelector("audio")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /试\s*播/ }));
    const audio = screen.getByLabelText("通话录音");
    expect(audio).toHaveAttribute("preload", "none");
    fireEvent.error(audio);
    expect(screen.getByRole("alert")).toHaveTextContent("新窗口");
    expect(screen.getByRole("link")).toHaveAttribute("target", "_blank");
    expect(screen.getByText(/30、60、120 分钟/)).toBeTruthy();
  });

  it("offers no recording or retry hint for absent links, mock calls or non-HTTPS links", () => {
    renderRecordings([
      call({ id: "real-without-link", status: "CONNECTED" }),
      call({ id: "simulation", mode: "MOCK", recordingUrl }),
      call({ id: "insecure", recordingUrl: "http://example.org/recording" }),
    ]);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/120 分钟/)).toBeNull();
  });
});

describe("telephony formatting", () => {
  it("reads numbers and durations the way people say them", () => {
    expect(formatPhone("+8613812345678")).toBe("138 1234 5678");
    expect(formatPhone("010-1234")).toBe("010-1234");
    expect(formatDuration(45)).toBe("45 秒");
    expect(formatDuration(125)).toBe("2 分 05 秒");
    expect(formatDuration(null)).toBe("");
  });

  it("offers to dial mainland mobiles only", () => {
    expect(dialable("13812345678")).toBe(true);
    expect(dialable("+8613812345678")).toBe(true);
    for (const value of [
      "138 1234 5678",
      "010-12345678",
      "12812345678",
      13812345678,
    ])
      expect(dialable(value)).toBe(false);
  });

  it("names where the company's calling stands", () => {
    const base = {
      plan: { name: "标准版", seats: 3, monthlyMinutes: 100 },
      lineReady: true,
      usage: {
        month: "2026-11-01",
        usedMinutes: 20,
        extraMinutes: 0,
        allowance: 100,
        seatsEnabled: 1,
      },
    };
    expect(serviceStatus({ ...base, plan: null }).label).toBe("未开通");
    expect(serviceStatus({ ...base, lineReady: false }).label).toBe(
      "平台线路未就绪",
    );
    expect(
      serviceStatus({ ...base, usage: { ...base.usage, usedMinutes: 100 } }),
    ).toEqual({ label: "本月分钟已用完", tone: "danger" });
    expect(serviceStatus(base)).toEqual({ label: "已开通", tone: "success" });
  });

  it("names each reason calling is off in words an employee can act on", () => {
    expect(UNAVAILABLE_REASON).toEqual({
      NOT_ENABLED: "公司未开通电话外呼",
      PLATFORM_NOT_READY: "通话线路暂不可用，请联系管理员",
      MINUTES_EXHAUSTED: "本月通话分钟已用完，请联系管理员",
      MEMBER_NOT_CONFIGURED: "外呼坐席尚未就绪，请联系管理员",
    });
  });
});
