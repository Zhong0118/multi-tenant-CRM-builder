import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FileCenter } from "./file-center";
import { downloadFile, type FileItem, type FileDetail } from "./files-api";

const item: FileItem = {
  id: "file-1",
  scope: "COMPANY",
  title: "入职手册",
  filename: "handbook.md",
  byteSize: 9,
  objectCode: null,
  objectName: null,
  recordId: null,
  recordTitle: null,
  versionId: "draft",
  versionNumber: 2,
  excerpt: null,
  status: "DRAFT",
  effectiveFrom: null,
  effectiveUntil: null,
  parseStatus: "PENDING",
  parseError: null,
  canManage: true,
  updatedAt: "2026-01-01T00:00:00Z",
};
function show(
  admin: boolean,
  overrides?: (url: URL, method: string) => Response | undefined,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const requests: { url: URL; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input),
        method = init?.method ?? "GET";
      requests.push({ url, method, body: init?.body });
      const response = overrides?.(url, method);
      if (response) return response;
      if (url.pathname.endsWith("/download")) {
        return Response.json(
          {
            code: "RECORD_NOT_FOUND",
            message: "文件原件不存在",
            requestId: "download-test",
            status: 404,
          },
          { status: 404 },
        );
      }
      if (method === "POST") return Response.json(item);
      const visible = {
        ...item,
        canManage: admin,
        status: admin ? "DRAFT" : "PUBLISHED",
        versionId: admin ? "draft" : "published",
        versionNumber: admin ? 2 : 1,
      } as const;
      if (url.pathname.endsWith("/" + item.id)) {
        const history: FileDetail["versions"] = [
          { ...item, id: "published", versionNumber: 1, status: "PUBLISHED" },
        ];
        if (admin) history.unshift({ ...item, id: "draft" });
        return Response.json({ ...visible, versions: history });
      }
      return Response.json({
        items: url.searchParams.get("scope") === "PERSONAL" ? [] : [visible],
        total: url.searchParams.get("scope") === "PERSONAL" ? 0 : 1,
        page: 1,
        limit: 20,
      });
    }),
  );
  render(
    <QueryClientProvider client={client}>
      <FileCenter
        tenantCode="demo"
        memberId="actor"
        admin={admin}
        objects={[{ code: "leads", name: "客户" }]}
      />
    </QueryClientProvider>,
  );
  return requests;
}
afterEach(() => vi.unstubAllGlobals());

// Ant renders the button label in a span. Match that text inside a button
// without computing accessible names for every control in the file table.
const buttonText = { selector: "button, button *" };
const tabText = { selector: '[role="tab"]' };

const ready = {
  ...item,
  versionId: "published",
  versionNumber: 1,
  status: "PUBLISHED",
  filename: "handbook.pdf",
  parseStatus: "READY",
  canManage: false,
} satisfies FileItem;

const model = {
  modelKey: "a".repeat(64),
  enabled: true,
  canIndex: false,
  provider: "演示服务",
  model: "演示模型",
};

it("previews only the current library version and hides it on denied revalidation", async () => {
  const media = window.matchMedia;
  const desktop = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) => ({
      ...media(query),
      matches: query.includes("min-width"),
    }));
  try {
    const client = new QueryClient();
    let denied = false;
    const requests = show(
      false,
      (url) => {
        if (url.pathname.endsWith("/text"))
          return denied
            ? Response.json({}, { status: 403 })
            : Response.json({ text: "当前版本原文" });
        if (url.searchParams.get("library") === "COMPANY")
          return Response.json({ items: [ready], total: 1, textEnabled: true });
      },
      client,
    );
    fireEvent.click(screen.getByText("公司知识库"));
    await screen.findByText("当前版本原文");
    const reads = () =>
      requests.filter(({ url }) => url.pathname.endsWith("/text"));
    expect(reads()[0].url.search).toBe("?library=COMPANY");
    expect(reads()[0].url.pathname).toMatch(
      /file-1\/versions\/published\/text$/,
    );
    denied = true;
    await client.invalidateQueries({
      queryKey: ["workspace-files", "demo", "actor", "text"],
    });
    await screen.findByText("显示预览");
    expect(screen.queryByText("当前版本原文")).toBeNull();
    expect(reads()).toHaveLength(2);
  } finally {
    desktop.mockRestore();
  }
});

