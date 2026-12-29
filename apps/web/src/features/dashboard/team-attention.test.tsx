import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import type { teamActivityApi } from "@/features/team-activity/team-activity";

import { TeamAttention } from "./team-attention";

const member = (
  name: string,
  followUpsOverdue: number,
  tasksOverdue: number,
  reportsWritten = 1,
  status = "ACTIVE",
) => ({
  memberId: name,
  name,
  status,
  followUpsOverdue,
  tasksOverdue,
  reportsWritten,
});

function mount(members: ReturnType<typeof member>[]) {
  const api = {
    summarize: vi.fn().mockResolvedValue({
      today: "2026-12-30",
      members,
      totals: {
        followUpsOverdue: 9,
        tasksOverdue: 2,
        followUpsDone: 3,
        tasksDone: 1,
      },
    }),
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TeamAttention
        tenantCode="northwind"
        api={api as unknown as typeof teamActivityApi}
      />
    </QueryClientProvider>,
  );
}

it("shows who is furthest behind without opening anything", async () => {
  mount([
    member("李昂", 1, 0),
    member("赵晨", 8, 2, 0),
    member("孙悦", 0, 0),
    member("离职成员", 20, 0, 0, "DISABLED"),
  ]);

  const list = await screen.findByRole("list", { name: "逾期较多的成员" });
  const rows = within(list).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(rows[0]).toHaveTextContent("赵晨");
  expect(rows[0]).toHaveTextContent("跟进 8 · 任务 2");
  expect(rows[1]).toHaveTextContent("跟进 1");
  expect(rows[1]).not.toHaveTextContent("任务");
  expect(screen.getByRole("link", { name: /未交今日日报/ })).toHaveTextContent(
    "1",
  );
});

it("says so when nobody is behind", async () => {
  mount([member("孙悦", 0, 0)]);

  expect(
    await screen.findByText("目前没有成员有逾期的跟进或任务。"),
  ).toBeInTheDocument();
});
