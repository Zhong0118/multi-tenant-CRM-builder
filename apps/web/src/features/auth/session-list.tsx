"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import type { components } from "@crm/contracts";
import {
  DesktopOutlined,
  GlobalOutlined,
  MobileOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Empty,
  Form,
  Pagination,
  Popconfirm,
  Segmented,
  Spin,
} from "antd";
import { useState, type ReactNode } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

import { useToast } from "@/components/feedback/use-toast";
import { PageSection, SettingRow } from "@/components/layout/page";
import { StatusTag } from "@/components/workbench/status-tag";
import { toApiError } from "@/lib/api/api-error";
import { browserApiClient } from "@/lib/api/browser-client";

import styles from "./auth.module.css";
import { authField } from "./auth-field";
import { normalizeFormError } from "./form-support";
import { PasswordField } from "./password-field";
import { PASSWORD_RULE, passwordSchema } from "./schemas";

type Schemas = components["schemas"];

export type SecuritySession = Schemas["SessionResponseDto"];
export type SecuritySessionPage = Schemas["SessionPageResponseDto"];

export interface SecurityApi {
  listSessions?(
    kind: "ACTIVE" | "HISTORY",
    page: number,
    limit: number,
  ): Promise<SecuritySessionPage>;
  revokeSession(sessionId: string): Promise<Schemas["AcceptedResponseDto"]>;
  changePassword(
    input: Schemas["ChangePasswordDto"],
  ): Promise<Schemas["AcceptedResponseDto"]>;
}

const securityApi: SecurityApi = {
  async listSessions(kind, page, limit) {
    const result = await browserApiClient.GET("/api/v1/me/sessions", {
      params: { query: { kind, page, limit } },
    });
    if (result.data) return result.data;
    throw toApiError(result.error, result.response.status);
  },
  async revokeSession(sessionId) {
    const result = await browserApiClient.DELETE(
      "/api/v1/me/sessions/{sessionId}",
      { params: { path: { sessionId } } },
    );
    if (result.data) return result.data;
    throw toApiError(result.error, result.response.status);
  },
  async changePassword(body) {
    const result = await browserApiClient.PATCH("/api/v1/me/password", {
      body,
    });
    if (result.data) return result.data;
    throw toApiError(result.error, result.response.status);
  },
};

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "请输入当前密码。"),
  newPassword: passwordSchema,
});

type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

const DAY = 86_400_000;