it("offers only eligible recent files in an empty personal library", async () => {
  const knowledge = { library: "PERSONAL", category: null, canManage: true };
  const file = { ...ready, scope: "PERSONAL", knowledge };
  show(false, (url) => {
    const items = url.searchParams.has("library")
      ? []
      : [
          { ...file, title: "回访清单" },
          { ...file, title: "待解析", parseStatus: "PENDING" },
          {
            ...file,
            title: "无权收录",
            knowledge: { ...knowledge, canManage: false },
          },
          {
            ...file,
            title: "已收录",
            knowledge: { ...knowledge, category: "客户" },
          },
          {
            ...file,
            title: "其他库",
            knowledge: { ...knowledge, library: "COMPANY" },
          },
        ];
    return Response.json({ items, total: items.length, textEnabled: true });
  });
  fireEvent.click(screen.getByText("我的知识库"));
  const candidates = within(await screen.findByLabelText("近期可收录的文件"));
  expect(candidates.getByText("回访清单")).toBeVisible();
  expect(candidates.queryByText(/待解析|无权收录|已收录|其他库/)).toBeNull();
  expect(candidates.getByText("加入我的知识库")).toBeVisible();
  expect(screen.getByText("从文件中选择")).toBeVisible();
});

it("keeps search opt-in and drops semantic results when access is rechecked", async () => {
  const client = new QueryClient();
  const file = {
    ...ready,
    knowledge: { library: "COMPANY", category: "制度", canManage: false },
  } satisfies FileItem;
  const excerpt = "终止交易后按原渠道退还款项";
  const requests = show(
    false,
    (url) => {
      if (url.pathname.endsWith("/file-1"))
        return Response.json({
          ...file,
          versions: [{ ...file, id: file.versionId }],
        });
      if (url.pathname.endsWith("/text"))
        return Response.json({ text: "协议双方明确约定" + excerpt });
      if (url.pathname.endsWith("/semantic-search"))
        return Response.json({
          semanticMode: "semantic",
          total: 1,
          items: [
            {
              ...file,
              excerpt,
              searchHit: {
                page: 1,
                paragraph: 2,
                heading: "合同解除",
                start: 8,
                end: 21,
                terms: [],
              },
            },
          ],
        });
      if (url.searchParams.get("library") === "COMPANY")
        return Response.json({ semantic: model, items: [], total: 0 });
    },
    client,
  );
  fireEvent.click(screen.getByText("公司知识库", tabText));
  fireEvent.click(await screen.findByText("语义检索", buttonText));
  expect(screen.queryByText("语义检索设置")).toBeNull();
  expect(screen.getByRole("dialog")).toHaveTextContent("演示服务 · 演示模型");
  const paid = () => requests.filter((r) => r.method === "POST");
  fireEvent.change(screen.getByLabelText("语义检索内容"), {
    target: { value: "  退还款项  " },
  });
  fireEvent.click(screen.getByRole("radio", { name: "仅语义" }));
  expect(paid()).toHaveLength(0);
  fireEvent.click(screen.getByText("确认检索", buttonText));
  await screen.findByText(/终止交易后按原渠道/);
  expect(screen.queryByText("退还款项", { selector: "mark" })).toBeNull();
  expect(JSON.parse(String(paid()[0].body))).toEqual({
    library: "COMPANY",
    modelKey: model.modelKey,
    mode: "semantic",
    q: "退还款项",
  });
  fireEvent.click(screen.getByText("第 1 页 · 第 2 段起 · 合同解除"));
  const drawer = within(await screen.findByRole("dialog"));
  await drawer.findByText(excerpt);
  expect(drawer.queryByText("退还款项", { selector: "mark" })).toBeNull();
  await client.invalidateQueries({
    queryKey: ["workspace-files", "demo", "actor", "list"],
  });
  await waitFor(() => expect(screen.queryByText(/终止交易后/)).toBeNull());
  expect(paid()).toHaveLength(1);
});

