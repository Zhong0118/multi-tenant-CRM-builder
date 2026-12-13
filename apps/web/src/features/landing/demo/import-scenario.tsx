"use client";

import { useState } from "react";

import { AiSparkIcon } from "@/components/icons/ai-spark-icon";
import { IMPORT_FIX, IMPORT_ROWS, type Lead } from "./demo-data";
import styles from "./demo.module.css";
import sheet from "./import-scenario.module.css";

type Phase = "file" | "checked" | "done";

const COLUMNS = ["客户名称", "联系人", "来源"];
const ASSIST = {
  skipped: {
    label: "AI 帮我对列",
    result: "暂时跳过「洽谈要点」，可以直接检查数据",
    next: "review",
  },
  review: {
    label: "采用",
    result: "建议将「洽谈要点」写入「客户备注」，采用后才会导入这一列",
    next: "mapped",
  },
  mapped: {
    label: "还原",
    result: "已采用建议，「洽谈要点」将写入「客户备注」",
    next: "skipped",
  },
} as const;

function focusOnMount(node: HTMLElement | null) {
  node?.focus();
}

export function ImportScenario({
  onTouch,
  onImported,
  onOpenPool,
}: {
  onTouch: () => void;
  onImported: (leads: Lead[]) => void;
  onOpenPool: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("file");
  const [fixed, setFixed] = useState(false);
  const [toPool, setToPool] = useState(true);
  const [mapping, setMapping] = useState<keyof typeof ASSIST>("skipped");
  const includeNotes = mapping === "mapped";
  const blocked = phase === "checked" && !fixed;

  return (
    <div className={styles.scenario}>
      <header className={styles.head}>
        <div>
          <h3>导入到「客户」</h3>
          <p className={styles.meta}>展会客户名单.xlsx · 3 行 · 4 列</p>
        </div>
        <span
          className={styles.chip}
          data-tone={phase === "done" ? "ok" : undefined}
        >
          {phase === "file"
            ? "待检查"
            : phase === "checked"
              ? "已检查"
              : "已导入"}
        </span>
      </header>

      {phase === "file" && (
        <div className={sheet.assist}>
          <div>
            <p role="status">{ASSIST[mapping].result}</p>
            <p className={styles.meta}>预设示例，不上传文件或调用模型。</p>
          </div>
          <button
            type="button"
            className={styles.secondary}
            onClick={() => {
              setMapping(ASSIST[mapping].next);
              onTouch();
            }}
          >
            <AiSparkIcon aria-hidden className={sheet.spark} />
            {ASSIST[mapping].label}
          </button>
        </div>
      )}

      <div className={`${styles.tableWrap} ${sheet.preview}`}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col" className={styles.rowNo}>
                行
              </th>
              {COLUMNS.map((column) => (
                <th key={column} scope="col">
                  {column}
                  <small>→ {column}</small>
                </th>
              ))}
              <th className={sheet.note} scope="col">
                洽谈要点
                <small>→ {includeNotes ? "客户备注" : "跳过此列"}</small>
              </th>
            </tr>
          </thead>
          <tbody>
            {IMPORT_ROWS.map((row, index) => {
              const missing = !row.name;
              return (
                <tr
                  key={row.contact}
                  data-error={(missing && blocked) || undefined}
                >
                  <td className={styles.rowNo}>{index + 2}</td>
                  <td>
                    {!missing ? (
                      row.name
                    ) : fixed ? (
                      <span className={styles.fixed}>{IMPORT_FIX}</span>
                    ) : phase === "checked" ? (
                      <span className={styles.cellError}>
                        必填，未填写
                        <button
                          type="button"
                          className={styles.inlineButton}
                          ref={focusOnMount}
                          onClick={() => {
                            setFixed(true);
                            onTouch();
                          }}
                        >
                          补填
                        </button>
                      </span>
                    ) : (
                      <span className={styles.empty}>（空）</span>
                    )}
                    <small className={sheet.inlineNote}>
                      {includeNotes ? "客户备注" : "不导入备注"} · {row.note}
                    </small>
                  </td>
                  <td>{row.contact}</td>
                  <td>{row.source}</td>
                  <td className={sheet.note}>{row.note}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <footer className={styles.foot} aria-live="polite">
        {phase === "file" ? (
          <>
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={toPool}
                onChange={(event) => {
                  setToPool(event.target.checked);
                  onTouch();
                }}
              />
              导入后放进线索池，等销售领取
            </label>
            <button
              type="button"
              className={styles.primary}
              onClick={() => {
                setPhase("checked");
                onTouch();
              }}
            >
              检查数据
            </button>
          </>
        ) : phase === "checked" ? (
          <>
            <p data-tone={fixed ? "ok" : "warn"}>
              {fixed
                ? "3 行都通过检查，可以导入。"
                : "第 4 行：客户名称为必填。补填后再导入，其他行不受影响。"}
            </p>
            <button
              type="button"
              className={styles.primary}
              disabled={!fixed}
              ref={fixed ? focusOnMount : undefined}
              onClick={() => {
                setPhase("done");
                if (toPool)
                  onImported(
                    IMPORT_ROWS.map((row) => ({
                      ...row,
                      name: row.name || IMPORT_FIX,
                      note: includeNotes ? row.note : undefined,
                    })),
                  );
                onTouch();
              }}
            >
              导入 3 条
            </button>
          </>
        ) : (
          <>
            <p
              data-tone="ok"
              tabIndex={-1}
              ref={toPool ? undefined : focusOnMount}
            >
              已新增 3 条客户{toPool ? "，并放进了线索池" : ""}。
              {includeNotes ? "3 条均含客户备注。" : "已跳过「洽谈要点」。"}
              导入只新增，不覆盖已有记录。
            </p>
            {toPool ? (
              <button
                type="button"
                className={styles.secondary}
                ref={focusOnMount}
                onClick={onOpenPool}
              >
                去线索公海看看 →
              </button>
            ) : null}
          </>
        )}
      </footer>
    </div>
  );
}
