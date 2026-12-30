import { ConfigProvider } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { KnowledgeLookup } from "./knowledge-lookup";
import { ToolActivity } from "./tool-activity";
import { AiStreamParser } from "./ai-stream-parser";
import { SalesWriting } from "./sales-writing";
import { aiApi } from "./ai-api";
import { AssistantMessage } from "./assistant-message";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const citation = {
  fileId: "doc",
  versionId: "version-2",
  versionNumber: 2,
  title: "售后政策",
  filename: "售后.pdf",
  library: "COMPANY" as const,
  hit: { start: 3, end: 11, page: 2, paragraph: 1, heading: "付款", terms: [] },
  text: "退款需经主管审批",
};

it("checks selected references while writing without sending the draft or inserting private text", async () => {
  const complete = vi.fn();
  vi.spyOn(aiApi, "listMessages").mockResolvedValue({
    items: [
      {
        id: "m",
        turnId: "t1",
        conversationId: "c1",
        role: "ASSISTANT",
        status: "COMPLETED",
        content: "已查到原文",
        createdAt: "2026-12-14",
        toolSummary: [],
        sourceSummary: [],
        knowledge: { status: "supported", citations: [citation] },
      },
    ],
  });
  const calls: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      if (init?.body) calls.push(JSON.parse(String(init.body)));
      if (input.endsWith("/preview"))
        return Response.json({
          items: [
            { ...citation, token: "token1" },
            {
              ...citation,
              fileId: "other",
              token: "token2",
              title: "其他资料",
            },
          ],
        });
      if (input.endsWith("/answers"))
        return Response.json({ conversationId: "c1", turnId: "t1" });
      if (input.includes("/files?"))
        return Response.json({
          semantic: {
            enabled: true,
            modelKey: "vector",
            model: "向量",
            provider: "演示",
          },
        });
      return Response.json({
        enabled: true,
        canManage: false,
        modelKey: "text",
        model: "文字",
        provider: "演示",
      });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SalesWriting
        tenantCode="demo"
        objectCode="leads"
        recordId="r1"
        lookup={{ memberId: "sales", conversationId: "c1", select: complete }}
      />
    </QueryClientProvider>,
  );
  const draft = screen.getByPlaceholderText("这次想确认的事");
  fireEvent.change(draft, { target: { value: "客户私人资料" } });
  fireEvent.click(await screen.findByRole("button", { name: "查知识库" }));
  expect(screen.getByLabelText("知识库问题")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("知识库问题"), {
    target: { value: "退款" },
  });
  const hybrid = await screen.findByRole("checkbox", { name: "使用混合检索" });
  expect(hybrid).not.toBeChecked();
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "查找片段" }));
  const send = await screen.findByRole("button", { name: /确认发送并回答/ });
  expect(send).toBeDisabled();
  expect(calls).toEqual([{ modelKey: "text", library: "COMPANY", q: "退款" }]);
  fireEvent.click(screen.getByRole("checkbox", { name: /售后政策/ }));
  fireEvent.change(screen.getByLabelText("知识库问题"), {
    target: { value: "谁审批？" },
  });
  expect(screen.queryByText(citation.text)).toBeNull();
  fireEvent.click(hybrid);
  expect(screen.getByRole("dialog")).toHaveTextContent(/只会向.*向量/);
  fireEvent.click(screen.getByRole("button", { name: /确认混合检索/ }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /售后政策/ }));
  expect(screen.getByRole("dialog")).toHaveTextContent(/发送给.*文字/);
  fireEvent.click(screen.getByRole("button", { name: /确认发送并回答/ }));
  await waitFor(() => expect(complete).toHaveBeenCalledWith("c1"));
  await screen.findByText("已查到原文");
  expect(draft).toHaveValue("客户私人资料");
  expect(calls.slice(1)).toEqual([
    {
      modelKey: "text",
      library: "COMPANY",
      q: "谁审批？",
      embeddingKey: "vector",
    },
    {
      modelKey: "text",
      library: "COMPANY",
      q: "谁审批？",
      conversationId: "c1",
      passages: [
        { fileId: "doc", versionId: "version-2", start: 3, token: "token1" },
      ],
    },
  ]);
});

