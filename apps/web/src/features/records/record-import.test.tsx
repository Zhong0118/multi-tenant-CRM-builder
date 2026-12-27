import { webcrypto } from "node:crypto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { RuntimeObjectSchema } from "@/features/objects/object-types";

import type { RecordApi } from "./record-api";
import { importBatchId } from "./record-import-file";
import * as importFiles from "./record-import-file";
import * as assistApi from "./record-import-assist-api";
import { importJobApi, type ImportJob } from "./record-import-job-api";
import { ImportProgress } from "./record-import-jobs";
import { RecordImportDrawer } from "./record-import";

const schema = {
  publication: { number: 1, publishedAt: "2026-08-21T00:00:00.000Z" },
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
      id: "f-name",
      fieldKey: "name",
      label: "姓名",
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
      id: "f-status",
      fieldKey: "lead_status",
      label: "线索状态",
      type: "SINGLE_SELECT",
      required: false,
      defaultValue: null,
      validation: {},
      config: {
        options: [{ key: "new", label: "待联系", status: "ACTIVE" }],
      },
      sortOrder: 2,
      isSystem: false,
      access: "EDIT",
    },
    {
      id: "f-owner",
      fieldKey: "owner",
      label: "跟进人",
      type: "MEMBER",
      required: false,
      defaultValue: null,
      validation: {},
      config: {},
      sortOrder: 3,
      isSystem: false,
      access: "EDIT",
    },
  ],
  defaultView: {
    code: "default",
    name: "默认",
    columnFieldKeys: ["name"],
    sort: { field: "updatedAt", direction: "desc" },
  },
  actions: {
    canCreate: true,
    canRead: true,
    canUpdate: true,
    canDelete: false,
  },
  scopes: { read: "ALL", update: "ALL" },
} as RuntimeObjectSchema;

