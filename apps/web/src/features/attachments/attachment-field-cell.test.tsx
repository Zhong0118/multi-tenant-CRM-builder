import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import * as files from "@/features/files/files-api";
import { AttachmentFieldCell } from "./attachment-field-cell";
import { attachmentUrl } from "./attachment-field-api";

const base = attachmentUrl("demo", "issues", "first");
function image(id: string) {
  return {
    id,
    filename: `${id}.jpg`,
    fieldId: "cover",
    isImage: true,
    createdAt: "2026-12-01",
    byteSize: 120,
  };
}
function mount(overrides: Partial<ComponentProps<typeof AttachmentFieldCell>>) {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  render(
    <QueryClientProvider client={client}>
      <AttachmentFieldCell
        tenantCode="demo"
        objectCode="issues"
        recordId="first"
        recordTitle="一期"
        field={{
          id: "cover",
          fieldKey: "cover",
          label: "封面",
          config: { display: "image", maxFiles: 3 },
        }}
        items={[]}
        canEdit
        {...overrides}
      />
    </QueryClientProvider>,
  );
  return invalidate;
}
const originalResizeObserver = globalThis.ResizeObserver;
afterEach(() => {
  globalThis.ResizeObserver = originalResizeObserver;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function resizeCell() {
  let report: (width: number) => void;
  globalThis.ResizeObserver = class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      if (target.hasAttribute("aria-busy"))
        report = (width) =>
          this.callback(
            [{ target, contentRect: { width } } as ResizeObserverEntry],
            this,
          );
    }
    unobserve() {}
    disconnect() {}
  };
  return (width: number) => act(() => report(width));
}

it("fits thumbnails on both widen and shrink, reserving the action button", () => {
  const resize = resizeCell();
  mount({ items: ["A", "B", "C", "D"].map(image) });
  resize(100);
  expect(screen.getByText("+2")).toBeVisible();
  resize(170);
  expect(screen.getByLabelText("预览 D.jpg")).toBeVisible();
  expect(screen.getByLabelText("管理一期 · 封面，共 4 个附件")).toBeVisible();
  expect(screen.queryByText("+2")).toBeNull();
  resize(80);
  expect(screen.getByText("+3")).toBeVisible();
  expect(screen.queryByLabelText("预览 B.jpg")).toBeNull();
});

it("reveals more filenames in place and preserves read-only downloads", () => {
  const resize = resizeCell();
  mount({
    canEdit: false,
    items: ["投稿须知.pdf", "专题说明.docx"].map((filename) => ({
      ...image(filename),
      filename,
      isImage: false,
    })),
  });
  resize(145);
  expect(screen.getByText("+1")).toBeVisible();
  resize(310);
  expect(screen.getByLabelText("预览 专题说明.docx")).toBeVisible();
  fireEvent.click(screen.getByLabelText("查看一期 · 封面，共 2 个附件"));
  expect(screen.getByLabelText("下载原件 专题说明.docx")).toBeEnabled();
  expect(screen.queryByLabelText("替换 专题说明.docx")).toBeNull();
});

it("binds a replacement to its original id and refreshes all three surfaces", async () => {
  const request = vi
    .spyOn(files, "fileRequest")
    .mockResolvedValue(new Response());
  const invalidate = mount({ items: [image("A")] });
  fireEvent.click(screen.getByLabelText("管理一期 · 封面，共 1 个附件"));
  fireEvent.click(screen.getByLabelText("替换 A.jpg"));
  const file = new File(["jpg"], "new.jpg");
  fireEvent.change(screen.getByLabelText("选择封面文件"), {
    target: { files: [file] },
  });
  await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(3));
  expect(request).toHaveBeenCalledWith(`${base}?fieldId=cover&replaceId=A`, {
    method: "POST",
    body: expect.any(FormData),
  });
  expect((request.mock.calls[0][1]?.body as FormData).get("file")).toEqual(
    file,
  );
});

it("reports a partial multi-upload and refreshes the accepted files", async () => {
  vi.spyOn(files, "fileRequest")
    .mockResolvedValueOnce(new Response())
    .mockRejectedValueOnce(new Error("已超限"));
  const invalidate = mount({});
  fireEvent.change(screen.getByLabelText("选择封面文件"), {
    target: { files: [new File(["1"], "A.jpg"), new File(["2"], "B.jpg")] },
  });
  await screen.findByText(/已上传 1 个，B.jpg 上传失败，已超限/);
  expect(invalidate).toHaveBeenCalledTimes(3);
});
it("moves the selected primary image without losing any other files", async () => {
  const request = vi
    .spyOn(files, "fileRequest")
    .mockResolvedValueOnce(new Response());
  mount({ items: [image("A"), image("B"), image("C")] });
  fireEvent.click(screen.getByText("+1"));
  fireEvent.click(screen.getAllByText("设为首图")[1]);
  await waitFor(() =>
    expect(screen.getByLabelText("下移 A.jpg")).toBeEnabled(),
  );
  expect(request).toHaveBeenCalledWith(
    `${base}/order`,
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ fieldId: "cover", ids: ["C", "A", "B"] }),
    }),
  );
});

