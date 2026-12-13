"use client";

import {
  dashboardMeasureLabel,
  formatDashboardValue as formatValue,
} from "./dashboard-value-format";

import { displayValue } from "@/features/records/record-display-value";
import { MetricDetails, type DetailScope } from "./dashboard-metric-details";
import analysis from "./dashboard-analysis.module.css";
import { Table } from "antd";
import type { ColumnsType } from "antd/es/table";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { sourceRecordHref } from "@/features/records/source-navigation";

import type {
  DashboardRuntime,
  DashboardRuntimeResult,
  DashboardRuntimeWidget,
  DashboardWidgetSource,
} from "./dashboard-types";
import { TrendChart } from "./workbench-charts";
import { MemberIdentity } from "@/components/identity/member-identity";
import styles from "./workbench.module.css";

type DisplayRuntime = DashboardRuntime &
  Pick<DashboardRuntimeResult, "publication" | "dashboardCode">;

export function DashboardRenderer({
  tenantCode,
  runtime,
}: {
  tenantCode: string;
  runtime: DisplayRuntime;
}) {
  if (!runtime.widgets.length) {
    return (
      <WidgetEmpty
        kind="unconfigured"
        title="当前发布的工作台没有可显示的组件"
        description="请确认工作台的发布状态、受众和业务表权限。"
      />
    );
  }

  const widgets = orderedWidgets(runtime.widgets);
  const details =
    runtime.publication && runtime.dashboardCode
      ? {
          tenantCode,
          dashboardCode: runtime.dashboardCode,
          publicationId: runtime.publication.id,
          period: runtime.period,
        }
      : undefined;

  return (
    <div
      className={styles.dashboard}
      aria-label={runtime.title}
      data-dashboard-layout="grid"
    >
      <div className={styles.dashboardGrid}>
        {widgets.map((widget) => (
          <WidgetSurface
            key={widget.id}
            widget={widget}
            className={TYPE_CLASS[widget.type]}
            action={
              widget.type === "METRIC" &&
              widget.state === "READY" &&
              widget.source &&
              details ? (
                <MetricDetails {...details} widget={widget} />
              ) : null
            }
          >
            {widget.state === "UNAVAILABLE" ? (
              <UnavailableWidget widget={widget} />
            ) : (
              <ReadyWidget
                tenantCode={tenantCode}
                widget={widget}
                details={details}
              />
            )}
          </WidgetSurface>
        ))}
      </div>
    </div>
  );
}

/**
 * Widgets in the order the administrator arranged them. Each takes the width
 * saved in the configurator — a quarter, half or full row of four columns on
 * desktop; narrower dashboards fold to two columns and then one.
 */
export function orderedWidgets<T extends { sortOrder: number }>(
  widgets: T[],
): T[] {
  return widgets
    .map((widget, index) => ({ widget, index }))
    .sort(
      (left, right) =>
        left.widget.sortOrder - right.widget.sortOrder ||
        left.index - right.index,
    )
    .map(({ widget }) => widget);
}

const TYPE_CLASS: Record<DashboardRuntimeWidget["type"], string> = {
  METRIC: styles.metricWidget,
  STATUS_DISTRIBUTION: styles.distributionWidget,
  TREND: styles.trendWidget,
  LEADERBOARD: styles.tableWidget,
  RECORD_LIST: styles.tableWidget,
};

