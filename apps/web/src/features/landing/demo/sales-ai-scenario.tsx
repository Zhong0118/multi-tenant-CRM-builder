"use client";

import { useEffect, useRef, useState } from "react";

import { formatDashboardValue } from "@/features/dashboard/dashboard-value-format";
import { OPPORTUNITIES, STAFF } from "./demo-data";
import styles from "./demo.module.css";
import sales from "./sales-ai-scenario.module.css";

const mine = OPPORTUNITIES.filter((row) => row.owner === STAFF.name);
const prompts = [
  {
    text: "找出预计金额超过 1 万的商机",
    condition: "预计金额 > ¥10,000",
    results: mine.filter((row) => row.amount > 10000),
  },
  {
    text: "找出 6 月 26 日预计成交的商机",
    condition: "预计成交日为 6 月 26 日",
    results: mine.filter((row) => row.day === 26),
  },
];

export function SalesAiScenario({ onTouch }: { onTouch: () => void }) {
  const [prompt, setPrompt] = useState(prompts[0]);
  const [applied, setApplied] = useState(false);
  const [customer, setCustomer] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const editor = useRef<HTMLTextAreaElement>(null);
  const rows = applied ? prompt.results : mine;
  const selected = rows.find((row) => row.customer === customer);

  useEffect(() => {
    editor.current?.focus();
  }, [customer]);

  return (
    <div className={styles.scenario}>
      <header className={styles.head}>
        <div>
          <h3>AI 筛选与写作</h3>
          <p className={styles.meta}>
            筛选{STAFF.name}
            的商机，选一位客户起草微信。预设示例，不调用模型或发送消息。
          </p>
        </div>
      </header>
      <div className={styles.prompts} role="group" aria-label="一句话筛选">
        {prompts.map((item) => (
          <button
            type="button"
            key={item.text}
            aria-pressed={prompt === item}
            onClick={() => {
              if (prompt === item) return;
              setPrompt(item);
              setApplied(false);
              setCustomer("");
              onTouch();
            }}
          >
            {item.text}
          </button>
        ))}
      </div>
      <div className={sales.filter}>
        <span role="status">
          {applied ? "已筛选" : "条件预览"} · {prompt.condition}
          {applied && ` · ${rows.length} 条`}
        </span>
        <button
          type="button"
          className={applied ? styles.textButton : styles.primary}
          onClick={() => {
            setApplied(!applied);
            setCustomer("");
            onTouch();
          }}
        >
          {applied ? "清除筛选" : "应用筛选"}
        </button>
      </div>
      <ul className={styles.list} aria-label="我的商机">
        {rows.map((row) => (
          <li className={styles.row} key={row.customer}>
            <div className={styles.rowMain}>
              <b>{row.customer}</b>
              <small>
                {row.item} · 预计 6 月 {row.day} 日成交
              </small>
            </div>
            <div className={styles.rowActions}>
              <span data-numeric>
                {formatDashboardValue(row.amount, "MONEY")}
              </span>
              {applied && (
                <button
                  className={styles.small}
                  type="button"
                  aria-label={`帮我写 ${row.customer}`}
                  aria-expanded={customer === row.customer}
                  onClick={() =>
                    setCustomer(customer === row.customer ? "" : row.customer)
                  }
                >
                  帮我写
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {selected && (
        <label className={`${styles.fadeIn} ${sales.draft}`}>
          {customer} · 微信跟进草稿
          <textarea
            ref={editor}
            rows={3}
            value={
              edits[customer] ??
              `您好，想跟您确认一下${selected.item}的采购进度。您看这周哪天方便，我们一起核对数量和交付时间？`
            }
            onChange={(event) =>
              setEdits({ ...edits, [customer]: event.target.value })
            }
          />
        </label>
      )}
    </div>
  );
}