it("opens the selected image on demand and navigates entries across pages", async () => {
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = () => "blob:http://example.test/preview";
      static revokeObjectURL = revoke;
    },
  );
  const request = vi
    .spyOn(files, "fileRequest")
    .mockImplementation(async () => new Response("jpg"));
  const load = vi
    .fn()
    .mockResolvedValue([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      { id: "next", base: "/next", title: "下一期", images: [image("D")] },
    ]);
  mount({
    canEdit: false,
    items: [image("A"), image("B")],
    browse: {
      page: 1,
      lastPage: 3,
      rows: () => [
        { id: "first", base, title: "一期", images: [image("A"), image("B")] },
      ],
      load,
    },
  });
  expect(request).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("选择封面文件")).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("预览 B.jpg"));
  await screen.findByText("B.jpg");
  expect(request.mock.calls[0][0]).toBe(`${base}/B`);
  fireEvent.keyDown(window, { key: "ArrowLeft", keyCode: 37 });
  await screen.findByText("A.jpg");
  fireEvent.keyDown(window, { key: "ArrowDown" });
  await screen.findByText("下一期 · 封面");
  expect(load.mock.calls.map(([page]) => page)).toEqual([2, 3]);
  expect(request.mock.calls.at(-1)?.[0]).toBe("/next/D");
  fireEvent.click(screen.getByLabelText("上一条记录"));
  await screen.findByText("一期 · 封面");
  expect(revoke).toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape", keyCode: 27 });
  await waitFor(() =>
    expect(screen.queryByText("一期 · 封面")).not.toBeInTheDocument(),
  );
  expect(screen.getByLabelText("预览 B.jpg")).toHaveFocus();
});

it("moves only ordinary attachments, including legacy images without thumbnails", async () => {
  const ordinary = { ...image("legacy"), fieldId: null, isImage: false };
  const request = vi
    .spyOn(files, "fileRequest")
    .mockImplementation(async (_, init) =>
      init?.method === "PUT"
        ? Response.json(image("legacy"))
        : Response.json([
            ordinary,
            { ...ordinary, id: "pdf", filename: "notes.pdf" },
            image("classified"),
          ]),
    );
  const invalidate = mount({ canManageRecord: true });
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("从已有文件选择 · 一期 · 封面"));
  const candidate = await screen.findByText("legacy.jpg");
  expect(screen.queryByText("notes.pdf")).not.toBeInTheDocument();
  expect(screen.queryByText("classified.jpg")).not.toBeInTheDocument();
  const confirm = screen.getByRole("button", { name: "确认归类" });
  expect(confirm).toBeDisabled();
  fireEvent.click(candidate);
  fireEvent.click(confirm);
  await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(3));
  expect(request).toHaveBeenCalledWith(
    `${base}/legacy/field`,
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ fieldId: "cover" }),
    }),
  );
});

it("lets a field-only editor explicitly share the selected version and requires reselection on change", async () => {
  let versionId = "v1";
  const request = vi.fn(async (_: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      versionId = "v2";
      return Response.json(
        {
          code: "FILE_NOT_FOUND",
          message: "资料不存在或无权查看",
          requestId: "req_test",
          status: 404,
        },
        { status: 404 },
      );
    }
    return Response.json({
      items: [
        {
          id: "asset",
          filename: "demo.png",
          title: "样刊",
          scope: "PERSONAL",
          canManage: true,
          byteSize: 420,
          versionId,
          versionNumber: versionId === "v1" ? 1 : 2,
        },
        {
          id: "record",
          scope: "RECORD",
          canManage: true,
          filename: "other-record.png",
          versionId: "other",
        },
      ],
      total: 1,
      page: 1,
      limit: 6,
    });
  });
  vi.stubGlobal("fetch", request);
  mount({ items: [image("A")], canManageRecord: false });
  fireEvent.click(screen.getByLabelText("管理一期 · 封面，共 1 个附件"));
  fireEvent.click(screen.getByText("选择已有"));
  const item = await screen.findByText("demo.png");
  expect(screen.queryByText("本记录普通附件")).not.toBeInTheDocument();
  expect(screen.queryByText("other-record.png")).not.toBeInTheDocument();
  const params = new URL(request.mock.calls[0][0], "http://localhost")
    .searchParams;
  expect(params.get("imagesOnly")).toBe("true");
  expect(params.get("copyToRecord")).toBe("true");
  const confirm = screen.getByRole("button", { name: "确认共享副本" });
  expect(confirm).toBeDisabled();
  fireEvent.click(item);
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(confirm);
  await screen.findByText(/我的资料 · V2/);
  await screen.findByText("资料不存在或无权查看");
  expect(confirm).toBeDisabled();
  expect(request).toHaveBeenCalledWith(
    `${files.filesUrl("demo")}/asset/copy-to-record`,
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        objectCode: "issues",
        recordId: "first",
        fieldId: "cover",
        versionId: "v1",
        confirmShare: true,
      }),
    }),
  );
});

it("keeps document download independent of preview without offering writes for a read-only file", () => {
  const download = vi.spyOn(files, "downloadFile").mockResolvedValue(undefined);
  mount({
    items: [{ ...image("deck"), filename: "季度计划.pptx", isImage: false }],
    canEdit: false,
  });
  expect(screen.getByLabelText("预览 季度计划.pptx")).toBeEnabled();
  expect(screen.queryByLabelText(/从已有文件选择/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("下载原件 季度计划.pptx"));
  expect(download).toHaveBeenCalledWith(`${base}/deck`, "季度计划.pptx");
});
