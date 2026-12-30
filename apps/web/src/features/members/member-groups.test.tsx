import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MemberGroups } from "./member-groups";
import type {
  MemberGroupsApi,
  MemberGroupsResponse,
} from "./member-groups-api";

const data: MemberGroupsResponse = {
  items: [
    {
      id: "group-a",
      name: "销售一组",
      version: 3,
      leaderMemberId: "lin",
      memberIds: ["lin", "zhao"],
      reportingLines: [],
      parentId: null,
      telephonyManagers: [],
    },
  ],
  members: [
    {
      id: "lin",
      displayName: "林员工",
      status: "ACTIVE",
      role: "EMPLOYEE",
      groupId: "group-a",
    },
    {
      id: "zhao",
      displayName: "赵员工",
      status: "ACTIVE",
      role: "EMPLOYEE",
      groupId: "group-a",
    },
    {
      id: "chen",
      displayName: "陈员工",
      status: "ACTIVE",
      role: "EMPLOYEE",
      groupId: null,
    },
    {
      id: "admin",
      displayName: "管理员",
      status: "ACTIVE",
      role: "TENANT_ADMIN",
      groupId: null,
    },
  ],
};

function setup(overrides: Partial<MemberGroupsApi> = {}) {
  const api: MemberGroupsApi = {
    list: vi.fn().mockResolvedValue(data),
    create: vi.fn().mockResolvedValue(data.items[0]),
    update: vi.fn().mockResolvedValue(data.items[0]),
    remove: vi.fn().mockResolvedValue({ ok: true }),
    ...overrides,
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemberGroups tenantCode="northwind" api={api} />
    </QueryClientProvider>,
  );
  return { api, client };
}

function clickText(text: string) {
  fireEvent.click(
    screen
      .getByText((content) => content.replace(/\s/g, "") === text)
      .closest("button")!,
  );
}

