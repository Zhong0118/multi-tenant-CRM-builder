import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { RuntimeObjectSchema } from "@/features/objects/object-types";

import type { RecordApi } from "./record-api";
import { RecordForm } from "./record-form";
import { NewRecordPanel } from "./new-record-panel";
import { recordApi as defaultRecordApi } from "./record-api";
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

function schema(
  overrides: Partial<RuntimeObjectSchema> = {},
): RuntimeObjectSchema {
  return {
    publication: { number: 1, publishedAt: "2026-08-21T00:00:00.000Z" },
    object: {
      code: "customers",
      name: "客户资料",
      description: null,
      titleFieldKey: "name",
      icon: null,
      sortOrder: 10,
    },
    fields: [
      {
        id: "f-name",
        fieldKey: "name",
        label: "客户名称",
        type: "TEXT",
        required: true,
        defaultValue: null,
        validation: {},
        config: {},
        sortOrder: 1,
        isSystem: false,
        access: "EDIT",
      },
      {
        id: "f-amount",
        fieldKey: "amount",
        label: "合同金额",
        type: "MONEY",
        required: false,
        defaultValue: null,
        validation: { scale: 2 },
        config: {},
        sortOrder: 2,
        isSystem: false,
        access: "EDIT",
      },
      {
        id: "f-rating",
        fieldKey: "rating",
        label: "客户评级",
        type: "SINGLE_SELECT",
        required: false,
        defaultValue: null,
        validation: {},
        config: { options: [{ key: "gold", label: "金牌", status: "ACTIVE" }] },
        sortOrder: 3,
        isSystem: false,
        access: "READ_ONLY",
      },
    ],
    defaultView: {
      code: "default",
      name: "默认视图",
      columnFieldKeys: ["name", "amount"],
      sort: { field: "updatedAt", direction: "desc" },
    },
    actions: {
      canCreate: true,
      canRead: true,
      canUpdate: true,
      canDelete: false,
    },
    scopes: { read: "OWN", update: "OWN" },
    ...overrides,
  } as RuntimeObjectSchema;
}

const savedRecord = {
  id: "record-1",
  recordNo: "1",
  inPublicPool: false,
  ownershipExpiresAt: null,
  title: "百杰",
  ownerMemberId: "member-lin",
  values: { name: "百杰" },
  version: 4,
  createdAt: "2026-08-21T00:00:00.000Z",
  updatedAt: "2026-08-21T00:00:00.000Z",
};

function recordApi(overrides: Partial<RecordApi> = {}): RecordApi {
  return {
    list: vi.fn(),
    create: vi.fn().mockResolvedValue(savedRecord),
    detail: vi.fn(),
    update: vi.fn().mockResolvedValue(savedRecord),
    remove: vi.fn(),
    listActivities: vi.fn(),
    createActivity: vi.fn(),
    deleteActivity: vi.fn(),
    export: vi.fn(),
    batchUpdate: vi.fn(),
    importRows: vi.fn(),
    ...overrides,
  };
}

