"use client";

import { LeftOutlined, RightOutlined } from "@ant-design/icons";
import { Button, DatePicker, Segmented, Select } from "antd";
import datePickerZhCN from "antd/es/date-picker/locale/zh_CN";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { useState } from "react";

import { utcIsoToDatetimeLocal } from "@/features/dashboard/dashboard-timezone";
import type { RecordSummary } from "@/features/objects/object-types";
import { calendarDate } from "@/lib/format/due";
import { useNow } from "@/lib/format/use-now";

import { recordFields } from "./record-access";
import type { RecordCalendarProps } from "./record-grouped-types";
import styles from "./record-calendar.module.css";

dayjs.extend(utc);

const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const layouts = ["月历", "周历", "日程"] as const;
type Layout = (typeof layouts)[number];

interface Day {
  key: string;
  number: number;
  weekday: number;
  count: number;
  entries: { row: RecordSummary; time: string }[];
}

function monthDays({
  month,
  groups,
  schema,
  rows,
  field,
  timeZone,
}: RecordCalendarProps) {
  // UTC arithmetic preserves date-only values even on a browser DST boundary.
  const first = dayjs.utc(month + "-01T00:00:00Z");
  const counts = new Map(groups.map((group) => [group.key, group.count]));
  const days = Array.from({ length: first.daysInMonth() }, (_, i): Day => {
    const date = first.add(i, "day");
    const key = date.format("YYYY-MM-DD");
    return {
      key,
      number: i + 1,
      weekday: (date.day() + 6) % 7,
      count: counts.get(key) ?? 0,
      entries: [],
    };
  });
  for (const row of rows) {
    if (!recordFields(schema, row).some((f) => f.fieldKey === field.fieldKey))
      continue;
    const raw = row.values[field.fieldKey];
    if (typeof raw !== "string") continue;
    let local = raw;
    if (field.type === "DATETIME") {
      if (!/(Z|[+-]\d\d:\d\d)$/.test(raw) || !Number.isFinite(Date.parse(raw)))
        continue;
      local = utcIsoToDatetimeLocal(raw, timeZone);
    } else if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) continue;
    const day = days[Number(local.slice(8, 10)) - 1];
    if (day && day.key === local.slice(0, 10)) {
      day.entries.push({ row, time: local.slice(11, 16) });
    }
  }
  return { first, days };
}

