import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { objectApi } from "@/features/objects/object-api";

import {
  telephonyApi,
  type TelephonyBinding,
  type TelephonySettings,
} from "./telephony-api";
import { MySeat } from "./my-seat";
import type { TelephonyRuntime } from "./telephony-api";
import { TelephonySettingsPage } from "./telephony-settings";

const settings: TelephonySettings = {
  version: 2,
  phoneFields: [],
  plan: { name: "标准版", seats: 3, monthlyMinutes: 100 },
  usage: {
    month: "2026-11-01",
    usedMinutes: 12,
    extraMinutes: 30,
    allowance: 130,
    seatsEnabled: 1,
  },
  lineReady: true,
  phoneVerification: "SMS",
  mode: "YUNSHENG",
};
const member = (overrides: Partial<TelephonyBinding>): TelephonyBinding => ({
  memberId: "m1",
  displayName: "孙悦",
  status: "ACTIVE",
  version: 1,
  enabled: false,
  allowManual: false,
  allowPhoneChange: false,
  phone: "",
  seatStatus: "NONE",
  seatError: null,
  callbackNumber: null,
  ...overrides,
});

function show(
  value: TelephonySettings,
  bindings = [
    member({
      enabled: true,
      phone: "13911113002",
      seatStatus: "READY",
      callbackNumber: "00000000",
    }),
    member({
      memberId: "m2",
      displayName: "李雷",
      phone: "13911113003",
      seatStatus: "FAILED",
      seatError: "手机号已被其他坐席使用",
    }),
    member({ memberId: "m3", displayName: "韩梅" }),
  ],
) {
  vi.spyOn(telephonyApi, "settings").mockResolvedValue(value);
  vi.spyOn(telephonyApi, "members").mockResolvedValue({ members: bindings });
  vi.spyOn(objectApi, "listAccessible").mockResolvedValue([]);
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TelephonySettingsPage tenantCode="nebula" memberId="admin" />
    </QueryClientProvider>,
  );
}
afterEach(() => vi.restoreAllMocks());

