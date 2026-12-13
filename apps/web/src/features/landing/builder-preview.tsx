"use client";

import { useState } from "react";

import { AiSparkIcon } from "@/components/icons/ai-spark-icon";
import { TABLE_BUILDER_EXAMPLES } from "@/features/table-builder/builder-examples";
import styles from "./builder-preview.module.css";

type Example = (typeof TABLE_BUILDER_EXAMPLES)[number];

// Static illustrations only. The real builder requests and validates its own plan.
const PLANS = {
  设备租赁: [
    ["客户", "客户名称", "联系电话", "电子邮箱"],
    ["合同", "合同名称", "租金", "合同状态"],
    ["设备", "设备名称", "设备型号", "设备状态"],
    ["回款", "回款名称", "回款金额", "回款日期"],
  ],
  培训机构: [
    ["学员", "学员姓名", "联系电话", "意向课程"],
    ["课程", "课程名称", "总课时", "课程费用"],
    ["报名", "报名编号", "学员姓名", "报名日期"],
    ["缴费", "缴费编号", "实收金额", "缴费日期"],
  ],
  装修工程: [
    ["客户", "客户姓名", "联系电话", "房屋地址"],
    ["项目", "项目名称", "项目经理", "开工日期"],
    ["施工进度", "施工阶段", "完成比例", "验收结果"],
    ["收款", "收款编号", "收款金额", "收款日期"],
  ],
} satisfies Record<Example["label"], [string, string, string, string][]>;

export function BuilderPreview({ onTouch }: { onTouch?: () => void } = {}) {
  const [selected, setSelected] = useState<Example>(TABLE_BUILDER_EXAMPLES[0]);

  return (
    <div className={styles.preview}>
      <div className={styles.title}>
        <AiSparkIcon aria-hidden />
        <strong>AI 建表</strong>
        <small>预设示例</small>
      </div>
      <div className={styles.choices} role="group" aria-label="行业示例">
        {TABLE_BUILDER_EXAMPLES.map((example) => (
          <button
            key={example.label}
            type="button"
            aria-pressed={selected === example}
            onClick={() => {
              setSelected(example);
              onTouch?.();
            }}
          >
            {example.label}
          </button>
        ))}
      </div>

      <div aria-live="polite">
        <p className={styles.description}>{selected.description}</p>
        <table aria-label={selected.label + "建表示例"}>
          <thead>
            <tr>
              <th scope="col">业务表</th>
              <th scope="col">典型字段</th>
            </tr>
          </thead>
          <tbody>
            {PLANS[selected.label].map(([table, ...fields]) => (
              <tr key={table}>
                <th scope="row">{table}</th>
                <td>
                  <div className={styles.fields}>
                    {fields.map((field) => (
                      <span key={field}>{field}</span>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={styles.note}>
        管理员核对草稿和员工权限后再发布。这里不调用模型，也不保存数据。
      </p>
    </div>
  );
}
