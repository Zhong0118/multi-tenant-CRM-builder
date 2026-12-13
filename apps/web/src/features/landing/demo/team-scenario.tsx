"use client";

import { useImperativeHandle, useRef, useState, type Ref } from "react";

import { formatDashboardValue } from "@/features/dashboard/dashboard-value-format";
import { COLLEAGUES, OPPORTUNITIES } from "./demo-data";

import type { Report } from "./daily-scenario";
import styles from "./demo.module.css";

// The activity counts model separate logs. The forecast and detail rows
// both use the same filtered set of visible opportunities.

type Period = "today" | "week" | "month";

const PERIODS: { key: Period; label: string; from: number }[] = [
  { key: "today", label: "今天", from: 26 },
  { key: "week", label: "本周", from: 22 },
  { key: "month", label: "本月", from: 1 },
];

const METRICS = ["电话", "消息", "拜访", "领取", "完成待办"];

const DATA: Record<Period, Record<string, number[]>> = {
  today: { 周航: [4, 2, 0, 1, 3], 唐悦: [2, 3, 1, 0, 2] },
  week: { 周航: [18, 9, 3, 4, 11], 唐悦: [12, 14, 4, 2, 9] },
  month: { 周航: [61, 37, 11, 13, 42], 唐悦: [48, 52, 15, 7, 35] },
};

const REPORTS: Record<Period, Record<string, string>> = {
  today: { 周航: "已写", 唐悦: "未写" },
  week: { 周航: "5 天", 唐悦: "4 天" },
  month: { 周航: "18 天", 唐悦: "16 天" },
};

const REPORT_TEXT = {
  done: "南湖实验学校确认报价，城东社区医院反馈样品椅试用满意。",
  plan: "去启明设计事务所量尺。",
  issue: "滨江职业学校的合同盖章页还在等对方寄回。",
};

interface WorkTask {
  id: number;
  title: string;
  member: string;
}

