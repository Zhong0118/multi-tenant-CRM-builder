import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import type {
  RecordSummary,
  RuntimeObjectSchema,
} from "@/features/objects/object-types";
import { RecordDetailPage } from "./record-detail-page";
import { recordApi } from "./record-api";
import { recordPoolApi } from "./record-pool-api";
import { CallJournal } from "@/features/telephony/call-journal";
import { telephonyApi } from "@/features/telephony/telephony-api";

// What the mocked follow-up panel and history report having, if anything.
const counts = vi.hoisted(() => ({
  followUps: undefined as number | undefined,
  activity: undefined as number | undefined,
}));
vi.mock("@/features/follow-ups/follow-up-panel", async () => {
  const { useEffect } = await vi.importActual<typeof import("react")>("react");
  return {
    FollowUpPanel: ({
      onOpenCount,
    }: {
      onOpenCount?: (count: number) => void;
    }) => {
      useEffect(() => {
        if (counts.followUps !== undefined) onOpenCount?.(counts.followUps);
      }, [onOpenCount]);
      return null;
    },
  };
});
vi.mock("./record-activity-timeline", async () => {
  const { useEffect } = await vi.importActual<typeof import("react")>("react");
  return {
    RecordActivityTimeline: ({
      action,
      onCount,
    }: {
      action?: ReactNode;
      onCount?: (count: number) => void;
    }) => {
      useEffect(() => {
        if (counts.activity !== undefined) onCount?.(counts.activity);
      }, [onCount]);
      return <section aria-label="活动历史">{action}</section>;
    },
  };
});
vi.mock("./record-relations-panel", () => ({
  RecordRelationsPanel: () => null,
}));
vi.mock("@/features/attachments/record-attachments-panel", () => ({
  RecordAttachmentsPanel: () => null,
}));
vi.mock("./record-workflow-panel", () => ({ RecordWorkflowPanel: () => null }));
vi.mock("@/features/automations/record-automation-panel", () => ({
  RecordAutomationPanel: () => null,
}));

