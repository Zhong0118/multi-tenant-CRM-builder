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
    const title = await screen.findByRole("button", { name: item.title });
    if (source !== "list") {
      fireEvent.click(title);
      await screen.findByText("版本记录");
    }
    const view =
      source === "list" ? screen : within(screen.getByRole("dialog"));
    const name =
      source === "list"
        ? /^下\s*载$/
        : source === "drawer"
          ? /下载原件/
          : /下载此版本/;
    fireEvent.click(view.getByRole("button", { name }));
    expect(await view.findByText("文件原件不存在")).toBeInTheDocument();
    expect(requests.at(-1)?.url.pathname).toBe(
      "/api/v1/workspaces/demo/files/file-1/download",
    );
    expect(requests.at(-1)?.url.searchParams.get("versionId")).toBe(
      source === "history" ? "published" : null,
    );
  },
);

it.each(["create", "version"] as const)(
  "blocks empty and oversized files before %s upload",
  async (target) => {
    const requests = show(true);
    const title = await screen.findByRole("button", { name: item.title });
    fireEvent.click(
      target === "create"
        ? screen.getByRole("button", { name: /上传文件/ })
        : title,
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
          within(dialog).getByRole("button", { name: /^上\s*传$/ }),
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
      const submit = within(dialog).getByRole("button", { name: /^上\s*传$/ });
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