export function TeamScenario({
  onTouch,
  reportText = REPORT_TEXT,
  ref,
}: {
  onTouch: () => void;
  reportText?: Report;
  ref?: Ref<{ openReport: () => void }>;
}) {
  const [range, setRange] = useState(PERIODS[0]);
  const [details, setDetails] = useState(false);
  const metric = useRef<HTMLButtonElement>(null);
  const assignButton = useRef<HTMLButtonElement>(null);
  const [report, setReport] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [member, setMember] = useState<string>("唐悦");
  const [title, setTitle] = useState("给城东社区医院发正式报价");
  const [tasks, setTasks] = useState<WorkTask[]>([
    { id: 1, title: "整理本周报价汇总", member: "周航" },
  ]);
  const [status, setStatus] = useState("");

  const period = range.key;
  const records = OPPORTUNITIES.filter((record) => record.day >= range.from);
  const total = records.reduce((sum, record) => sum + record.amount, 0);

  useImperativeHandle(
    ref,
    () => ({
      openReport() {
        setRange(PERIODS[0]);
        setDetails(false);
        setReport(true);
      },
    }),
    [],
  );

  function assign() {
    const text = title.trim();
    if (!text) return;
    setTasks((current) => [
      ...current,
      { id: current.length + 1, title: text, member },
    ]);
    setAssigning(false);
    assignButton.current?.focus();
    setStatus(`已安排给${member}。`);
    onTouch();
  }

  return (
    <div
      className={styles.scenario}
      onKeyDown={(event) => {
        if (event.key === "Escape" && details) {
          setDetails(false);
          metric.current?.focus();
        }
      }}
    >
      <header className={styles.head}>
        <div>
          <h3>团队进展</h3>
          <p className={styles.meta}>示例截至 6 月 26 日（周五）</p>
        </div>
        <div className={styles.segmented} role="group" aria-label="统计周期">
          {PERIODS.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={period === item.key}
              onClick={() => {
                setRange(item);
                onTouch();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>

      <button
        type="button"
        ref={metric}
        className={styles.forecast}
        aria-expanded={details}
        aria-controls="demo-opportunities"
        onClick={(event) => {
          event.currentTarget.focus();
          setDetails(!details);
          onTouch();
        }}
      >
        <span aria-live="polite" aria-atomic="true">
          预计金额 <b>{formatDashboardValue(total, "MONEY")}</b>
        </span>
        <span>{records.length} 条商机</span>
        <strong>{details ? "返回团队进展" : "查看明细"}</strong>
      </button>

      <div hidden={!details} id="demo-opportunities">
        <p className={styles.meta}>商机表 · 按预计成交日汇总可见记录</p>
        <ul className={styles.list} aria-label="商机明细">
          {records.map((record) => (
            <li key={record.customer} className={styles.row}>
              <span className={styles.rowMain}>
                <b>
                  {record.customer} · {record.item}
                </b>
                <small>
                  6 月 {record.day} 日 · {record.owner}
                </small>
              </span>
              <b className={styles.num}>
                {formatDashboardValue(record.amount, "MONEY")}
              </b>
            </li>
          ))}
        </ul>
      </div>

      <div hidden={details} className={styles.workSummary}>
        <div className={styles.tableWrap}>
          <table className={styles.table} aria-label="团队动态、任务与日报">
            <thead>
              <tr>
                <th scope="col">成员</th>
                {METRICS.map((metric) => (
                  <th key={metric} scope="col" className={styles.num}>
                    {metric}
                  </th>
                ))}
                <th scope="col">日报</th>
              </tr>
            </thead>
            <tbody key={period} className={styles.fadeIn}>
              {COLLEAGUES.map((name) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  {DATA[period][name].map((value, index) => (
                    <td key={METRICS[index]} className={styles.num}>
                      {value}
                    </td>
                  ))}
                  <td>
                    {period === "today" && name === "周航" ? (
                      <button
                        type="button"
                        className={styles.textButton}
                        aria-expanded={report}
                        aria-controls="demo-report"
                        onClick={() => {
                          setReport((value) => !value);
                          onTouch();
                        }}
                      >
                        {report ? "收起日报" : "查看日报"}
                      </button>
                    ) : (
                      <span
                        className={
                          REPORTS[period][name] === "未写"
                            ? styles.muted
                            : undefined
                        }
                      >
                        {REPORTS[period][name]}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div
          id="demo-report"
          className={styles.collapse}
          data-open={(report && period === "today") || undefined}
          inert={!(report && period === "today")}
        >
          <div>
            <dl className={styles.report}>
              <div>
                <dt>今日完成</dt>
                <dd>{reportText.done || "—"}</dd>
              </div>
              <div>
                <dt>明日安排</dt>
                <dd>{reportText.plan || "—"}</dd>
              </div>
              <div>
                <dt>遇到的问题</dt>
                <dd>{reportText.issue || "—"}</dd>
              </div>
            </dl>
          </div>
        </div>

        <div className={styles.taskBlock}>
          <div className={styles.taskHead}>
            <h4>
              团队任务 <b>{tasks.length}</b>
            </h4>
            <button
              type="button"
              ref={assignButton}
              className={styles.secondary}
              aria-expanded={assigning}
              aria-controls="demo-assign"
              onClick={() => {
                setAssigning((value) => !value);
                onTouch();
              }}
            >
              {assigning ? "取消" : "安排任务"}
            </button>
          </div>
          <div
            id="demo-assign"
            className={styles.collapse}
            data-open={assigning || undefined}
            inert={!assigning}
          >
            <div>
              <form
                className={styles.assignForm}
                onSubmit={(event) => {
                  event.preventDefault();
                  assign();
                }}
              >
                <label>
                  <span>要做什么</span>
                  <input
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                </label>
                <fieldset>
                  <legend>交给</legend>
                  {COLLEAGUES.map((name) => (
                    <label key={name} className={styles.radio}>
                      <input
                        type="radio"
                        name="demo-task-member"
                        checked={member === name}
                        onChange={() => setMember(name)}
                      />
                      {name}
                    </label>
                  ))}
                </fieldset>
                <button
                  type="submit"
                  className={styles.primary}
                  disabled={!title.trim()}
                >
                  安排
                </button>
              </form>
            </div>
          </div>
          <ul className={styles.taskList}>
            {tasks.map((task) => (
              <li key={task.id}>
                <span>{task.title}</span>
                <small>{task.member} · 进行中</small>
              </li>
            ))}
          </ul>
        </div>

        {status && (
          <p className={styles.status} role="status">
            {status}
          </p>
        )}
      </div>
    </div>
  );
}