it("confirms hybrid search once and distinguishes the source of each match", async () => {
  const personal = { ...ready, scope: "PERSONAL", title: "售后手册" };
  const requests = show(false, (url) => {
    if (url.pathname.endsWith("/semantic-search"))
      return Response.json({
        semanticMode: "hybrid",
        total: 3,
        items: [
          {
            ...personal,
            matchSource: "both",
            excerpt: "原路退款",
            searchHit: {
              page: 1,
              paragraph: 1,
              start: 0,
              end: 4,
              terms: ["退款"],
            },
          },
          { ...personal, id: "2", title: "退款", matchSource: "keyword" },
          {
            ...personal,
            id: "3",
            title: "退订",
            matchSource: "semantic",
            excerpt: "取消后返还款项",
          },
        ],
      });
    if (url.searchParams.get("library") === "PERSONAL")
      return Response.json({ semantic: model, items: [], total: 0 });
  });
  fireEvent.click(screen.getByText("我的知识库", tabText));
  fireEvent.click(await screen.findByText("语义检索", buttonText));
  expect(screen.getByRole("radio", { name: "混合检索" })).toBeChecked();
  expect(screen.getByRole("dialog")).toHaveTextContent("可能产生费用");
  fireEvent.change(screen.getByLabelText("语义检索内容"), {
    target: { value: "退款流程" },
  });
  fireEvent.click(screen.getByText("确认检索", buttonText));
  await screen.findByText("混合检索 · 退款流程");
  expect(screen.getByText("关键词 + 语义")).toBeVisible();
  expect(screen.getByText("关键词匹配")).toBeVisible();
  expect(screen.getByText("语义相近")).toBeVisible();
  expect(screen.getByText("退款", { selector: "mark" })).toBeVisible();
  fireEvent.click(screen.getByText("语义检索", buttonText));
  expect(screen.getByLabelText("语义检索内容")).toHaveValue("退款流程");
  const paid = requests.filter((r) => r.method === "POST");
  expect(paid).toHaveLength(1);
  expect(JSON.parse(String(paid[0].body))).toEqual({
    library: "PERSONAL",
    modelKey: model.modelKey,
    mode: "hybrid",
    q: "退款流程",
  });
});

it("shows the confirmed hybrid query and restores the earlier keyword list on return", async () => {
  const number = "HT-2026-0038";
  const requests = show(false, (url) => {
    if (url.pathname.endsWith("/semantic-search"))
      return Response.json({ semanticMode: "hybrid", items: [], total: 0 });
    if (url.searchParams.has("library")) {
      const items = url.searchParams.get("q") === number ? [ready] : [];
      return Response.json({ semantic: model, items, total: items.length });
    }
  });
  fireEvent.click(screen.getByText("公司知识库"));
  await screen.findByText("语义检索");
  const input = screen.getByLabelText("搜索知识库");
  fireEvent.change(input, { target: { value: number } });
  fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13 });
  await screen.findByText(ready.title);
  fireEvent.click(screen.getByText("语义检索"));
  expect(screen.getByLabelText("语义检索内容")).toHaveValue(number);
  fireEvent.change(screen.getByLabelText("语义检索内容"), {
    target: { value: "退款流程" },
  });
  fireEvent.click(screen.getByText("确认检索"));
  await screen.findByText("混合检索 · 退款流程");
  expect(input).toHaveValue("退款流程");
  fireEvent.change(input, { target: { value: number } });
  expect(input).toHaveValue(number);
  fireEvent.change(input, { target: { value: "" } });
  expect(input).toHaveValue("");
  fireEvent.click(screen.getByText("返回列表"));
  expect(input).toHaveValue(number);
  expect(screen.getByText(ready.title)).toBeVisible();
  expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
});

it("binds company permission to the displayed model and labels keyword fallback", async () => {
  let enabled = false;
  const requests = show(true, (url) => {
    if (url.pathname.endsWith("/semantic-access")) {
      enabled = true;
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith("/semantic-search"))
      return Response.json({
        semanticMode: "keyword",
        semanticReason: "额度不足",
        items: [ready],
        total: 23,
      });
    if (url.searchParams.get("library") === "COMPANY")
      return Response.json({
        semantic: { ...model, enabled },
        items: [],
        total: 0,
      });
  });
  fireEvent.click(screen.getByText("公司知识库", tabText));
  fireEvent.click(await screen.findByText("语义检索设置", buttonText));
  expect(screen.queryByText("语义检索", buttonText)).toBeNull();
  fireEvent.click(screen.getByText("允许使用", buttonText));
  fireEvent.click(await screen.findByText("语义检索", buttonText));
  expect(
    JSON.parse(String(requests.find((r) => r.method === "PUT")?.body)),
  ).toEqual({ modelKey: model.modelKey, enabled: true });
  expect(requests.some((r) => r.method === "POST")).toBe(false);
  fireEvent.change(screen.getByLabelText("语义检索内容"), {
    target: { value: "订金" },
  });
  fireEvent.click(screen.getByText("确认检索", buttonText));
  await screen.findByText("额度不足");
  expect(screen.getByText(/已切换到关键词检索/)).toBeVisible();
  expect(screen.getByText(/共有 23 份候选资料/)).toBeVisible();
  fireEvent.click(screen.getByText("查看全部关键词结果", buttonText));
  await waitFor(() =>
    expect(requests.at(-1)?.url.searchParams.get("q")).toBe("订金"),
  );
  expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
});

