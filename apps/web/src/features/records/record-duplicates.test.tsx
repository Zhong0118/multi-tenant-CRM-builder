import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { RuntimeObjectSchema } from "@/features/objects/object-types";
import type { RecordApi } from "./record-api";
import { RecordDuplicatesDrawer } from "./record-duplicates";

const client = vi.hoisted(() => ({ POST: vi.fn() }));
vi.mock("@/lib/api/browser-client", () => ({ browserApiClient: client }));

function renderReview(
  bothLinked = false,
  denied?: "details" | "merge",
  emptyTags = false,
) {
  client.POST.mockReset();
  const forbidden = {
    code: "WORKSPACE_FORBIDDEN",
    message: "无权访问",
    status: 403,
    requestId: "req",
  };
  const schema = {
    object: { name: "客户", code: "customers" },
    publication: { number: 3 },
    fields: [
      { fieldKey: "name", label: "客户名", type: "TEXT", access: "EDIT" },
      { fieldKey: "note", label: "备注", type: "TEXTAREA", access: "EDIT" },
      {
        fieldKey: "tags",
        label: "标签",
        type: "MULTI_SELECT",
        config: { options: [{ key: "old", label: "老客户" }] },
        access: "EDIT",
      },
    ],
  } as unknown as RuntimeObjectSchema;
  const detail = vi.fn(
    async (_tenant: string, _object: string, id: string) => ({
      id,
      version: 1,
      values: {
        name: "同名公司",
        note: id === "a" ? "补充信息" : "原备注",
        tags: emptyTags && id === "a" ? [] : ["old"],
      },
      inPublicPool: id === "a",
      ownerMemberId: id === "a" ? null : "owner",
    }),
  );
  if (denied === "details") detail.mockRejectedValueOnce(forbidden);
  const onMerged = vi.fn();
  const onAccessLost = vi.fn();
  const queryClient = new QueryClient();
  const first = {
    recordId: "a",
    recordNo: "1",
    version: 1,
    title: "同名公司",
    inPublicPool: true,
    ownerMemberId: null,
    blockers: bothLinked ? ["通话"] : [],
  };
  const other = {
    recordId: "b",
    recordNo: "2",
    version: 1,
    title: "同名公司",
    inPublicPool: false,
    ownerMemberId: "owner",
    blockers: ["附件"],
  };
  const page = { publicationId: "pub", hasMore: false, items: [] };
  client.POST.mockResolvedValueOnce({
    data: {
      ...page,
      items: [{ match: "同名公司", first, other, differenceCount: 1 }],
    },
  });
  if (denied === "merge") client.POST.mockRejectedValueOnce(forbidden);
  else client.POST.mockResolvedValueOnce({ data: other });
  client.POST.mockResolvedValue({ data: page });
  render(
    <QueryClientProvider client={queryClient}>
      <RecordDuplicatesDrawer
        tenantCode="demo"
        schema={schema}
        members={[{ id: "owner", displayName: "王敏" }]}
        api={{ detail } as unknown as RecordApi}
        onClose={vi.fn()}
        onAccessLost={onAccessLost}
        onMerged={onMerged}
      />
    </QueryClientProvider>,
  );
  expect(client.POST).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("开始查重"));
  return { onMerged, onAccessLost, queryClient };
}

it.each(["details", "merge"] as const)(
  "drops the comparison and candidates after access is denied at %s",
  async (phase) => {
    const { onAccessLost, queryClient } = renderReview(false, phase);
    await screen.findByText("仅可保留 #2");
    fireEvent.click(screen.getByRole("button", { name: /对\s*照/ }));
    if (phase === "merge") {
      fireEvent.click(await screen.findByText("交换保留项"));
      fireEvent.change(screen.getByLabelText("合并原因"), {
        target: { value: "已核实" },
      });
      fireEvent.click(screen.getByText("核对合并结果"));
      fireEvent.click(await screen.findByText("确认合并"));
    }
    await waitFor(() => expect(onAccessLost).toHaveBeenCalledOnce());
    expect(screen.queryByText("返回候选列表")).toBeNull();
    expect(screen.queryByText("原备注")).toBeNull();
    expect(
      queryClient
        .getQueriesData({ queryKey: ["workspace", "demo"] })
        .filter(([, data]) => data),
    ).toEqual([]);
  },
);

it("does not offer an empty tag list as a replacement", async () => {
  renderReview(false, undefined, true);
  await screen.findByText("仅可保留 #2");
  fireEvent.click(screen.getByRole("button", { name: /对\s*照/ }));
  fireEvent.click(await screen.findByText("交换保留项"));
  expect(screen.queryByLabelText("采用重复项的标签")).toBeNull();
});

it("shows the shared title once with owner, public pool, blockers and differences", async () => {
  renderReview(true);
  await screen.findByText("仅可查看");
  expect(screen.getByText("同名公司")).toBeInTheDocument();
  expect(screen.getByText("#1")).toBeInTheDocument();
  expect(screen.getByText("#2")).toBeInTheDocument();
  expect(screen.getByText("公海")).toBeInTheDocument();
  expect(screen.getByText("王敏")).toBeInTheDocument();
  expect(screen.getByText("附件")).toBeInTheDocument();
  expect(screen.getByText("通话")).toBeInTheDocument();
  expect(screen.getByText("1 个字段不同")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /对\s*照/ }));
  await screen.findByText(/两条都有关联业务/);
  fireEvent.click(screen.getByText("交换保留项"));
  expect(screen.queryByText("核对合并结果")).toBeNull();
  expect(screen.queryByLabelText("合并原因")).toBeNull();
});

it("keeps linked records and submits only confirmed field choices after swapping", async () => {
  const { onMerged } = renderReview();
  await screen.findByText("仅可保留 #2");
  fireEvent.click(screen.getByRole("button", { name: /对\s*照/ }));
  await screen.findByText(/重复项关联了附件/);
  expect(screen.queryByText("核对合并结果")).toBeNull();
  fireEvent.click(screen.getByText("交换保留项"));
  expect(screen.getByText("保留 #2，将 #1 移入回收站")).toBeInTheDocument();
  expect(screen.getByText("保留项的全部字段保持不变")).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("采用重复项的备注"));
  expect(screen.getByText("替换 1 个字段 · 备注")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("合并原因"), {
    target: { value: " 已核对 " },
  });
  expect(screen.getByText("5 / 200")).toBeInTheDocument();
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
