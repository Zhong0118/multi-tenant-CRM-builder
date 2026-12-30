import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FileDrawer } from "./file-detail";
import type { FileVersion, Library } from "./files-api";

const base = "https://example.test/files";
const queryKey = ["workspace-files", "demo", "member"];
const active: FileVersion = {
  id: "v1",
  versionNumber: 1,
  status: "PUBLISHED",
  filename: "policy.md",
  byteSize: 30,
  parseStatus: "READY",
  parseError: null,
  effectiveFrom: null,
  effectiveUntil: null,
};

function show(
  knowledge: NonNullable<FileVersion["knowledge"]>,
  library?: Library,
  semantic?: (method: string, body?: BodyInit | null) => Response,
) {
  const client = new QueryClient();
  const close = vi.fn();
  let revoked = false;
  const requests = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === base + "/f") {
      const draft = {
        ...active,
        id: "v2",
        versionNumber: 2,
        status: "DRAFT",
        filename: "draft.md",
      };
      return Response.json({
        ...draft,
        id: "f",
        versionId: draft.id,
        title: "交付须知",
        scope: knowledge.library === "COMPANY" ? "COMPANY" : "RECORD",
        canManage: false,
        versions: [draft, { ...active, knowledge }],
      });
    }
    if (url.endsWith("/knowledge/semantic"))
      return semantic
        ? semantic(init?.method ?? "GET", init?.body)
        : Response.json({
            total: 0,
            completed: 0,
            hasVectors: false,
            busy: false,
          });
    if (url.endsWith("/knowledge/index") && init?.method === "PUT") {
      knowledge.indexed = true;
      return new Response(null, { status: 204 });
    }
    if (url.endsWith("/knowledge")) {
      if (revoked) return Response.json({}, { status: 400 });
      if (init?.method === "PUT")
        knowledge.category = JSON.parse(String(init.body)).category || "未分类";
      else if (init?.method === "DELETE") knowledge.category = null;
      return new Response(null, { status: 204 });
    }
    if (url.includes("/text")) {
      return revoked
        ? Response.json({}, { status: 404 })
        : Response.json({ text: "仅限原授权的条款" });
    }
    if (url.includes("/download?")) return Response.json({}, { status: 403 });
    if (url.startsWith(base + "?"))
      return Response.json({ categories: ["流程", "客户服务"] });
    throw new Error("Unexpected request " + url);
  });
  vi.stubGlobal("fetch", requests);
  render(
    <QueryClientProvider client={client}>
      <FileDrawer
        id="f"
        base={base}
        library={library}
        hitVersionId={library ? active.id : undefined}
        keyword=""
        tenantCode="demo"
        queryKey={queryKey}
        admin={knowledge.library === "COMPANY" && knowledge.canManage}
        close={close}
        refresh={() => client.invalidateQueries({ queryKey })}
      />
    </QueryClientProvider>,
  );
  return {
    requests,
    client,
    close,
    revoke: () => {
      revoked = true;
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

it("adds and recategorizes only the eligible company version, without editing the draft", async () => {
  const { requests } = show({
    library: "COMPANY",
    category: null,
    canManage: true,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "加入公司知识库" }),
  );
  const field = await screen.findByLabelText("知识库分类");
  fireEvent.change(field, { target: { value: " 流程 " } });
  fireEvent.click(screen.getByRole("button", { name: "确认加入" }));
  await screen.findByText("公司知识库 · 流程");
  expect(requests).toHaveBeenCalledWith(
    base + "/f/versions/v1/knowledge",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ category: "流程" }),
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "调整分类" }));
  expect(screen.getByLabelText("知识库分类")).toHaveValue("流程");
  fireEvent.change(screen.getByLabelText("知识库分类"), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存分类" }));
  await screen.findByText("公司知识库 · 未分类");
});

it("repairs the selected version without writing a stale category", async () => {
  const { requests } = show(
    { library: "COMPANY", category: "流程", canManage: true, indexed: false },
    "COMPANY",
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "补建关键词索引" }),
  );
  await waitFor(() =>
    expect(requests).toHaveBeenCalledWith(
      base + "/f/versions/v1/knowledge/index",
      expect.objectContaining({ method: "PUT" }),
    ),
  );
  await screen.findByText("公司知识库 · 流程");
  expect(screen.queryByText("补建关键词索引")).toBeNull();
  await waitFor(() =>
    expect(requests).toHaveBeenCalledWith(
      base + "/f/versions/v1/knowledge/semantic",
      expect.objectContaining({ cache: "no-store" }),
    ),
  );
  expect(screen.queryByRole("button", { name: /语义索引/ })).toBeNull();
});

