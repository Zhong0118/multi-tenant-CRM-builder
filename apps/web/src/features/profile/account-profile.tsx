"use client";

import { InfoCircleOutlined } from "@ant-design/icons";
import { Button, Input, Tooltip } from "antd";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import type { components } from "@crm/contracts";
import { ProfileAvatar } from "@/components/identity/profile-avatar";
import { PageSection, SettingRow } from "@/components/layout/page";
import { StatusTag } from "@/components/workbench/status-tag";
import { toApiError } from "@/lib/api/api-error";
import { browserApiClient } from "@/lib/api/browser-client";
import { dataOrThrow } from "@/features/objects/object-api";
import { AvatarEditor } from "./avatar-editor";
import styles from "./profile.module.css";

const profileApi = {
  async name(displayName: string) {
    return dataOrThrow(
      await browserApiClient.PATCH("/api/v1/me/profile", {
        body: { displayName },
      }),
    );
  },
  async title(memberId: string, jobTitle: string) {
    return dataOrThrow(
      await browserApiClient.PATCH(
        "/api/v1/me/memberships/{memberId}/job-title",
        { params: { path: { memberId } }, body: { jobTitle } },
      ),
    );
  },
};
type Membership = components["schemas"]["AccountMembershipDto"];

function EditableField({
  draftKey,
  accessibleLabel,
  placeholder,
  initial,
  maxLength,
  required = false,
  save,
}: {
  draftKey: string;
  accessibleLabel: string;
  placeholder?: string;
  initial: string;
  maxLength: number;
  required?: boolean;
  save: (v: string) => Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState(false);
  const [recovery, setRecovery] = useState<"stored" | "unavailable" | null>(
    null,
  );
  const statusId = useId();
  // A value that could not be saved because this device was signed out
  // comes back after signing in again, ready to save.
  const unsavedKey = "crm.profile.unsaved." + draftKey;
  useEffect(() => {
    try {
      const pending = sessionStorage.getItem(unsavedKey);
      sessionStorage.removeItem(unsavedKey);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (pending !== null && pending !== initial) setValue(pending);
    } catch {
      // Storage refused: nothing was kept.
    }
  }, [unsavedKey, initial]);
  // Reloading or closing the tab with an unsaved value asks first — unless
  // the value is already kept for after signing in again.
  const changed = value.trim() !== saved;
  const empty = required && !value.trim();
  const dirty = changed && recovery !== "stored";
  function reset(next: string) {
    if (recovery === "stored") {
      try {
        sessionStorage.removeItem(unsavedKey);
      } catch {
        // Storage may no longer be available.
      }
    }
    setRecovery(null);
    setValue(next);
    setStatus("");
    setError(false);
  }
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  async function submit() {
    const next = value.trim();
    if (busy || !changed || empty || recovery) return;
    setBusy(true);
    setStatus("");
    try {
      await save(next);
      setValue(next);
      setSaved(next);
      setError(false);
      setStatus("已保存");
    } catch (e) {
      const failure = toApiError(e);
      setError(true);
      if (failure.status === 401) {
        try {
          sessionStorage.setItem(unsavedKey, next);
          setRecovery("stored");
        } catch {
          setRecovery("unavailable");
        }
        setStatus("这台设备已退出登录，修改还没保存。");
      } else
        setStatus(
          Object.values(failure.fieldErrors)[0]?.[0] ?? failure.message,
        );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className={styles.field}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Input
        aria-label={accessibleLabel}
        placeholder={placeholder}
        value={value}
        maxLength={maxLength}
        disabled={busy}
        status={empty || error ? "error" : undefined}
        aria-invalid={empty || error}
        aria-describedby={empty || status ? statusId : undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing)
            reset(saved);
        }}
        onChange={(e) => reset(e.target.value)}
      />
      {(busy || changed) && (
        <div className={styles.editActions}>
          <Button
            disabled={busy}
            aria-label={"取消修改" + accessibleLabel}
            onClick={() => reset(saved)}
          >
            取消
          </Button>
          <Button
            type="primary"
            htmlType="submit"
            aria-label={"保存" + accessibleLabel}
            loading={busy}
            disabled={empty || Boolean(recovery)}
          >
            保存
          </Button>
        </div>
      )}
      {(empty || status) && (
        <span id={statusId} role="status" data-error={empty || error}>
          {empty ? "请输入账号姓名" : status}
          {recovery ? (
            <>
              {" "}
              <a
                href={`/login?${new URLSearchParams({ returnTo: window.location.pathname, reason: "signed-out" })}`}
              >
                重新登录
              </a>
              {recovery === "stored"
                ? "后会自动填回。"
                : "前请复制修改的内容，浏览器无法暂存。"}
            </>
          ) : null}
        </span>
      )}
    </form>
  );
}

