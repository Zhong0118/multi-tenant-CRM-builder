import { ArrowRightOutlined } from "@ant-design/icons";
import Link from "next/link";

import { StatusTag, type StatusTone } from "@/components/workbench/status-tag";

import type { PersonalInvitation } from "./invitation-api";
import styles from "./invitations.module.css";

const statuses = {
  PENDING: ["等待处理", "warning"],
  ACCEPTED: ["已接受", "success"],
  DECLINED: ["已拒绝", "neutral"],
  REVOKED: ["已撤销", "neutral"],
  EXPIRED: ["已过期", "neutral"],
} satisfies Record<PersonalInvitation["status"], [string, StatusTone]>;

export function InvitationStatus({
  status,
}: Pick<PersonalInvitation, "status">) {
  const [label, tone] = statuses[status];
  return <StatusTag tone={tone}>{label}</StatusTag>;
}

export function roleName(role: PersonalInvitation["role"]) {
  return role === "TENANT_ADMIN" ? "公司管理员" : "员工";
}

const expiry = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "long",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function InvitationExpiry({
  expiresAt,
}: Pick<PersonalInvitation, "expiresAt">) {
  return (
    <time dateTime={expiresAt}>
      {expiry.format(new Date(expiresAt))}（北京时间）
    </time>
  );
}

export function InvitationCard({
  invitation,
}: {
  invitation: PersonalInvitation;
}) {
  const pending = invitation.status === "PENDING";
  return (
    <article className={styles.invitationRow}>
      <span className={styles.initial} aria-hidden>
        {Array.from(invitation.tenantName || "邀")[0]}
      </span>
      <div className={styles.invitationText}>
        <h2>{invitation.tenantName ?? "公司邀请"}</h2>
        <span>
          {roleName(invitation.role)}
          {invitation.inviterName ? ` · 邀请人 ${invitation.inviterName}` : ""}
        </span>
        {pending ? (
          <span>
            有效至 <InvitationExpiry expiresAt={invitation.expiresAt} />
          </span>
        ) : null}
      </div>
      {!pending && <InvitationStatus status={invitation.status} />}
      <Link
        className={styles.cardLink}
        href={`/invitations/${encodeURIComponent(invitation.id)}`}
        aria-label={`查看邀请 · ${invitation.tenantName ?? "公司邀请"}`}
      >
        查看邀请 <ArrowRightOutlined aria-hidden />
      </Link>
    </article>
  );
}
