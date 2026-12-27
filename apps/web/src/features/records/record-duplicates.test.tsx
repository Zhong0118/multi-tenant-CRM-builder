import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { RuntimeObjectSchema } from "@/features/objects/object-types";
import type { RecordApi } from "./record-api";
import { RecordDuplicatesDrawer } from "./record-duplicates";

const client = vi.hoisted(() => ({ POST: vi.fn() }));
vi.mock("@/lib/api/browser-client", () => ({ browserApiClient: client }));

it("keeps linked records and submits only confirmed field choices after swapping", async () => {
  const schema = {
    object: { name: "客户", code: "customers" },
    publication: { number: 3 },
    fields: [
      { fieldKey: "name", label: "客户名", type: "TEXT", access: "EDIT" },
      { fieldKey: "note", label: "备注", type: "TEXTAREA", access: "EDIT" },
    ],
  } as unknown as RuntimeObjectSchema;
  const detail = vi.fn(
    async (_tenant: string, _object: string, id: string) => ({
      id,
      version: 1,
      values: { name: "同名公司", note: id === "a" ? "补充信息" : "原备注" },
    }),
  );
  const onMerged = vi.fn();
  const first = {
    recordId: "a",
    recordNo: "1",
    version: 1,
    title: "甲",
    blockers: [],
  };
  const other = {
    recordId: "b",
    recordNo: "2",
    version: 1,
    title: "乙",
    blockers: ["附件"],
  };
  const page = { publicationId: "pub", hasMore: false, items: [] };
  client.POST.mockResolvedValueOnce({
    data: { ...page, items: [{ match: "同名公司", first, other }] },
  })
    .mockResolvedValueOnce({ data: other })
    .mockResolvedValue({ data: page });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecordDuplicatesDrawer
        tenantCode="demo"
        schema={schema}
        members={[]}
        api={{ detail } as unknown as RecordApi}
        onClose={vi.fn()}
        onMerged={onMerged}
      />
    </QueryClientProvider>,
  );
  expect(client.POST).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("开始查重"));
  fireEvent.click(await screen.findByRole("button", { name: /对\s*照/ }));
  await screen.findByText(/重复项关联了附件/);
  expect(screen.queryByText("核对合并结果")).toBeNull();
  fireEvent.click(screen.getByText("交换保留项"));
  fireEvent.click(screen.getByLabelText("采用重复项的备注"));
  fireEvent.change(screen.getByLabelText("合并原因"), {
    target: { value: " 已核对 " },
  });
  fireEvent.click(screen.getByText("核对合并结果"));
  expect(client.POST).toHaveBeenCalledTimes(1);
  fireEvent.click(await screen.findByText("确认合并"));
  await waitFor(() => expect(onMerged).toHaveBeenCalledOnce());
  expect(client.POST.mock.calls[1][1].body).toEqual({
    publicationId: "pub",
    fieldKey: "name",
    keep: { recordId: "b", version: 1 },
    duplicate: { recordId: "a", version: 1 },
    takeFields: ["note"],
    reason: "已核对",
  });
  await screen.findByText(/已保留 #2/);
});
