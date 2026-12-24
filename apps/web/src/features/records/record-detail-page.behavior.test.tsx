import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  RecordSummary,
  RuntimeObjectSchema,
} from "@/features/objects/object-types";
import { recordApi } from "./record-api";
import { RecordDetailPage } from "./record-detail-page";

vi.mock("./record-workflow-panel", () => ({
  RecordWorkflowPanel: () => <section aria-label="工作流">执行工作流</section>,
}));
vi.mock("@/features/follow-ups/follow-up-panel", () => ({
  FollowUpPanel: () => <section aria-label="下一步跟进">安排下一步</section>,
}));
vi.mock("./record-activity-timeline", () => ({
  RecordActivityTimeline: ({ action }: { action?: React.ReactNode }) => (
    <section aria-label="活动历史">历史内容{action}</section>
  ),
}));
vi.mock("./record-relations-panel", () => ({
  RecordRelationsPanel: () => <section>关联内容</section>,
}));
vi.mock("@/features/attachments/record-attachments-panel", () => ({
  RecordAttachmentsPanel: () => <section>附件内容</section>,
}));
const field = {
  required: false,
  defaultValue: null,
  validation: {},
  config: {},
  sortOrder: 1,
  isSystem: false,
  access: "READ_ONLY" as const,
  type: "TEXT" as const,
};
const schema: RuntimeObjectSchema = {
  publication: { number: 1, publishedAt: "2026-10-01" },
  object: {
    code: "customers",
    name: "客户",
    description: null,
    titleFieldKey: "name",
    icon: null,
    sortOrder: 1,
  },
  fields: [
    { ...field, id: "name", fieldKey: "name", label: "客户名称" },
    { ...field, id: "phase", fieldKey: "phase", label: "当前阶段" },
    { ...field, id: "notes", fieldKey: "notes", label: "详细说明" },
    {
      ...field,
      id: "secret",
      fieldKey: "secret",
      label: "隐藏字段",
      access: "HIDDEN",
    },
  ],
  defaultView: {
    code: "default",
    name: "默认",
    columnFieldKeys: ["phase", "secret"],
    sort: { field: "updatedAt", direction: "desc" },
  },
  actions: {
    canRead: true,
    canCreate: false,
    canUpdate: false,
    canDelete: false,
  },
  scopes: { read: "ALL", update: "ALL" },
};
const editableSchema = {
  ...schema,
  fields: schema.fields.map((entry) =>
    entry.fieldKey === "name" ? { ...entry, access: "EDIT" as const } : entry,
  ),
  actions: { ...schema.actions, canUpdate: true },
};
const record: RecordSummary = {
  id: "r1",
  recordNo: "1",
  inPublicPool: false,
  ownershipExpiresAt: null,
  title: "客户甲",
  version: 7,
  ownerMemberId: "m1",
  values: {
    name: "客户甲",
    phase: "洽谈中",
    notes: "长业务说明",
    secret: "不可见",
  },
  createdAt: "2026-10-01",
  updatedAt: "2026-10-01",
};

