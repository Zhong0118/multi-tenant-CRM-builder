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
import type { FileItem, FileDetail } from "./files-api";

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
  versionNumber: 2,
  status: "DRAFT",
  effectiveFrom: null,
  effectiveUntil: null,
  parseStatus: "PENDING",
  canManage: true,
  updatedAt: "2026-01-01T00:00:00Z",
};
function show(admin: boolean) {
  const requests: { url: URL; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input),
        method = init?.method ?? "GET";
      requests.push({ url, method, body: init?.body });
      if (method === "POST") return Response.json(item);
      const visible = {
        ...item,
        canManage: admin,
        status: admin ? "DRAFT" : "PUBLISHED",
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
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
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
it("filters by category and searches titles or filenames on the server", async () => {
  const requests = show(false);
  await screen.findByRole("button", { name: item.title });
  fireEvent.click(screen.getByText("我的资料"));
  await waitFor(() =>
    expect(requests.at(-1)?.url.searchParams.get("scope")).toBe("PERSONAL"),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: item.title })).toBeNull(),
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
    await screen.findByRole("button", { name: item.title });
    fireEvent.click(screen.getByRole("button", { name: /上传文件/ }));
    const modal = within(await screen.findByRole("dialog"));
    expect(modal.getByRole("radio", { name: "公司资料" })).toBeInTheDocument();
    expect(modal.getByRole("radio", { name: "我的资料" })).toBeInTheDocument();
    expect(Boolean(modal.queryByRole("radio", { name: "业务表资料" }))).toBe(
      admin,
    );
    expect(modal.queryByRole("radio", { name: "客户附件" })).toBeNull();
    fireEvent.click(modal.getByRole("radio", { name: "公司资料" }));
    expect(Boolean(modal.queryByRole("radio", { name: "立即发布" }))).toBe(
      admin,
    );
    fireEvent.click(modal.getByRole("button", { name: /close|关闭/i }));
    fireEvent.click(screen.getByRole("button", { name: item.title }));
    await screen.findByText("版本记录");
    expect(Boolean(screen.queryByRole("button", { name: /^发\s*布$/ }))).toBe(
      admin,
    );
    expect(Boolean(screen.queryByRole("button", { name: /^撤\s*回$/ }))).toBe(
      admin,
    );
    expect(Boolean(screen.queryByRole("button", { name: /上传新版本/ }))).toBe(
      admin,
    );
  },
);
