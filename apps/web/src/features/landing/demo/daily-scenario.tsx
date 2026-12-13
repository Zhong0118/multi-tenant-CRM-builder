"use client";

import { useState } from "react";
import { AiSparkIcon } from "../landing-icons";
import type { Task } from "./demo-data";
import styles from "./demo.module.css";
import daily from "./daily-scenario.module.css";

export type Report = { done: string; plan: string; issue: string };

export function DailyScenario({
  tasks,
  onTouch,
  onOpenFollowUps,
  onSave,
  onOpenTeam,
}: {
  tasks: Task[];
  onTouch: () => void;
  onOpenFollowUps: () => void;
  onSave: (draft: Report) => void;
  onOpenTeam: () => void;
}) {
  const [draft, setDraft] = useState<Report>();
  const [saved, setSaved] = useState(false);
  const overdue = tasks.filter(
    (task) => !task.done && task.bucket === "overdue",
  );
  const pending = tasks.filter(
    (task) => !task.done && task.bucket !== "overdue",
  );
  const priority = overdue[0] ?? pending[0];
  const done = tasks.filter((task) => task.done);
  function generate() {
    const describe = (items: Task[]) =>
      items.map((t) => t.record + " · " + t.what).join("、");
    setDraft({
      done: describe(done),
      plan: describe(pending.filter((task) => task.tomorrow)),
      issue: overdue.length ? "逾期未完成：" + describe(overdue) : "",
    });
    setSaved(false);
    onTouch();
  }
  return (
    <div className={styles.scenario}>
      <header className={styles.head}>
        <div>
          <h3>从今日建议到工作日报</h3>
          <p className={styles.meta}>
            预设示例 · 只用你在这里的跟进事项，保存后可从团队进展查看
          </p>
        </div>
      </header>
      <div className={daily.brief}>
        <div>
          <b>
            <AiSparkIcon aria-hidden /> 今日建议
          </b>
          <p>
            {priority ? (
              <>
                优先处理{overdue.length ? "已逾期的" : ""}「{priority.record} ·{" "}
                {priority.what}」
              </>
            ) : (
              "没有待处理的跟进"
            )}
          </p>
        </div>
        <button className={styles.secondary} onClick={onOpenFollowUps}>
          查看跟进
        </button>
      </div>
      <div className={styles.foot}>
        <p>
          本次已完成 {done.length} 条跟进，待处理{" "}
          {pending.length + overdue.length} 条
        </p>
        {(!draft || saved) && (
          <button type="button" className={styles.secondary} onClick={generate}>
            {draft ? "重新起草" : "AI 起草日报"}
          </button>
        )}
      </div>
      {draft && (
        <form
          className={daily.form}
          onSubmit={(event) => {
            event.preventDefault();
            if (!draft.done.trim() || saved) return;
            onSave(draft);
            setSaved(true);
          }}
        >
          {(["done", "plan", "issue"] as const).map((key, index) => (
            <label key={key}>
              {["今日完成", "明日安排", "遇到的问题"][index]}
              <textarea
                rows={2}
                value={draft[key]}
                readOnly={saved}
                placeholder={
                  key === "done"
                    ? "还没有完成记录，可先去完成跟进或手动补充"
                    : "可补充内容"
                }
                onChange={(event) =>
                  setDraft({ ...draft, [key]: event.target.value })
                }
              />
            </label>
          ))}
          <footer className={styles.foot}>
            <p role="status">
              {saved
                ? "已保存周航今天的示例日报"
                : "核对内容后保存，会替换团队示例中周航今天的日报。"}
            </p>
            {saved ? (
              <button
                key="team"
                type="button"
                className={styles.primary}
                onClick={onOpenTeam}
              >
                到团队查看日报
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className={styles.secondary}
                  onClick={() => setDraft(undefined)}
                >
                  丢弃草稿
                </button>
                <button
                  className={styles.primary}
                  disabled={!draft.done.trim()}
                >
                  保存日报
                </button>
              </>
            )}
          </footer>
        </form>
      )}
    </div>
  );
}
