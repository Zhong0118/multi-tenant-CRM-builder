import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RecordRecoveryDrawer } from "./record-recovery";

const api = vi.hoisted(() => ({ GET: vi.fn(), POST: vi.fn() }));
vi.mock("@/lib/api/browser-client", () => ({ browserApiClient: api }));

it("only submits checked deletion identities and reports the outcome", async () => {
  const row = {
    title: "待恢复客户",
    recordNo: "42",
    recordId: "rec",
    version: 2,
    deletionId: "audit",
    deletedAt: "2026-12-26T08:15:00Z",
    ownerName: "林华",
    openFollowUps: 1,
    attachments: 2,
    relations: 0,
    conflict: null,
  };
  const blocked = {
    ...row,
    recordId: "conflict",
    deletionId: null,
    title: "已转交客户",
    recordNo: "41",
    conflict: "记录已变更",
  };
  api.GET.mockResolvedValueOnce({
    data: { publicationId: "pub", total: 2, items: [row, blocked] },
  }).mockResolvedValue({
    data: { publicationId: "pub", total: 1, items: [blocked] },
  });
  api.POST.mockResolvedValue({
    data: {
      restored: 1,
      skipped: 0,
      conflicts: 0,
      items: [{ recordId: "rec", status: "RESTORED" }],
    },
  });
  const onRestored = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecordRecoveryDrawer
        tenantCode="a"
        objectCode="customers"
        objectName="客户"
        onRestored={onRestored}
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("记录已变更")).toBeInTheDocument();
  expect(screen.getByLabelText("选择 已转交客户")).toBeDisabled();
  fireEvent.click(screen.getByLabelText("选择 待恢复客户"));
  fireEvent.click(screen.getByRole("button", { name: "恢复所选" }));
  const confirm = await screen.findByRole("button", { name: "确认恢复" });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText("恢复原因"), {
    target: { value: " 核实误删 " },
  });
  fireEvent.click(confirm);
  await waitFor(() => expect(onRestored).toHaveBeenCalledOnce());
  expect(api.POST).toHaveBeenCalledWith(
    expect.stringMatching(/deleted-records\/restore$/),
    {
      params: { path: { tenantCode: "a", objectCode: "customers" } },
      body: {
        publicationId: "pub",
        reason: "核实误删",
        items: [{ recordId: "rec", version: 2, deletionId: "audit" }],
      },
    },
  );
  expect(await screen.findByText(/已恢复 1 条/)).toBeInTheDocument();
  expect(screen.queryByText("待恢复客户")).not.toBeInTheDocument();
});
