import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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