it("keeps file search available without offering disabled libraries", async () => {
  show(true, () => Response.json({ items: [], total: 0, textEnabled: false }));
  await screen.findByPlaceholderText("搜索标题或文件名");
  expect(screen.getByText("公司知识库", tabText)).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(
    screen.getByText("上传文件", buttonText).closest("button"),
  ).toBeEnabled();
});

it("scopes searches and downloads to the selected library and clears them when switching", async () => {
  const policy = {
    ...ready,
    title: "报销制度",
    knowledge: { library: "COMPANY", category: "财务", canManage: false },
  } satisfies FileItem;
  const requests = show(false, (url) => {
    if (!url.pathname.endsWith("/files")) return;
    if (url.searchParams.get("library") === "COMPANY")
      return Response.json({
        items: [
          {
            ...policy,
            excerpt: url.searchParams.get("q") ? "月末前提交" : null,
          },
        ],
        categories: ["财务"],
        total: 1,
      });
    if (url.searchParams.get("library") === "PERSONAL")
      return Response.json({ items: [], categories: [], total: 0 });
  });
  fireEvent.click(screen.getByText("公司知识库", tabText));
  await screen.findByText(policy.title, buttonText);
  expect(screen.queryByText("选择公司资料", buttonText)).toBeNull();
  expect(screen.queryByText(/语义检索/, buttonText)).toBeNull();
  fireEvent.mouseDown(screen.getByLabelText("知识分类"));
  fireEvent.click(
    await screen.findByText("财务", {
      selector: ".ant-select-item-option-content",
    }),
  );
  const input = screen.getByLabelText("搜索知识库");
  fireEvent.change(input, { target: { value: "月末" } });
  fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13 });
  await screen.findByText("月末", { selector: "mark" });
  expect(Object.fromEntries(requests.at(-1)!.url.searchParams)).toMatchObject({
    library: "COMPANY",
    category: "财务",
    q: "月末",
    page: "1",
  });
  fireEvent.click(screen.getByLabelText("下载", { selector: "button" }));
  await screen.findByText("文件原件不存在");
  expect(
    Object.fromEntries(
      requests.find((r) => r.url.pathname.endsWith("/download"))!.url
        .searchParams,
    ),
  ).toEqual({
    library: "COMPANY",
    versionId: "published",
  });
  fireEvent.click(screen.getByText("我的知识库", tabText));
  await screen.findByText("我的知识库还没有资料");
  const personal = requests.findLast(({ url }) =>
    url.searchParams.has("library"),
  )!.url.searchParams;
  expect(personal.get("library")).toBe("PERSONAL");
  expect(personal.has("category")).toBe(false);
  expect(requests.at(-1)!.url.searchParams.get("scope")).toBe("ALL");
  expect(requests.at(-1)!.url.searchParams.has("category")).toBe(false);
  expect(screen.getByLabelText("搜索知识库")).toHaveValue("");
  expect(screen.queryByText(/报销制度|月末|文件原件不存在/)).toBeNull();
  fireEvent.click(screen.getByText("从文件中选择", buttonText));
  await screen.findByText(item.title, buttonText);
  expect(requests.at(-1)!.url.searchParams.has("library")).toBe(false);
});

