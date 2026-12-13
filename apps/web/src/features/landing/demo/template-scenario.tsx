"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./demo.module.css";

const templates = [
  {
    name: "项目销售",
    version: 3,
    tables: [
      ["客户", "客户名称、来源", "本人负责 · 可编辑"],
      ["商机", "项目名称、预计金额", "本人负责 · 可编辑"],
      ["合同", "合同编号、签约日期", "本人负责 · 只读"],
    ],
  },
  {
    name: "售后服务",
    version: 2,
    tables: [
      ["客户", "客户名称、服务区域", "本人负责 · 只读"],
      ["设备", "设备编号、保修期", "本人负责 · 只读"],
      ["工单", "报修内容、处理进度", "本人负责 · 可编辑"],
    ],
  },
] as const;

type Step = "select" | "applied" | "review" | "published";

export function TemplateScenario({ onTouch }: { onTouch: () => void }) {
  const [template, setTemplate] = useState<(typeof templates)[number]>(
    templates[0],
  );
  const [step, setStep] = useState<Step>("select");
  const status = useRef<HTMLParagraphElement>(null);
  const companyView = step === "review" || step === "published";
  const count = template.tables.length;
  const messages = {
    select: "只复制配置，不带入客户记录、人员和操作历史。",
    applied: `已生成 ${count} 张独立草稿，员工暂不可见。模板更新不会覆盖公司配置。`,
    review: "请核对员工权限。整组通过检查后，业务表和关联流程一起生效。",
    published: `已整组发布 ${count} 张业务表，业务记录仍为 0 条。员工可按权限使用。`,
  };

  useEffect(() => {
    if (step !== "select") status.current?.focus();
  }, [step]);

  function advance(next: Step) {
    setStep(next);
    onTouch();
  }

  return (
    <div className={styles.scenario}>
      <header className={styles.head}>
        <div>
          <h3>
            {companyView ? "公司管理员侧预览" : "为新公司应用已发布的模板"}
          </h3>
          <p className={styles.meta}>
            青屿商贸 · 已启用 · {template.name}模板 · 第 {template.version} 版
          </p>
        </div>
        <span
          className={styles.chip}
          data-tone={step === "published" ? "ok" : undefined}
        >
          {step === "select"
            ? "空白公司"
            : step === "published"
              ? "已发布"
              : "待公司发布"}
        </span>
      </header>
      {step === "select" && (
        <div className={styles.head}>
          <div
            className={styles.segmented}
            role="group"
            aria-label="已发布的业务模板"
          >
            {templates.map((item) => (
              <button
                type="button"
                key={item.name}
                aria-pressed={template === item}
                onClick={() => {
                  setTemplate(item);
                  onTouch();
                }}
              >
                {item.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <div>
        <p className={styles.meta}>
          {companyView
            ? "业务表与员工默认权限"
            : "平台仅查看配置，不读取公司客户资料"}
        </p>
        <ul className={styles.list} aria-label={`${template.name}业务表`}>
          {template.tables.map(([table, fields, access]) => (
            <li key={table} className={styles.row}>
              <span className={styles.rowMain}>
                <strong>{table}</strong>
                <small>{fields}</small>
              </span>
              {companyView && <span className={styles.chip}>{access}</span>}
            </li>
          ))}
        </ul>
      </div>
      <div className={styles.foot}>
        <p
          ref={status}
          tabIndex={-1}
          role="status"
          data-tone={step === "published" ? "ok" : undefined}
        >
          {messages[step]}
        </p>
        {step === "select" && (
          <button
            type="button"
            className={styles.primary}
            onClick={() => advance("applied")}
          >
            应用到青屿商贸
          </button>
        )}
        {step === "applied" && (
          <button
            type="button"
            className={styles.primary}
            onClick={() => advance("review")}
          >
            以公司管理员视角核对
          </button>
        )}
        {step === "review" && (
          <button
            type="button"
            className={styles.primary}
            onClick={() => advance("published")}
          >
            确认发布 {count} 张表
          </button>
        )}
      </div>
    </div>
  );
}
