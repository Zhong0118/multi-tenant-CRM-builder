"use client";

import { ArrowRightOutlined, LockOutlined } from "@ant-design/icons";
import Link from "next/link";

import { isActiveWorkspace, type WorkspaceView } from "./workspace-access";
import styles from "./workspaces.module.css";

export type { WorkspaceView } from "./workspace-access";

export function WorkspaceList({
  workspaces,
}: {
  workspaces: readonly WorkspaceView[];
}) {
  const sorted = [...workspaces].sort(
    (a, b) => Number(isActiveWorkspace(b)) - Number(isActiveWorkspace(a)),
  );
  return (
    <ul className={styles.workspaceList}>
      {sorted.map((workspace) => {
        const role = workspace.role === "TENANT_ADMIN" ? "公司管理员" : "员工";
        const company = (
          <>
            <span className={styles.initial} aria-hidden>
              {Array.from(workspace.tenantName)[0]}
            </span>
            <span className={styles.rowText}>
              <strong>{workspace.tenantName}</strong>
              <span className={styles.rowMeta}>{role}</span>
            </span>
          </>
        );
        return (
          <li key={workspace.memberId}>
            {isActiveWorkspace(workspace) ? (
              <Link
                className={styles.workspaceRow}
                aria-label={`进入${workspace.tenantName}，${role}`}
                href={`/workspace/${encodeURIComponent(workspace.tenantCode)}`}
              >
                {company}
                <span className={styles.enter}>
                  进入 <ArrowRightOutlined aria-hidden />
                </span>
              </Link>
            ) : (
              <div className={styles.workspaceRow}>
                {company}
                <span className={styles.reason}>
                  <LockOutlined aria-hidden /> {inactiveReason(workspace)}
                </span>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function inactiveReason(workspace: WorkspaceView) {
  if (workspace.memberStatus === "DISABLED") return "你的成员资格已停用";
  if (workspace.tenantStatus === "SUSPENDED") return "公司工作区已暂停";
  if (workspace.tenantStatus === "DRAFT") return "等待平台启用公司";
  if (workspace.tenantStatus === "CLOSED") return "公司工作区已关闭";
  return "暂时无法进入";
}
