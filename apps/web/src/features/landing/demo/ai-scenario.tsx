"use client";

import { useEffect, useRef, useState } from "react";

import styles from "./demo.module.css";
import ai from "./ai-scenario.module.css";

const QUESTIONS = [
  { key: "today", text: "我今天要跟进什么？" },
  { key: "draft", text: "帮我整理这段沟通" },
  { key: "proposal", text: "南湖实验学校报价确认后，帮我约下周一上门送样" },
] as const;

type Question = (typeof QUESTIONS)[number]["key"];
type Proposal = "pending" | "confirmed" | "rejected";

// A fixed example of the employee's inbox, independent of the interactive task list.
function Today() {
  return (
    <>
      <strong>今天有 2 条跟进到期，另有 1 条已逾期</strong>
      <ul className={ai.tasks} aria-label="我的跟进">
        <li>
          <span className={ai.overdue}>逾期 2 天</span>
          <b>滨江职业学校</b>
          <span>补发合同盖章页</span>
        </li>
        <li>
          <span>16:00</span>
          <b>南湖实验学校</b>
          <span>确认报价单</span>
        </li>
        <li>
          <span>17:30</span>
          <b>城东社区医院</b>
          <span>回访样品意见</span>
        </li>
      </ul>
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
            <dd>下周一 10:00 · 上门送样</dd>
          </div>
        </dl>
      </div>
    </>
  );
}

export function AiScenario({ onTouch }: { onTouch: () => void }) {
  const [asked, setAsked] = useState<Question>("today");
  const [proposal, setProposal] = useState<Proposal>("pending");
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
              onTouch();
            }}
          >
            {question.text}
          </button>
        ))}
      </div>

      <div aria-live="polite">
        <div key={asked} className={`${styles.fadeIn} ${ai.answer}`}>
          {asked === "today" ? <Today /> : null}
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
                    <dd>南湖实验学校</dd>
                  </div>
                  <div>
                    <dt>事项</dt>
                    <dd>上门送样</dd>
                  </div>
                  <div>
                    <dt>时间</dt>
                    <dd>下周一 10:00（建议）</dd>
                  </div>
                </dl>
                {proposal === "pending" ? (
                  <div className={styles.proposalActions}>
                    <button
                      type="button"
                      className={styles.primary}
                      onClick={() => {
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
                      ? "模拟确认完成。实际执行时会复核权限和记录版本，并记录审计。"
                      : "已拒绝，未创建跟进。"}
                  </p>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