const COMPANY_NOTE =
  "职位只在对应公司内显示；公司内显示名和工号由公司管理员设置。";

export function AccountProfile({
  accountId,
  name,
  avatarUrl,
  memberships,
  api = profileApi,
}: {
  accountId: string;
  name: string;
  avatarUrl: string | null;
  memberships: Membership[];
  api?: {
    name: (value: string) => Promise<unknown>;
    title: (member: string, value: string) => Promise<unknown>;
  };
}) {
  const router = useRouter();
  const [displayName, setName] = useState(name);
  const [image, setImage] = useState(avatarUrl);
  return (
    <div className={styles.profile}>
      <PageSection title="账号信息">
        <div className={styles.group}>
          <SettingRow label="头像">
            <div className={styles.avatarRow}>
              <ProfileAvatar name={displayName} avatarUrl={image} size={48} />
              <AvatarEditor
                avatarUrl={image}
                onChange={(url) => {
                  setImage(url);
                  router.refresh();
                }}
              />
            </div>
          </SettingRow>
          <SettingRow label="账号姓名">
            <EditableField
              draftKey={`${accountId}.name`}
              accessibleLabel="账号姓名"
              initial={name}
              required
              maxLength={100}
              save={async (value) => {
                await api.name(value);
                setName(value);
                router.refresh();
              }}
            />
          </SettingRow>
        </div>
      </PageSection>
      <PageSection
        title={
          <span className={styles.titleInfo}>
            所在公司
            <Tooltip title={COMPANY_NOTE}>
              <button
                type="button"
                className={styles.info}
                aria-label={COMPANY_NOTE}
              >
                <InfoCircleOutlined aria-hidden />
              </button>
            </Tooltip>
          </span>
        }
      >
        {!memberships.length && (
          <p className={styles.empty}>
            还没有加入公司 · <Link href="/waiting">查看公司邀请</Link>
          </p>
        )}
        <div className={styles.companies}>
          {memberships.map((m) => (
            <section
              key={m.memberId}
              className={styles.group}
              aria-label={m.tenantName}
            >
              <header className={styles.companyHead}>
                <div>
                  <h3>{m.tenantName}</h3>
                  <p>
                    {[
                      m.employeeNo && "工号 " + m.employeeNo,
                      "显示为 " + (m.memberDisplayName ?? displayName),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <StatusTag>
                  {m.role === "TENANT_ADMIN" ? "公司管理员" : "员工"}
                </StatusTag>
              </header>
              <SettingRow label="职位">
                <EditableField
                  draftKey={`${accountId}.job.${m.memberId}`}
                  placeholder="例如销售经理"
                  accessibleLabel={m.tenantName + "职位"}
                  initial={m.jobTitle ?? ""}
                  maxLength={50}
                  save={async (value) => {
                    await api.title(m.memberId, value);
                    router.refresh();
                  }}
                />
              </SettingRow>
            </section>
          ))}
        </div>
      </PageSection>
    </div>
  );
}
