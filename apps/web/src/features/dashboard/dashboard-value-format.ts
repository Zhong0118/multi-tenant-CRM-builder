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