describe("record detail page", () => {
  it("uses the record's callable fields even when the table allows another number", async () => {
    const client = new QueryClient();
    const phoneFields = [
      {
        ...field,
        id: "phone",
        fieldKey: "phone",
        label: "手机号",
        type: "PHONE" as const,
      },
      {
        ...field,
        id: "backup",
        fieldKey: "backup",
        label: "备用电话",
        type: "PHONE" as const,
      },
    ];
    const key = ["telephony-runtime", "northwind", schema.object.code];
    const runtime = { enabled: true, available: true, fields: phoneFields };
    client.setQueryData([...key, null], runtime);
    client.setQueryData([...key, record.id], {
      ...runtime,
      fields: [phoneFields[1]],
    });
    render(
      <QueryClientProvider client={client}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={{ ...schema, fields: [...schema.fields, ...phoneFields] }}
          record={{
            ...record,
            values: {
              ...record.values,
              phone: "13810000005",
              backup: "+8613810000006",
            },
          }}
          onClose={vi.fn()}
          onChanged={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "拨打手机号" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "拨打备用电话" }));
    const panel = within(
      await screen.findByRole("complementary", { name: "电话面板" }),
    );
    expect(panel.getByText("拨给 客户甲")).toBeVisible();
    expect(panel.getByText("138 1000 0006")).toBeVisible();
    expect(panel.queryByText("138 1000 0005")).not.toBeInTheDocument();
  });

  it("reports a committed deletion separately when its refresh callback rejects", async () => {
    const api = { ...recordApi, remove: vi.fn().mockResolvedValue(undefined) };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={schema}
          record={record}
          canDelete
          api={api}
          onClose={vi.fn()}
          onChanged={async () => {
            throw new Error("refresh unavailable");
          }}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除记录" }));
    fireEvent.click(await screen.findByRole("button", { name: "删除记录" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "记录已删除，但刷新暂时失败。请返回列表重新载入，不要重复删除。",
    );
    expect(api.remove).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "更多操作" })).toBeDisabled();
  });
  it("keeps a saved-record refresh warning visible after leaving edit mode", async () => {
    const api = {
      ...recordApi,
      update: vi.fn().mockResolvedValue({ ...record, version: 8 }),
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={editableSchema}
          record={record}
          initialEditing
          api={api}
          onClose={vi.fn()}
          onChanged={async () => {
            throw new Error("refresh unavailable");
          }}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "记录已保存，但刷新暂时失败。请重新载入查看最新记录，不要重复提交。",
    );
    expect(
      screen.queryByRole("button", { name: "保存修改" }),
    ).not.toBeInTheDocument();
  });
  it("does not close a new edit session when the previous refresh finishes", async () => {
    const api = {
      ...recordApi,
      update: vi.fn().mockResolvedValue({ ...record, version: 8 }),
    };
    let rejectRefresh!: (error: Error) => void;
    const refresh = new Promise<void>((_, reject) => {
      rejectRefresh = reject;
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={editableSchema}
          record={record}
          initialEditing
          api={api}
          onClose={vi.fn()}
          onChanged={async () => refresh}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "客户名称" }), {
      target: { value: "第一次保存" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "客户名称" })).toBeDisabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /^取\s*消$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^编\s*辑$/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "客户名称" }), {
      target: { value: "新会话输入" },
    });

    await act(async () => {
      rejectRefresh(new Error("refresh unavailable"));
    });

    expect(screen.getByRole("button", { name: "保存修改" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "客户名称" })).toHaveValue(
      "新会话输入",
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "记录已保存，但刷新暂时失败",
    );
  });

  it("keeps the new edit input when an old HTTP save returns before a failed refresh", async () => {
    let resolveUpdate!: (saved: RecordSummary) => void;
    const api = {
      ...recordApi,
      update: vi.fn().mockReturnValue(
        new Promise<RecordSummary>((resolve) => {
          resolveUpdate = resolve;
        }),
      ),
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={editableSchema}
          record={record}
          initialEditing
          api={api}
          onClose={vi.fn()}
          onChanged={async () => {
            throw new Error("refresh unavailable");
          }}
        />
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "客户名称" }), {
      target: { value: "旧保存输入" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /^取\s*消$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^编\s*辑$/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "客户名称" }), {
      target: { value: "新会话输入" },
    });

    await act(async () => {
      resolveUpdate({ ...record, version: 8, title: "旧保存输入" });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "记录已保存，但刷新暂时失败",
    );
    expect(screen.getByRole("textbox", { name: "客户名称" })).toHaveValue(
      "新会话输入",
    );
    expect(screen.getByRole("button", { name: "保存修改" })).toBeEnabled();
  });

  it("keeps the new draft when an old HTTP save successfully updates the parent record", async () => {
    let resolveUpdate!: (saved: RecordSummary) => void;
    const api = {
      ...recordApi,
      update: vi.fn().mockReturnValue(
        new Promise<RecordSummary>((resolve) => {
          resolveUpdate = resolve;
        }),
      ),
    };
    const client = new QueryClient();
    let currentRecord = record;
    const view = () => (
      <QueryClientProvider client={client}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={editableSchema}
          record={currentRecord}
          initialEditing
          api={api}
          onClose={vi.fn()}
          onChanged={async (saved) => {
            currentRecord = saved!;
            rendered.rerender(view());
          }}
        />
      </QueryClientProvider>
    );
    const rendered = render(view());
    fireEvent.change(screen.getByRole("textbox", { name: "客户名称" }), {
      target: { value: "旧保存输入" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /^取\s*消$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^编\s*辑$/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "客户名称" }), {
      target: { value: "新会话输入" },
    });
    await act(async () => {
      resolveUpdate({
        ...record,
        version: 8,
        title: "旧保存输入",
        values: { ...record.values, name: "旧保存输入" },
      });
    });
    expect(screen.getByText("旧保存输入")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "客户名称" })).toHaveValue(
      "新会话输入",
    );
    expect(screen.getByRole("button", { name: "保存修改" })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps a new edit session open when a save cancelled mid-request resolves later", async () => {
    let resolveUpdate!: (saved: RecordSummary) => void;
    const api = {
      ...recordApi,
      update: vi.fn().mockReturnValue(
        new Promise<RecordSummary>((resolve) => {
          resolveUpdate = resolve;
        }),
      ),
    };
    const onChanged = vi.fn().mockResolvedValue(undefined);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={editableSchema}
          record={record}
          initialEditing
          api={api}
          onClose={vi.fn()}
          onChanged={onChanged}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "客户名称" }), {
      target: { value: "第一次保存" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /^取\s*消$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^编\s*辑$/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "客户名称" }), {
      target: { value: "第二次输入" },
    });

    await act(async () => {
      resolveUpdate({ ...record, version: 8 });
    });

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "保存修改" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "客户名称" })).toHaveValue(
      "第二次输入",
    );
  });

  it("does not claim an assigned owner is unassigned when the roster is unavailable", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={schema}
          record={record}
          onClose={vi.fn()}
          onChanged={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(
      within(screen.getByRole("region", { name: "负责人与流转" })).getByText(
        "其他成员",
      ),
    ).toBeVisible();
  });

  it("tells a member without the roster that they own the record", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={schema}
          record={record}
          currentMemberId="m1"
          onClose={vi.fn()}
          onChanged={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(
      within(screen.getByRole("region", { name: "负责人与流转" })).getByText(
        "我",
        { ignore: '[aria-hidden="true"]' },
      ),
    ).toBeVisible();
  });
  it("shows visible fields and the owner alongside workflow and counted activity tabs", () => {
    const client = new QueryClient();
    client.setQueryData(
      ["relations", "northwind", "customers", "r1"],
      [{ id: "link1" }],
    );
    client.setQueryData(["attachments", "northwind", "customers", "r1"], []);
    render(
      <QueryClientProvider client={client}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={schema}
          record={record}
          members={[{ id: "m1", displayName: "林晨" }]}
          onClose={vi.fn()}
          onChanged={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const info = screen.getByRole("region", { name: "记录信息" });
    expect(within(info).getByText("洽谈中")).toBeVisible();
    expect(within(info).getByText("长业务说明")).toBeVisible();
    expect(within(info).queryByText("不可见")).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "负责人与流转" })).getByText(
        "林晨",
      ),
    ).toBeVisible();
    expect(screen.getByRole("region", { name: "工作流" })).toBeVisible();
    expect(screen.getByRole("region", { name: "下一步跟进" })).toBeVisible();
    expect(screen.getByRole("tab", { name: /关联.*1/ })).toBeVisible();
    expect(screen.getByRole("tab", { name: /附件.*0/ })).toBeVisible();
    expect(screen.getByText("关联内容")).not.toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: /关联/ }));
    expect(screen.getByText("关联内容")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: /附件/ }));
    expect(screen.getByText("附件内容")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "编辑" }),
    ).not.toBeInTheDocument();
  });
});