it("drops a category once its last visible document is gone and directs administrators to company files", async () => {
  const client = new QueryClient();
  let removed = false;
  const requests = show(
    true,
    (url) => {
      if (url.searchParams.get("library") === "COMPANY")
        return Response.json(
          removed
            ? { items: [], total: 0, categories: [] }
            : {
                items: [
                  {
                    ...ready,
                    title: "设备规则",
                    knowledge: {
                      library: "COMPANY",
                      category: "设备",
                      canManage: true,
                    },
                  },
                ],
                categories: ["设备"],
                total: 1,
              },
        );
    },
    client,
  );
  fireEvent.click(screen.getByText("公司知识库", tabText));
  await screen.findByText("设备规则", buttonText);
  fireEvent.mouseDown(screen.getByLabelText("知识分类"));
  fireEvent.click(
    await screen.findByText("设备", {
      selector: ".ant-select-item-option-content",
    }),
  );
  await waitFor(() =>
    expect(requests.at(-1)!.url.searchParams.get("category")).toBe("设备"),
  );
  await screen.findByText("设备规则", buttonText);
  removed = true;
  await client.invalidateQueries({
    queryKey: ["workspace-files", "demo", "actor", "list"],
  });
  await screen.findByText("公司知识库还没有生效的资料");
  expect(requests.at(-1)!.url.searchParams.has("category")).toBe(false);
  expect(screen.queryByText("设备规则")).toBeNull();
  fireEvent.click(screen.getByText("选择公司资料", buttonText));
  await screen.findByText(item.title, buttonText);
  expect(requests.at(-1)!.url.searchParams.get("scope")).toBe("COMPANY");
});

it("evicts knowledge excerpts and categories on a denied refetch without repeatedly fetching", async () => {
  const client = new QueryClient();
  let denied = false;
  const requests = show(
    false,
    (url) => {
      if (url.searchParams.get("library") !== "PERSONAL") return;
      if (denied) return Response.json({}, { status: 403 });
      return Response.json({
        items: [{ ...ready, scope: "RECORD", excerpt: "保密内容" }],
        categories: ["限阅分类"],
        total: 1,
      });
    },
    client,
  );
  fireEvent.click(screen.getByText("我的知识库", tabText));
  await screen.findByText("保密内容");
  denied = true;
  await client.invalidateQueries({
    queryKey: ["workspace-files", "demo", "actor", "list"],
  });
  await screen.findByText(/当前无法访问这些资料/);
  expect(screen.queryByText("保密内容")).toBeNull();
  expect(JSON.stringify(client.getQueriesData({}))).not.toMatch(
    /保密内容|限阅分类/,
  );
  expect(
    requests.filter(
      ({ url }) => url.searchParams.get("library") === "PERSONAL",
    ),
  ).toHaveLength(2);
});

it("opens only the ranked passage across PDF pages and drops the hit when access is lost", async () => {
  const client = new QueryClient();
  const before = "𠀀产品手册\fA+B 退款示例𠮷\n";
  const clause = "正式退款须在 A+B 平台申请<script>示例</script>";
  const hit = {
    start: [...before].length,
    end: [...(before + clause)].length,
    page: 2,
    paragraph: 2,
    heading: "售后细则 / 受理条件",
    terms: ["退款", "a+b"],
  };
  const file = {
    ...ready,
    knowledge: { library: "COMPANY", category: "制度", canManage: false },
  } satisfies FileItem;
  let revoked = false;
  show(
    false,
    (url) => {
      if (url.pathname.endsWith("/text"))
        return Response.json({ text: before + clause + "\n退款另议" });
      if (url.pathname.endsWith("/file-1"))
        return Response.json({
          ...file,
          versions: [{ ...file, id: file.versionId }],
        });
      if (url.searchParams.get("library") === "COMPANY")
        return Response.json({
          items:
            revoked || !url.searchParams.get("q")
              ? []
              : [{ ...file, searchHit: hit, excerpt: clause }],
          total: revoked ? 0 : 1,
        });
    },
    client,
  );
  fireEvent.click(screen.getByText("公司知识库", tabText));
  const input = screen.getByLabelText("搜索知识库");
  fireEvent.change(input, { target: { value: "A+B 退款" } });
  fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13 });
  const location = "第 2 页 · 第 2 段起 · 售后细则 / 受理条件";
  const link = await screen.findByText(location);
  expect(screen.getByText("退款", { selector: "mark" })).toBeVisible();
  fireEvent.click(link);
  const drawer = within(await screen.findByRole("dialog"));
  await drawer.findByText(location);
  const marked = drawer.getByText("退款", { selector: "mark" });
  expect(marked.parentElement?.textContent).toBe(clause);
  expect(drawer.getByText("A+B", { selector: "mark" }).parentElement).toBe(
    marked.parentElement,
  );
  expect(marked.parentElement?.querySelector("script")).toBeNull();
  expect(drawer.queryByText(/产品手册/)).toBeNull();
  revoked = true;
  await client.invalidateQueries({
    queryKey: ["workspace-files", "demo", "actor", "list"],
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(JSON.stringify(client.getQueriesData({}))).not.toMatch(
      /售后细则|正式退款/,
    ),
  );
});