describe("MemberGroups", () => {
  it("selects a parent and grants recording review separately to a company employee", async () => {
    const { api } = setup();
    await screen.findByText("销售一组");
    clickText("新建小组");
    fireEvent.change(screen.getByLabelText("小组名称"), {
      target: { value: "回访组" },
    });
    for (const [label, name] of [
      ["上级分组", "销售一组"],
      ["外呼二级主管", "陈员工"],
    ]) {
      fireEvent.mouseDown(screen.getByLabelText(label));
      fireEvent.click(
        await screen.findByText(name, {
          selector: ".ant-select-item-option-content",
        }),
      );
    }
    const review = await screen.findByRole("checkbox", {
      name: "允许查看授权通话录音与纪要",
    });
    expect(review).not.toBeChecked();
    fireEvent.click(review);
    clickText("保存小组");
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith(
        "northwind",
        expect.objectContaining({
          parentId: "group-a",
          memberIds: [],
          telephonyManagers: [{ memberId: "chen", canViewRecordings: true }],
        }),
      ),
    );
  });

  it("saves an edited group with its version and keeps the drawer locked during the request", async () => {
    let resolve!: (value: MemberGroupsResponse["items"][number]) => void;
    const pending = new Promise<MemberGroupsResponse["items"][number]>(
      (done) => {
        resolve = done;
      },
    );
    const { api } = setup({ update: vi.fn(() => pending) });
    await screen.findByText("销售一组");
    clickText("编辑");
    fireEvent.change(screen.getByLabelText("小组名称"), {
      target: { value: "销售新组" },
    });
    clickText("保存小组");
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith("northwind", "group-a", {
        name: "销售新组",
        memberIds: ["lin", "zhao"],
        leaderMemberId: "lin",
        expectedVersion: 3,
      }),
    );
    expect(screen.getByLabelText("小组名称")).toBeDisabled();
    resolve({ ...data.items[0], name: "销售新组", version: 4 });
    expect(await screen.findByText("小组已保存，立即生效")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByLabelText("小组名称")).not.toBeInTheDocument(),
    );
  });

  it("retains the draft and conflict explanation when a save fails", async () => {
    setup({
      update: vi.fn().mockRejectedValue({
        code: "CONFLICT",
        message: "请先更换原小组组长",
        requestId: "req_group",
        status: 409,
        fieldErrors: {},
      }),
    });
    await screen.findByText("销售一组");
    clickText("编辑");
    fireEvent.change(screen.getByLabelText("小组名称"), {
      target: { value: "保留我的输入" },
    });
    clickText("保存小组");
    expect(await screen.findByText(/请先更换原小组组长/)).toBeInTheDocument();
    expect(screen.getByLabelText("小组名称")).toHaveValue("保留我的输入");
    expect(screen.getByLabelText("小组名称")).toBeEnabled();
  });

  it("limits the leader choices to selected active employees", async () => {
    const { api } = setup();
    await screen.findByText("销售一组");
    clickText("新建小组");
    fireEvent.change(screen.getByLabelText("小组名称"), {
      target: { value: "新销售组" },
    });
    fireEvent.mouseDown(screen.getByLabelText("小组成员"));
    fireEvent.click(
      await screen.findByText("陈员工", {
        selector: ".ant-select-item-option-content",
      }),
    );
    fireEvent.mouseDown(screen.getByLabelText("组长"));
    const options = document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden)",
    );
    const leaderOptions = options[options.length - 1] as HTMLElement;
    expect(
      await within(leaderOptions).findByText("陈员工", {
        selector: ".ant-select-item-option-content",
      }),
    ).toBeInTheDocument();
    expect(
      within(leaderOptions).queryByText("林员工", {
        selector: ".ant-select-item-option-content",
      }),
    ).not.toBeInTheDocument();
    expect(within(leaderOptions).queryByText("管理员")).not.toBeInTheDocument();
    fireEvent.click(
      within(leaderOptions).getByText("陈员工", {
        selector: ".ant-select-item-option-content",
      }),
    );
    clickText("保存小组");
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith("northwind", {
        name: "新销售组",
        memberIds: ["chen"],
        leaderMemberId: "chen",
      }),
    );
  });

  it("creates a group with selected members and no leader", async () => {
    const { api } = setup();
    await screen.findByText("销售一组");
    clickText("新建小组");
    fireEvent.change(screen.getByLabelText("小组名称"), {
      target: { value: "待指定组长" },
    });
    fireEvent.mouseDown(screen.getByLabelText("小组成员"));
    fireEvent.click(
      await screen.findByText("陈员工", {
        selector: ".ant-select-item-option-content",
      }),
    );
    clickText("保存小组");
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith("northwind", {
        name: "待指定组长",
        memberIds: ["chen"],
        leaderMemberId: null,
      }),
    );
    expect(await screen.findByText("小组已保存，立即生效")).toBeInTheDocument();
  });

  it("clears the existing leader while preserving group members", async () => {
    const { api } = setup();
    await screen.findByText("销售一组");
    clickText("编辑");
    const select = screen.getByLabelText("组长").closest(".ant-select")!;
    fireEvent.click(select.querySelector(".ant-select-clear")!);
    clickText("保存小组");
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith("northwind", "group-a", {
        name: "销售一组",
        memberIds: ["lin", "zhao"],
        leaderMemberId: null,
        expectedVersion: 3,
      }),
    );
    expect(await screen.findByText("小组已保存，立即生效")).toBeInTheDocument();
  });

  it("assigns a direct supervisor from the tree and excludes the entire branch from eligible supervisors", async () => {
    const existing = { memberId: "chen", supervisorMemberId: "zhao" };
    const { api } = setup({
      list: vi.fn().mockResolvedValue({
        items: [
          {
            ...data.items[0],
            memberIds: ["lin", "zhao", "chen"],
            reportingLines: [existing],
          },
        ],
        members: data.members.map((member) =>
          member.id === "chen" ? { ...member, groupId: "group-a" } : member,
        ),
      }),
    });
    await screen.findByText("销售一组");
    clickText("编辑");
    const editor = within(screen.getByRole("region", { name: "组内汇报关系" }));
    fireEvent.click(editor.getByText("赵员工"));
    fireEvent.mouseDown(editor.getByLabelText("直属主管"));
    const option = { selector: ".ant-select-item-option-content" };
    const supervisor = await screen.findByText("林员工", option);
    expect(screen.queryByText("陈员工", option)).not.toBeInTheDocument();
    expect(screen.queryByText("赵员工", option)).not.toBeInTheDocument();
    fireEvent.click(supervisor);
    expect(editor.getByText("2 人已指定主管")).toBeInTheDocument();
    fireEvent.click(
      editor.getByText("林员工", { selector: ".ant-tree-title span" }),
    );
    expect(editor.getByLabelText("直属主管")).toBeDisabled();
    expect(editor.getByText("其余员工均为下属")).toBeInTheDocument();
    clickText("保存小组");
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        "northwind",
        "group-a",
        expect.objectContaining({
          reportingLines: [
            existing,
            { memberId: "zhao", supervisorMemberId: "lin" },
          ],
        }),
      ),
    );
  });

  it("sends an explicit empty list when the sole supervisor is removed", async () => {
    const { api } = setup({
      list: vi.fn().mockResolvedValue({
        ...data,
        items: [
          {
            ...data.items[0],
            reportingLines: [{ memberId: "zhao", supervisorMemberId: "lin" }],
          },
        ],
      }),
    });
    await screen.findByText("销售一组");
    clickText("编辑");
    const editor = within(screen.getByRole("region", { name: "组内汇报关系" }));
    fireEvent.click(editor.getByText("赵员工"));
    const supervisor = editor
      .getByLabelText("直属主管")
      .closest(".ant-select")!;
    expect(supervisor).toHaveTextContent("林员工");
    fireEvent.click(supervisor.querySelector(".ant-select-clear")!);
    clickText("保存小组");
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        "northwind",
        "group-a",
        expect.objectContaining({ reportingLines: [] }),
      ),
    );
  });

  it("confirms disbanding with preservation of members and business records", async () => {
    const { api } = setup();
    await screen.findByText("销售一组");
    fireEvent.click(screen.getByRole("button", { name: "更多操作 销售一组" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "解散" }));
    expect(screen.getByText(/成员账号和业务记录.*保留/)).toBeInTheDocument();
    expect(api.remove).not.toHaveBeenCalled();
    clickText("确认解散");
    await waitFor(() =>
      expect(api.remove).toHaveBeenCalledWith("northwind", "group-a", 3),
    );
    expect(
      await screen.findByText("小组已解散，成员和业务记录已保留"),
    ).toBeInTheDocument();
  });

  it("counts subgroup members on the parent and explains why it cannot be disbanded", async () => {
    const { api } = setup({
      list: vi.fn().mockResolvedValue({
        ...data,
        items: [
          {
            ...data.items[0],
            id: "root",
            name: "华东中心",
            memberIds: [],
            leaderMemberId: null,
          },
          { ...data.items[0], parentId: "root" },
        ],
      }),
    });
    const parent = (await screen.findByText("华东中心")).closest("tr")!;
    expect(within(parent).getAllByText("共 2 人")[0]).toBeInTheDocument();
    expect(
      within(parent).getAllByText("1 个下级小组 · 直属 0 人")[0],
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "更多操作 华东中心" }));
    const remove = await screen.findByRole("menuitem", {
      name: "解散（请先移出或解散子小组）",
    });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(remove);
    expect(screen.queryByText("确认解散")).not.toBeInTheDocument();
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("allows clearing a disabled leader while keeping disabled members", async () => {
    const { api } = setup({
      list: vi.fn().mockResolvedValue({
        ...data,
        members: data.members.map((member) => ({
          ...member,
          status: "DISABLED",
        })),
      }),
    });
    await screen.findByText("销售一组");
    clickText("编辑");
    expect(
      screen.getByLabelText("组长").closest(".ant-select"),
    ).toHaveTextContent("林员工（已停用）");
    clickText("保存小组");
    expect(
      await screen.findByText("请选择在职员工担任组长"),
    ).toBeInTheDocument();
    expect(api.update).not.toHaveBeenCalled();
    const select = screen.getByLabelText("组长").closest(".ant-select")!;
    fireEvent.click(select.querySelector(".ant-select-clear")!);
    clickText("保存小组");
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith("northwind", "group-a", {
        name: "销售一组",
        memberIds: ["lin", "zhao"],
        leaderMemberId: null,
        expectedVersion: 3,
      }),
    );
  });
});
