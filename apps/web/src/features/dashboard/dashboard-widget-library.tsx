import { PlusOutlined } from "@ant-design/icons";

import type { DashboardWidgetType } from "./dashboard-types";
import styles from "./dashboard-configuration.module.css";

export const WIDGETS = {
  METRIC: {
    key: "metric",
    label: "指标卡",
    hint: "计数、求和或平均值，可查看明细",
  },
  STATUS_DISTRIBUTION: {
    key: "distribution",
    label: "状态分布",
    hint: "对比单选字段各状态的数量或金额",
  },
  TREND: { key: "trend", label: "趋势图", hint: "按日期观察新增量或金额变化" },
  LEADERBOARD: {
    key: "leaderboard",
    label: "员工业绩排行",
    hint: "按负责人或成员字段排名",
  },
  RECORD_LIST: {
    key: "records",
    label: "记录列表",
    hint: "按条件列出可直接处理的业务记录",
  },
} satisfies Record<
  DashboardWidgetType,
  { key: string; label: string; hint: string }
>;

const types = Object.keys(WIDGETS) as DashboardWidgetType[];

export function DashboardWidgetLibrary({
  onAdd,
  widgets,
}: {
  onAdd: (type: DashboardWidgetType) => void;
  widgets: Array<{ id: string; title: string }>;
}) {
  return (
    <aside className={styles.library} aria-label="组件库">
      <div className={styles.railHeading}>
        <span>组件库</span>
        <small>已添加 {widgets.length} 个组件</small>
      </div>
      <div className={styles.libraryItems}>
        {types.map((type) => (
          <button
            key={type}
            type="button"
            className={styles.libraryItem}
            onClick={() => onAdd(type)}
            aria-label={`添加${WIDGETS[type].label}`}
          >
            <strong>{WIDGETS[type].label}</strong>
            <span>{WIDGETS[type].hint}</span>
            <b>
              <PlusOutlined aria-hidden />
            </b>
          </button>
        ))}
      </div>
      <div className={styles.outline}>
        <span>当前顺序</span>
        {widgets.length ? (
          <ol>
            {widgets.map((widget) => (
              <li key={widget.id}>{widget.title}</li>
            ))}
          </ol>
        ) : (
          <p>从上方添加组件。</p>
        )}
      </div>
    </aside>
  );
}
