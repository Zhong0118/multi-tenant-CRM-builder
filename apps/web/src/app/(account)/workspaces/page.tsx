import { Alert, Button } from "antd";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AccountShell } from "@/components/layout/account-shell";
import { AccountHeader } from "@/components/layout/account-header";
import { StatePanel } from "@/components/workbench/state-panel";
import { toApiError } from "@/lib/api/api-error";
import {
  isActiveWorkspace,
  workspaceDestination,
} from "@/features/workspaces/workspace-access";
import { WorkspaceList } from "@/features/workspaces/workspace-list";
import { createServerApiClient } from "@/lib/api/server-client";
import { requireUser } from "@/lib/auth/require-user";

import styles from "../account.module.css";

export interface WorkspacesPageProps {
  searchParams: Promise<{ unavailable?: string }>;
}

export default async function WorkspacesPage({
  searchParams,
}: WorkspacesPageProps) {
  const user = await requireUser("/workspaces");
  const client = await createServerApiClient();
  const {
    data: workspaces,
    error,
    response,
  } = await client.GET("/api/v1/me/workspaces");
  if (!workspaces) {
    const failure = toApiError(error, response.status);
    throw Object.assign(new Error(failure.message), failure);
  }
  const { unavailable } = await searchParams;
  const destination = workspaceDestination(workspaces, {
    unavailable: Boolean(unavailable),
    isPlatformAdmin: user.isPlatformAdmin,
  });
  if (destination) redirect(destination);

  return (
    <AccountShell
      user={{
        displayName: user.displayName,
        phone: user.phone,
        avatarUrl: user.avatarUrl,
        isPlatformAdmin: user.isPlatformAdmin,
      }}
    >
      <section className={styles.chooser}>
        <AccountHeader title="我的工作区">
          {user.displayName}，
          {workspaces.some(isActiveWorkspace)
            ? "请选择要进入的公司"
            : workspaces.length
              ? "暂时没有可进入的工作区"
              : "这里会显示你加入的公司"}
        </AccountHeader>
        {unavailable && (
          <Alert
            className={styles.notice}
            type="warning"
            showIcon
            title="无法进入该工作区"
            description="请确认公司和成员身份是否已启用。若管理员刚恢复你的成员身份，请退出账号后重新登录。"
          />
        )}
        {workspaces.length ? (
          <WorkspaceList workspaces={workspaces} />
        ) : (
          <StatePanel
            title="还没有加入公司"
            description={
              user.isPlatformAdmin
                ? "可以在管理中心开通公司，或接受已有公司的邀请。"
                : "请联系公司管理员发送邀请。"
            }
            action={
              user.isPlatformAdmin ? (
                <Button type="primary" href="/platform">
                  进入管理中心
                </Button>
              ) : (
                <Button type="primary" href="/waiting">
                  查看公司邀请
                </Button>
              )
            }
          />
        )}
        {(workspaces.length > 0 || user.isPlatformAdmin) && (
          <footer className={styles.footer}>
            <span>没看到要加入的公司？</span>
            <Link href="/waiting">查看公司邀请</Link>
          </footer>
        )}
      </section>
    </AccountShell>
  );
}