function WidgetSurface({
  widget,
  children,
  action,
  className,
}: {
  widget: DashboardRuntimeWidget;
  action: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const source = widget.state === "READY" ? widget.source : undefined;
  const isMetric = widget.type === "METRIC";
  return (
    <section
      className={`${styles.widget} ${className ?? ""}`.trim()}
      data-dashboard-widget
      data-widget-id={widget.id}
      data-width={widget.width}
      data-type={widget.type}
      aria-label={widget.title}
    >
      <div className={styles.widgetHeading}>
        <div>
          <h2>{widget.title}</h2>
          {!isMetric && source ? <SourceCaption source={source} /> : null}
          {(!isMetric || !source) && widget.description ? (
            <p>{widget.description}</p>
          ) : null}
        </div>
        {action}
      </div>
      {children}
      {isMetric && source ? (
        <SourceCaption
          source={source}
          metric
          description={widget.description}
        />
      ) : null}
    </section>
  );
}

function SourceCaption({
  source,
  metric,
  description,
}: {
  source: DashboardWidgetSource;
  metric?: boolean;
  description?: string | null;
}) {
  const measure = dashboardMeasureLabel(source);
  const scope = source.periodFields.length
    ? `按${source.periodFields.join("、")}统计`
    : "不随时段变化";
  const filters = source.filterCount ? `${source.filterCount} 个条件` : null;
  if (metric) {
    return (
      <details className={analysis.caption}>
        <summary title="查看统计口径">
          {[measure, scope].filter(Boolean).join(" · ")}
        </summary>
        <div>
          来源 · {[source.objectName, filters].filter(Boolean).join(" · ")}
        </div>
        {description ? <div>{description}</div> : null}
      </details>
    );
  }
  return (
    <div className={analysis.caption}>
      {[source.objectName, measure, scope, filters].filter(Boolean).join(" · ")}
    </div>
  );
}

function ReadyWidget({
  tenantCode,
  widget,
  details,
}: {
  tenantCode: string;
  widget: Exclude<DashboardRuntimeWidget, { state: "UNAVAILABLE" }>;
  details?: DetailScope;
}) {
  const format = widget.source?.money ? "MONEY" : "NUMBER";
  const formatPoint = (value: number) => formatValue(value, format);
  switch (widget.type) {
    case "METRIC": {
      const { value, previous } = widget.data;
      const display = widget.data.format ?? format;
      return (
        <>
          <strong className={styles.metricValue} data-numeric>
            {formatValue(value, display)}
          </strong>
          {previous !== undefined ? (
            <div className={analysis.comparison} data-numeric>
              <span>上期 {formatValue(previous, display)}</span>
              {value !== null && previous !== null ? (
                <strong>{formatChange(value, previous, display)}</strong>
              ) : null}
            </div>
          ) : null}
        </>
      );
    }
    case "STATUS_DISTRIBUTION": {
      const chart = (renderValue: RenderGroupValue) => (
        <DistributionWidget
          id={widget.id}
          title={widget.title}
          data={widget.data}
          formatPoint={formatPoint}
          renderValue={renderValue}
        />
      );
      return details && widget.source ? (
        <MetricDetails {...details} widget={widget}>
          {chart}
        </MetricDetails>
      ) : (
        chart((item) => formatPoint(item.value))
      );
    }
    case "TREND":
      return widget.data.items.length ? (
        <TrendChart
          title={widget.title}
          data={widget.data.items}
          formatValue={formatPoint}
          zeroBaseline={widget.source?.aggregation === "COUNT"}
        />
      ) : (
        <NoDataEmpty />
      );
    case "LEADERBOARD":
      return (
        <LeaderboardWidget rows={widget.data.items} formatPoint={formatPoint} />
      );
    case "RECORD_LIST":
      return (
        <RecordListWidget
          tenantCode={tenantCode}
          objectCode={widget.objectCode}
          data={widget.data}
        />
      );
  }
}

function formatChange(
  value: number,
  previous: number,
  format: "NUMBER" | "MONEY" | "PERCENT",
) {
  if (value === previous) return "持平";
  const delta = Math.abs(value - previous);
  const change =
    format === "PERCENT"
      ? `${formatValue(delta)} 个百分点`
      : formatValue(delta, format);
  return `${value > previous ? "增加" : "减少"} ${change}`;
}

type FormatPoint = (value: number) => string;
type DistributionData = Extract<
  DashboardRuntimeWidget,
  { type: "STATUS_DISTRIBUTION"; state: "READY" }
>["data"];
type RenderGroupValue = (
  item: DistributionData["items"][number],
) => React.ReactNode;

function DistributionWidget({
  id,
  title,
  data,
  formatPoint,
  renderValue,
}: {
  formatPoint: FormatPoint;
  renderValue: RenderGroupValue;
  id: string;
  title: string;
  data: DistributionData;
}) {
  if (!data.items.length) return <NoDataEmpty />;

  if (data.display === "FUNNEL")
    return (
      <FunnelDistribution
        title={title}
        data={data}
        formatPoint={formatPoint}
        renderValue={renderValue}
      />
    );
  if (data.display === "DONUT")
    return (
      <DonutDistribution
        id={id}
        title={title}
        data={data}
        renderValue={renderValue}
      />
    );

  const largest = Math.max(
    1,
    ...data.items.map((item) => Math.abs(item.value)),
  );
  return (
    <div
      className={styles.distributionList}
      data-display={data.display}
      data-signed={data.items.some((item) => item.value < 0)}
    >
      {data.items.map((item) => {
        const direction = valueDirection(item.value);
        const width = `${(Math.abs(item.value) / largest) * 100}%`;
        return (
          <div
            key={item.optionKey}
            className={styles.distributionItem}
            data-direction={direction}
          >
            <span className={styles.distributionLabel}>
              <i
                style={{ backgroundColor: optionColor(item.color) }}
                aria-hidden
              />
              {item.label}
            </span>
            <span className={styles.distributionBar} aria-hidden>
              <span className={styles.distributionNegative}>
                {direction === "negative" ? (
                  <span
                    data-distribution-mark
                    data-direction={direction}
                    style={{ width, backgroundColor: optionColor(item.color) }}
                  />
                ) : null}
              </span>
              <i className={styles.distributionBaseline} />
              <span className={styles.distributionPositive}>
                {direction !== "negative" ? (
                  <span
                    data-distribution-mark
                    data-direction={direction}
                    style={{ width, backgroundColor: optionColor(item.color) }}
                  />
                ) : null}
              </span>
            </span>
            <strong data-numeric>{renderValue(item)}</strong>
          </div>
        );
      })}
    </div>
  );
}

function FunnelDistribution({
  title,
  data,
  formatPoint,
  renderValue,
}: {
  formatPoint: FormatPoint;
  renderValue: RenderGroupValue;
  title: string;
  data: DistributionData;
}) {
  const largest = Math.max(
    1,
    ...data.items.map((item) => Math.abs(item.value)),
  );
  return (
    <ol className={styles.funnelList} aria-label={title}>
      {data.items.map((item) => {
        const direction = valueDirection(item.value);
        return (
          <li
            key={item.optionKey}
            className={styles.funnelItem}
            data-direction={direction}
            aria-label={
              direction === "negative"
                ? `${item.label}：${formatPoint(item.value)}，负值`
                : undefined
            }
          >
            <div className={styles.funnelTrack} aria-hidden>
              <i
                data-funnel-stage
                data-direction={direction}
                style={{
                  width: `${(Math.abs(item.value) / largest) * 100}%`,
                  backgroundColor: optionColor(item.color),
                }}
              />
            </div>
            <span>{item.label}</span>
            <strong data-numeric>{renderValue(item)}</strong>
          </li>
        );
      })}
    </ol>
  );
}

function DonutDistribution({
  id,
  title,
  data,
  renderValue,
}: {
  renderValue: RenderGroupValue;
  id: string;
  title: string;
  data: DistributionData;
}) {
  const hasNegative = data.items.some((item) => item.value < 0);
  const total = data.items.reduce((sum, item) => sum + item.value, 0);

  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  const titleId = `${id}-donut-title`;
  const descriptionId = `${id}-donut-description`;

  return (
    <div className={styles.donutLayout}>
      <div className={styles.donutVisual}>
        {hasNegative ? (
          <p className={styles.donutWarning} role="note">
            存在负值，无法按整体比例展示。
          </p>
        ) : (
          <svg
            className={styles.donutChart}
            viewBox="0 0 100 100"
            role="img"
            aria-label={title}
            aria-describedby={descriptionId}
          >
            <title id={titleId}>{title}</title>
            <desc id={descriptionId}>
              {total === 0
                ? "所有配置项的数值均为零。"
                : "按各项占总数比例显示。"}
            </desc>
            {total === 0 ? (
              <circle
                cx="50"
                cy="50"
                r={radius}
                fill="none"
                stroke="#D8E0E5"
                strokeWidth="14"
              />
            ) : (
              data.items.map((item, index) => {
                const length = (item.value / total) * circumference;
                const segmentOffset = data.items
                  .slice(0, index)
                  .reduce(
                    (sum, priorItem) =>
                      sum + (priorItem.value / total) * circumference,
                    0,
                  );
                return (
                  <circle
                    key={item.optionKey}
                    cx="50"
                    cy="50"
                    r={radius}
                    fill="none"
                    stroke={optionColor(item.color)}
                    strokeWidth="14"
                    strokeDasharray={`${length} ${circumference - length}`}
                    strokeDashoffset={-segmentOffset}
                    transform="rotate(-90 50 50)"
                  />
                );
              })
            )}
          </svg>
        )}
      </div>
      <DonutLegend
        title={title}
        items={data.items}
        renderValue={renderValue}
        total={hasNegative ? 0 : total}
      />
    </div>
  );
}

function DonutLegend({
  total,
  title,
  items,
  renderValue,
}: {
  total: number;
  renderValue: RenderGroupValue;
  title: string;
  items: DistributionData["items"];
}) {
  return (
    <ul
      className={styles.donutLegend}
      data-shares={total > 0}
      aria-label={`${title}数值`}
    >
      {items.map((item) => (
        <li key={item.optionKey}>
          <i style={{ backgroundColor: optionColor(item.color) }} aria-hidden />
          <span>{item.label}</span>
          <strong data-numeric>{renderValue(item)}</strong>
          {total > 0 ? (
            <small data-numeric>
              {formatValue((item.value / total) * 100, "PERCENT")}
            </small>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function LeaderboardWidget({
  rows,
  formatPoint,
}: {
  formatPoint: FormatPoint;
  rows: Extract<
    DashboardRuntimeWidget,
    { type: "LEADERBOARD"; state: "READY" }
  >["data"]["items"];
}) {
  const columns: ColumnsType<(typeof rows)[number]> = [
    {
      title: "成员",
      dataIndex: "displayName",
      key: "displayName",
      // The API falls back to the member id when it has no name to give (for
      // example a disabled member); an id is never shown.
      render: (displayName: string, row) => (
        <MemberIdentity
          size="sm"
          memberId={row.memberId}
          member={
            displayName && displayName !== row.memberId
              ? { id: row.memberId, displayName }
              : null
          }
        />
      ),
    },
    {
      title: "数值",
      dataIndex: "value",
      key: "value",
      align: "right",
      render: (value: number) => <span data-numeric>{formatPoint(value)}</span>,
    },
  ];
  return (
    <Table
      className={styles.workbenchTable}
      rowKey="memberId"
      size="small"
      pagination={false}
      columns={columns}
      dataSource={rows}
      scroll={{ x: true }}
      locale={{ emptyText: <NoDataEmpty /> }}
    />
  );
}

function RecordListWidget({
  tenantCode,
  objectCode,
  data,
}: {
  tenantCode: string;
  objectCode: string;
  data: Extract<
    DashboardRuntimeWidget,
    { type: "RECORD_LIST"; state: "READY" }
  >["data"];
}) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const source = `${pathname}${search ? `?${search}` : ""}`;
  const columns: ColumnsType<(typeof data.items)[number]> = [
    {
      title: "记录",
      key: "title",
      render: (_, row) => (
        <Link
          className={styles.recordLink}
          href={sourceRecordHref(tenantCode, objectCode, row.id, source)}
        >
          {row.title}
        </Link>
      ),
    },
    ...data.fields.map((field) => ({
      title: field.label,
      key: field.fieldKey,
      align:
        field.type === "NUMBER" || field.type === "MONEY"
          ? ("right" as const)
          : ("left" as const),
      render: (_: unknown, row: (typeof data.items)[number]) =>
        displayValue(
          {
            type: field.type,
            config: field.config ?? {},
            validation: field.validation ?? {},
          },
          row.values[field.fieldKey],
          [],
        ),
    })),
  ];
  return (
    <Table
      className={styles.workbenchTable}
      rowKey="id"
      size="small"
      pagination={false}
      columns={columns}
      dataSource={data.items}
      scroll={{ x: true }}
      locale={{ emptyText: <NoDataEmpty /> }}
    />
  );
}

function UnavailableWidget({
  widget,
}: {
  widget: Extract<DashboardRuntimeWidget, { state: "UNAVAILABLE" }>;
}) {
  const kind = unavailableKind(widget.reason);
  return (
    <WidgetEmpty
      kind={kind}
      title={unavailableTitle(kind)}
      description={unavailableReason(widget.reason)}
    />
  );
}

function NoDataEmpty() {
  return (
    <WidgetEmpty
      kind="no-data"
      title="当前范围没有数据"
      description="当前组件的筛选条件下没有符合条件的记录。"
    />
  );
}

function WidgetEmpty({
  kind,
  title,
  description,
}: {
  kind: "unconfigured" | "no-data" | "no-permission" | "query-failed";
  title: string;
  description: string;
}) {
  return (
    <div
      className={styles.widgetEmpty}
      data-empty-kind={kind}
      data-testid={`widget-empty-${kind}`}
    >
      <strong>{title}</strong>
      <p>{description}</p>
    </div>
  );
}

function unavailableKind(
  reason?: Extract<DashboardRuntimeWidget, { state: "UNAVAILABLE" }>["reason"],
): "unconfigured" | "no-data" | "no-permission" | "query-failed" {
  if (!reason || reason === "QUERY_FAILED") return "query-failed";
  if (
    reason === "FIELD_HIDDEN" ||
    reason === "OBJECT_ACCESS_DENIED" ||
    reason === "AUDIENCE_EXCLUDED"
  ) {
    return "no-permission";
  }
  return "unconfigured";
}

function unavailableTitle(
  kind: "unconfigured" | "no-data" | "no-permission" | "query-failed",
) {
  if (kind === "query-failed") return "此组件暂时无法显示";
  if (kind === "no-permission") return "没有权限查看";
  return "此组件暂时无法显示";
}

function optionColor(color: string) {
  return (
    {
      GRAY: "#7C8992",
      BLUE: "#3478F6",
      CYAN: "#0891B2",
      GREEN: "#15803D",
      YELLOW: "#CA8A04",
      ORANGE: "#C66C18",
      RED: "#B42318",
      PURPLE: "#7C3AED",
    }[color] ?? "#7C8992"
  );
}

function valueDirection(value: number) {
  if (value < 0) return "negative";
  if (value > 0) return "positive";
  return "zero";
}

function unavailableReason(
  reason?:
    | "AUDIENCE_EXCLUDED"
    | "OBJECT_UNAVAILABLE"
    | "OBJECT_ARCHIVED"
    | "OBJECT_ACCESS_DENIED"
    | "FIELD_HIDDEN"
    | "QUERY_FAILED",
) {
  if (!reason) return "查询暂时不可用，请稍后重试。";
  return {
    QUERY_FAILED: "查询暂时不可用，请稍后重试。",
    FIELD_HIDDEN: "当前权限不允许读取此组件所需的数据。",
    OBJECT_ACCESS_DENIED: "当前权限不允许读取此组件的数据。",
    OBJECT_ARCHIVED: "引用的业务表已停用，恢复后可继续查看。",
    OBJECT_UNAVAILABLE: "此组件关联的业务表当前不可用。",
    AUDIENCE_EXCLUDED: "此组件不适用于当前角色。",
  }[reason];
}