it("opens the matching version and PDF page as literal text, even when a newer version exists", async () => {
  const requests = show(true, (url) => {
    if (url.pathname.endsWith("/text"))
      return Response.json({
        text: "第一页\f报价 A+B <script>示例</script>\n次行",
      });
    if (url.pathname.endsWith("/file-1"))
      return Response.json({
        ...item,
        versions: [
          { ...item, id: "draft" },
          { ...ready, id: "published" },
        ],
      });
    if (url.searchParams.get("q") === "a+b")
      return Response.json({
        items: [{ ...ready, excerpt: "报价 A+B" }],
        total: 1,
      });
  });
  const search = screen.getByLabelText("搜索文件");
  fireEvent.change(search, { target: { value: "a+b" } });
  fireEvent.keyDown(search, { key: "Enter", code: "Enter", keyCode: 13 });
  const hit = await screen.findByText("A+B", { selector: "mark" });
  fireEvent.click(hit);
  const drawer = within(await screen.findByRole("dialog"));
  const mark = await drawer.findByText("A+B", { selector: "mark" });
  expect(mark.parentElement).toHaveTextContent("<script>示例</script>");
  expect(drawer.queryByText("第一页")).toBeNull();
  expect(requests.at(-1)?.url.pathname).toBe(
    "/api/v1/workspaces/demo/files/file-1/versions/published/text",
  );
  expect(requests.at(-1)?.url.search).toBe("");
});

it("clears a revoked version and excerpt without opening the replacement", async () => {
  const client = new QueryClient();
  let revoked = false;
  const requests = show(
    false,
    (url) => {
      if (url.pathname.endsWith("/text"))
        return Response.json({ text: "旧版全文" });
      if (url.pathname.endsWith("/file-1"))
        return Response.json({
          ...ready,
          versions: [{ ...ready, id: revoked ? "replacement" : "published" }],
        });
      return Response.json({
        items: revoked ? [] : [{ ...ready, excerpt: "旧版片段" }],
        total: revoked ? 0 : 1,
      });
    },
    client,
  );
  fireEvent.click(await screen.findByText("旧版片段"));
  await screen.findByText("旧版全文");
  revoked = true;
  await client.invalidateQueries({
    queryKey: ["workspace-files", "demo", "actor", "detail"],
  });
  await screen.findByText(/该版本已不可阅读/);
  await waitFor(() =>
    expect(JSON.stringify(client.getQueriesData({}))).not.toContain("旧版"),
  );
  expect(screen.queryByText(/旧版/)).toBeNull();
  expect(requests.filter((r) => r.url.pathname.endsWith("/text"))).toHaveLength(
    1,
  );
});

it("keeps withdrawn versions download-only and retries the employee's own failed company draft", async () => {
  let parsed = false;
  const requests = show(false, (url, method) => {
    if (method === "POST") {
      parsed = true;
      return Response.json({ ...ready, id: "draft" });
    }
    if (url.pathname.endsWith("/text"))
      return Response.json({ text: "草稿正文" });
    if (url.pathname.endsWith("/file-1")) {
      const draft = {
        ...item,
        canManage: false,
        parseStatus: parsed ? "READY" : "FAILED",
        parseError: parsed ? null : "未检测到文字",
      };
      return Response.json({
        ...draft,
        versions: [
          { ...draft, id: "draft" },
          { ...ready, id: "withdrawn", status: "WITHDRAWN" },
        ],
      });
    }
  });
  fireEvent.click(await screen.findByText(item.title, buttonText));
  await screen.findByText(/未检测到文字/);
  expect(screen.queryByText("阅读正文", buttonText)).toBeNull();
  fireEvent.click(screen.getByText("重新解析", buttonText));
  fireEvent.click(await screen.findByText("阅读正文", buttonText));
  expect(await screen.findByText("草稿正文")).toBeInTheDocument();
  expect(requests.find((r) => r.method === "POST")?.url.pathname).toBe(
    "/api/v1/workspaces/demo/files/file-1/versions/draft/parse",
  );
  expect(
    requests.filter((r) => r.url.pathname.endsWith("/files")),
  ).toHaveLength(2);
});