it("does not expose editing or follow-up workflows in an employee pool preview", () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecordDetailPage
        tenantCode="northwind"
        schema={{ ...schema, actions: { ...schema.actions, canUpdate: true } }}
        record={{
          ...record,
          inPublicPool: true,
          ownershipExpiresAt: null,
          ownerMemberId: null,
        }}
        initialEditing
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />
    </QueryClientProvider>,
  );
  expect(
    screen.queryByRole("button", { name: "保存修改" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /^编\s*辑$/ }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "工作流" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "下一步跟进" }),
  ).not.toBeInTheDocument();
});

it("opens the communication draft in the current record activity area", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecordDetailPage
        tenantCode="northwind"
        schema={{ ...schema, actions: { ...schema.actions, canUpdate: true } }}
        record={record}
        currentMemberId="m1"
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("tab", { name: "动态" }));
  fireEvent.click(
    within(screen.getByRole("region", { name: "活动历史" })).getByRole(
      "button",
      {
        name: "整理本次沟通",
      },
    ),
  );
  expect(await screen.findByLabelText("沟通原文")).toBeInTheDocument();
});

it.each([
  ["/workspace/northwind/statistics?dashboardCode=sales&compare=1", "返回数据分析"],
  ["/workspace/northwind/follow-ups?status=OVERDUE", "返回跟进待办"],
  ["/workspace/northwind/dashboards/sales", "返回工作台"],
])("names the validated source and preserves its URL for %s", (returnTo,label) => {
  const onClose=vi.fn();
  render(<QueryClientProvider client={new QueryClient()}>
    <RecordDetailPage tenantCode="northwind" schema={schema} record={record} onClose={onClose} onChanged={vi.fn()} returnTo={returnTo}/>
  </QueryClientProvider>);
  const link = screen.getByRole("link", {name:label});
  expect(link).toHaveAttribute("href", returnTo);
  fireEvent.click(link);
  expect(onClose).toHaveBeenCalledOnce();
});