it("opens a read-only citation at its authorized version and clears the answer on withdrawal", async () => {
  const client = new QueryClient();
  const reset = vi.spyOn(client, "resetQueries");
  let withdrawn = false;
  const request = vi.fn(async (input: string) => {
    if (withdrawn) return new Response(null, { status: 404 });
    if (input.endsWith("/text?library=COMPANY"))
      return Response.json({ text: "首页\f" + citation.text });
    return Response.json({
      id: "doc",
      scope: "COMPANY",
      title: "售后政策",
      versions: [
        {
          id: "version-2",
          filename: citation.filename,
          versionNumber: 2,
          parseStatus: "READY",
          status: "PUBLISHED",
          knowledge: {
            library: "COMPANY",
            category: "政策",
            canManage: true,
            indexed: true,
          },
        },
      ],
    });
  });
  vi.stubGlobal("fetch", request);
  render(
    <QueryClientProvider client={client}>
      <AssistantMessage
        tenantCode="demo"
        message={{
          id: "m",
          turnId: "t",
          conversationId: "c",
          role: "ASSISTANT",
          content: "已查到资料",
          createdAt: "2026-12-01",
          status: "COMPLETED",
          sourceSummary: [],
          toolSummary: [],
          knowledge: { status: "supported", citations: [citation] },
        }}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /售后政策.*V2.*第 2 页/ }),
  );
  expect(await screen.findByLabelText("V2 正文")).toHaveTextContent(
    citation.text,
  );
  expect(screen.queryByText("调整分类")).toBeNull();
  expect(screen.queryByText("建立语义索引")).toBeNull();
  expect(
    request.mock.calls.some(([url]) =>
      url.endsWith("/files/doc/versions/version-2/text?library=COMPANY"),
    ),
  ).toBe(true);
  withdrawn = true;
  await client.invalidateQueries({ queryKey: ["ai-source"] });
  await waitFor(() =>
    expect(reset).toHaveBeenCalledWith({
      queryKey: ["workspace", "demo", "ai", "messages", "c"],
    }),
  );
  expect(screen.queryByLabelText("V2 正文")).toBeNull();
});

it("keeps assistant consent separate from manual confirmation and personal participation", async () => {
  const config = {
    modelKey: "key",
    model: "文字",
    provider: "测试",
    canManage: true,
    enabled: false,
    assistantEnabled: false,
    rerankModel: "rank-demo",
    rerankProvider: "example",
    rerankKey: "rank-key",
    personalEnabled: false,
  };
  const writes: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        expect(input).toMatch(/knowledge\/assistant$/);
        const body = JSON.parse(String(init.body));
        writes.push(body);
        if (body.library === "COMPANY") config.assistantEnabled = body.enabled;
        else config.personalEnabled = body.enabled;
        return new Response(null, { status: 204 });
      }
      return Response.json(config);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConfigProvider theme={{ token: { motion: false } }}>
        <KnowledgeLookup
          tenantCode="demo"
          memberId="admin"
          draft=""
          disabled={false}
          onComplete={vi.fn()}
        />
      </ConfigProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "查知识库" }));
  expect(
    screen.getByRole("switch", { name: "逐次确认问答" }),
  ).not.toBeChecked();
  await waitFor(() =>
    expect(screen.getByText(/候选片段.*example.*rank-demo/)).toBeVisible(),
  );
  fireEvent.click(screen.getByRole("switch", { name: "企业知识库 AI 问答" }));
  const personal = await screen.findByRole("switch", {
    name: "我的知识库参与问答",
  });
  expect(personal).not.toBeChecked();
  fireEvent.click(personal);
  await waitFor(() => expect(personal).toBeChecked());
  expect(writes).toEqual(
    ["COMPANY", "PERSONAL"].map((library) => ({
      library,
      rerankKey: "rank-key",
      modelKey: "key",
      enabled: true,
    })),
  );
});

it("streams knowledge activity and displays versioned sources without a copied passage", () => {
  const tool = {
    callId: "lookup",
    toolName: "search_knowledge",
    displayName: "查阅知识库",
  };
  const view = render(
    <ToolActivity tools={[{ ...tool, status: "RUNNING" }]} />,
  );
  expect(screen.getByRole("button", { name: "正在查阅知识库…" })).toBeVisible();
  view.rerender(
    <ToolActivity
      tools={[{ ...tool, status: "COMPLETED", detail: "命中 1 份资料" }]}
    />,
  );
  expect(screen.getByRole("button", { name: "命中 1 份资料" })).toBeVisible();
  const data = {
    sources: [{ ...citation, kind: "KNOWLEDGE", entryId: "entry" }],
  };
  const [event] = new AiStreamParser().push(
    `event: sources.updated\ndata: ${JSON.stringify(data)}\n\n`,
  );
  if (event.event !== "sources.updated") throw new Error("missing sources");
  view.rerender(
    <QueryClientProvider client={new QueryClient()}>
      <AssistantMessage
        tenantCode="demo"
        message={{
          id: "a",
          turnId: "t",
          conversationId: "c",
          role: "ASSISTANT",
          status: "COMPLETED",
          content: "已查阅",
          createdAt: "2026-12-30",
          sourceSummary: event.data.sources,
          toolSummary: [],
        }}
      />
    </QueryClientProvider>,
  );
  expect(
    screen.getByRole("button", { name: /公司知识库.*售后政策.*V2.*第 2 页/ }),
  ).toBeVisible();
  expect(screen.queryByText(citation.text)).toBeNull();
});
