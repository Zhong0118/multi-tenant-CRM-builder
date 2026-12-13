import { expect, it } from "vitest";
import { formatDashboardValue } from "./dashboard-value-format";

it("preserves cents, missing values and real zero separately", () => {
  expect(formatDashboardValue(1234.56, "MONEY")).toContain("1,234.56");
  expect(formatDashboardValue(0, "NUMBER")).toBe("0");
  expect(formatDashboardValue(null, "MONEY")).toBe("—");
});
