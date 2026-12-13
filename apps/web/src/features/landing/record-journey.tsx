import styles from "./story.module.css";

const steps = [
  {
    stage: "线索公海",
    href: "#try-import",
    action: "试试导入客户名单",
    title: "汇集客户线索",
    detail: "管理员录入南湖实验学校的官网咨询，再把展会名单一起导入公海。",
    result: "等待领取",
  },
  {
    stage: "我的待联系",
    href: "#try-pool",
    action: "从公海领取",
    title: "领取并联系",
    detail:
      "周航领取学校的线索，24 小时内联系王老师。超时未联系，线索退回公海。",
    result: "负责人 · 周航",
  },
  {
    stage: "我的跟进客户",
    href: "#try-follow-up",
    action: "登记跟进",
    title: "确认采购需求",
    detail: "明确需求后标记询单，记录桌椅数量，安排下次跟进，确认报价。",
    result: "待办 · 确认报价",
  },
  {
    stage: "我的成交客户",
    href: "#try-workflow",
    action: "演示签约前的报价审批",
    title: "签约后保护客户",
    detail:
      "合同达到管理员配置的确认状态后，客户受成交保护，不再按原期限回收。",
    result: "合同已签约",
  },
];

export function RecordJourney() {
  return (
    <section
      id="journey"
      className={styles.journey}
      aria-labelledby="journey-title"
    >
      <div className={styles.inner}>
        <h2 id="journey-title">从线索公海到合同签约</h2>
        <p>以办公家具销售为例。阶段名称、联系期限和成交条件都由公司设置。</p>
        <ol aria-label="客户完整流转说明">
          {steps.map((step) => (
            <li key={step.stage}>
              <span>{step.stage}</span>
              <h3>{step.title}</h3>
              <p>{step.detail}</p>
              <strong>{step.result}</strong>
              <a href={step.href}>
                {step.action} <span aria-hidden>→</span>
              </a>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
