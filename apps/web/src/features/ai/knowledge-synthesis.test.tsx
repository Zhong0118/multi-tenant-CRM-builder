import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AssistantMessage } from "./assistant-message";
import {
  AssistantCommandContext,
  type AssistantCommands,
} from "./assistant-commands";
import { SalesWriting } from "./sales-writing";
import { liveWritingSchema } from "./sales-draft-api";

vi.mock("@/features/files/file-detail", () => ({
  FileDrawer: ({
    id,
    hitVersionId,
    searchHit,
  }: {
    id: string;
    hitVersionId: string;
    searchHit: unknown;
  }) => (
    <div role="dialog">{JSON.stringify([id, hitVersionId, searchHit])}</div>
  ),
}));
afterEach(cleanup);
const source = {
  kind: "KNOWLEDGE" as const,
  entryId: "k",
  fileId: "policy",
  versionId: "original",
  versionNumber: 2,
  title: "渠道报价",
  filename: "价格.xlsx",
  library: "COMPANY" as const,
  hit: {
    start: 36,
    end: 47,
    page: 1,
    paragraph: 3,
    heading: null,
    terms: [],
    location: { sheet: "华南", row: 3 },
  },
};
it("opens the cited original at the matching sheet row and resends the original question", () => {
  const resend = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AssistantCommandContext.Provider
        value={{ busy: false, resend } as unknown as AssistantCommands}
      >
        <AssistantMessage
          tenantCode="demo"
          message={{
            id: "a",
            turnId: "turn",
            conversationId: "c",
            role: "ASSISTANT",
            status: "COMPLETED",
            content: "**渠道价按月结算。[1]**",
            createdAt: "2026-12-30",
            toolSummary: [],
            sourceSummary: [{ ...source, latestVersionNumber: 3 }],
          }}
        />
      </AssistantCommandContext.Provider>
    </QueryClientProvider>,
  );
  expect(screen.getByText(/基于 V2，已有新版 V3/)).toBeVisible();
  expect(
    screen.getByRole("button", { name: /\[1\].*渠道报价.*V2/ }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "来源 1，渠道报价" }));
  expect(JSON.parse(screen.getByRole("dialog").textContent!)).toEqual([
    "policy",
    "original",
    source.hit,
  ]);
  fireEvent.click(screen.getByRole("button", { name: "按新版重答" }));
  expect(resend).toHaveBeenCalledWith("turn");
});
it("keeps the writing source through live parsing and opens the cited version", () => {
  const draft = liveWritingSchema.parse({
    kind: "message",
    title: "测试客户",
    canLog: false,
    generatedAt: "2026-12-30",
    sources: [source],
    blocks: [{ text: "请核对报价。", factRefs: ["F3"] }],
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SalesWriting
        tenantCode="demo"
        objectCode="leads"
        recordId="r"
        initial={draft}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /公司知识库.*渠道报价.*V2/ }),
  );
  expect(JSON.parse(screen.getByRole("dialog").textContent!)).toEqual([
    "policy",
    "original",
    source.hit,
  ]);
});