describe("my seat", () => {
  function showSeat(allowed: boolean) {
    const runtime: TelephonyRuntime = {
      mode: "YUNSHENG",
      enabled: true,
      allowManual: false,
      hasHistory: false,
      available: true,
      reason: null,
      callerPhone: "13911113002",
      liveEnabled: true,
      openCallId: null,
      fields: [],
      seat: {
        enabled: true,
        status: "READY",
        version: 3,
        callbackNumber: "00000000",
        phoneVerification: "SMS",
        allowPhoneChange: allowed,
      },
    };
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MySeat tenantCode="nebula" runtime={runtime} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "我的坐席" }));
  }
  it("explains the current seat without offering an unauthorized phone change", async () => {
    showSeat(false);
    expect(await screen.findByText("139 1111 3002")).toBeTruthy();
    expect(screen.getByText("00000000")).toBeTruthy();
    expect(screen.getByText(/联系公司管理员开启自助换号/)).toBeTruthy();
    expect(screen.queryByLabelText("新接听手机")).toBeNull();
  });
  it("only prefills a verified number, resets the code and keeps prefix warnings advisory", async () => {
    vi.spyOn(telephonyApi, "verifiedPhones").mockResolvedValue([
      "13312345678",
      "13812345678",
    ]);
    const change = vi.spyOn(telephonyApi, "changeSeatPhone");
    const send = vi.spyOn(telephonyApi, "requestSeatCode");
    showSeat(true);
    fireEvent.click(await screen.findByText("133 1234 5678"));
    expect(screen.getByLabelText("新接听手机")).toHaveValue("13312345678");
    expect(screen.getByText(/号段参考：电信/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("验证码"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("138 1234 5678"));
    expect(screen.getByLabelText("验证码")).toHaveValue("");
    expect(screen.getByText("验证并更换").closest("button")).toBeDisabled();
    expect(screen.getByText("获取验证码").closest("button")).toBeEnabled();
    expect(send).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });
  it("sends the code separately and only replaces the versioned seat on confirmation", async () => {
    const send = vi
      .spyOn(telephonyApi, "requestSeatCode")
      .mockResolvedValue({ accepted: true });
    const change = vi
      .spyOn(telephonyApi, "changeSeatPhone")
      .mockResolvedValue(
        member({ version: 4, phone: "13812340111", enabled: true }),
      );
    showSeat(true);
    const phone = await screen.findByLabelText("新接听手机");
    const fill = (number: string) =>
      fireEvent.change(phone, { target: { value: number } });
    fill("13911113002");
    expect(screen.getByText("获取验证码").closest("button")).toBeDisabled();
    fill("+86 138 1234 0111");
    fireEvent.click(screen.getByText("获取验证码"));
    expect(await screen.findByText(/已发至 138 1234 0111/)).toBeTruthy();
    const target = { mode: "YUNSHENG", version: 3, phone: "13812340111" };
    expect(send).toHaveBeenCalledWith("nebula", target);
    const code = screen.getByLabelText("验证码");
    fireEvent.change(code, { target: { value: "123456" } });
    expect(change).not.toHaveBeenCalled();
    fill("13812340112");
    expect(code).toHaveValue("");
    fill("13812340111");
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.click(screen.getByText("验证并更换"));
    await waitFor(() =>
      expect(change).toHaveBeenCalledWith("nebula", {
        ...target,
        code: "123456",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("company telephony settings", () => {
  it("shows the plan and this month's use, the dialable fields and each member's seat, without money", async () => {
    show(settings);
    expect(await screen.findByText("标准版")).toBeTruthy();
    expect(screen.getByText("12 / 130 分钟")).toBeTruthy();
    for (const title of ["套餐和用量", "可拨打的客户字段", "成员坐席"])
      expect(screen.getByText(title)).toBeTruthy();
    expect(
      await screen.findByText("已建坐席 · 接听手机 139 1111 3002"),
    ).toBeTruthy();
    expect(screen.getByText("建坐席失败：手机号已被其他坐席使用")).toBeTruthy();
    expect(screen.getByText("未建坐席")).toBeTruthy();
    expect(
      screen.queryAllByText(/¥|元|appSecret|回调地址|坐席号/),
    ).toHaveLength(0);
  });

  it("identifies the employee phone and assigned callback number separately", async () => {
    show(settings);
    fireEvent.click(await screen.findByRole("button", { name: /孙悦/ }));
    const editor = within(await screen.findByRole("dialog"));
    expect(editor.getByLabelText("接听手机")).toHaveValue("13911113002");
    expect(editor.getByText(/可与登录号不同/)).toBeTruthy();
    expect(
      editor.getByText(/当前线路仅支持电信.*开通前.*接听号码资格.*云升服务群/),
    ).toBeTruthy();
    expect(editor.getByText("回拨小号")).toBeTruthy();
    expect(editor.getByText("00000000")).toBeTruthy();
  });

  it("lets an admin re-check a legacy seat by saving the same employee phone", async () => {
    const pending = member({
      phone: "13911113002",
      enabled: true,
      seatStatus: "PENDING",
    });
    const save = vi.spyOn(telephonyApi, "updateMember").mockResolvedValue({
      ...pending,
      version: 2,
      seatStatus: "READY",
      callbackNumber: "00000000",
    });
    show(settings, [pending]);
    fireEvent.click(
      await screen.findByRole("button", { name: /孙悦.*回拨小号待核验/ }),
    );
    const editor = within(await screen.findByRole("dialog"));
    expect(editor.getByText(/重新保存.*核验/)).toBeTruthy();
    fireEvent.click(editor.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith("nebula", "m1", {
        phone: pending.phone,
        enabled: true,
        version: pending.version,
        allowManual: false,
        allowPhoneChange: false,
      }),
    );
    expect(
      await screen.findByText("已建坐席 · 接听手机 139 1111 3002"),
    ).toBeTruthy();
  });

  it.each([
    {
      caseName: "retries with the version of a first-time supplier refusal",
      refreshed: member({
        version: 1,
        seatStatus: "FAILED",
        seatError: "暂无回拨小号",
      }),
      retryVersion: 1,
    },
    {
      caseName:
        "keeps the version guard if another admin configured the member",
      refreshed: member({
        version: 1,
        enabled: true,
        phone: "13911113003",
        seatStatus: "READY",
        callbackNumber: "00000000",
      }),
      retryVersion: 0,
    },
  ])("$caseName", async ({ refreshed, retryVersion }) => {
    const phone = "13911113002";
    const save = vi.spyOn(telephonyApi, "updateMember").mockRejectedValueOnce({
      code: "VALIDATION_FAILED",
      requestId: "local-request",
      status: 400,
      message: "云升：暂无回拨小号",
      fieldErrors: { seat: ["TELEPHONY_SEAT_FAILED"] },
    });
    if (retryVersion === 1) {
      save.mockResolvedValueOnce(
        member({
          version: 2,
          enabled: true,
          phone,
          seatStatus: "READY",
          callbackNumber: "00000000",
        }),
      );
    } else {
      save.mockRejectedValueOnce({
        code: "CONFIG_VERSION_CONFLICT",
        requestId: "local-retry",
        status: 409,
        message: "版本冲突",
        fieldErrors: {},
      });
    }
    show(settings, [member({ version: 0 })]);
    fireEvent.click(await screen.findByRole("switch", { name: "孙悦外呼" }));
    const editor = within(await screen.findByRole("dialog"));
    fireEvent.change(editor.getByLabelText("接听手机"), {
      target: { value: phone },
    });
    vi.mocked(telephonyApi.members).mockResolvedValue({ members: [refreshed] });
    const saveButton = editor.getByRole("button", { name: /保\s*存/ });
    fireEvent.click(saveButton);
    await waitFor(() => expect(telephonyApi.members).toHaveBeenCalledTimes(2));
    expect(await editor.findByText("云升：暂无回拨小号")).toBeTruthy();
    expect(editor.getByLabelText("接听手机")).toHaveValue(phone);
    expect(editor.getByRole("switch", { name: "允许外呼" })).toBeChecked();
    await waitFor(() => expect(saveButton).not.toHaveClass("ant-btn-loading"));
    fireEvent.click(saveButton);
    await waitFor(() =>
      expect(save).toHaveBeenNthCalledWith(2, "nebula", "m1", {
        version: retryVersion,
        enabled: true,
        allowManual: false,
        allowPhoneChange: false,
        phone,
      }),
    );
    if (retryVersion === 1) {
      expect(
        await screen.findByText("已建坐席 · 接听手机 139 1111 3002"),
      ).toBeTruthy();
    } else {
      expect(await editor.findByText(/其他管理员修改/)).toBeTruthy();
      await waitFor(() =>
        expect(editor.getByLabelText("接听手机")).toHaveValue(refreshed.phone),
      );
    }
  });

  it("omits real-line instructions and callback numbers for a mock seat", async () => {
    show({ ...settings, mode: "MOCK" }, [
      member({ phone: "13911113002", enabled: true, seatStatus: "READY" }),
    ]);
    fireEvent.click(
      await screen.findByRole("button", { name: /孙悦.*模拟坐席/ }),
    );
    const editor = within(await screen.findByRole("dialog"));
    expect(editor.queryByText(/电信|加白|小号|核验/)).toBeNull();
  });

  it("does not flag a disabled member who has no seat to verify", async () => {
    show(settings, [member({})]);
    fireEvent.click(
      await screen.findByRole("button", { name: /孙悦.*未建坐席/ }),
    );
    const editor = within(await screen.findByRole("dialog"));
    expect(editor.queryByText(/小号|核验/)).toBeNull();
  });

  it("explains that the platform has not opened calling yet", async () => {
    show({
      ...settings,
      plan: null,
      usage: {
        ...settings.usage,
        usedMinutes: 0,
        extraMinutes: 0,
        allowance: 0,
        seatsEnabled: 0,
      },
    });
    expect(await screen.findByText("电话外呼未开通")).toBeTruthy();
    expect(screen.queryByText("成员坐席")).toBeNull();
    expect(telephonyApi.members).not.toHaveBeenCalled();
  });

  it("says when the platform line is down", async () => {
    show({ ...settings, lineReady: false });
    expect(await screen.findAllByText("平台线路未就绪")).not.toHaveLength(0);
  });
});