beforeAll(() =>
  Object.defineProperty(globalThis.crypto, "subtle", {
    configurable: true,
    value: webcrypto.subtle,
  }),
);
function recordApi(): RecordApi {
  return {
    importRows: vi.fn<RecordApi["importRows"]>(
      async (_tenant, _object, input) => ({
        created: input.dryRun ? 0 : input.rows.length,
        failed: 0,
        skipped: 0,
        items: input.rows.map((row) => ({
          rowNumber: row.rowNumber,
          status: input.dryRun ? "READY" : "CREATED",
        })),
      }),
    ),
  } as unknown as RecordApi;
}
function setup(
  api = recordApi(),
  objectSchema = schema,
  admin = false,
  poolConfig?: import("./record-pool-api").RecordPoolConfig,
  assistEnabled = false,
  memberKey?: string,
) {
  const onCompleted = vi.fn();
  const onClose = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rendered = render(
    <QueryClientProvider client={client}>
      <RecordImportDrawer
        tenantCode="northwind"
        memberKey={memberKey}
        schema={objectSchema}
        canChooseOwner={admin}
        assistEnabled={assistEnabled}
        poolConfig={poolConfig}
        members={[
          { id: "m1", displayName: "员工甲" },
          { id: "m2", displayName: "员工乙" },
        ]}
        api={api}
        onCompleted={onCompleted}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return { ...rendered, client, api, onCompleted, onClose };
}
function chooseFile(content: BlobPart, name = "records.csv") {
  fireEvent.change(screen.getByLabelText("选择 Excel 或 CSV 文件"), {
    target: { files: [new File([content], name)] },
  });
}
async function checkAndImport() {
  fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
  fireEvent.click(await screen.findByRole("button", { name: /确认导入/ }));
}
describe("RecordImportDrawer", () => {
  it("continues staging the checked plan after a lost receipt and reopens the same job", async () => {
    const api = recordApi();
    const setupJob = () =>
      setup(api, schema, false, undefined, false, "member");
    const base: ImportJob = {
      id: "a056fc76-f11e-49b1-b501-e3ee9f511db7",
      total: 2,
      created: 0,
      skipped: 0,
      failed: 0,
      staged: 0,
      status: "STAGING",
      retryable: false,
      createdAt: "2026-12-27T04:00:00Z",
      updatedAt: "2026-12-27T04:00:00Z",
    };
    let job = base;
    const create = vi
      .spyOn(importJobApi, "create")
      .mockImplementation(async (_scope, { jobId }) => {
        job = { ...job, id: jobId };
        return job;
      });
    const stage = vi
      .spyOn(importJobApi, "stage")
      .mockImplementation(async () => {
        job = { ...job, staged: 2 };
        throw new Error("lost response");
      });
    const control = vi
      .spyOn(importJobApi, "control")
      .mockImplementation(async (_scope, _id, action) => {
        job = { ...job, status: action === "pause" ? "PAUSED" : "QUEUED" };
        return job;
      });
    const list = vi
      .spyOn(importJobApi, "list")
      .mockImplementation(async () => [job]);
    try {
      const first = setupJob();
      chooseFile("姓名\n示例甲\n示例乙");
      await screen.findByLabelText("映射 姓名");
      fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "后台导入 2 行" }),
      );
      await screen.findByText(/未收到完整回执/);
      expect(control).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: /直接导入/ })).toBeNull();
      fireEvent.click(await screen.findByRole("button", { name: "继续提交" }));
      await screen.findByText(/已提交，可以关闭页面/);
      expect(create.mock.calls[0][1]).toEqual(create.mock.calls[1][1]);
      expect(stage).toHaveBeenCalledTimes(1);
      expect(api.importRows).toHaveBeenCalledTimes(1);
      expect(control.mock.calls[0][2]).toBe("submit");
      fireEvent.click(await screen.findByRole("button", { name: "暂停" }));
      await screen.findByText("已暂停");
      first.unmount();
      setupJob();
      fireEvent.click(screen.getByRole("button", { name: "后台任务" }));
      fireEvent.click(await screen.findByRole("button", { name: "继续导入" }));
      await screen.findByText("排队中");
      expect(control.mock.calls.map(([, id, action]) => [id, action])).toEqual([
        [job.id, "submit"],
        [job.id, "pause"],
        [job.id, "resume"],
      ]);
      expect(list).toHaveBeenCalledWith(
        { tenantCode: "northwind", objectCode: "customers" },
        expect.anything(),
      );
    } finally {
      create.mockRestore();
      stage.mockRestore();
      control.mockRestore();
      list.mockRestore();
    }
  });

  it("downloads a formula-safe row report and clears the drawer if the next request is forbidden", async () => {
    const list = vi.spyOn(importJobApi, "list").mockResolvedValue([
      {
        id: "84acec87-3c8e-4e89-aa53-46267db943f5",
        status: "COMPLETED",
        staged: 2,
        total: 2,
        created: 1,
        failed: 1,
        skipped: 0,
        retryable: false,
        createdAt: "2026-12-27T04:00:00Z",
        updatedAt: "2026-12-27T04:00:00Z",
      },
    ]);
    const results = vi
      .spyOn(importJobApi, "results")
      .mockResolvedValueOnce([
        { rowNumber: 2, status: "CREATED" },
        { rowNumber: 4, status: "FAILED", message: "=example" },
      ])
      .mockRejectedValueOnce({
        status: 403,
        code: "OBJECT_ACTION_FORBIDDEN",
        requestId: "test",
        message: "撤权",
      });
    const save = vi
      .spyOn(importFiles, "downloadImportCsv")
      .mockImplementation(() => {});
    try {
      setup(recordApi(), schema, false, undefined, false, "member");
      fireEvent.click(screen.getByRole("button", { name: "后台任务" }));
      const get = await screen.findByRole("button", { name: "下载结果" });
      fireEvent.click(get);
      await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(get).toBeEnabled());
      expect(save).toHaveBeenCalledWith(
        expect.stringContaining(`"4","失败","'=example"`),
        "导入结果-84acec87.csv",
      );
      fireEvent.click(get);
      await screen.findByText("当前已无导入权限，请关闭抽屉");
      expect(screen.queryByText("已完成")).toBeNull();
      expect(save).toHaveBeenCalledTimes(1);
    } finally {
      save.mockRestore();
      results.mockRestore();
      list.mockRestore();
    }
  });

  it("uses admin-only fields for local header detection and mapping while excluding them from AI", async () => {
    const call = vi
      .spyOn(assistApi, "requestImportAssist")
      .mockResolvedValueOnce({
        version: 1,
        generatedAt: "2026-11-25T00:00:00Z",
        columns: [],
        matchFields: [],
      });
    const privateField = {
      ...schema.fields[0],
      fieldKey: "internal_price",
      label: "内部底价",
      importManualOnly: true,
    };
    setup(
      recordApi(),
      { ...schema, fields: [...schema.fields, privateField] },
      true,
      undefined,
      true,
    );
    chooseFile("报价台账\n\n内部底价,客户别称\n987654,样例客户");
    await screen.findByText(/已识别第 3 行为表头/);
    expect(
      screen.getByLabelText("映射 内部底价").closest(".ant-select"),
    ).toHaveTextContent("内部底价（仅手动对照）");
    fireEvent.click(await screen.findByRole("button", { name: "AI 帮我对列" }));
    await waitFor(() => expect(call).toHaveBeenCalled());
    const request = call.mock.lastCall![2];
    expect(request.columns[0]).toMatchObject({
      excluded: true,
      header: "",
      samples: [],
    });
    expect(JSON.stringify(request)).not.toMatch(
      /内部底价|internal_price|987654/,
    );
    call.mockRestore();
  });

  it("keeps a confidently found header row out of the way until asked", async () => {
    setup(recordApi(), schema);
    chooseFile("报价台账\n\n姓名,线索状态\n张三,待联系");
    await screen.findByText(/已识别第 3 行为表头/);
    expect(screen.queryByLabelText("表头在第几行")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "调整" }));
    expect(screen.getByLabelText("表头在第几行")).toBeInTheDocument();
  });

  it("counts only typed cells treated as empty in the checked plan", async () => {
    const { api } = setup(recordApi(), schema);
    chooseFile("姓名,线索状态\nNaN,#N/A\n普通姓名,null");
    await screen.findByText("2 行 · 2 列");
    fireEvent.click(await screen.findByRole("button", { name: "检查数据" }));
    await screen.findByText("已把 2 格 NaN/#N/A 按空值处理");
    expect(api.importRows).toHaveBeenCalledWith(
      "northwind",
      "customers",
      expect.objectContaining({
        rows: [
          { rowNumber: 2, values: { name: "NaN", lead_status: null } },
          { rowNumber: 3, values: { name: "普通姓名", lead_status: null } },
        ],
      }),
    );
  });
  it("asks for header confirmation when the width fallback selects the header, then applies and restores mappings", async () => {
    const call = vi
      .spyOn(assistApi, "requestImportAssist")
      .mockResolvedValueOnce({
        version: 1,
        generatedAt: "2026-11-24T00:00:00Z",
        matchFields: ["name"],
        columns: [
          {
            col: "C1",
            target: { mode: "field", field: "name" },
            confidence: "high",
            reason: "名称写法相近",
          },
          {
            col: "C2",
            target: { mode: "field", field: "lead_status" },
            confidence: "review",
            reason: "需要核对",
          },
        ],
      });
    const { api } = setup(recordApi(), schema, false, undefined, true);
    chooseFile("文件标题\n\n单位名称,客户状态\n第三行测试客户,待联系");
    fireEvent.click(await screen.findByRole("button", { name: "AI 帮我对列" }));
    await screen.findByText("表头按第 3 行读取，不对可以在上面改");
    expect(call.mock.calls[0][2]).not.toHaveProperty("candidates");
    await screen.findByText("1 行 · 2 列");
    expect(screen.getByRole("button", { name: "检查数据" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    const checked = await screen.findByLabelText("检查结果");
    expect(checked).toHaveTextContent("1 列中的 1 个非空单元格不会导入");
    expect(checked).toHaveTextContent("客户状态");
    fireEvent.click(
      within(checked).getByRole("button", { name: "核对跳过的列" }),
    );
    expect(screen.getByLabelText("映射 客户状态")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: /采\s*用/ }));
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    await screen.findByRole("button", { name: "确认导入 1 行" });
    expect(screen.queryByText(/非空单元格不会导入/)).not.toBeInTheDocument();
    expect(api.importRows).toHaveBeenCalledWith(
      "northwind",
      "customers",
      expect.objectContaining({
        dryRun: true,
        matchFields: ["name"],
        rows: [
          {
            rowNumber: 4,
            values: { name: "第三行测试客户", lead_status: "new" },
          },
        ],
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "恢复到 AI 之前的对照" }),
    );
    await screen.findByText("1 行 · 2 列");
    expect(
      screen.queryByRole("button", { name: "确认导入 1 行" }),
    ).not.toBeInTheDocument();
    expect(call).toHaveBeenCalledTimes(1);
    call.mockRestore();
  });
  it.each([
    ["OBJECT_ACTION_FORBIDDEN", true],
    ["AI_FEATURE_NOT_ENTITLED", false],
  ] as const)(
    "handles 403 %s at the original import gate",
    async (code, revoked) => {
      const call = vi
        .spyOn(assistApi, "requestImportAssist")
        .mockRejectedValueOnce({
          status: 403,
          code,
          message: "权限已变更",
          requestId: "r",
        });
      setup(recordApi(), schema, false, undefined, true);
      chooseFile("姓名,客户等级\n" + code + ",B级");
      fireEvent.click(
        await screen.findByRole("button", { name: "AI 帮我对列" }),
      );
      await screen.findByText(
        revoked ? "当前已无导入权限，请关闭抽屉" : "权限已变更 手动对照已保留",
      );
      expect(screen.queryByLabelText("映射 姓名") === null).toBe(revoked);
      if (revoked)
        expect(
          screen.queryByRole("button", { name: "检查数据" }),
        ).not.toBeInTheDocument();
      else
        expect(screen.getByRole("button", { name: "检查数据" })).toBeEnabled();
      call.mockRestore();
    },
  );
  it("keeps a manual mapping made while a late response is in flight", async () => {
    let finish!: (
      p: Awaited<ReturnType<typeof assistApi.requestImportAssist>>,
    ) => void;
    const call = vi
      .spyOn(assistApi, "requestImportAssist")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    const { api } = setup(recordApi(), schema, false, undefined, true);
    chooseFile("姓名,客户状态\n本地客户,待联系");
    fireEvent.click(await screen.findByRole("button", { name: "AI 帮我对列" }));
    fireEvent.mouseDown(screen.getByLabelText("映射 客户状态"));
    fireEvent.click(await screen.findByText("线索状态 · 单选"));
    expect(call.mock.calls[0][3].aborted).toBe(true);
    finish({
      version: 1,
      generatedAt: "",
      matchFields: [],
      columns: [
        {
          col: "C2",
          target: { mode: "skip" },
          confidence: "high",
          reason: "跳过",
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    await screen.findByRole("button", { name: "确认导入 1 行" });
    expect(api.importRows).toHaveBeenCalledWith(
      "northwind",
      "customers",
      expect.objectContaining({
        rows: [
          { rowNumber: 2, values: { name: "本地客户", lead_status: "new" } },
        ],
      }),
    );
    call.mockRestore();
  });
  it("keeps the new file's mapping when the previous file's AI request finishes late", async () => {
    const pending =
      Promise.withResolvers<
        Awaited<ReturnType<typeof assistApi.requestImportAssist>>
      >();
    const request = vi
      .spyOn(assistApi, "requestImportAssist")
      .mockReturnValueOnce(pending.promise);
    const { api } = setup(recordApi(), schema, false, undefined, true);
    chooseFile("姓名,客户状态\n旧文件客户,待联系");
    await screen.findByText("旧文件客户");
    fireEvent.click(await screen.findByText("AI 帮我对列"));

    chooseFile("姓名,线索状态\n新文件客户,待联系", "replacement.csv");
    await screen.findByText("新文件客户");
    expect(request.mock.calls[0][3].aborted).toBe(true);
    await act(async () => {
      pending.resolve({
        version: 1,
        generatedAt: "",
        matchFields: [],
        columns: [
          {
            col: "C2",
            target: { mode: "skip" },
            confidence: "high",
            reason: "跳过",
          },
        ],
      });
      await pending.promise;
    });

    expect(screen.queryByText("恢复到 AI 之前的对照")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    await screen.findByRole("button", { name: "确认导入 1 行" });
    expect(api.importRows).toHaveBeenCalledWith(
      "northwind",
      "customers",
      expect.objectContaining({
        dryRun: true,
        rows: [
          { rowNumber: 2, values: { name: "新文件客户", lead_status: "new" } },
        ],
      }),
    );
    request.mockRestore();
  });
  it("preserves a manual choice after a timeout and retries only on click", async () => {
    const call = vi
      .spyOn(assistApi, "requestImportAssist")
      .mockRejectedValueOnce({
        status: 504,
        code: "AI_PROVIDER_TIMEOUT",
        message: "超时",
        requestId: "test",
      })
      .mockResolvedValueOnce({
        version: 1,
        generatedAt: "",
        columns: [],
        matchFields: [],
      });
    setup(recordApi(), schema, false, undefined, true);
    chooseFile("姓名,客户状态,企业名称\n时限测试,待联系,一家企业");
    fireEvent.mouseDown(await screen.findByLabelText("映射 客户状态"));
    fireEvent.click(await screen.findByText("线索状态 · 单选"));
    fireEvent.click(await screen.findByRole("button", { name: "AI 帮我对列" }));
    await screen.findByText("AI 这次没来得及给出建议，可以手动对照或再试一次");
    expect(call).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole("button", { name: "AI 帮我对列" }));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
    expect(call.mock.calls[1][2]).toEqual(call.mock.calls[0][2]);
    call.mockRestore();
  });
  it("honors a file attempt from before this tab was reloaded", async () => {
    const csv = "姓名,客户状态\n回到导入页,待联系";
    const identity = await importBatchId(new TextEncoder().encode(csv), "");
    sessionStorage.setItem(
      "crm.importAssist." + JSON.stringify(["northwind", null, identity]),
      "1",
    );
    setup(recordApi(), schema, false, undefined, true);
    chooseFile(csv);
    await screen.findByText("1 行 · 2 列");
    expect(
      screen.queryByRole("button", { name: "AI 帮我对列" }),
    ).not.toBeInTheDocument();
  });
  it("calls once per file after cancellation and ignores the late plan", async () => {
    let finish!: (
      plan: Awaited<ReturnType<typeof assistApi.requestImportAssist>>,
    ) => void;
    const call = vi
      .spyOn(assistApi, "requestImportAssist")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    setup(recordApi(), schema, false, undefined, true);
    const csv = "姓名,客户等级\n客户甲,A类";
    chooseFile(csv);
    fireEvent.click(await screen.findByRole("button", { name: "AI 帮我对列" }));
    expect(call).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole("button", { name: "取消生成" }));
    expect(call.mock.calls[0][3].aborted).toBe(true);
    finish({
      version: 1,
      generatedAt: "",
      columns: [],
      matchFields: [],
    });
    chooseFile(csv, "renamed.csv");
    await screen.findByText("1 行 · 2 列");
    expect(
      screen.queryByRole("button", { name: "AI 帮我对列" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "检查数据" })).toBeEnabled();
    expect(call).toHaveBeenCalledTimes(1);
    call.mockRestore();
  });
  it("lists every conversion error on the physical source row", async () => {
    const { api } = setup(recordApi(), {
      ...schema,
      fields: [
        ...schema.fields,
        {
          ...schema.fields[0],
          label: "预计金额",
          fieldKey: "amount",
          type: "MONEY",
        },
        {
          ...schema.fields[0],
          label: "预计成交日",
          fieldKey: "close",
          type: "DATE",
        },
      ],
    });
    chooseFile(
      "名单\n\n姓名,预计金额,线索状态,预计成交日\n\n\n张三,十二万,未知阶段,2024-02-30",
    );
    await screen.findByText("1 行 · 4 列");
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    await screen.findByText(
      "第 6 行：预计金额：数值格式无效，请检查符号、千分位和单位；线索状态：取值未对应唯一选项；预计成交日：日期无效",
    );
    expect(api.importRows).not.toHaveBeenCalled();
  });

  it("shows the file's own text only where the written value reads differently", async () => {
    setup(recordApi(), {
      ...schema,
      fields: [
        ...schema.fields,
        {
          ...schema.fields[0],
          label: "预计金额",
          fieldKey: "amount",
          type: "MONEY",
        },
        {
          ...schema.fields[0],
          label: "预计成交日",
          fieldKey: "close",
          type: "DATE",
        },
      ],
    });
    chooseFile('姓名,预计金额,预计成交日\n客户甲,"128,000",2026/12/15');
    await screen.findByText("1 行 · 3 列");
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    const verdict = await screen.findByRole("region", { name: "检查结果" });
    const preview = within(verdict).getByRole("table", { name: "导入预览" });
    expect(preview).toHaveTextContent("128,000.00");
    // The same amount written with a thousands separator is not a change.
    expect(preview).not.toHaveTextContent("128,000.00128,000");
    // A date written another way is.
    expect(preview).toHaveTextContent("2026/12/15");
  });

  it.each([
    ["PHONE", "联系电话"],
    ["TEXT", "客户编号"],
  ] as const)(
    "warns about whole-row duplicates and suggests the mapped %s without selecting it",
    async (type, label) => {
      const { api } = setup(recordApi(), {
        ...schema,
        fields: [
          ...schema.fields,
          { ...schema.fields[0], type, label, fieldKey: "identifier" },
        ],
      });
      chooseFile(`姓名,${label},来源\n甲,001,展会\n甲,001,展会\n甲,001,转介`);
      await screen.findByText(/文件中有 2 行与其他行完全相同/);
      expect(
        screen.getByText(new RegExp("建议使用「" + label + "」查重")),
      ).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
      await waitFor(() => expect(api.importRows).toHaveBeenCalled());
      expect(
        vi.mocked(api.importRows).mock.calls[0][2].matchFields ?? [],
      ).toEqual([]);
      expect(vi.mocked(api.importRows).mock.calls[0][2].rows).toHaveLength(3);
      chooseFile("姓名\n甲\n乙");
      await screen.findByText("2 行 · 1 列");
      expect(screen.queryByText(/与其他行完全相同/)).toBeNull();
    },
  );

  it("shows the first three distinct nonempty samples even after repeated or blank cells", async () => {
    setup();
    chooseFile("姓名,等级\n一,\n二,A级\n三,B级\n四,A级\n五,C级\n六,D级");
    expect(await screen.findByText("A级 · B级 · C级")).toBeVisible();
  });

  it("keeps a visible filename on cancel and reads a reselected file with the same name", async () => {
    const { api } = setup();
    expect(
      screen.getByRole("button", { name: /^选择或拖入 Excel \/ CSV 文件/ }),
    ).toBeVisible();
    chooseFile("姓名\n张三", "客户.csv");
    await screen.findByText("1 行 · 1 列");
    const picker = screen.getByRole("button", { name: /重新选择/ });
    expect(picker).toHaveTextContent("客户.csv");
    fireEvent.change(screen.getByLabelText("选择 Excel 或 CSV 文件"), {
      target: { files: [] },
    });
    expect(picker).toHaveTextContent("客户.csv");
    chooseFile("姓名\n张三\n李四", "客户.csv");
    await screen.findByText("2 行 · 1 列");
    fireEvent.drop(picker, {
      dataTransfer: { files: [new File(["姓名\n王五"], "替换.csv")] },
    });
    await screen.findByText("1 行 · 1 列");
    expect(picker).toHaveTextContent("替换.csv");
    expect(api.importRows).not.toHaveBeenCalled();
  });

  it("checks and imports with the selected owner, invalidates preview on change and locks ownership once started", async () => {
    const { api } = setup(recordApi(), schema, true);
    chooseFile("姓名\n新客户");
    await screen.findByText("1 行 · 1 列");
    const owner = screen.getByLabelText("导入负责人");
    async function chooseOwner(name: string) {
      fireEvent.mouseDown(owner);
      // A closing popup can still be mounted. Select from the active control.
      const option = await waitFor(() => {
        expect(owner).toHaveAttribute("aria-expanded", "true");
        const list = document.getElementById(
          owner.getAttribute("aria-controls")!,
        );
        const popup = list?.closest<HTMLElement>(".ant-select-dropdown");
        expect(popup).toBeInTheDocument();
        return within(popup!).getByText(name);
      });
      fireEvent.click(option);
      await waitFor(() => {
        expect(owner).toHaveAttribute("aria-expanded", "false");
        expect(owner.closest(".ant-select")).toHaveTextContent(name);
      });
    }
    await chooseOwner("员工甲");
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    await screen.findByRole("button", { name: /确认导入/ });
    await chooseOwner("员工乙");
    expect(
      screen.queryByRole("button", { name: /确认导入/ }),
    ).not.toBeInTheDocument();
    await checkAndImport();
    await screen.findByText(/已导入 1 行/);
    expect(
      vi.mocked(api.importRows).mock.calls.map((call) => call[2].ownerMemberId),
    ).toEqual(["m1", "m2", "m2"]);
    expect(screen.getByLabelText("导入负责人")).toBeDisabled();
  });
  it("explains owner permission rejection during checking without claiming an interrupted import", async () => {
    const api = recordApi();
    vi.mocked(api.importRows).mockRejectedValue({
      code: "OWNER_INVALID",
      status: 400,
      requestId: "owner-check",
      fieldErrors: {},
      message: "目标成员需具有该业务表的读取和处理权限。",
    });
    const { onCompleted } = setup(api, schema, true);
    chooseFile("姓名\n新客户");
    await screen.findByText("1 行 · 1 列");
    fireEvent.mouseDown(screen.getByLabelText("导入负责人"));
    fireEvent.click(await screen.findByText("员工甲"));
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    await screen.findByText(
      /检查未通过：目标成员需具有该业务表的读取和处理权限/,
    );
    expect(screen.getByText(/读取、修改权限已生效/)).toBeInTheDocument();
    expect(screen.queryByText(/请求中断/)).not.toBeInTheDocument();
    expect(screen.queryByText(/已成功的行会保留/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("导入负责人")).toBeEnabled();
    expect(
      vi.mocked(api.importRows).mock.calls.every((call) => call[2].dryRun),
    ).toBe(true);
    expect(onCompleted).not.toHaveBeenCalled();
  });

  it("preserves confirmed batches and explains a later permission rejection as a business error", async () => {
    const api = recordApi();
    const original = vi.mocked(api.importRows).getMockImplementation()!;
    let writes = 0;
    vi.mocked(api.importRows).mockImplementation(async (...args) => {
      if (!args[2].dryRun && ++writes === 2)
        throw {
          code: "OBJECT_ACTION_FORBIDDEN",
          status: 403,
          requestId: "import-permission",
          fieldErrors: {},
          message: "你没有此业务表的新增权限。",
        };
      return original(...args);
    });
    setup(api);
    chooseFile(
      "姓名\n" + Array.from({ length: 101 }, (_, i) => `客户${i}`).join("\n"),
    );
    await screen.findByText("101 行 · 1 列");
    await checkAndImport();
    await screen.findByText(/导入未完成：你没有此业务表的新增权限/);
    expect(
      screen.getByText(/已成功导入 100 行，数据已保留/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/请求中断/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "检查剩余行" }),
    ).not.toBeInTheDocument();
  });

  it("does not offer employees an owner override", () => {
    setup();
    expect(screen.queryByLabelText("导入负责人")).not.toBeInTheDocument();
  });
  it("checks without writing then imports coerced fields and retains the result", async () => {
    const { api, onCompleted } = setup();
    chooseFile("姓名,线索状态,备注\n张三,待联系,忽略");
    await screen.findByText("1 行 · 3 列");
    await checkAndImport();
    await screen.findByText(/已导入 1 行/);
    expect(api.importRows).toHaveBeenCalledTimes(2);
    const calls = vi.mocked(api.importRows).mock.calls;
    expect(calls[0][2]).toMatchObject({
      dryRun: true,
      rows: [{ rowNumber: 2, values: { name: "张三", lead_status: "new" } }],
    });
    expect(calls[1][2]).toMatchObject({
      dryRun: false,
      batchId: calls[0][2].batchId,
    });
    expect(screen.getByLabelText("映射 姓名")).toBeDisabled();
    expect(onCompleted).toHaveBeenCalled();
  });
  it("says in the main area when nothing can be imported, and why", async () => {
    const api = recordApi();
    vi.mocked(api.importRows).mockResolvedValue({
      created: 0,
      failed: 0,
      skipped: 1,
      items: [{ rowNumber: 2, status: "SKIPPED" }],
    } as never);
    setup(api);
    chooseFile("姓名,线索状态,备注\n张三,待联系,忽略");
    await screen.findByText("1 行 · 3 列");
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    const verdict = await screen.findByRole("region", { name: "检查结果" });
    expect(verdict).toHaveTextContent("没有可导入的行");
    expect(verdict).toHaveTextContent("1 行和已有记录或文件里的其他行重复");
    expect(
      screen.queryByRole("button", { name: /确认导入/ }),
    ).not.toBeInTheDocument();
  });
  it("requires explicit adoption before writing or appending an AI-selected free-text column", async () => {
    const call = vi
      .spyOn(assistApi, "requestImportAssist")
      .mockResolvedValueOnce({
        version: 1,
        generatedAt: "2026-11-25T00:00:00Z",
        matchFields: [],
        columns: [
          {
            col: "C1",
            target: { mode: "field", field: "name" },
            confidence: "high",
            reason: "名称写法相近",
          },
          {
            col: "C2",
            target: { mode: "field", field: "memo" },
            confidence: "high",
            reason: "表头含义相近",
          },
          {
            col: "C3",
            target: { mode: "append", field: "memo" },
            confidence: "high",
            reason: "表头含义相近",
          },
        ],
      });
    const { api } = setup(
      recordApi(),
      {
        ...schema,
        fields: [
          ...schema.fields,
          {
            ...schema.fields[0],
            id: "memo",
            fieldKey: "memo",
            label: "备注",
            type: "TEXTAREA",
            required: false,
          },
        ],
      },
      false,
      undefined,
      true,
    );
    chooseFile("客户名称,编辑批注,服务说明\n客户甲,排版待修改,周一上门");
    fireEvent.click(await screen.findByRole("button", { name: "AI 帮我对列" }));
    await screen.findByText("恢复到 AI 之前的对照");
    for (const header of ["编辑批注", "服务说明"]) {
      expect(
        screen.getByLabelText("映射 " + header).closest(".ant-select"),
      ).toHaveTextContent("跳过此列");
    }
    const append = screen.getByText("建议追加到「备注」");
    fireEvent.click(within(append).getByRole("button", { name: /采\s*用/ }));
    await checkAndImport();
    await waitFor(() => expect(api.importRows).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.importRows).mock.calls[1][2].rows).toEqual([
      { rowNumber: 2, values: { name: "客户甲", memo: "服务说明：周一上门" } },
    ]);
    call.mockRestore();
  });
  it("still marks AI-mapped columns as AI after the rows are imported", async () => {
    const call = vi.spyOn(assistApi, "requestImportAssist").mockResolvedValue({
      version: 1,
      generatedAt: "",
      matchFields: [],
      columns: [
        {
          col: "C2",
          target: { mode: "field", field: "lead_status" },
          confidence: "high",
          reason: "表头含义相近",
        },
      ],
    });
    setup(recordApi(), schema, false, undefined, true);
    // A file no other test uses: AI runs once per file.
    chooseFile("姓名,客户状态\n导入后客户,待联系");
    fireEvent.click(await screen.findByRole("button", { name: "AI 帮我对列" }));
    // The mapping row: the column name sits in the row's first cell.
    const row = () =>
      screen.getByText("客户状态", { selector: "strong" }).closest("div")!
        .parentElement!;
    await waitFor(() => expect(row()).toHaveTextContent("AI 建议"));
    await checkAndImport();
    await screen.findByText(/已导入 1 行/);
    expect(row()).toHaveTextContent("AI 建议");
    expect(row()).not.toHaveTextContent("自动");
    call.mockRestore();
  });
  it("keeps AI marks on other columns after one column is changed by hand", async () => {
    const call = vi.spyOn(assistApi, "requestImportAssist").mockResolvedValue({
      version: 1,
      generatedAt: "",
      matchFields: [],
      columns: [
        {
          col: "C2",
          target: { mode: "field", field: "lead_status" },
          confidence: "high",
          reason: "表头含义相近",
        },
      ],
    });
    setup(recordApi(), schema, false, undefined, true);
    chooseFile("姓名,客户进度,说明\n手改后客户,待联系,无");
    fireEvent.click(await screen.findByRole("button", { name: "AI 帮我对列" }));
    const row = (name: string) =>
      screen.getByText(name, { selector: "strong" }).closest("div")!
        .parentElement!;
    await waitFor(() => expect(row("客户进度")).toHaveTextContent("AI 建议"));
    fireEvent.mouseDown(screen.getByLabelText("映射 说明"));
    fireEvent.click(
      await screen.findByText(/^姓名 · /, {
        selector: ".ant-select-item-option-content",
      }),
    );
    await waitFor(() => expect(row("说明")).toHaveTextContent("手动"));
    expect(row("客户进度")).toHaveTextContent("AI 建议");
    expect(row("客户进度")).not.toHaveTextContent("自动");
    call.mockRestore();
  });
  it("offers a column of member names as the owner and warns before importing with no owner", async () => {
    const { api } = setup(recordApi(), schema, true);
    chooseFile(
      "姓名,销售,线索状态\n客户甲,员工甲,待联系\n客户乙,员工乙,待联系",
    );
    await screen.findByText("2 行 · 3 列");
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    const verdict = await screen.findByRole("region", { name: "检查结果" });
    expect(verdict).toHaveTextContent("这 2 行导入后没有负责人");
    // What will be written, with the file's own text where it changes.
    const preview = within(verdict).getByRole("table", { name: "导入预览" });
    expect(preview).toHaveTextContent("客户甲");
    expect(preview).toHaveTextContent("未分配");
    // An option that reads the same as the file is not repeated in grey.
    expect(preview).not.toHaveTextContent("待联系待联系");
    fireEvent.click(
      within(verdict).getByRole("button", { name: "按「销售」分配" }),
    );
    expect(
      screen.queryByText(/这 2 行导入后没有负责人/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("新增记录按文件中的负责人分别归属"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    const next = await screen.findByRole("region", { name: "检查结果" });
    expect(next).not.toHaveTextContent("没有负责人");
    const table = within(next).getByRole("table", { name: "导入预览" });
    expect(table).toHaveTextContent("员工甲");
    expect(table).toHaveTextContent("员工乙");
    fireEvent.click(screen.getByRole("button", { name: /确认导入/ }));
    await screen.findByText(/已导入 2 行/);
    const owners = vi
      .mocked(api.importRows)
      .mock.calls.filter(([, , input]) => !input.dryRun)
      .map(([, , input]) => input.ownerMemberId)
      .sort();
    expect(owners).toEqual(["m1", "m2"]);
  });
  it("asks before closing with a chosen file, and closes at once when done", async () => {
    const { onClose } = setup();
    chooseFile("姓名\n关闭前客户");
    await screen.findByText("1 行 · 1 列");
    fireEvent.click(screen.getByRole("button", { name: /^关\s*闭$/ }));
    expect(
      await screen.findByText(
        "已选的文件和列对照还没有导入，关闭后需要重新选择。",
      ),
    ).toBeInTheDocument();
    // Enter right after Esc keeps the work: the safe button has the focus.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "继续导入" })).toHaveFocus(),
    );
    fireEvent.click(screen.getByRole("button", { name: "继续导入" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("1 行 · 1 列")).toBeInTheDocument();
    await checkAndImport();
    await screen.findByText(/已导入 1 行/);
    fireEvent.click(screen.getByRole("button", { name: /^完\s*成$/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it("offers 完成 once every row is imported", async () => {
    setup();
    chooseFile("姓名,线索状态,备注\n张三,待联系,忽略");
    await screen.findByText("1 行 · 3 列");
    await checkAndImport();
    await screen.findByText(/已导入 1 行/);
    expect(
      screen.getByRole("button", { name: /^完\s*成$/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "检查剩余行" }),
    ).not.toBeInTheDocument();
  });
  it("automatically reads GBK and blocks already damaged text", async () => {
    const { api } = setup();
    chooseFile(new Uint8Array([110, 97, 109, 101, 10, 0xd5, 0xc5, 0xc8, 0xfd]));
    await screen.findByText("张三");
    expect(screen.getByText(/自动识别（GBK/)).toBeInTheDocument();
    chooseFile("姓名\n����");
    await screen.findByText(/乱码替代字符/);
    expect(screen.getByRole("button", { name: "检查数据" })).toBeDisabled();
    expect(api.importRows).not.toHaveBeenCalled();
  });
  it("blocks extra columns, duplicate mappings and missing required fields", async () => {
    setup(recordApi(), schema, false, undefined, true);
    chooseFile("姓名\n张三,不能丢");
    await screen.findByText(/数据列数超过表头/);
    chooseFile("姓名,name\n张三,李四");
    await screen.findByText(/多个文件列映射到了同一字段/);
    expect(screen.getByRole("button", { name: "检查数据" })).toBeDisabled();
    chooseFile("名字,备注\n张三,未知");
    await screen.findByText(/还没对上必填字段：姓名/);
    expect(screen.getByRole("button", { name: "检查数据" })).toBeDisabled();
    // All file columns can match even when the destination needs another one.
    chooseFile("线索状态\n待联系");
    await screen.findByText("列对照待补全");
    expect(screen.getByText(/还没对上必填字段：姓名/)).toBeVisible();
    expect(screen.queryByText("已完成对照")).not.toBeInTheDocument();
  });
  it("rejects fake Excel and explains read failures", async () => {
    setup();
    chooseFile("not excel", "test.xlsx");
    await screen.findByText(/文件格式与后缀不符/);
    const file = new File([], "broken.csv");
    Object.defineProperty(file, "arrayBuffer", {
      value: () =>
        Promise.reject(new DOMException("unreadable", "NotReadableError")),
    });
    fireEvent.change(screen.getByLabelText("选择 Excel 或 CSV 文件"), {
      target: { files: [file] },
    });
    await screen.findByText("文件读取失败，请重新选择文件。");
  });
  it("ignores a late read from an old file", async () => {
    setup();
    let finish!: (b: ArrayBuffer) => void;
    const file = new File([], "old.csv");
    Object.defineProperty(file, "arrayBuffer", {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          finish = resolve;
        }),
    });
    fireEvent.change(screen.getByLabelText("选择 Excel 或 CSV 文件"), {
      target: { files: [file] },
    });
    chooseFile("姓名\n新文件");
    await screen.findByText("新文件");
    finish(new TextEncoder().encode("姓名\n旧文件").buffer);
    await waitFor(() =>
      expect(screen.queryByText("旧文件")).not.toBeInTheDocument(),
    );
  });
  it("retains successful batches after a network interruption and checks only remaining rows", async () => {
    const api = recordApi();
    const original = vi.mocked(api.importRows).getMockImplementation()!;
    let writes = 0;
    vi.mocked(api.importRows).mockImplementation(async (...args) => {
      if (!args[2].dryRun && ++writes === 2) throw new Error("network");
      return original(...args);
    });
    setup(api);
    chooseFile(
      "姓名\n" + Array.from({ length: 201 }, (_, i) => `员工${i}`).join("\n"),
    );
    await screen.findByText("201 行 · 1 列");
    await checkAndImport();
    await screen.findByText(/已导入 100 行/);
    await screen.findByText(/请求中断/);
    fireEvent.click(await screen.findByRole("button", { name: "检查剩余行" }));
    await screen.findByRole("button", { name: /确认导入/ });
    const lastChecks = vi.mocked(api.importRows).mock.calls.slice(5);
    expect(
      lastChecks
        .flatMap(([, , input]) => input.rows)
        .map((row) => row.rowNumber),
    ).toEqual(Array.from({ length: 101 }, (_, i) => i + 102));
    fireEvent.click(screen.getByRole("button", { name: /确认导入/ }));
    await screen.findByText(/已导入 201 行/);
  });
  it("keeps server validation failures visible and offers a failure download", async () => {
    const api = recordApi();
    vi.mocked(api.importRows).mockResolvedValue({
      created: 0,
      failed: 1,
      skipped: 0,
      items: [
        {
          rowNumber: 2,
          status: "FAILED",
          error: {
            code: "FIELD_INVALID",
            message: "字段值无效。",
            fields: ["lead_status"],
          },
        },
      ],
    });
    setup(api);
    chooseFile("姓名,线索状态\n张三,待联系");
    await screen.findByText("1 行 · 2 列");
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    await screen.findByText(/第 2 行：线索状态：字段值无效/);
    expect(screen.getByRole("button", { name: "下载失败明细" })).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: /确认导入/ }),
    ).not.toBeInTheDocument();
    expect(api.importRows).toHaveBeenCalledTimes(1);
  });
});

it("requires manual mapping for same-name fields and displays their types", async () => {
  setup(recordApi(), {
    ...schema,
    fields: [
      ...schema.fields,
      {
        ...schema.fields[1],
        id: "f-text-status",
        fieldKey: "text_status",
        type: "TEXT",
      },
    ],
  });
  chooseFile("姓名,线索状态\n张三,待联系");
  // The ambiguous column stays unmatched, marked in its own row.
  await screen.findByText("未对照");
  fireEvent.mouseDown(screen.getByLabelText("映射 线索状态"));
  expect(
    screen.getByText("线索状态 · 单选（lead_status）"),
  ).toBeInTheDocument();
  expect(
    screen.getByText("线索状态 · 文本（text_status）"),
  ).toBeInTheDocument();
});

it("imports into the initial pool only after explicit selection and excludes owner override", async () => {
  const { api } = setup(recordApi(), schema, true, {
    enabled: true,
    lifecycleEnabled: true,
    ownershipTtlHours: null,
    version: 1,
  });
  expect(
    screen.getByRole("checkbox", { name: "确认导入到初始公共池" }),
  ).toBeChecked();
  fireEvent.mouseDown(screen.getByLabelText("导入负责人"));
  fireEvent.click(await screen.findByText("员工甲"));
  expect(
    screen.getByRole("checkbox", { name: "确认导入到初始公共池" }),
  ).not.toBeChecked();
  fireEvent.click(
    screen.getByRole("checkbox", { name: "确认导入到初始公共池" }),
  );
  expect(screen.getByLabelText("导入负责人")).toBeEnabled();
  chooseFile("姓名\n新客户");
  await screen.findByText("1 行 · 1 列");
  await checkAndImport();
  await screen.findByText(/已导入 1 行/);
  const input = vi.mocked(api.importRows).mock.calls.at(-1)![2];
  expect(input.importToPool).toBe(true);
  expect(input).not.toHaveProperty("ownerMemberId");
});

it.each([{ queryFieldKeys: undefined }, { queryFieldKeys: ["name"] }])(
  "limits duplicate matching to shared fields while retaining own import mapping ($queryFieldKeys)",
  async ({ queryFieldKeys }) => {
    const { api } = setup(recordApi(), { ...schema, queryFieldKeys });
    chooseFile("姓名,线索状态\n张三,待联系");
    await screen.findByText("1 行 · 2 列");
    expect(
      screen.getByLabelText("映射 线索状态").closest(".ant-select"),
    ).toHaveTextContent("线索状态 · 单选");
    fireEvent.mouseDown(screen.getByLabelText("查重字段"));
    expect(
      screen.getByText("姓名", { selector: ".ant-select-item-option-content" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("线索状态", {
        selector: ".ant-select-item-option-content",
      }) !== null,
    ).toBe(queryFieldKeys === undefined);
    fireEvent.click(
      screen.getByText("姓名", { selector: ".ant-select-item-option-content" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
    await waitFor(() =>
      expect(api.importRows).toHaveBeenCalledWith(
        "northwind",
        "customers",
        expect.objectContaining({
          matchFields: ["name"],
          rows: [
            { rowNumber: 2, values: { name: "张三", lead_status: "new" } },
          ],
        }),
      ),
    );
  },
);
it("drops retained duplicate fields when shared query permission is removed", async () => {
  const { api, client, rerender, onCompleted, onClose } = setup();
  chooseFile("姓名,线索状态\n张三,待联系");
  await screen.findByText("1 行 · 2 列");
  fireEvent.mouseDown(screen.getByLabelText("查重字段"));
  fireEvent.click(
    screen.getByText("线索状态", {
      selector: ".ant-select-item-option-content",
    }),
  );
  rerender(
    <QueryClientProvider client={client}>
      <RecordImportDrawer
        tenantCode="northwind"
        schema={{ ...schema, queryFieldKeys: ["name"] }}
        api={api}
        onClose={onClose}
        onCompleted={onCompleted}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
  await waitFor(() =>
    expect(api.importRows).toHaveBeenCalledWith(
      "northwind",
      "customers",
      expect.objectContaining({
        matchFields: [],
        rows: [{ rowNumber: 2, values: { name: "张三", lead_status: "new" } }],
      }),
    ),
  );
});

it("uses physical row three, appends two columns after the original note and keeps employee assignment local", async () => {
  const { api } = setup(recordApi(), {
    ...schema,
    fields: [
      ...schema.fields,
      {
        ...schema.fields[0],
        id: "notes",
        fieldKey: "notes",
        label: "备注",
        type: "TEXTAREA",
        required: false,
      },
    ],
  });
  chooseFile(
    "业务底表\n\n姓名,备注,来源渠道,客户评价,销售员\n张三,待联系,展会,满意,员工乙",
  );
  await screen.findByText(/已识别第 3 行为表头/);
  expect(screen.getByText(/仅公司管理员可按行指定负责人/)).toBeInTheDocument();
  for (const header of ["来源渠道", "客户评价"]) {
    const control = screen.getByLabelText("映射 " + header);
    fireEvent.mouseDown(control);
    const list = document.getElementById(
      control.getAttribute("aria-controls")!,
    )!;
    fireEvent.click(
      within(list.closest(".ant-select-dropdown") as HTMLElement).getByText(
        "追加到「备注」",
        { selector: ".ant-select-item-option-content" },
      ),
    );
  }
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "检查数据" })).toBeEnabled(),
  );
  await checkAndImport();
  await waitFor(() => expect(api.importRows).toHaveBeenCalledTimes(2));
  const request = vi.mocked(api.importRows).mock.calls[1][2];
  expect(request.rows).toEqual([
    {
      rowNumber: 4,
      values: { name: "张三", notes: "待联系\n来源渠道：展会\n客户评价：满意" },
    },
  ]);
  expect(request).not.toHaveProperty("ownerMemberId");
  expect(request).not.toHaveProperty("importToPool");
});

it("requires admin resolution of unknown owners before checking and splits the confirmed rows", async () => {
  const { api } = setup(recordApi(), schema, true);
  chooseFile("姓名,业务员\n甲,员工乙\n乙,未匹配");
  await screen.findByText("2 行 · 2 列");
  expect(screen.getByRole("button", { name: "检查数据" })).toBeDisabled();
  fireEvent.click(screen.getByText(/查看负责人对照/));
  fireEvent.mouseDown(screen.getByLabelText("归属 未匹配"));
  const choices = document.querySelectorAll(".ant-select-item-option-content");
  expect(
    Array.from(choices)
      .slice(0, 2)
      .map((choice) => choice.textContent),
  ).toEqual(["初始公共池未启用", "这些行不导入"]);
  expect(choices[0].parentElement).toHaveClass(
    "ant-select-item-option-disabled",
  );
  fireEvent.click(
    await screen.findByText("这些行不导入", {
      selector: ".ant-select-item-option-content",
    }),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "检查数据" })).toBeEnabled(),
  );
  await checkAndImport();
  await waitFor(() => expect(api.importRows).toHaveBeenCalledTimes(2));
  for (const [, , input] of vi.mocked(api.importRows).mock.calls) {
    expect(input.ownerMemberId).toBe("m2");
    expect(input.rows).toEqual([{ rowNumber: 2, values: { name: "甲" } }]);
  }
});

it("invalidates a completed check when a mapped field becomes read-only", async () => {
  const { api, client, rerender, onClose, onCompleted } = setup();
  chooseFile("姓名,线索状态\n张三,待联系");
  await screen.findByText("1 行 · 2 列");
  fireEvent.click(screen.getByRole("button", { name: "检查数据" }));
  await screen.findByRole("button", { name: /确认导入/ });
  const restricted = {
    ...schema,
    fields: schema.fields.map((f) =>
      f.fieldKey === "lead_status" ? { ...f, access: "READ_ONLY" as const } : f,
    ),
  };
  rerender(
    <QueryClientProvider client={client}>
      <RecordImportDrawer
        schema={restricted}
        tenantCode="northwind"
        api={api}
        onClose={onClose}
        onCompleted={onCompleted}
      />
    </QueryClientProvider>,
  );
  expect(
    screen.queryByRole("button", { name: /确认导入/ }),
  ).not.toBeInTheDocument();
});

it("keeps a confirmed row locked to its original write when the remaining mapping is changed", async () => {
  const { api } = setup(recordApi(), schema, true);
  const mock = vi.mocked(api.importRows);
  const execute = mock.getMockImplementation()!;
  let interrupt = true;
  mock.mockImplementation(async (...args) => {
    if (!args[2].dryRun && args[2].ownerMemberId === "m2" && interrupt) {
      interrupt = false;
      throw new Error("network");
    }
    return execute(...args);
  });
  chooseFile("姓名,业务员,线索状态\n甲,员工甲,待联系\n乙,员工乙,待联系");
  await screen.findByText("2 行 · 3 列");
  await checkAndImport();
  await screen.findByText(/未收到结果的行待重查/);
  fireEvent.mouseDown(screen.getByLabelText("映射 线索状态"));
  fireEvent.click(
    await screen.findByText("跳过此列", {
      selector: ".ant-select-item-option-content",
    }),
  );
  expect(
    screen.queryByRole("button", { name: /确认导入/ }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "检查剩余行" }));
  fireEvent.click(await screen.findByRole("button", { name: /确认导入 1 行/ }));
  await screen.findByText(/已导入 2 行/);
  const requests = mock.mock.calls.map(([, , input]) => input);
  expect(requests.slice(-2).map((req) => req.rows)).toEqual(
    Array.from({ length: 2 }, () => [{ rowNumber: 3, values: { name: "乙" } }]),
  );
  expect(new Set(requests.map((req) => req.batchId)).size).toBe(1);
});

it("keeps the table in sync while the import drawer is closed", async () => {
  const scope = { tenantCode: "demo", objectCode: "clients" };
  const job: ImportJob = {
    id: "job",
    status: "RUNNING",
    created: 1,
    failed: 0,
    skipped: 0,
    total: 2,
    staged: 2,
    createdAt: "2026-12-27T04:00:00Z",
    updatedAt: "2026-12-27T04:00:00Z",
    retryable: false,
  };
  const list = vi.spyOn(importJobApi, "list").mockResolvedValue([job]);
  const client = new QueryClient();
  const recordsKey = ["workspace", "demo", "records", "clients"];
  client.setQueryData(recordsKey, { total: 1 });
  const onOpen = vi.fn(),
    onIdle = vi.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <ImportProgress
        scope={scope}
        memberKey="m"
        onOpen={onOpen}
        onIdle={onIdle}
      />
    </QueryClientProvider>,
  );
  try {
    fireEvent.click(
      await screen.findByRole("button", { name: "后台导入 1/2" }),
    );
    expect(onOpen).toHaveBeenCalledOnce();
    list.mockResolvedValue([{ ...job, status: "COMPLETED", created: 2 }]);
    await act(async () => {
      await client.refetchQueries({
        queryKey: ["workspace", "demo", "importJobs"],
      });
    });
    await waitFor(() => expect(onIdle).toHaveBeenCalled());
    expect(client.getQueryState(recordsKey)?.isInvalidated).toBe(true);
  } finally {
    view.unmount();
    list.mockRestore();
    client.clear();
  }
});
