"use client";

import { Alert, Button, Popconfirm, Space } from "antd";
import Link from "next/link";
import { useState } from "react";

import type { ApiError } from "@/lib/api/api-error";
import { resolvePostLoginRoute } from "@/lib/auth/post-login-route";

import type { InvitationApi, PersonalInvitation } from "./invitation-api";

export interface InvitationActionsProps {
  invitation: PersonalInvitation;
  api: InvitationApi;
  onNavigate: (path: string) => void;
}

const resultText = {
  accepted: "邀请已接受，正在打开工作区。",
  draft: "邀请已接受。公司仍在等待平台启用，启用后即可进入工作区。",
  unavailable: "邀请已接受。暂时无法加载工作区，请稍后再查看。",
  declined: "已拒绝该邀请。如需加入，请联系公司管理员重新邀请。",
};

export function InvitationActions({
  invitation,
  api,
  onNavigate,
}: InvitationActionsProps) {
  const [pendingAction, setPendingAction] = useState<
    "accept" | "decline" | null
  >(null);
  const [result, setResult] = useState<keyof typeof resultText | null>(null);
  const [error, setError] = useState<string | null>(null);
  const actionable = invitation.status === "PENDING";
  const disabled = !actionable || pendingAction !== null;

  async function accept() {
    setPendingAction("accept");
    setError(null);
    try {
      await api.accept(invitation.id);
      setResult("accepted");
    } catch (reason) {
      setError(errorMessage(reason));
      return;
    } finally {
      setPendingAction(null);
    }

    let workspaces;
    try {
      workspaces = await api.listWorkspaces();
    } catch {
      setResult("unavailable");
      return;
    }
    const matching = workspaces.find(
      (workspace) => workspace.tenantId === invitation.tenantId,
    );
    if (matching && matching.tenantStatus !== "ACTIVE") {
      setResult("draft");
      onNavigate("/workspaces");
      return;
    }
    onNavigate(resolvePostLoginRoute({ workspaces, returnTo: null }));
  }

  async function decline() {
    setPendingAction("decline");
    setError(null);
    try {
      await api.decline(invitation.id);
      setResult("declined");
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setPendingAction(null);
    }
  }

  if (result) {
    return (
      <div>
        <Alert
          type={result === "unavailable" ? "warning" : "success"}
          showIcon
          title={resultText[result]}
        />
        {result === "declined" ? (
          <Link href="/waiting">返回我的邀请</Link>
        ) : null}
        {result === "unavailable" ? (
          <Link href="/workspaces">查看工作区</Link>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      {error ? <Alert type="error" showIcon title={error} /> : null}
      <Space wrap>
        <Button
          type="primary"
          disabled={disabled}
          loading={pendingAction === "accept"}
          onClick={() => void accept()}
        >
          接受邀请
        </Button>
        <Popconfirm
          title="拒绝这个邀请？"
          description="拒绝后不能再接受，需要公司管理员重新邀请。"
          okText="确认拒绝"
          okButtonProps={{ danger: true }}
          cancelText="取消"
          disabled={disabled}
          onConfirm={() => void decline()}
        >
          <Button
            danger
            disabled={disabled}
            loading={pendingAction === "decline"}
          >
            拒绝邀请
          </Button>
        </Popconfirm>
      </Space>
      <Link href="/waiting">返回公司邀请</Link>
    </div>
  );
}

function errorMessage(reason: unknown): string {
  if (typeof reason === "object" && reason !== null && "message" in reason) {
    return String((reason as Pick<ApiError, "message">).message);
  }
  return "操作未完成，请稍后重试。";
}