it("downloads the original blob with the selected filename and releases its URL", async () => {
  const blob = new Blob(["original"]);
  const fetch = vi.fn().mockResolvedValue({ ok: true, blob: async () => blob });
  const createObjectURL = vi.fn().mockReturnValue("blob:workspace-file");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    },
  );
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  vi.useFakeTimers();
  try {
    await downloadFile("/files/1/download?versionId=v1", "旧版手册.md");
    expect(fetch).toHaveBeenCalledWith("/files/1/download?versionId=v1", {
      credentials: "include",
    });
    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(click.mock.contexts[0]).toMatchObject({
      href: "blob:workspace-file",
      download: "旧版手册.md",
    });
    vi.runOnlyPendingTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:workspace-file");
  } finally {
    vi.useRealTimers();
    click.mockRestore();
  }
});

it.each(["list", "drawer", "history"] as const)(
  "shows a failed %s download in place",
  async (source) => {
    const requests = show(false);
    const title = await screen.findByText(item.title, buttonText);
    if (source !== "list") {
      fireEvent.click(title);
      await screen.findByText("版本记录");
    }
    const view =
      source === "list" ? screen : within(screen.getByRole("dialog"));
    fireEvent.click(
      source === "list"
        ? view.getByLabelText("下载", { selector: "button" })
        : view.getByText(
            source === "drawer" ? "下载原件" : "下载此版本",
            buttonText,
          ),
    );
    expect(await view.findByText("文件原件不存在")).toBeInTheDocument();
    const downloads = requests.filter((r) =>
      r.url.pathname.endsWith("/download"),
    );
    expect(downloads).toHaveLength(1);
    expect(downloads[0].url.pathname).toBe(
      "/api/v1/workspaces/demo/files/file-1/download",
    );
    expect(downloads[0].url.searchParams.get("versionId")).toBe("published");
    if (source === "list")
      await waitFor(() =>
        expect(requests.at(-1)?.url.pathname).toBe(
          "/api/v1/workspaces/demo/files",
        ),
      );
  },
);