function renderForm(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const conflict = {
  code: "RECORD_VERSION_CONFLICT",
  message: "记录已被其他成员更新。",
  fieldErrors: {},
  requestId: "req_conflict",
  status: 409,
};

describe("Attachment fields", () => {
  it("keeps the editor open through a pending update and its staged upload", async () => {
    const testSchema = schema();
    testSchema.fields.push({
      ...testSchema.fields[0],
      id: "f-cover",
      fieldKey: "cover",
      label: "封面",
      type: "ATTACHMENT",
      required: false,
      config: { display: "image", maxFiles: 1 },
    });
    const update = Promise.withResolvers<typeof savedRecord>();
    const upload = Promise.withResolvers<Response>();
    const post = vi.fn().mockReturnValue(upload.promise);
    const onSaved = vi.fn();
    vi.stubGlobal("fetch", post);
    try {
      renderForm(
        <RecordForm
          tenantCode="northwind"
          schema={testSchema}
          record={savedRecord}
          api={recordApi({ update: () => update.promise })}
          onSaved={onSaved}
          onCancel={vi.fn()}
        />,
      );
      fireEvent.change(screen.getByLabelText("客户名称"), {
        target: { value: "百杰出版" },
      });
      fireEvent.change(screen.getByLabelText("选择封面文件"), {
        target: { files: [new File(["x"], "cover.jpg")] },
      });
      fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
      const cancel = screen.getByRole("button", { name: /^取\s*消$/ });
      await waitFor(() => expect(cancel).toBeDisabled());
      expect(post).not.toHaveBeenCalled();
      update.resolve(savedRecord);
      await waitFor(() => expect(post).toHaveBeenCalledOnce());
      expect(cancel).toBeDisabled();
      upload.resolve(new Response(null, { status: 201 }));
      await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not patch ordinary values for an attachment-only edit", async () => {
    const testSchema = schema();
    testSchema.fields = [
      { ...testSchema.fields[0], access: "READ_ONLY" },
      {
        ...testSchema.fields[0],
        id: "f-cover",
        fieldKey: "cover",
        label: "封面",
        type: "ATTACHMENT",
        required: false,
        config: { display: "image", maxFiles: 1 },
      },
    ];
    const api = recordApi();
    const onSaved = vi.fn();
    const post = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", post);
    try {
      renderForm(
        <RecordForm
          tenantCode="northwind"
          schema={testSchema}
          record={savedRecord}
          api={api}
          onSaved={onSaved}
        />,
      );
      fireEvent.change(screen.getByLabelText("选择封面文件"), {
        target: { files: [new File(["x"], "cover.jpg")] },
      });
      fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
      await waitFor(() => expect(onSaved).toHaveBeenCalledWith(savedRecord));
      expect(api.update).not.toHaveBeenCalled();
      expect(post).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("keeps uploads separate from values and retries only files left after a partial failure", async () => {
    const testSchema = schema();
    testSchema.fields.push({
      ...testSchema.fields[0],
      id: "f-docs",
      label: "投稿资料",
      fieldKey: "docs",
      required: false,
      type: "ATTACHMENT",
      config: { display: "file", maxFiles: 3 },
    });
    const api = recordApi();
    const onSaved = vi.fn();
    const post = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", post);
    try {
      renderForm(
        <RecordForm
          tenantCode="northwind"
          schema={testSchema}
          api={api}
          onSaved={onSaved}
        />,
      );
      fireEvent.change(screen.getByRole("textbox", { name: "客户名称" }), {
        target: { value: "百杰" },
      });
      fireEvent.change(screen.getByLabelText("选择投稿资料文件"), {
        target: { files: [new File(["a"], "a.md"), new File(["b"], "b.md")] },
      });
      expect(post).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "创建记录" }));
      const retry = await screen.findByRole("button", { name: "重试剩余附件" });
      expect(api.create).toHaveBeenCalledWith("northwind", "customers", {
        values: { name: "百杰" },
      });
      expect(onSaved).not.toHaveBeenCalled();
      fireEvent.click(retry);
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(api.create).toHaveBeenCalledTimes(1);
      expect(
        post.mock.calls.map(([url, init]) => [
          String(url).split("/records/")[1],
          (init.body.get("file") as File).name,
        ]),
      ).toEqual(
        ["a.md", "b.md", "b.md"].map((name) => [
          "record-1/attachments?fieldId=f-docs",
          name,
        ]),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
describe("RecordForm creating a record", () => {
  it("submits create-only fields on creation while keeping read-only fields locked", async () => {
    const testSchema = schema();
    testSchema.fields[0].access =
      "CREATE_ONLY" as (typeof testSchema.fields)[0]["access"];
    const api = recordApi();
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={testSchema}
        api={api}
        onSaved={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "客户名称" }), {
      target: { value: "首次名称" },
    });
    expect(
      screen.queryByRole("combobox", { name: "客户评级" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "创建记录" }));
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith("northwind", "customers", {
        values: { name: "首次名称" },
      }),
    );
  });

  it("shows saved create-only values without including them in updates", async () => {
    const testSchema = schema();
    testSchema.fields[0].access =
      "CREATE_ONLY" as (typeof testSchema.fields)[0]["access"];
    const api = recordApi();
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={testSchema}
        record={savedRecord}
        api={api}
        onSaved={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole("textbox", { name: "客户名称" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("百杰")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("合同金额"), {
      target: { value: "100" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        "northwind",
        "customers",
        "record-1",
        { version: 4, values: { amount: "100" } },
      ),
    );
  });
  it("locks fields and owner while saving and after commit", async () => {
    let resolve!: (record: typeof savedRecord) => void;
    const api = recordApi({
      create: vi.fn(
        () =>
          new Promise<typeof savedRecord>((done) => {
            resolve = done;
          }),
      ),
    });
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        api={api}
        canChooseOwner
        members={[{ id: "member-lin", displayName: "林员工" }]}
        onSaved={vi.fn()}
      />,
    );
    const name = screen.getByLabelText("客户名称");
    const amount = screen.getByLabelText("合同金额");
    const owner = screen.getByLabelText("负责人");
    fireEvent.change(name, { target: { value: "提交快照" } });
    const submit = screen.getByRole("button", { name: "创建记录" });
    fireEvent.click(submit);
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(name).toBeDisabled();
    expect(amount).toBeDisabled();
    expect(owner).toBeDisabled();
    resolve(savedRecord);
    await waitFor(() => expect(submit).toBeDisabled());
    expect(name).toBeDisabled();
    expect(amount).toBeDisabled();
    expect(owner).toBeDisabled();
    expect(name).toHaveValue("提交快照");
    expect(vi.mocked(api.create).mock.calls[0][2].values).toEqual({
      name: "提交快照",
    });
  });
  it("does not create again while the real create panel waits for its non-awaitable route replacement", async () => {
    router.replace.mockClear();
    const create = vi
      .spyOn(defaultRecordApi, "create")
      .mockResolvedValue(savedRecord);
    renderForm(
      <NewRecordPanel
        tenantCode="northwind"
        schema={schema()}
        members={[]}
        canChooseOwner={false}
      />,
    );
    fireEvent.change(screen.getByLabelText("客户名称"), {
      target: { value: "已提交" },
    });
    const submit = screen.getByRole("button", { name: "创建记录" });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        "/workspace/northwind/objects/customers/record-1",
      ),
    );
    await waitFor(() => expect(submit).toBeDisabled());
    fireEvent.click(submit);
    expect(create).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    create.mockRestore();
  });
  it("reports committed create separately when its refresh callback rejects", async () => {
    const api = recordApi();
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        api={api}
        onSaved={async () => {
          throw new Error("refresh callback unavailable");
        }}
      />,
    );
    fireEvent.change(screen.getByLabelText("客户名称"), {
      target: { value: "已提交" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建记录" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "记录已保存，但刷新暂时失败。请重新载入查看最新记录，不要重复提交。",
    );
    expect(screen.queryByText(/服务暂时不可用/)).not.toBeInTheDocument();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("客户名称")).toHaveValue("已提交");
  });
  it("submits only the fields the member may edit", async () => {
    const api = recordApi();
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        api={api}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("客户名称"), {
      target: { value: "百杰" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建记录" }));

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    const [, , body] = vi.mocked(api.create).mock.calls[0];
    expect(body.values).toEqual({ name: "百杰" });
    expect(body.values).not.toHaveProperty("rating");
  });

  it("never renders an editable control for a read-only field", () => {
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        api={recordApi()}
        onSaved={vi.fn()}
      />,
    );

    expect(screen.getByText("客户评级")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getAllByText("当前只读").length).toBeGreaterThan(0);
  });

  it("reports a required field instead of sending an invalid payload", async () => {
    const api = recordApi();
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        api={api}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "创建记录" }));

    expect(await screen.findByText("请填写客户名称。")).toBeInTheDocument();
    expect(screen.queryByText(/个必填字段没填/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("客户名称")).toHaveFocus();
    expect(api.create).not.toHaveBeenCalled();
  });

  it("keeps an employee out of the owner control", () => {
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        api={recordApi()}
        onSaved={vi.fn()}
      />,
    );

    expect(screen.queryByLabelText("负责人")).not.toBeInTheDocument();
  });

  it("lets an administrator hand the record to another member", async () => {
    const api = recordApi();
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        api={api}
        canChooseOwner
        members={[
          { id: "member-lin", displayName: "林员工" },
          { id: "member-chen", displayName: "陈管理员" },
        ]}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("客户名称"), {
      target: { value: "百杰" },
    });
    fireEvent.mouseDown(screen.getByLabelText("负责人"));
    fireEvent.click(screen.getByTitle("林员工"));
    fireEvent.click(screen.getByRole("button", { name: "创建记录" }));

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.create).mock.calls[0][2].ownerMemberId).toBe(
      "member-lin",
    );
  });
});

