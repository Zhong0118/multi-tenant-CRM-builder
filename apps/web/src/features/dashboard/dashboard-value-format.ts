import type { DashboardWidgetSource } from "./dashboard-types";

const money = new Intl.NumberFormat("zh-CN", {
  style: "currency",
  currency: "CNY",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const number = new Intl.NumberFormat("zh-CN");

export function formatDashboardValue(
  value: number | null,
  format?: "NUMBER" | "MONEY" | "PERCENT",
) {
  if (value === null) return "—";
  if (format === "MONEY") return money.format(value);
  if (format === "PERCENT") return `${value.toFixed(1)}%`;
  return number.format(value);
}

export function dashboardMeasureLabel(source: DashboardWidgetSource) {
  return (
    source.aggregation &&
    {
      COUNT: "记录数",
      SUM: `${source.valueLabel ?? ""}合计`,
      AVG: `${source.valueLabel ?? ""}平均值`,
    }[source.aggregation]
  );
}