export function RecordCalendar(props: RecordCalendarProps) {
  const {
    month,
    selected,
    timeZone,
    loading,
    onSelect,
    onMonth,
    renderRecord,
  } = props;
  const [layout, setLayout] = useState<Layout>("月历");
  const [weekAnchor, setWeekAnchor] = useState<string>();
  const today = calendarDate(new Date(useNow()), timeZone);
  const { first, days } = monthDays(props);
  const offset = days[0].weekday;
  const weekOf = (day: Day) => Math.floor((day.number - 1 + offset) / 7);
  const weeks = Array.from(
    { length: weekOf(days[days.length - 1]) + 1 },
    (_, i) => days.filter((day) => weekOf(day) === i),
  );
  const anchor =
    days.find((day) => day.key === (selected ?? weekAnchor)) ??
    days.find((day) => day.key === today && day.count) ??
    days.find((day) => day.entries.length) ??
    days.find((day) => day.count) ??
    days[0];
  const week = weekOf(anchor);
  const weekly = layout === "周历";
  const compact = layout === "日程" || Boolean(selected);
  const range = weekly ? weeks[week] : days;
  const visible = range.filter((day) =>
    selected ? day.key === selected : day.count > 0,
  );
  const paged =
    !selected && visible.some((day) => day.entries.length < day.count);

  function changeMonth(value: string) {
    setWeekAnchor(undefined);
    onMonth(value);
  }
  function choose(day: Day) {
    setWeekAnchor(day.key);
    onSelect(selected === day.key ? undefined : day.key);
  }

  function dayButton(day: Day) {
    const active = day.key === selected;
    const current = day.key === today;
    return (
      <button
        type="button"
        className={styles.day}
        aria-label={`${day.key}，${day.count} 条`}
        aria-current={current ? "date" : undefined}
        aria-pressed={active}
        disabled={!day.count && !active}
        onClick={() => choose(day)}
      >
        {weekly && <small>周{weekdays[day.weekday]}</small>}
        <span>{day.number}</span>
        {day.count > 0 && <strong>{day.count}</strong>}
      </button>
    );
  }

  function monthGrid() {
    return (
      <div className={styles.grid} data-mini={compact}>
        {weekdays.map((name) => (
          <div key={name} className={styles.weekday}>
            周{name}
          </div>
        ))}
        {Array.from({ length: weeks.length * 7 }, (_, i) => {
          const day = days[i - offset];
          if (!day)
            return (
              <div className={styles.outside} key={i} aria-hidden>
                {first.add(i - offset, "day").date()}
              </div>
            );
          return (
            <div className={styles.cell} key={i}>
              {dayButton(day)}
              {!compact &&
                day.entries.slice(0, 2).map(({ row, time }) => (
                  <div key={row.id} className={styles.preview}>
                    {time && <time>{time}</time>}
                    {renderRecord(row, true)}
                  </div>
                ))}
              {!compact &&
                !loading &&
                day.count > day.entries.length &&
                day.entries.length < 2 && (
                  <span className={styles.more} aria-hidden>
                    {day.entries.length
                      ? `另有 ${day.count - day.entries.length} 条`
                      : "查看当天记录"}
                  </span>
                )}
            </div>
          );
        })}
      </div>
    );
  }

  function agenda() {
    if (!visible.length)
      return loading ? null : (
        <div className={styles.blank}>本{weekly ? "周" : "月"}没有匹配记录</div>
      );
    return (
      <div className={styles.agenda}>
        {visible.map((day) => (
          <section key={day.key} className={styles.group}>
            <header>
              <strong>
                {first.month() + 1} 月 {day.number} 日
              </strong>
              <span>
                周{weekdays[day.weekday]} · {day.count} 条
              </span>
              {!selected && (
                <Button type="link" size="small" onClick={() => choose(day)}>
                  {day.count > day.entries.length ? "查看全部" : "只看当天"}
                </Button>
              )}
            </header>
            {day.entries.map(({ row, time }) => (
              <div key={row.id} className={styles.entry}>
                {time && <time>{time}</time>}
                <div>{renderRecord(row)}</div>
              </div>
            ))}
            {selected && !day.count && !loading && (
              <div className={styles.blank}>当天没有匹配记录</div>
            )}
          </section>
        ))}
      </div>
    );
  }

  return (
    <section
      aria-label={`${props.field.label}日历`}
      aria-busy={loading}
      className={styles.calendar}
      data-numeric
    >
      <div className={styles.toolbar}>
        <div className={styles.navigation}>
          <Button
            type="text"
            size="small"
            aria-label="上个月"
            icon={<LeftOutlined />}
            disabled={month === "0001-01"}
            onClick={() =>
              changeMonth(first.subtract(1, "month").format("YYYY-MM"))
            }
          />
          <DatePicker
            picker="month"
            variant="borderless"
            value={first}
            locale={datePickerZhCN}
            format="YYYY 年 M 月"
            aria-label="选择月份"
            allowClear={false}
            inputReadOnly
            suffixIcon={null}
            onChange={(date) => {
              if (date) changeMonth(date.format("YYYY-MM"));
            }}
          />
          <Button
            type="text"
            size="small"
            aria-label="下个月"
            icon={<RightOutlined />}
            disabled={month === "9999-12"}
            onClick={() => changeMonth(first.add(1, "month").format("YYYY-MM"))}
          />
          <Button size="small" onClick={() => changeMonth(today.slice(0, 7))}>
            本月
          </Button>
          {selected && (
            <Button
              type="link"
              size="small"
              onClick={() => onSelect(undefined)}
            >
              取消选日
            </Button>
          )}
        </div>
        <div className={styles.options}>
          {weekly && (
            <Select
              aria-label="选择周"
              value={week}
              size="small"
              options={weeks.map((days, i) => ({
                value: i,
                label: `${days[0].number} – ${days[days.length - 1].number} 日`,
              }))}
              onChange={(index) => {
                setWeekAnchor(weeks[index][0].key);
                if (selected) onSelect(undefined);
              }}
            />
          )}
          <Segmented<Layout>
            options={[...layouts]}
            value={layout}
            onChange={setLayout}
            aria-label="日历布局"
          />
        </div>
      </div>
      {weekly ? (
        <>
          <div className={styles.strip}>
            {range.map((day) => (
              <div key={day.key} style={{ gridColumn: day.weekday + 1 }}>
                {dayButton(day)}
              </div>
            ))}
          </div>
          {agenda()}
        </>
      ) : (
        <div
          className={compact ? styles.columns : undefined}
          data-selected={Boolean(selected)}
        >
          {monthGrid()}
          {compact && agenda()}
        </div>
      )}
      <div className={styles.note} role="status">
        {loading
          ? "正在读取日历"
          : weekly && !selected
            ? "按月分页和导出，点日期只看当天"
            : paged
              ? "每日计数包含全部匹配记录，点日期查看当天明细"
              : !visible.length && !weekly && !compact
                ? "本月没有匹配记录"
                : null}
        {props.field.type === "DATETIME" && <span>公司时区 · {timeZone}</span>}
      </div>
    </section>
  );
}
