"use client";

import { useEffect, useRef, useState } from "react";

import { formatDashboardValue } from "@/features/dashboard/dashboard-value-format";
import { OPPORTUNITIES, STAFF, type NewTask } from "./demo-data";
import styles from "./demo.module.css";

const quote = OPPORTUNITIES.find((item) => item.owner === STAFF.name)!;
const followUp: NewTask = {
  record: quote.customer,
  what: "核对合同条款",
  when: "明天 10:00",
  tomorrow: true,
  bucket: "week",
};

const stages = {
  pending: {
    label: "待审批",
    message: "核对报价后通过，或退回补充安装费说明。",
  },
  returned: {
    label: "待补充",
    message: `已退回，请${quote.owner}说明报价是否包含安装费。未生成合同，也未安排跟进。`,
  },
  resubmitted: {
    label: "已重新提交",
    message: `${quote.owner}已补充说明，报价含安装费。请重新审核。`,
  },
  approved: {
    label: "已通过",
    message: `已为${quote.customer}生成 1 份关联合同，并安排${quote.owner}跟进。`,
  },
};

export function WorkflowScenario({
  onTouch,
  onSchedule,
  onOpenFollowUps,
}: {
  onTouch: () => void;
  onSchedule: (task: NewTask) => void;
  onOpenFollowUps: () => void;
}) {
  const [stage, setStage] = useState<keyof typeof stages>("pending");
  const status = useRef<HTMLParagraphElement>(null);
  const approved = stage === "approved";

  useEffect(() => {
    if (stage !== "pending") status.current?.focus();
  }, [stage]);

  function approve() {
    onSchedule(followUp);
    setStage("approved");
    onTouch();
  }

  return (
    <div className={styles.scenario}>
      <header className={styles.head}>
        <div>
          <h3>{quote.item}报价审批</h3>
          <p className={styles.meta}>
            流程示例 · {quote.owner}提交报价，审批通过后自动生成合同并安排跟进
          </p>
        </div>
        <span className={styles.chip} data-tone={approved ? "ok" : undefined}>
          {stages[stage].label}
        </span>
      </header>

      <div className={styles.tableWrap}>
        <table className={styles.table} aria-label="商机与合同的字段映射">
          <thead>
            <tr>
              <th scope="col">跟单商机</th>
              <th scope="col">合同字段</th>
              <th scope="col">{approved ? "已写入" : "预览"}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">客户名称 →</th>
              <td>合同客户</td>
              <td>{quote.customer}</td>
            </tr>
            <tr>
              <th scope="row">采购项目 →</th>
              <td>合同名称</td>
              <td>{quote.item}合同</td>
            </tr>
            <tr>
              <th scope="row">预计金额 →</th>
              <td>合同金额</td>
              <td>{formatDashboardValue(quote.amount, "MONEY")}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className={styles.foot}>
        <p
          role="status"
          tabIndex={-1}
          ref={status}
          data-tone={approved ? "ok" : undefined}
        >
          {stages[stage].message}
        </p>
        {approved ? (
          <button
            type="button"
            className={styles.primary}
            onClick={onOpenFollowUps}
          >
            查看跟进与提醒
          </button>
        ) : stage === "returned" ? (
          <button
            type="button"
            className={styles.primary}
            onClick={() => setStage("resubmitted")}
          >
            模拟{quote.owner}补充并重提
          </button>
        ) : (
          <>
            {stage === "pending" && (
              <button
                type="button"
                className={styles.secondary}
                onClick={() => {
                  setStage("returned");
                  onTouch();
                }}
              >
                退回补充
              </button>
            )}
            <button type="button" className={styles.primary} onClick={approve}>
              通过并生成合同
            </button>
          </>
        )}
      </div>
      <p className={styles.meta}>
        {approved ? "跟进已创建" : "跟进预览"} · {quote.owner} · {followUp.when}{" "}
        · {followUp.what}
      </p>
    </div>
  );
}
