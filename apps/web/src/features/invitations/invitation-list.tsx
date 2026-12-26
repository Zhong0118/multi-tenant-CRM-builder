"use client";

import {
  CheckOutlined,
  CopyOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { Alert, Button } from "antd";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { maskPhone } from "@/features/tenants/mask-phone";
import { browserApiClient } from "@/lib/api/browser-client";
import { toApiError } from "@/lib/api/api-error";

import type { PersonalInvitation } from "./invitation-api";
import { InvitationCard } from "./invitation-card";
import { InvitationHeader, inviteGuide } from "./invitation-header";
import styles from "./invitations.module.css";

/** How often an open, visible page asks again while nothing has arrived. */
const POLL_MS = 20_000;

/** "+8618800009301" → "+86 188 0000 9301"; other numbers are left as given. */
export function spacedPhone(phone: string) {
  const local = /^\+86(\d{11})$/.exec(phone)?.[1];
  return local
    ? `+86 ${local.slice(0, 3)} ${local.slice(3, 7)} ${local.slice(7)}`
    : phone;
}

/**
 * Before a person belongs to any company: where they are on the way in, the
 * number to give the company admin, and each invitation as soon as it
 * arrives. The page asks again on its own while it is open, so there is
 * nothing to explain and nothing to remember to refresh.
 */
export function InvitationList({
  phone,
  initialInvitations,
  initialError = null,
}: {
  phone: string;
  initialInvitations: PersonalInvitation[];
  initialError?: string | null;
}) {
  const [invitations, setInvitations] = useState(initialInvitations);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [reveal, setReveal] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const pending = invitations.filter(
    (invitation) => invitation.status === "PENDING",
  );
  const invited = pending.length > 0;
  const history = invitations.filter(({ status }) => status !== "PENDING");

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true);
    try {
      const result = await browserApiClient.GET("/api/v1/me/invitations");
      if (result.data) {
        setInvitations(result.data as PersonalInvitation[]);
        setError(null);
      } else {
        setError(toApiError(result.error, result.response.status).message);
      }
    } catch {
      setError("刷新失败，请检查网络后重试。");
    } finally {
      if (!quiet) setRefreshing(false);
    }
  }, []);

  // Ask again when the person comes back to the tab, and now and then while
  // they wait on it.
  useEffect(() => {
    if (invited) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh(true);
    };
    const timer = window.setInterval(onVisible, POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [invited, refresh]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(phone.replace(/^\+86/, ""));
      setCopyState("copied");
      window.setTimeout(() => setCopyState("idle"), 1600);
    } catch {
      setCopyState("failed");
    }
  }

  return (
    <section className={styles.panel} aria-label="公司邀请">
      <InvitationHeader
        title={
          invited
            ? "你收到了公司邀请"
            : error
              ? "暂时无法查看邀请"
              : history.length
                ? "暂无待处理邀请"
                : "等待公司邀请"
        }
        step={invited ? 3 : history.length || error ? undefined : 2}
      >
        {invited
          ? inviteGuide
          : error
            ? "请检查网络连接后刷新。"
            : history.length
              ? "如果管理员已恢复你的成员身份，请退出账号后重新登录。"
              : "把注册手机号发给公司管理员。收到新邀请后，这里会自动更新。"}
      </InvitationHeader>
      <div className={styles.body}>
        {error ? <Alert type="error" showIcon title={error} /> : null}
        {!invited && (
          <div className={styles.phone}>
            <span>注册手机号</span>
            <strong>{reveal ? spacedPhone(phone) : maskPhone(phone)}</strong>
            <Button
              type="text"
              aria-label={reveal ? "隐藏手机号" : "显示手机号"}
              onClick={() => setReveal(!reveal)}
              icon={reveal ? <EyeInvisibleOutlined /> : <EyeOutlined />}
            />
            <Button
              icon={
                copyState === "copied" ? <CheckOutlined /> : <CopyOutlined />
              }
              onClick={() => void copy()}
            >
              {copyState === "copied" ? "已复制" : "复制"}
            </Button>
          </div>
        )}
        {copyState === "failed" && !invited && (
          <p role="alert">未能复制，请显示手机号后手动复制。</p>
        )}
        <div className={styles.inbox}>
          <span role="status">
            {refreshing
              ? "正在查看…"
              : invited
                ? `${pending.length} 条待处理邀请`
                : error
                  ? "加载失败"
                  : history.length
                    ? "暂无新邀请"
                    : "还没有收到"}
          </span>
          <Button
            type="link"
            aria-label="刷新邀请"
            icon={<ReloadOutlined />}
            loading={refreshing}
            onClick={() => void refresh()}
          >
            刷新邀请
          </Button>
        </div>
        {pending.map((invitation) => (
          <InvitationCard key={invitation.id} invitation={invitation} />
        ))}
        {history.length > 0 && (
          <details className={styles.history} open={!invited}>
            <summary>历史邀请（{history.length}）</summary>
            {history.map((invitation) => (
              <InvitationCard key={invitation.id} invitation={invitation} />
            ))}
          </details>
        )}
        {!invited && history.some(({ status }) => status === "ACCEPTED") ? (
          <Link className={styles.back} href="/workspaces">
            查看我的工作区
          </Link>
        ) : null}
      </div>
    </section>
  );
}
