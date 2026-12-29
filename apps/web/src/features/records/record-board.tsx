"use client";

import {
  ArrowLeftOutlined,
  DownOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { Button, Segmented, Spin } from "antd";
import { useState } from "react";

import {
  selectOptions,
  type RecordSummary,
  type SelectOptionView,
} from "@/features/objects/object-types";
import { OptionBadge } from "@/features/objects/option-badge";

import { recordFields } from "./record-access";
import type { RecordBoardProps } from "./record-grouped-types";
import styles from "./record-board.module.css";

type Layout = "board" | "list" | "split";

interface Column {
  option: SelectOptionView;
  count: number;
  items: RecordSummary[];
}

function boardColumns({
  schema,
  field,
  rows,
  groups,
  selected,
}: RecordBoardProps) {
  const counts = new Map(groups.map(({ key, count }) => [key ?? "", count]));
  if (selected && !counts.has(selected)) counts.set(selected, 0);
  const columns = new Map<string, Column>();
  for (const option of selectOptions(field)) {
    const count = counts.get(option.key) ?? 0;
    if (option.status === "ACTIVE" || count || selected === option.key) {
      columns.set(option.key, { option, count, items: [] });
    }
  }
  // Historical values can outlive the option definition. Keep them distinct
  // from an empty field so the drill-down matches the count from the API.
  for (const [key, count] of counts) {
    if (key && !columns.has(key)) {
      columns.set(key, {
        option: {
          key,
          label: `历史选项 · ${key}`,
          color: "GRAY",
          status: "ACTIVE",
        },
        count,
        items: [],
      });
    }
  }
  // The empty string selects the null bucket; undefined means no group filter.
  if (counts.has("") || selected === "") {
    columns.set("", {
      option: { key: "", label: "未填写", color: "GRAY", status: "ACTIVE" },
      count: counts.get("") ?? 0,
      items: [],
    });
  }
  for (const row of rows) {
    if (!recordFields(schema, row).some((f) => f.fieldKey === field.fieldKey))
      continue;
    const value = Object.hasOwn(row.values, field.fieldKey)
      ? row.values[field.fieldKey]
      : null;
    columns.get(String(value ?? ""))?.items.push(row);
  }
  return [...columns.values()];
}

function Label({ column }: { column: Column }) {
  return (
    <>
      <span className={styles.badge} title={column.option.label}>
        <OptionBadge option={column.option} />
      </span>
      <span className={styles.count}>{column.count}</span>
    </>
  );
}

function GroupSection({
  column,
  focused,
  list,
  onSelect,
  renderRecord,
}: Pick<RecordBoardProps, "onSelect" | "renderRecord"> & {
  column: Column;
  focused: boolean;
  list: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const { option, count, items } = column;
  const hidden = list && collapsed;
  const openGroup = () => onSelect(option.key);
  const partial = !focused && items.length < count;

  return (
    <section className={styles.section} aria-label={option.label}>
      <div className={styles.heading}>
        {list && (
          <Button
            type="text"
            size="small"
            aria-label={`${collapsed ? "展开" : "收起"}${option.label}`}
            aria-expanded={!collapsed}
            icon={collapsed ? <RightOutlined /> : <DownOutlined />}
            onClick={() => setCollapsed(!collapsed)}
          />
        )}
        {focused ? (
          <div className={styles.group}>
            <Label column={column} />
          </div>
        ) : (
          <button
            type="button"
            className={styles.group}
            aria-label={`只看${option.label}，共${count}条`}
            onClick={openGroup}
          >
            <Label column={column} />
            {partial && (
              <span className={styles.shown}>本页 {items.length} 条</span>
            )}
            <RightOutlined />
          </button>
        )}
      </div>
      {!hidden &&
        (items.length ? (
          <ul className={list ? styles.rows : styles.cards}>
            {items.map((row) => (
              <li key={row.id}>{renderRecord(row, list)}</li>
            ))}
          </ul>
        ) : (
          <div className={styles.empty}>
            {partial ? (
              <Button type="link" size="small" onClick={openGroup}>
                查看该组 {count} 条记录
              </Button>
            ) : (
              "暂无记录"
            )}
          </div>
        ))}
    </section>
  );
}

export function RecordBoard(props: RecordBoardProps) {
  const { field, selected, onSelect, renderRecord, loading } = props;
  const [layout, setLayout] = useState<Layout>("board");
  const columns = boardColumns(props);
  const focused = selected !== undefined;
  const visible = columns.filter(
    ({ option }) => !focused || option.key === selected,
  );
  const total = columns.reduce((sum, column) => sum + column.count, 0);

  return (
    <div
      aria-label={`按${field.label}分组`}
      role="region"
      aria-busy={loading}
      className={styles.board}
    >
      <div className={styles.tools}>
        <Segmented<Layout>
          aria-label="看板布局"
          value={layout}
          onChange={setLayout}
          options={[
            { label: "按列", value: "board" },
            { label: "分组列表", value: "list" },
            { label: "分组导航", value: "split" },
          ]}
        />
        {loading && <Spin size="small" />}
        {focused && layout !== "split" && (
          <Button
            type="text"
            size="small"
            icon={<ArrowLeftOutlined />}
            onClick={() => onSelect(undefined)}
          >
            全部分组
          </Button>
        )}
      </div>
      {loading && !props.groups.length ? null : layout === "split" ? (
        <div className={styles.split}>
          <nav aria-label={`${field.label}分组`} className={styles.nav}>
            <button
              type="button"
              className={styles.group}
              aria-pressed={!focused}
              onClick={() => onSelect(undefined)}
            >
              全部分组 <span className={styles.count}>{total}</span>
            </button>
            {columns.map((column) => (
              <button
                key={column.option.key}
                type="button"
                className={styles.group}
                aria-pressed={selected === column.option.key}
                onClick={() => onSelect(column.option.key)}
              >
                <Label column={column} />
              </button>
            ))}
          </nav>
          <div className={styles.panel}>
            {visible.some((column) => column.items.length) ? (
              <ul className={styles.rows}>
                {visible.map((column) =>
                  column.items.map((row) => (
                    <li
                      key={row.id}
                      className={focused ? undefined : styles.entry}
                    >
                      {!focused && (
                        <span className={styles.badge}>
                          <OptionBadge option={column.option} />
                        </span>
                      )}
                      <div>{renderRecord(row, true)}</div>
                    </li>
                  )),
                )}
              </ul>
            ) : (
              !loading && <div className={styles.empty}>暂无记录</div>
            )}
          </div>
        </div>
      ) : (
        <div className={layout === "board" ? styles.lanes : styles.list}>
          {visible.map((column) => (
            <GroupSection
              key={JSON.stringify([field.fieldKey, column.option.key, focused])}
              column={column}
              focused={focused}
              list={layout === "list"}
              onSelect={onSelect}
              renderRecord={renderRecord}
            />
          ))}
        </div>
      )}
    </div>
  );
}
