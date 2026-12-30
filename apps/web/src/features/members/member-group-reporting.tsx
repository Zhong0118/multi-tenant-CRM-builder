"use client";

import { Select, Tree } from "antd";
import { useState } from "react";

import { InfoTip } from "@/components/workbench/info-tip";

import type { MemberGroup, MemberGroupsResponse } from "./member-groups-api";
import styles from "./members.module.css";

type Branch = { key: string; title: string; children: Branch[] };

export function MemberGroupReporting({
  members,
  lines,
  disabled,
  onChange,
}: {
  members: MemberGroupsResponse["members"];
  lines: MemberGroup["reportingLines"];
  disabled: boolean;
  onChange: (next: MemberGroup["reportingLines"]) => void;
}) {
  const [selected, setSelected] = useState<string>();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const nodes = new Map<string, Branch>();
  for (const { id, displayName } of members) {
    nodes.set(id, { key: id, title: displayName, children: [] });
  }
  const supervisors = new Map<string, string>();
  for (const { memberId, supervisorMemberId } of lines) {
    const member = nodes.get(memberId);
    const supervisor = nodes.get(supervisorMemberId);
    if (member && supervisor) {
      supervisor.children.push(member);
      supervisors.set(memberId, supervisorMemberId);
    }
  }
  const roots = Array.from(nodes.values()).filter(
    (node) => !supervisors.has(node.key),
  );
  const current = selected ? nodes.get(selected) : undefined;
  // A member's entire branch is ineligible, including indirect reports.
  const excluded = new Set(current ? [current] : []);
  for (const branch of excluded) {
    for (const child of branch.children) excluded.add(child);
  }
  const supervisorOptions = Array.from(nodes.values())
    .filter((node) => !excluded.has(node))
    .map(({ key, title }) => ({ value: key, label: title }));

  return (
    <section className={styles.reporting} aria-label="组内汇报关系">
      <div className={styles.groupHeader}>
        <span className={styles.labelWithTip}>
          汇报关系
          <InfoTip label="汇报关系说明">
            组长不会自动成为主管。主管只能查看任期内直属员工的通话表现与脱敏话单，不含间接下属。业务表和录音权限保持不变。
          </InfoTip>
        </span>
        <span className={styles.secondary} aria-live="polite">
          {supervisors.size} 人已指定主管
        </span>
      </div>
      {members.length < 2 ? (
        <p className={styles.secondary}>选入至少两名在职员工后可设置直属主管</p>
      ) : (
        <>
          <div className={styles.reportingFields}>
            <label>
              员工
              <Select
                aria-label="汇报员工"
                disabled={disabled}
                showSearch={{ optionFilterProp: "label" }}
                placeholder="选择或点击下方员工"
                options={members.map(({ id, displayName }) => ({
                  value: id,
                  label: displayName,
                }))}
                value={current ? current.key : undefined}
                onChange={setSelected}
              />
            </label>
            <label>
              直属主管
              <Select
                key={current?.key}
                aria-label="直属主管"
                allowClear
                disabled={disabled || !current || !supervisorOptions.length}
                showSearch={{ optionFilterProp: "label" }}
                placeholder={
                  !current
                    ? "先选择员工"
                    : !supervisorOptions.length
                      ? "其余员工均为下属"
                      : "未指定"
                }
                options={supervisorOptions}
                notFoundContent="未找到匹配的主管"
                value={current ? supervisors.get(current.key) : undefined}
                onChange={(supervisorMemberId?: string) => {
                  if (!current) return;
                  const next = lines.filter(
                    (line) => line.memberId !== current.key,
                  );
                  if (supervisorMemberId) {
                    next.push({ memberId: current.key, supervisorMemberId });
                    setCollapsed(new Set());
                  }
                  onChange(next);
                }}
              />
            </label>
          </div>
          <Tree
            blockNode
            disabled={disabled}
            aria-label="小组组织层级"
            height={224}
            showLine={{ showLeafIcon: false }}
            treeData={roots}
            expandedKeys={Array.from(nodes.keys()).filter(
              (id) => !collapsed.has(id),
            )}
            onExpand={(_, { node, expanded }) => {
              const next = new Set(collapsed);
              if (expanded) next.delete(node.key);
              else next.add(node.key);
              setCollapsed(next);
            }}
            selectedKeys={current ? [current.key] : []}
            onSelect={(_, { node }) => setSelected(node.key)}
            titleRender={(node) => (
              <span className={styles.reportingNode}>
                {node.title}
                {node.children.length > 0 && (
                  <span className={styles.secondary}>
                    直属 {node.children.length} 人
                  </span>
                )}
              </span>
            )}
          />
        </>
      )}
    </section>
  );
}