it("queues once, controls the background job and deletes only its semantic index", async () => {
  const config = {
    modelKey: "c".repeat(64),
    model: "演示模型",
    provider: "演示服务",
    canIndex: true,
    enabled: true,
  };
  let completed = 0,
    batches = 0,
    jobStatus = "";
  const { requests, client } = show(
    { library: "PERSONAL", category: "合同", canManage: true, indexed: true },
    "PERSONAL",
    (method, body) => {
      if (method === "POST") {
        batches++;
        jobStatus = "QUEUED";
      }
      if (method === "PUT") {
        const control = JSON.parse(String(body));
        expect(control.jobId).toBe("task");
        jobStatus =
          control.action === "pause"
            ? "PAUSED"
            : control.action === "cancel"
              ? "CANCELLED"
              : "RUNNING";
      }
      if (method === "DELETE") {
        completed = 0;
        jobStatus = "";
        return new Response(null, { status: 204 });
      }
      return Response.json({
        config,
        total: 15,
        completed,
        busy: false,
        hasVectors: completed > 0,
        jobId: jobStatus ? "task" : undefined,
        jobStatus,
      });
    },
  );
  fireEvent.click(await screen.findByRole("button", { name: "建立语义索引" }));
  expect(
    screen.getByText(/剩余的 15 段正文/).closest('[role="dialog"]'),
  ).toHaveTextContent("演示服务 · 演示模型");
  expect(batches).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "确认发送并建立" }));
  await screen.findByText(/语义索引排队中/);
  fireEvent.click(screen.getByRole("button", { name: /暂\s*停/ }));
  await screen.findByText(/语义索引已暂停/);
  fireEvent.click(screen.getByRole("button", { name: /继\s*续/ }));
  await screen.findByText(/语义索引处理中/);
  completed = 15;
  jobStatus = "SUCCEEDED";
  await client.invalidateQueries({ queryKey: [...queryKey, "semantic"] });
  await screen.findByText(/语义索引已就绪/);
  expect(batches).toBe(1);
  const url = base + "/f/versions/v1/knowledge/semantic";
  expect(requests).toHaveBeenCalledWith(
    url,
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ modelKey: config.modelKey }),
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "删除语义索引" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));
  await screen.findByRole("button", { name: "建立语义索引" });
  expect(requests).toHaveBeenCalledWith(
    url,
    expect.objectContaining({ method: "DELETE" }),
  );
  expect(screen.getByText("我的知识库 · 合同")).toBeVisible();
});

