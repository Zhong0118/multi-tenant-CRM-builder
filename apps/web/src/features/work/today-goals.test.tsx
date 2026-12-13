import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TodayGoals } from "./today-goals";
import { workGoalsApi } from "./work-goals-api";

it("shows only today's own assigned goals and preserves progress above target", async () => {
  const own = {
    ruleId: "r",
    memberId: "m",
    memberName: "M",
    metric: "tasksDone" as const,
    scheduledToday: true,
    actual: 4,
    target: 3,
    remindAt: "17:00",
  };
  const fetch = vi.spyOn(workGoalsApi, "progress").mockResolvedValue({
    timezone: "Asia/Shanghai",
    today: "2026-12-13",
    items: [
      own,
      { ...own, memberId: "other" },
      { ...own, ruleId: "r2", scheduledToday: false },
    ],
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TodayGoals tenantCode="demo" memberId="m" />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("4 / 3")).toBeInTheDocument();
  expect(screen.getAllByRole("progressbar")).toHaveLength(1);
  expect(fetch).toHaveBeenCalledWith("demo", "mine");
  fetch.mockRestore();
});