it.each(["create", "version"] as const)(
  "blocks empty and oversized files before %s upload",
  async (target) => {
    const requests = show(true);
    const title = await screen.findByText(item.title, buttonText);
    fireEvent.click(
      target === "create" ? screen.getByText("上传文件", buttonText) : title,
    );
    if (target === "version") await screen.findByText("版本记录");
    const dialog = await screen.findByRole("dialog");
    for (const size of [0, 20 * 1024 * 1024 + 1]) {
      const file = new File(["x"], "invalid.md");
      Object.defineProperty(file, "size", { value: size });
      fireEvent.change(dialog.querySelector('input[type="file"]')!, {
        target: { files: [file] },
      });
      expect(
        await within(dialog).findByText(
          size === 0 ? /文件不能为空/ : /文件大小不能超过 20 MB/,
        ),
      ).toBeInTheDocument();
      if (target === "create")
        expect(
          within(dialog)
            .getByText(/^上\s*传$/, buttonText)
            .closest("button")!,
        ).toBeDisabled();
      expect(
        requests.filter((request) => request.method === "POST"),
      ).toHaveLength(0);
    }
    const allowed = new File(["x"], "accepted.md");
    Object.defineProperty(allowed, "size", { value: 20 * 1024 * 1024 });
    fireEvent.change(dialog.querySelector('input[type="file"]')!, {
      target: { files: [allowed] },
    });
    if (target === "create") {
      const submit = within(dialog)
        .getByText(/^上\s*传$/, buttonText)
        .closest("button")!;
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);
    }
    await waitFor(() =>
      expect(
        requests.filter((request) => request.method === "POST"),
      ).toHaveLength(1),
    );
  },
);
it("filters by category and searches titles or filenames on the server", async () => {
  const requests = show(false);
  await screen.findByText(item.title, buttonText);
  fireEvent.mouseDown(screen.getByLabelText("文件分类"));
  fireEvent.click(await screen.findByText("我的资料"));
  await waitFor(() =>
    expect(requests.at(-1)?.url.searchParams.get("scope")).toBe("PERSONAL"),
  );
  await waitFor(() =>
    expect(screen.queryByText(item.title, buttonText)).toBeNull(),
  );
  const search = screen.getByLabelText("搜索文件");
  fireEvent.change(search, { target: { value: "报价" } });
  fireEvent.keyDown(search, { key: "Enter", code: "Enter", keyCode: 13 });
  await waitFor(() =>
    expect(requests.at(-1)?.url.searchParams.get("q")).toBe("报价"),
  );
});
it.each([true, false])(
  "offers valid upload scopes and company controls for admin=%s",
  async (admin) => {
    show(admin);
    await screen.findByText(item.title, buttonText);
    fireEvent.click(screen.getByText("上传文件", buttonText));
    const modal = within(await screen.findByRole("dialog"));
    const radio = { selector: 'input[type="radio"]' };
    const company = modal.getByLabelText("公司资料", radio);
    expect(modal.getByLabelText("我的资料", radio)).toBeInTheDocument();
    expect(Boolean(modal.queryByLabelText("业务表资料", radio))).toBe(admin);
    expect(modal.queryByLabelText("记录附件", radio)).toBeNull();
    fireEvent.click(company);
    expect(Boolean(modal.queryByLabelText("立即发布", radio))).toBe(admin);
    fireEvent.click(
      modal.getByLabelText(/close|关闭/i, { selector: "button" }),
    );
    fireEvent.click(screen.getByText(item.title, buttonText));
    await screen.findByText("版本记录");
    expect(Boolean(screen.queryByText(/^发\s*布$/, buttonText))).toBe(admin);
    expect(Boolean(screen.queryByText(/^撤\s*回$/, buttonText))).toBe(admin);
    expect(Boolean(screen.queryByText("上传新版本", buttonText))).toBe(admin);
  },
);

it("queues one legacy Office backfill and keeps the original available", async () => {
  let queued = false;
  const requests = show(true, (url, method) => {
    if (method === "POST" && url.pathname.endsWith("/versions/draft/parse")) {
      queued = true;
      return Response.json({});
    }
    const legacy = {
      ...item,
      filename: "旧报价.xlsx",
      parseStatus: queued ? "PENDING" : "UNSUPPORTED",
      parseQueued: queued,
    };
    if (url.pathname.endsWith("/" + item.id))
      return Response.json({
        ...legacy,
        versions: [{ ...legacy, id: "draft" }],
      });
    return Response.json({
      items: [legacy],
      total: 1,
      page: 1,
      limit: 20,
      textEnabled: true,
    });
  });
  fireEvent.click(await screen.findByText(item.title, buttonText));
  fireEvent.click(await screen.findByText("补解析", buttonText));
  await screen.findAllByText("解析中");
  expect(screen.queryByText("补解析", buttonText)).toBeNull();
  expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
  expect(screen.getAllByText(/下载/, buttonText).length).toBeGreaterThan(0);
});

it("lets a member opt in only their personal library for the displayed model", async () => {
  const requests = show(false, (url) => {
    if (url.pathname.endsWith("/semantic-automation"))
      return new Response(null, { status: 204 });
    if (url.searchParams.get("library") === "PERSONAL")
      return Response.json({
        semantic: { ...model, canIndex: true, automatic: false },
        items: [],
        total: 0,
      });
  });
  fireEvent.click(screen.getByText("我的知识库", tabText));
  fireEvent.click(await screen.findByText("语义检索设置", buttonText));
  const toggle = screen.getByRole("switch", {
    name: "新收录资料自动后台建索引",
  });
  expect(toggle).not.toBeChecked();
  expect(screen.queryByText("暂停使用")).toBeNull();
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(requests.some((r) => r.method === "PUT")).toBe(true),
  );
  expect(
    JSON.parse(String(requests.find((r) => r.method === "PUT")?.body)),
  ).toEqual({ modelKey: model.modelKey, enabled: true, library: "PERSONAL" });
});
