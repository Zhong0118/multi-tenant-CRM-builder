import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TransferredRecordsDrawer } from "./transferred-records";

const api = vi.hoisted(() => ({ GET: vi.fn(), POST: vi.fn() }));
vi.mock("@/lib/api/browser-client", () => ({ browserApiClient: api }));

it("opens the original and confirms the observed transfer before restoring display", async () => {
  const row = {
    id: "original",
    recordNo: "42",
    executionId: "event",
    title: "示例客户",
    ruleLabel: "转入通过表",
    transferredAt: "2026-12-31T00:00:00Z",
  };
  api.GET.mockResolvedValueOnce({
    data: { total: 1, items: [row] },
  }).mockResolvedValue({
    data: { total: 0, items: [] },
  });
  api.POST.mockResolvedValue({ data: { restored: true } });
  const onRestored = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TransferredRecordsDrawer
        tenantCode="a"
        objectCode="customers"
        objectName="客户"
        onRestored={onRestored}
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  );
  expect(
    await screen.findByRole("link", { name: "示例客户 #42" }),
  ).toHaveAttribute("href", "/workspace/a/objects/customers/original");
  fireEvent.click(screen.getByRole("button", { name: "恢复显示" }));
  const confirm = await screen.findByRole("button", { name: "确认恢复" });
  expect(api.POST).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(onRestored).toHaveBeenCalledOnce());
  expect(api.POST).toHaveBeenCalledWith(
    expect.stringMatching(/transferred-records\/\{recordId\}\/restore$/),
    {
      params: {
        path: {
          tenantCode: "a",
          objectCode: "customers",
          recordId: "original",
        },
      },
      body: { executionId: "event" },
    },
  );
  await screen.findByText("已在本表恢复显示");
  expect(screen.queryByText("示例客户 #42")).not.toBeInTheDocument();
});
