"use client";

import { Line } from "@ant-design/charts";

import styles from "./workbench.module.css";
import { WORKSPACE_TOKENS } from "@/components/theme/workspace-theme";

export function TrendChart({
  title,
  data,
  formatValue,
  formatAxis = formatValue,
  zeroBaseline = false,
}: {
  title: string;
  formatValue?: (value: number) => string;
  /** Axis ticks: the unit can live in the caption instead of every tick. */
  formatAxis?: (value: number) => string;
  /** Totals such as usage: start at 0 so a dip is not drawn as a collapse. */
  zeroBaseline?: boolean;
  data: Array<{ date: string; value: number }>;
}) {
  if (data.length === 1)
    return (
      <div className={styles.singleTrend}>
        <span>{data[0].date}</span>
        <strong>
          {formatValue
            ? formatValue(data[0].value)
            : new Intl.NumberFormat("zh-CN").format(data[0].value)}
        </strong>
        <p>当前范围仅有一个时间点，积累更多数据后显示趋势。</p>
      </div>
    );
  const firstYear = data[0]?.date.slice(0, 4);
  const sameYear = data.every(
    ({ date }) =>
      /^\d{4}-\d{2}-\d{2}$/.test(date) && date.slice(0, 4) === firstYear,
  );
  return (
    <>
      <div role="img" aria-label={`${title}趋势图`}>
        <Line
          height={220}
          autoFit
          data={data}
          xField="date"
          yField="value"
          // Quiet axes: no tick marks, solid hairline grid, small grey labels.
          axis={{
            x: {
              title: false,
              tick: false,
              line: true,
              lineStroke: WORKSPACE_TOKENS.border,
              lineStrokeOpacity: 1,
              labelFormatter: (date: string) =>
                sameYear ? date.slice(5) : date,
              labelFill: WORKSPACE_TOKENS.textSecondary,
              labelOpacity: 1,
              labelFontSize: 12,
              labelAutoRotate: false,
              labelAutoHide: true,
            },
            y: {
              title: false,
              tick: false,
              grid: true,
              gridLineDash: [0, 0],
              gridStroke: WORKSPACE_TOKENS.hairline,
              gridStrokeOpacity: 1,
              labelFill: WORKSPACE_TOKENS.textSecondary,
              labelOpacity: 1,
              labelFontSize: 12,
              labelAutoRotate: false,
              labelAutoHide: true,
              ...(formatAxis && {
                labelFormatter: (v: number | string) => formatAxis(Number(v)),
              }),
            },
          }}
          {...(zeroBaseline && { scale: { y: { domainMin: 0, nice: true } } })}
          // A short series shows its points, so two days do not read as a
          // continuous slide.
          {...(data.length <= 7 && {
            point: {
              sizeField: 3,
              style: { fill: WORKSPACE_TOKENS.primary, lineWidth: 0 },
            },
          })}
          tooltip={
            formatValue && {
              items: [
                { name: title, field: "value", valueFormatter: formatValue },
              ],
            }
          }
          color={WORKSPACE_TOKENS.primary}
          // A constant colour is a mark style in G2 5; `color` alone left the
          // line in the default blue.
          style={{ stroke: WORKSPACE_TOKENS.primary, lineWidth: 2 }}
        />
      </div>
      <table className={styles.screenReaderOnly} aria-label={`${title}数据`}>
        <caption>{title}数据</caption>
        <thead>
          <tr>
            <th scope="col">日期</th>
            <th scope="col">{title}</th>
          </tr>
        </thead>
        <tbody>
          {data.map((item) => (
            <tr key={item.date}>
              <td>{item.date}</td>
              <td>{formatValue ? formatValue(item.value) : item.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
