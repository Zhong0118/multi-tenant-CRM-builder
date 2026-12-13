"use client";

import { LinkOutlined, TableOutlined } from "@ant-design/icons";
import { useId, useState } from "react";

import { formatDashboardValue } from "@/features/dashboard/dashboard-value-format";
import { OPPORTUNITIES, STAFF } from "./demo/demo-data";
import styles from "./table-preview.module.css";

const opportunities = OPPORTUNITIES.filter(({ owner }) => owner === STAFF.name);

export function TablePreview({ onTouch }: { onTouch?: () => void } = {}) {
  const group = useId();
  const [selected, setSelected] = useState(opportunities[0]);
  const [showAmount, setShowAmount] = useState(true);

  return (
    <div className={styles.preview}>
      <div className={styles.title}>
        <TableOutlined aria-hidden />

        <strong>跟单商机</strong>
        <small>本地示例</small>
      </div>
      <div className={styles.toolbar}>
        <span>
          员工视图 · {STAFF.name}负责的 {opportunities.length} 条商机
        </span>
        <label>
          员工可见预计金额
          <input
            type="checkbox"
            role="switch"
            checked={showAmount}
            onChange={(event) => {
              setShowAmount(event.target.checked);
              onTouch?.();
            }}
          />
        </label>
      </div>

      <table aria-label={`${STAFF.name}的跟单商机`}>
        <thead>
          <tr>
            <th scope="col">客户名称</th>
            <th scope="col" className={styles.item}>
              采购项目
            </th>
            <th scope="col" className={styles.date}>
              预计成交日
            </th>
            {showAmount && (
              <th scope="col" className={styles.amount}>
                预计金额
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {opportunities.map((record) => (
            <tr key={record.customer}>
              <th scope="row">
                <label>
                  <input
                    type="radio"
                    name={group}
                    checked={selected === record}
                    onChange={() => {
                      setSelected(record);
                      onTouch?.();
                    }}
                  />
                  {record.customer}
                </label>
              </th>
              <td className={styles.item}>{record.item}</td>
              <td className={styles.date}>6 月 {record.day} 日</td>
              {showAmount && (
                <td className={styles.amount}>
                  {formatDashboardValue(record.amount, "MONEY")}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>

      <div className={styles.contract}>
        <strong>
          <LinkOutlined aria-hidden /> 选一条商机，预览关联合同
        </strong>
        <div role="status" aria-atomic="true">
          {showAmount ? (
            <dl>
              <div>
                <dt>客户名称 → 合同客户</dt>
                <dd>{selected.customer}</dd>
              </div>
              <div>
                <dt>预计金额 → 合同金额</dt>
                <dd data-numeric>
                  {formatDashboardValue(selected.amount, "MONEY")}
                </dd>
              </div>
            </dl>
          ) : (
            <p>
              这条规则需要读取预计金额。该字段已隐藏，{STAFF.name}无法预览合同。
            </p>
          )}
        </div>
      </div>
      <p className={styles.note}>
        员工默认权限和跨表规则发布后生效。此处仅预览，不会保存配置或创建合同。
      </p>
    </div>
  );
}