it.each(["text", "download"])(
  "keeps the reader pinned and clears prior text on revoked %s",
  async (operation) => {
    const { requests, client, revoke } = show(
      { library: "COMPANY", category: "政策", canManage: false },
      "COMPANY",
    );
    await screen.findByText("仅限原授权的条款");
    expect(requests).toHaveBeenCalledWith(
      base + "/f/versions/v1/text?library=COMPANY",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(screen.queryByText(/draft.md/)).toBeNull();
    expect(screen.queryByText("调整分类")).toBeNull();
    revoke();
    if (operation === "text") {
      await client.invalidateQueries({ queryKey: [...queryKey, "text"] });
    } else {
      fireEvent.click(screen.getByRole("button", { name: "下载 V1 原件" }));
      await waitFor(() =>
        expect(requests).toHaveBeenCalledWith(
          base + "/f/download?versionId=v1&library=COMPANY",
          expect.anything(),
        ),
      );
    }
    await screen.findByText("暂时无法阅读这份知识库资料");
    expect(screen.queryByText("仅限原授权的条款")).toBeNull();
    await waitFor(() =>
      expect(JSON.stringify(client.getQueriesData({}))).not.toContain(
        "仅限原授权的条款",
      ),
    );
  },
);

it("rechecks the open document if a new release takes effect during a category edit", async () => {
  const { revoke } = show(
    { library: "COMPANY", category: "原分类", canManage: true },
    "COMPANY",
  );
  await screen.findByText("仅限原授权的条款");
  fireEvent.click(screen.getByRole("button", { name: "调整分类" }));
  fireEvent.change(await screen.findByLabelText("知识库分类"), {
    target: { value: "新分类" },
  });
  revoke();
  fireEvent.click(screen.getByRole("button", { name: "保存分类" }));
  await screen.findByText("暂时无法阅读这份知识库资料");
  expect(screen.queryByText("仅限原授权的条款")).toBeNull();
});

it("lets a reader remove a private reference without deleting the attachment", async () => {
  const { requests, close } = show(
    { library: "PERSONAL", category: "跟进", canManage: true },
    "PERSONAL",
  );
  fireEvent.click(await screen.findByRole("button", { name: "移出知识库" }));
  expect(screen.queryByText("删除文件")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "确认移出" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(requests).toHaveBeenCalledWith(
    base + "/f/versions/v1/knowledge",
    expect.objectContaining({ method: "DELETE" }),
  );
});

function showScan(manage = true, configured = true) {
  const client = new QueryClient();
  const version = {
    ...active,
    filename: "资料扫描.pdf",
    parseStatus: "FAILED",
    parseError: "未发现文字层，请检查是否为扫描件。",
  };
  const writes: unknown[] = [];
  const requests = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === base + "/f")
      return Response.json({
        ...version,
        id: "f",
        versionId: "v1",
        scope: "RECORD",
        canManage: manage,
        title: version.filename,
        versions: [version],
      });
    if (url !== base + "/f/versions/v1/ocr")
      throw new Error("Unexpected " + url);
    const config = configured
      ? { modelKey: "confirmed", model: "ScanVision", provider: "示例" }
      : undefined;
    if (!init?.body) return Response.json({ config, completed: 0, total: 0 });
    const body = JSON.parse(String(init.body)) as {
      action?: "pause" | "resume" | "cancel";
    };
    writes.push(body);
    const jobStatus = body.action
      ? { pause: "PAUSED", resume: "RUNNING", cancel: "CANCELLED" }[body.action]
      : "QUEUED";
    return Response.json({
      config,
      jobId: "job",
      jobStatus,
      completed: body.action ? 1 : 0,
      total: 2,
    });
  });
  vi.stubGlobal("fetch", requests);
  render(
    <QueryClientProvider client={client}>
      <FileDrawer
        id="f"
        base={base}
        keyword=""
        tenantCode="demo"
        queryKey={queryKey}
        admin={false}
        close={vi.fn()}
        refresh={() => client.invalidateQueries({ queryKey })}
      />
    </QueryClientProvider>,
  );
  return { writes, requests };
}

it("confirms a specific scan before sending and controls the page job", async () => {
  const { writes } = showScan();
  fireEvent.click(
    await screen.findByRole("button", { name: "识别文字（OCR）" }),
  );
  await screen.findByText(/ScanVision.*消耗 AI 额度/);
  expect(screen.getByText(/最多 10 页/)).toBeInTheDocument();
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "确认发送并识别" }));
  await screen.findByText(/OCR 排队中/);
  fireEvent.click(screen.getByRole("button", { name: /暂\s*停/ }));
  await screen.findByText(/OCR 已暂停/);
  fireEvent.click(screen.getByRole("button", { name: /继\s*续/ }));
  await screen.findByText(/OCR 识别中.*1 \/ 2 页/);
  fireEvent.click(screen.getByRole("button", { name: "取消任务" }));
  await screen.findByText(/OCR 已取消/);
  expect(writes).toEqual([
    { modelKey: "confirmed" },
    ...["pause", "resume", "cancel"].map((action) => ({
      jobId: "job",
      action,
    })),
  ]);
});
it.each([false, true])(
  "hides OCR without permission or configuration (manage=%s)",
  async (manage) => {
    const { requests } = showScan(manage, false);
    await screen.findByText("版本记录");
    await waitFor(() => expect(requests).toHaveBeenCalledTimes(manage ? 2 : 1));
    expect(
      screen.queryByRole("button", { name: "识别文字（OCR）" }),
    ).toBeNull();
  },
);