it.each([false, true])(
  "opens a linked follow-up over the saved tab (added after mount: %s)",
  (afterMount) => {
    window.localStorage.setItem("crm.record.tab.northwind.me", "attachments");
    const record: RecordSummary = {
      id: "r1",
      recordNo: "1",
      title: "客户甲",
      version: 7,
      ownerMemberId: "me",
      inPublicPool: false,
      ownershipExpiresAt: null,
      values: { name: "客户甲" },
      createdAt: "2026-10-23T00:00:00Z",
      updatedAt: "2026-10-23T00:00:00Z",
    };
    const schema: RuntimeObjectSchema = {
      publication: { number: 1, publishedAt: "2026-10-23T00:00:00Z" },
      object: {
        code: "customers",
        name: "客户",
        description: null,
        titleFieldKey: "name",
        icon: null,
        sortOrder: 1,
      },
      fields: [],
      defaultView: {
        code: "default",
        name: "默认",
        columnFieldKeys: [],
        sort: { field: "updatedAt", direction: "desc" },
      },
      actions: {
        canRead: true,
        canCreate: true,
        canUpdate: true,
        canDelete: false,
      },
      scopes: { read: "OWN", update: "OWN" },
    };
    const client = new QueryClient();
    const view = (followUpId?: string) => (
      <QueryClientProvider client={client}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={schema}
          record={record}
          currentMemberId="me"
          followUpId={followUpId}
          onClose={vi.fn()}
          onChanged={vi.fn()}
        />
      </QueryClientProvider>
    );
    const rendered = render(view(afterMount ? undefined : "follow-up-1"));
    if (afterMount) {
      expect(screen.getByRole("tab", { name: "附件" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      rendered.rerender(view("follow-up-1"));
    }
    expect(screen.getByRole("tab", { name: "跟进" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(window.localStorage.getItem("crm.record.tab.northwind.me")).toBe(
      "attachments",
    );
  },
);

it.each([
  [3, "动态"],
  [0, "跟进"],
] as const)(
  "with nothing left to follow up and %i activities, opens on %s",
  async (activity, opened) => {
    window.localStorage.removeItem("crm.record.tab.northwind.me");
    counts.followUps = 0;
    counts.activity = activity;
    const record: RecordSummary = {
      id: "r1",
      recordNo: "1",
      title: "客户甲",
      version: 7,
      ownerMemberId: "me",
      inPublicPool: false,
      ownershipExpiresAt: null,
      values: { name: "客户甲" },
      createdAt: "2026-10-23T00:00:00Z",
      updatedAt: "2026-10-23T00:00:00Z",
    };
    const schema: RuntimeObjectSchema = {
      publication: { number: 1, publishedAt: "2026-10-23T00:00:00Z" },
      object: {
        code: "customers",
        name: "客户",
        description: null,
        titleFieldKey: "name",
        icon: null,
        sortOrder: 1,
      },
      fields: [],
      defaultView: {
        code: "default",
        name: "默认",
        columnFieldKeys: [],
        sort: { field: "updatedAt", direction: "desc" },
      },
      actions: {
        canRead: true,
        canCreate: true,
        canUpdate: true,
        canDelete: false,
      },
      scopes: { read: "OWN", update: "OWN" },
    };
    try {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <RecordDetailPage
            tenantCode="northwind"
            schema={schema}
            record={record}
            currentMemberId="me"
            onClose={vi.fn()}
            onChanged={vi.fn()}
          />
        </QueryClientProvider>,
      );
      const followUps = screen.getByRole("tab", { name: /^跟进/ });
      await waitFor(() => expect(followUps).toHaveTextContent("0"));
      expect(
        screen.getByRole("tab", { name: new RegExp(`^${opened}`) }),
      ).toHaveAttribute("aria-selected", "true");
      // Asking for 跟进 keeps it, even with nothing in it.
      fireEvent.click(followUps);
      expect(followUps).toHaveAttribute("aria-selected", "true");
    } finally {
      counts.followUps = undefined;
      counts.activity = undefined;
    }
  },
);

const actions = [
  { action: "detail", editFirst: false },
  { action: "dock-confirm", editFirst: false },
  { action: "dock-sync", editFirst: false },
  { action: "dock-retry", editFirst: false },
  { action: "detail", editFirst: true },
  { action: "dock-confirm", editFirst: true },
  { action: "dock-sync", editFirst: true },
  { action: "dock-retry", editFirst: true },
  { action: "dock-confirm", editFirst: true, concurrent: true },
];
it.each(actions)("checks the draft version for %j", async (scenario) => {
  const { action, editFirst, concurrent } = scenario;
  const original: RecordSummary = {
    id: "r1",
    recordNo: "1",
    title: "客户甲",
    version: 7,
    ownerMemberId: "me",
    inPublicPool: false,
    poolStage: action === "dock-sync" ? "FOLLOWING" : "PENDING_CONTACT",
    ownershipExpiresAt: "2026-10-24T00:00:00Z",
    values: { name: "客户甲" },
    createdAt: "2026-10-23T00:00:00Z",
    updatedAt: "2026-10-23T00:00:00Z",
  };
  const updated: RecordSummary = {
    ...original,
    version: concurrent ? 9 : 8,
    values: concurrent ? { name: "其他人的更新" } : original.values,
    poolStage: "FOLLOWING",
    poolLastFollowUpAt: "2026-10-23T01:00:00Z",
  };
  const schema: RuntimeObjectSchema = {
    publication: { number: 1, publishedAt: "2026-10-23T00:00:00Z" },
    object: {
      code: "customers",
      name: "客户",
      description: null,
      titleFieldKey: "name",
      icon: null,
      sortOrder: 1,
    },
    fields: [
      {
        id: "name",
        fieldKey: "name",
        label: "客户名称",
        type: "TEXT",
        access: "EDIT",
        required: true,
        defaultValue: null,
        validation: {},
        config: {},
        sortOrder: 1,
        isSystem: false,
      },
    ],
    defaultView: {
      code: "default",
      name: "默认",
      columnFieldKeys: ["name"],
      sort: { field: "updatedAt", direction: "desc" },
    },
    actions: {
      canRead: true,
      canCreate: true,
      canUpdate: true,
      canDelete: false,
    },
    scopes: { read: "OWN", update: "OWN" },
  };
  let finishConfirmation!: (result: {
    recordId: string;
    version: number;
  }) => void;
  let finishRefresh!: (result: RecordSummary) => void;
  const confirmation = new Promise<{ recordId: string; version: number }>(
    (resolve) => {
      finishConfirmation = resolve;
    },
  );
  const refresh = new Promise<RecordSummary>((resolve) => {
    finishRefresh = resolve;
  });
  const ownership = vi
    .spyOn(recordPoolApi, "changeOwnership")
    .mockReturnValue(confirmation);
  const sync = vi
    .spyOn(telephonyApi, "syncNote")
    .mockImplementation(async () => {
      await confirmation;
      return { accepted: true };
    });
  const api = {
    ...recordApi,
    detail: vi.fn().mockReturnValue(refresh),
    update: vi.fn().mockResolvedValue({ ...updated, version: 9 }),
  };
  if (action === "dock-retry")
    api.detail.mockRejectedValueOnce(new Error("offline"));
  if (concurrent) {
    api.update.mockRejectedValueOnce({
      status: 409,
      code: "RECORD_VERSION_CONFLICT",
      message: "该记录已被其他人修改",
      requestId: "conflict",
    });
  }
  function Host() {
    const [record, setRecord] = useState(original);
    return (
      <RecordDetailPage
        tenantCode="northwind"
        schema={schema}
        record={record}
        currentMemberId="me"
        poolConfig={{
          enabled: true,
          version: 1,
          ownershipTtlHours: null,
          lifecycleEnabled: true,
          contactTtlHours: 24,
          followUpTtlHours: 720,
        }}
        api={api}
        onClose={vi.fn()}
        onChanged={(next) => {
          if (next) setRecord(next);
        }}
      />
    );
  }
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Host />
      {action !== "detail" && (
        <CallJournal
          tenantCode="northwind"
          allowManual={false}
          call={{
            id: "call-1",
            requestId: "req",
            actorMemberId: "me",
            actorName: "我",
            canAnnotate: true,
            unlinked: false,
            manual: false,
            mode: "MOCK",
            status: "ENDED",
            note: "确认需求",
            callerPhone: "10000000000",
            calleePhone: null,
            fieldKey: null,
            beganAt: null,
            endedAt: null,
            durationSeconds: null,
            recordingUrl: null,
            failureReason: null,
            createdAt: original.createdAt,
            objectCode: schema.object.code,
            recordId: original.id,
            recordTitle: original.title,
            protection: {
              stage: action === "dock-sync" ? "FOLLOWING" : "PENDING_CONTACT",
              version: original.version,
              expiresAt: original.ownershipExpiresAt!,
            },
          }}
        />
      )}
    </QueryClientProvider>,
  );
  try {
    expect(screen.getByRole("button", { name: "整理本次沟通" })).toHaveClass(
      "ant-btn-primary",
    );
    expect(screen.getByRole("button", { name: /^编\s*辑$/ })).not.toHaveClass(
      "ant-btn-primary",
    );
    fireEvent.click(screen.getByRole("tab", { name: "动态" }));
    const timeline = await screen.findByRole("region", { name: "活动历史" });
    expect(
      within(timeline).getByRole("button", { name: "整理本次沟通" }),
    ).toHaveClass("ant-btn-primary");
    expect(
      screen.getAllByRole("button", { name: "整理本次沟通" }),
    ).toHaveLength(1);
    function startEdit() {
      fireEvent.click(screen.getByRole("button", { name: /^编\s*辑$/ }));
      fireEvent.change(screen.getByRole("textbox", { name: "客户名称" }), {
        target: { value: "已确认需求的客户" },
      });
    }
    if (editFirst) startEdit();
    const blockedButton = () =>
      screen.getByRole("button", {
        name: editFirst ? "保存修改" : /^编\s*辑$/,
      });
    if (action === "detail") {
      fireEvent.click(
        screen.getByRole("button", { name: "确认已联系 客户甲" }),
      );
    }
    fireEvent.click(
      await screen.findByRole("button", {
        name: action === "dock-sync" ? /同步记为人工跟进/ : "确认建立联系",
      }),
    );
    await waitFor(() =>
      expect(action === "dock-sync" ? sync : ownership).toHaveBeenCalled(),
    );
    await waitFor(() => expect(blockedButton()).toBeDisabled());
    fireEvent.click(blockedButton());
    expect(api.update).not.toHaveBeenCalled();
    if (!editFirst) {
      expect(screen.queryByRole("button", { name: "保存修改" })).toBeNull();
    }

    await act(async () => {
      finishConfirmation({ recordId: "r1", version: 8 });
    });
    await waitFor(() => expect(api.detail).toHaveBeenCalled());
    expect(blockedButton()).toBeDisabled();
    if (action === "dock-retry") {
      fireEvent.click(await screen.findByRole("button", { name: "重试刷新" }));
      await waitFor(() => expect(api.detail).toHaveBeenCalledTimes(2));
      expect(ownership).toHaveBeenCalledTimes(1);
    }

    await act(async () => {
      finishRefresh(updated);
    });
    await waitFor(() => expect(blockedButton()).toBeEnabled());
    expect(
      screen.queryByRole("button", { name: "确认已联系 客户甲" }),
    ).toBeNull();
    if (!editFirst) startEdit();
    const name = screen.getByRole("textbox", { name: "客户名称" });
    expect(name).toHaveValue("已确认需求的客户");
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith("northwind", "customers", "r1", {
        version: concurrent ? 7 : 8,
        values: { name: "已确认需求的客户" },
      }),
    );
    if (concurrent) {
      await screen.findByRole("button", { name: "重新载入记录" });
      expect(name).toHaveValue("已确认需求的客户");
    }
  } finally {
    sync.mockRestore();
    ownership.mockRestore();
  }
});

it.each(["other", null])(
  "does not open an editor outside OWN scope (owner: %s)",
  (ownerMemberId) => {
    const record: RecordSummary = {
      id: "r-readonly",
      recordNo: "2",
      title: "其他客户",
      version: 1,
      ownerMemberId,
      inPublicPool: false,
      ownershipExpiresAt: null,
      values: {},
      createdAt: "2026-10-23T00:00:00Z",
      updatedAt: "2026-10-23T00:00:00Z",
    };
    const schema: RuntimeObjectSchema = {
      publication: { number: 1, publishedAt: "2026-10-23T00:00:00Z" },
      object: {
        code: "customers",
        name: "客户",
        description: null,
        titleFieldKey: "name",
        icon: null,
        sortOrder: 1,
      },
      fields: [],
      defaultView: {
        code: "default",
        name: "默认",
        columnFieldKeys: [],
        sort: { field: "updatedAt", direction: "desc" },
      },
      actions: {
        canRead: true,
        canCreate: true,
        canUpdate: true,
        canDelete: false,
      },
      scopes: { read: "ALL", update: "OWN" },
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecordDetailPage
          tenantCode="northwind"
          schema={schema}
          record={record}
          currentMemberId="me"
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
  },
);

it("leads with the stage and amount, leaving out what is hidden or empty", () => {
  const field = (fieldKey: string, label: string, type: "MONEY" | "SINGLE_SELECT") => ({
    id: fieldKey,
    fieldKey,
    label,
    type,
    access: "EDIT" as const,
    required: false,
    defaultValue: null,
    validation: {},
    config: {},
    sortOrder: 1,
    isSystem: false,
  });
  const schema: RuntimeObjectSchema = {
    publication: { number: 1, publishedAt: "2026-10-23T00:00:00Z" },
    object: {
      code: "deals",
      name: "商机",
      description: null,
      titleFieldKey: "name",
      icon: null,
      sortOrder: 1,
    },
    fields: [
      field("stage", "阶段", "SINGLE_SELECT"),
      field("amount", "金额", "MONEY"),
    ],
    defaultView: {
      code: "default",
      name: "默认",
      columnFieldKeys: [],
      sort: { field: "updatedAt", direction: "desc" },
    },
    actions: { canRead: true, canCreate: true, canUpdate: true, canDelete: false },
    scopes: { read: "OWN", update: "OWN" },
  };
  const record: RecordSummary = {
    id: "r1",
    recordNo: "1",
    title: "商机甲",
    version: 1,
    ownerMemberId: "me",
    inPublicPool: false,
    ownershipExpiresAt: null,
    values: { stage: "won", amount: "1200" },
    createdAt: "2026-10-23T00:00:00Z",
    updatedAt: "2026-10-23T00:00:00Z",
  };
  const view = (next: RecordSummary) => (
    <QueryClientProvider client={new QueryClient()}>
      <RecordDetailPage
        tenantCode="northwind"
        schema={schema}
        record={next}
        currentMemberId="me"
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(view(record));
  const facts = () => screen.getByLabelText("关键信息");
  expect(facts()).toHaveTextContent("阶段won金额1,200.00");
  rerender(
    view({
      ...record,
      values: { stage: null, amount: "1200" },
      fieldAccess: { stage: "EDIT", amount: "HIDDEN" },
    }),
  );
  expect(facts()).not.toHaveTextContent("阶段");
  expect(facts()).not.toHaveTextContent("金额");
});