describe("RecordForm updating a record", () => {
  const existing = {
    ...savedRecord,
    version: 3,
    values: { name: "百杰", amount: "1200.00", rating: "gold" },
  };

  it("sends the version it was editing so a stale write is rejected", async () => {
    const api = recordApi();
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        record={existing}
        api={api}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("客户名称"), {
      target: { value: "百杰科技" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const [, , recordId, body] = vi.mocked(api.update).mock.calls[0];
    expect(recordId).toBe("record-1");
    expect(body.version).toBe(3);
    expect(body.values).toEqual({ name: "百杰科技", amount: "1200.00" });
    expect(body.values).not.toHaveProperty("rating");
  });

  it("keeps the entered values and offers a reload on a version conflict", async () => {
    const api = recordApi({
      update: vi.fn().mockRejectedValue(conflict),
    });
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        record={existing}
        api={api}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("客户名称"), {
      target: { value: "百杰科技" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    expect(
      await screen.findByRole("button", { name: "重新载入记录" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("客户名称")).toHaveValue("百杰科技");
  });

  it("shows a server field error against the field it belongs to", async () => {
    const api = recordApi({
      update: vi.fn().mockRejectedValue({
        code: "FIELD_INVALID",
        message: "字段值格式不正确。",
        fieldErrors: { amount: ["金额最多 2 位小数。"] },
        requestId: "req_invalid",
        status: 400,
      }),
    });
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        record={existing}
        api={api}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    expect(await screen.findByText("金额最多 2 位小数。")).toBeInTheDocument();
    expect(screen.getByLabelText("合同金额")).toHaveValue("1200.00");
    // The banner names the field instead of repeating the reason with a
    // request id.
    expect(
      screen.getByText("有 1 个字段需要修改：合同金额。原因已标在字段下方。"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/req_invalid/)).not.toBeInTheDocument();
  });
});

describe("RecordForm unsaved changes", () => {
  const existing = {
    ...savedRecord,
    version: 3,
    values: { name: "百杰", amount: "1200.00", rating: "gold" },
  };

  it("cancels straight away when nothing changed", () => {
    const onCancel = vi.fn();
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        record={existing}
        api={recordApi()}
        onSaved={vi.fn()}
        onCancel={onCancel}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^取\s?消$/ }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("asks before discarding an edit, and keeps it when the member stays", async () => {
    const onCancel = vi.fn();
    const onDirtyChange = vi.fn();
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        record={existing}
        api={recordApi()}
        onSaved={vi.fn()}
        onCancel={onCancel}
        onDirtyChange={onDirtyChange}
      />,
    );
    fireEvent.change(screen.getByLabelText("客户名称"), {
      target: { value: "百杰科技" },
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: /^取\s?消$/ }));
    expect(
      (await screen.findAllByText("放弃未保存的修改？")).length,
    ).toBeGreaterThan(0);
    expect(onCancel).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getByLabelText("客户名称")).toHaveValue("百杰科技");
    expect(onCancel).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /^取\s?消$/ }));
    const discard = await screen.findAllByRole("button", { name: "放弃修改" });
    fireEvent.click(discard.at(-1)!);
    await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
  });

  it("warns before the page unloads while an edit is unsaved", () => {
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        record={existing}
        api={recordApi()}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    fireEvent.change(screen.getByLabelText("客户名称"), {
      target: { value: "百杰科技" },
    });
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });
});

describe("record-specific field access", () => {
  it("renders teammate fields and sends only explicitly editable values", async () => {
    const api = recordApi();
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        record={{
          ...savedRecord,
          ownerMemberId: "teammate",
          canEditFields: true,
          fieldAccess: { name: "READ_ONLY", amount: "HIDDEN", rating: "EDIT" },
          values: { name: "组员客户", amount: "9988", rating: "gold" },
        }}
        api={api}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText("合同金额")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "客户名称" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "客户评级" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        "northwind",
        "customers",
        "record-1",
        { version: 4, values: { rating: "gold" } },
      ),
    );
  });
  it("blocks a denied record even when table updates are enabled", () => {
    renderForm(
      <RecordForm
        tenantCode="northwind"
        schema={schema()}
        record={{ ...savedRecord, canEditFields: false }}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "保存修改" })).toBeDisabled();
  });
});