/** "今天 14:45", "昨天 09:10", "11月20日 18:02", or with the year when it differs. */
export function formatWhen(value?: string | null, now = new Date()) {
  if (!value) return "暂无记录";
  const date = new Date(value);
  const time = new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
  const start = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(now) - start(date)) / DAY);
  if (days === 0) return `今天 ${time}`;
  if (days === 1) return `昨天 ${time}`;
  const day = `${date.getMonth() + 1}月${date.getDate()}日`;
  const year =
    date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()}年`;
  return `${year}${day} ${time}`;
}

const PLATFORMS: [RegExp, string][] = [
  [/^MacIntel$|^Macintosh$|^MacPPC$/i, "macOS"],
  [/^Win(32|64|dows)/i, "Windows"],
  [/^iPhone$/i, "iPhone"],
  [/^iPad$/i, "iPad"],
  [/Android/i, "Android"],
  [/^Linux/i, "Linux"],
];

/** Older sessions were named after `navigator.platform` ("浏览器 · MacIntel"). */
export function deviceLabel(summary?: string | null) {
  if (!summary) return "未知设备";
  const [kind, platform] = summary.split(" · ");
  if (!platform) return summary;
  const known = PLATFORMS.find(([pattern]) => pattern.test(platform));
  return known ? `${kind} · ${known[1]}` : summary;
}

function useSessionPage(
  kind: "ACTIVE" | "HISTORY",
  initial: SecuritySessionPage,
  list: SecurityApi["listSessions"],
) {
  const [data, setData] = useState(initial);
  const request = useMutation({
    mutationFn: list
      ? (page: number) => list(kind, page, data.limit)
      : undefined,
  });
  function load(page: number) {
    // Only the latest request may update the page, e.g. after a password change.
    if (list) request.mutate(page, { onSuccess: setData });
  }
  return {
    data,
    setData,
    load,
    loading: request.isPending,
    error: request.error ? normalizeFormError(request.error) : undefined,
    retry: () => load(request.variables ?? 1),
  };
}

export function SessionList({
  initialSessions,
  initialActive,
  initialHistory,
  verification,
  api = securityApi,
}: {
  initialSessions?: SecuritySession[];
  initialActive?: SecuritySessionPage;
  initialHistory?: SecuritySessionPage;
  /** Rows shown above the password in 登录与验证, such as phone and email. */
  verification?: ReactNode;
  api?: SecurityApi;
}) {
  const legacyActive = initialSessions?.filter((s) => !s.revokedAt) ?? [];
  const legacyHistory = initialSessions?.filter((s) => s.revokedAt) ?? [];
  const active = useSessionPage(
    "ACTIVE",
    initialActive ?? {
      items: legacyActive,
      page: 1,
      limit: 100,
      total: legacyActive.length,
    },
    api.listSessions,
  );
  const history = useSessionPage(
    "HISTORY",
    initialHistory ?? {
      items: legacyHistory,
      page: 1,
      limit: 10,
      total: legacyHistory.length,
    },
    api.listSessions,
  );
  const toast = useToast();
  const [view, setView] = useState<"active" | "history">("active");
  const current = view === "active" ? active : history;
  const [changing, setChanging] = useState(false);
  const [summary, setSummary] = useState<{
    type: "error" | "success";
    text: string;
    /** Support detail (request ID): kept, but below the message. */
    detail?: string;
  }>();
  const {
    control,
    handleSubmit,
    reset,
    setError,
    setFocus,
    formState: { errors },
  } = useForm<ChangePasswordInput>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: "", newPassword: "" },
  });

  function refreshSessions(revokedId?: string) {
    const { items, total, page, limit } = active.data;
    const remaining = items.filter((session) =>
      revokedId ? session.id !== revokedId : session.isCurrent,
    );
    if (total > limit || active.loading || active.error || !remaining.length) {
      active.load(revokedId && remaining.length ? page : 1);
    } else {
      active.setData({
        ...active.data,
        items: remaining,
        total: remaining.length,
      });
    }
    // The server owns the revocation time and orders history by login time.
    history.load(1);
  }

  const revokeMutation = useMutation({
    mutationFn: (sessionId: string) => api.revokeSession(sessionId),
    onSuccess: (_result, sessionId) => {
      refreshSessions(sessionId);
      toast.success("会话已撤销，该设备需要重新登录");
    },
  });
  const revokeError =
    revokeMutation.error && normalizeFormError(revokeMutation.error);

  const passwordMutation = useMutation({
    mutationFn: (input: ChangePasswordInput) => api.changePassword(input),
    onSuccess: () => {
      revokeMutation.reset();
      refreshSessions();
      reset();
      setChanging(false);
      setSummary({
        type: "success",
        text: "密码已更新，其他设备的会话已撤销。",
      });
    },
    onError: (error) => {
      const apiError = normalizeFormError(error);
      // A wrong current password is about that field: say so beside it.
      if (apiError.code === "INVALID_CREDENTIALS") {
        setError("currentPassword", { message: "当前密码不正确。" });
        setFocus("currentPassword");
        return;
      }
      const fieldError = (["currentPassword", "newPassword"] as const).find(
        (name) => apiError.fieldErrors[name]?.length,
      );
      if (fieldError) {
        setError(fieldError, {
          message: apiError.fieldErrors[fieldError]![0],
        });
        setFocus(fieldError);
        return;
      }
      setSummary({
        type: "error",
        text: apiError.message,
        detail: `请求编号：${apiError.requestId}`,
      });
    },
  });

  const currentPassword = authField(
    "security-current-password",
    errors.currentPassword?.message,
  );
  const newPassword = authField(
    "security-new-password",
    errors.newPassword?.message,
    PASSWORD_RULE,
  );

  return (
    <div className={styles.securityStack}>
      <PageSection title="登录与验证">
        <div className={`${styles.group} ${styles.settings}`}>
          {verification}
          <SettingRow
            label="密码"
            help={changing ? "更新后其他设备会退出登录" : undefined}
          >
            {changing ? (
              <form
                className={styles.inlineForm}
                onSubmit={handleSubmit((values) => {
                  setSummary(undefined);
                  passwordMutation.mutate(values);
                })}
                noValidate
              >
                <Form.Item
                  className={styles.rowField}
                  label="当前密码"
                  {...currentPassword.item}
                >
                  <Controller
                    name="currentPassword"
                    control={control}
                    render={({ field }) => (
                      <PasswordField
                        {...currentPassword.input}
                        autoComplete="current-password"
                        readOnly={passwordMutation.isPending}
                        autoFocus
                        {...field}
                      />
                    )}
                  />
                </Form.Item>
                <Form.Item
                  className={styles.rowField}
                  label="新密码"
                  {...newPassword.item}
                >
                  <Controller
                    name="newPassword"
                    control={control}
                    render={({ field }) => (
                      <PasswordField
                        {...newPassword.input}
                        autoComplete="new-password"
                        readOnly={passwordMutation.isPending}
                        {...field}
                      />
                    )}
                  />
                </Form.Item>
                <div className={styles.inlineActions}>
                  <Button
                    disabled={passwordMutation.isPending}
                    onClick={() => {
                      reset();
                      setSummary(undefined);
                      setChanging(false);
                    }}
                  >
                    取消
                  </Button>
                  <Button
                    type="primary"
                    htmlType="submit"
                    disabled={revokeMutation.isPending}
                    loading={passwordMutation.isPending}
                  >
                    更新密码
                  </Button>
                </div>
              </form>
            ) : (
              <div className={styles.rowValue}>
                <span>已设置</span>
                <Button
                  onClick={() => {
                    setSummary(undefined);
                    setChanging(true);
                  }}
                >
                  修改密码
                </Button>
              </div>
            )}
            {summary && (
              <Alert
                className={styles.rowNotice}
                type={summary.type}
                showIcon
                title={summary.text}
                description={summary.detail}
              />
            )}
          </SettingRow>
        </div>
      </PageSection>

      <PageSection
        title="登录设备"
        extra={
          <Segmented
            size="small"
            aria-label="登录设备与记录"
            value={view}
            onChange={(value) => setView(value as "active" | "history")}
            options={[
              {
                value: "active",
                label: active.error
                  ? "活跃设备"
                  : `活跃设备 ${active.data.total}`,
              },
              {
                value: "history",
                label: history.error
                  ? "登录历史"
                  : `登录历史 ${history.data.total}`,
              },
            ]}
          />
        }
      >
        <div className={styles.group}>
          {view === "active" && revokeError && (
            <Alert
              className={styles.securityAlert}
              type="error"
              showIcon
              title={`撤销失败：${revokeError.message}`}
              description={`请求编号：${revokeError.requestId}`}
            />
          )}
          {current.error ? (
            <Alert
              className={styles.securityAlert}
              type="error"
              showIcon
              title={`${view === "active" ? "活跃设备" : "登录历史"}读取失败：${current.error.message}`}
              description={`请求编号：${current.error.requestId}`}
              action={
                <Button size="small" onClick={current.retry}>
                  重试
                </Button>
              }
            />
          ) : (
            <Spin spinning={current.loading} delay={150}>
              <SessionRows
                sessions={current.data.items}
                empty={
                  view === "active"
                    ? "当前没有活跃设备"
                    : "近 90 天没有历史记录"
                }
                revokeMutation={view === "active" ? revokeMutation : undefined}
                disabled={current.loading || passwordMutation.isPending}
              />
              {current.data.total > current.data.limit ? (
                <Pagination
                  className={styles.sessionPagination}
                  size="small"
                  current={current.data.page}
                  pageSize={current.data.limit}
                  total={current.data.total}
                  showLessItems
                  showSizeChanger={false}
                  disabled={current.loading || revokeMutation.isPending}
                  onChange={current.load}
                />
              ) : null}
            </Spin>
          )}
        </div>
      </PageSection>
    </div>
  );
}

function SessionRows({
  sessions,
  empty,
  revokeMutation,
  disabled,
}: {
  sessions: SecuritySession[];
  empty: string;
  disabled: boolean;
  revokeMutation?: {
    mutate(sessionId: string): void;
    isPending: boolean;
    variables?: string;
  };
}) {
  if (!sessions.length)
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={empty} />;
  return (
    <div className={styles.sessionList}>
      {sessions.map((session) => {
        const label = deviceLabel(session.deviceSummary);
        const Icon = /iPhone|iPad|Android/.test(label)
          ? MobileOutlined
          : /macOS|Windows|Linux/.test(label)
            ? DesktopOutlined
            : GlobalOutlined;
        const address = session.ipSummary || "IP 未记录";
        const activity = session.revokedAt
          ? `撤销于 ${formatWhen(session.revokedAt)}`
          : session.lastUsedAt
            ? `最近使用 ${formatWhen(session.lastUsedAt)}`
            : `登录于 ${formatWhen(session.createdAt)}`;
        return (
          <article className={styles.sessionRow} key={session.id}>
            <span
              className={styles.deviceIcon}
              data-current={session.isCurrent}
              aria-hidden
            >
              <Icon />
            </span>
            <div>
              <div className={styles.sessionTitle}>
                <strong>{label}</strong>
                {session.isCurrent && (
                  <StatusTag tone="success">当前会话</StatusTag>
                )}
                {session.revokedAt && <StatusTag>已撤销</StatusTag>}
                {!session.revokedAt && !revokeMutation ? (
                  <StatusTag>已过期</StatusTag>
                ) : null}
              </div>
              {/* One line: where, and when it was last used. Expiry is a
                detail, kept in the hover title. */}
              <p
                className={styles.sessionMeta}
                title={
                  session.revokedAt
                    ? undefined
                    : `到期 ${formatWhen(session.expiresAt)}`
                }
              >
                <span>{address}</span>
                <span>{activity}</span>
              </p>
            </div>
            {revokeMutation && !session.isCurrent && !session.revokedAt ? (
              <Popconfirm
                title="撤销这个会话？"
                description={
                  <div className={styles.revokeDetails}>
                    <strong>{label}</strong>
                    <p>
                      {address} · {activity}
                    </p>
                    <p>该设备需要重新登录。</p>
                  </div>
                }
                okText="确认撤销"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                onConfirm={() => revokeMutation.mutate(session.id)}
              >
                <Button
                  aria-label={`撤销 ${label} 的会话，${address}，${activity}`}
                  danger
                  type="text"
                  size="small"
                  disabled={disabled || revokeMutation.isPending}
                  loading={
                    revokeMutation.isPending &&
                    revokeMutation.variables === session.id
                  }
                >
                  撤销
                </Button>
              </Popconfirm>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}
