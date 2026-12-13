"use client";

import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";

import type { NewTask, Task } from "./demo-data";
import styles from "./demo.module.css";
import ai from "./ai-scenario.module.css";

const QUESTIONS = [
  { key: "today", text: "我今天要跟进什么？" },
  { key: "draft", text: "帮我整理这段沟通" },
  { key: "proposal", text: "南湖实验学校报价确认后，帮我约下周一上门送样" },
] as const;

export type Question = (typeof QUESTIONS)[number]["key"];
type Proposal = "pending" | "confirmed" | "rejected";

const DELIVERY: NewTask = {
  record: "南湖实验学校",
  what: "上门送样",
  when: "下周一 10:00",
  bucket: "week",
};

function Today({ tasks }: { tasks: Task[] }) {
  const overdue = tasks.filter(
    (task) => !task.done && task.bucket === "overdue",
  );
  const today = tasks.filter((task) => !task.done && task.bucket === "today");
  const pending = [...overdue, ...today];

  return (
    <>
      {pending.length ? (
        <>
          <strong>
            {today.length
              ? `今天有 ${today.length} 条跟进到期`
              : "今天没有到期跟进"}
            {overdue.length
              ? `，另有 ${overdue.length} 条已逾期`
              : "，没有逾期跟进"}
          </strong>
          <ul className={ai.tasks} aria-label="我的跟进">
            {pending.map((task) => (
              <li key={task.id}>
                <span
                  className={task.bucket === "overdue" ? ai.overdue : undefined}
                >
                  {task.when}
                </span>
                <b>{task.record}</b>
                <span>{task.what}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <strong>今天没有待处理的到期或逾期跟进</strong>
      )}
      <p className={styles.meta}>来源 · 我的跟进，仅含你有权查看的客户记录</p>
    </>
  );
}

function CommunicationDraft() {
  return (
    <>
      <p className={styles.ask}>
        王老师说教室桌椅的报价没问题，让我下周一上午十点带两把样椅去学校。
      </p>
      <div className={styles.proposal}>
        <div className={styles.proposalHead}>
          <b>沟通草稿</b>
          <span>仅预览</span>
        </div>
        <dl>
          <div>
            <dt>备注</dt>
            <dd>南湖实验学校已认可报价，希望试用两把样椅。</dd>
          </div>
          <div>
            <dt>跟进</dt>
            <dd>
              {DELIVERY.when} · {DELIVERY.what}
            </dd>
          </div>
        </dl>
      </div>
    </>
  );
}

export type AiExample = { choose: (question: Question) => void };

export function AiScenario({
  ref,
  onQuestion,
  tasks,
  onSchedule,
  onOpenFollowUps,
  onTouch,
}: {
  ref?: Ref<AiExample>;
  onQuestion?: (question: Question) => void;
  tasks: Task[];
  onSchedule: (task: NewTask) => void;
  onOpenFollowUps: () => void;
  onTouch: () => void;
}) {
  const [asked, setAsked] = useState<Question>("today");
  const [proposal, setProposal] = useState<Proposal>("pending");
  useImperativeHandle(ref, () => ({ choose: setAsked }), []);
  const result = useRef<HTMLParagraphElement>(null);

  // Focus only on a new decision, never when revisiting a completed example.
  useEffect(() => {
    result.current?.focus();
  }, [proposal]);

  return (
    <div className={styles.scenario}>
      <header className={styles.head}>
        <div>
          <h3>
            AI 助手<span className={ai.badge}>预设演示</span>
          </h3>
          <p className={styles.meta}>
            无需登录，不调用模型，不写入真实记录。正式使用需公司开通并授权。
          </p>
        </div>
      </header>

      <div
        className={`${styles.prompts} ${ai.prompts}`}
        role="group"
        aria-label="试着问"
      >
        {QUESTIONS.map((question) => (
          <button
            key={question.key}
            type="button"
            aria-pressed={asked === question.key}
            onClick={() => {
              if (asked === question.key) return;
              setAsked(question.key);
              onQuestion?.(question.key);
              onTouch();
            }}
          >
            {question.text}
          </button>
        ))}
      </div>

      <div aria-live="polite">
        <div key={asked} className={`${styles.fadeIn} ${ai.answer}`}>
          {asked === "today" ? <Today tasks={tasks} /> : null}
          {asked === "draft" ? <CommunicationDraft /> : null}
          {asked === "proposal" ? (
            <>
              <p>请先核实报价和时间。确认后只为你创建跟进，不会联系客户。</p>
              <div className={styles.proposal} data-state={proposal}>
                <div className={styles.proposalHead}>
                  <b>创建跟进</b>
                  <span>
                    {proposal === "pending"
                      ? "待确认"
                      : proposal === "confirmed"
                        ? "已确认"
                        : "已拒绝"}
                  </span>
                </div>
                <dl>
                  <div>
                    <dt>记录</dt>
                    <dd>{DELIVERY.record}</dd>
                  </div>
                  <div>
                    <dt>事项</dt>
                    <dd>{DELIVERY.what}</dd>
                  </div>
                  <div>
                    <dt>时间</dt>
                    <dd>{DELIVERY.when}（建议）</dd>
                  </div>
                </dl>
                {proposal === "pending" ? (
                  <div className={styles.proposalActions}>
                    <button
                      type="button"
                      className={styles.primary}
                      onClick={() => {
                        onSchedule(DELIVERY);
                        setProposal("confirmed");
                        onTouch();
                      }}
                    >
                      确认执行
                    </button>
                    <button
                      type="button"
                      className={styles.secondary}
                      onClick={() => {
                        setProposal("rejected");
                        onTouch();
                      }}
                    >
                      拒绝
                    </button>
                  </div>
                ) : (
                  <p
                    className={styles.proposalResult}
                    role="status"
                    tabIndex={-1}
                    ref={result}
                  >
                    {proposal === "confirmed"
                      ? "模拟确认完成，已加入未来 7 天的跟进。正式执行时会复核权限和记录版本。"
                      : "已拒绝，未创建跟进。"}
                  </p>
                )}
                {proposal === "confirmed" ? (
                  <div className={styles.proposalActions}>
                    <button
                      type="button"
                      className={styles.secondary}
                      onClick={onOpenFollowUps}
                    >
                      查看跟进与提醒
                    </button>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
