"use client";

import { Alert } from "antd";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  InvitationExpiry,
  InvitationStatus,
  roleName,
} from "./invitation-card";
import { InvitationHeader, inviteGuide } from "./invitation-header";
import { InvitationActions } from "./invitation-actions";
import {
  invitationApi,
  type InvitationApi,
  type PersonalInvitation,
} from "./invitation-api";
import styles from "./invitations.module.css";

export type { InvitationApi, PersonalInvitation } from "./invitation-api";

export interface InvitationDetailProps {
  invitation?: PersonalInvitation;
  unavailable?: boolean;
  api?: InvitationApi;
  onNavigate?: (path: string) => void;
}

const resultText: Partial<Record<PersonalInvitation["status"], string>> = {
  ACCEPTED: "该邀请已接受，公司启用后即可进入工作区。",
  DECLINED: "你已拒绝该邀请。如需加入，请联系公司管理员重新邀请。",
  REVOKED: "该邀请已由公司管理员撤销。",
  EXPIRED: "该邀请已过期，请联系公司管理员重新邀请。",
};

export function InvitationDetail({
  invitation,
  unavailable = false,
  api = invitationApi,
  onNavigate,
}: InvitationDetailProps) {
  const router = useRouter();
  if (unavailable || !invitation) {
    return (
      <article className={styles.panel}>
        <InvitationHeader title="邀请不可用">
          这条邀请不存在或不属于当前账号。请核对登录手机号，或联系公司管理员。
        </InvitationHeader>
        <div className={styles.body}>
          <Link className={styles.back} href="/waiting">
            查看我的邀请
          </Link>
        </div>
      </article>
    );
  }

  const pending = invitation.status === "PENDING";
  return (
    <article className={styles.panel}>
      <InvitationHeader
        title={invitation.tenantName ?? "公司邀请"}
        step={pending ? 3 : undefined}
      >
        {pending ? inviteGuide : "公司邀请"}
      </InvitationHeader>
      <div className={styles.body}>
        <dl className={styles.meta}>
          <div>
            <dt>加入身份</dt>
            <dd>{roleName(invitation.role)}</dd>
          </div>
          {invitation.inviterName ? (
            <div>
              <dt>邀请人</dt>
              <dd>{invitation.inviterName}</dd>
            </div>
          ) : null}
          {pending ? (
            <div>
              <dt>有效至</dt>
              <dd>
                <InvitationExpiry expiresAt={invitation.expiresAt} />
              </dd>
            </div>
          ) : (
            <div>
              <dt>邀请状态</dt>
              <dd>
                <InvitationStatus status={invitation.status} />
              </dd>
            </div>
          )}
        </dl>
        {pending ? (
          <div className={styles.decisionActions}>
            <InvitationActions
              invitation={invitation}
              api={api}
              onNavigate={onNavigate ?? router.push}
            />
          </div>
        ) : (
          <Alert
            type={invitation.status === "ACCEPTED" ? "success" : "info"}
            showIcon
            title={resultText[invitation.status]}
          />
        )}
        {!pending && (
          <div className={styles.links}>
            {invitation.status === "ACCEPTED" && (
              <Link className={styles.back} href="/workspaces">
                查看工作区
              </Link>
            )}
            <Link className={styles.back} href="/waiting">
              返回公司邀请
            </Link>
          </div>
        )}
      </div>
    </article>
  );
}
