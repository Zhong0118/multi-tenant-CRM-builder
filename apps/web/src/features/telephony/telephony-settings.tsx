"use client";

import {
  Alert,
  Form,
  Input,
  Modal,
  Progress,
  Select,
  Skeleton,
  Switch,
  Tooltip,
} from "antd";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { TelephonyGroupFilter } from "./telephony-group-filter";
import { useState } from "react";

import { Page, PageSection, SettingRow } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { useToast } from "@/components/feedback/use-toast";
import { StatePanel } from "@/components/workbench/state-panel";
import { StatusTag, type StatusTone } from "@/components/workbench/status-tag";
import { LoadError } from "@/features/ai-governance/view-feedback";
import { objectApi } from "@/features/objects/object-api";
import { toApiError } from "@/lib/api/api-error";

import {
  dialable,
  formatPhone,
  telephonyApi,
  type TelephonyBinding,
  type TelephonySettings,
  type TelephonySettingsInput,
} from "./telephony-api";
import { CarrierHint } from "./carrier-hint";
import styles from "./telephony.module.css";

/** Where the company's calling stands, in two or three words. */
export function serviceStatus(
  settings: Pick<TelephonySettings, "plan" | "lineReady" | "usage">,
): { label: string; tone: StatusTone } {
  if (!settings.plan) return { label: "未开通", tone: "neutral" };
  if (!settings.lineReady) return { label: "平台线路未就绪", tone: "warning" };
  if (settings.usage.usedMinutes >= settings.usage.allowance)
    return { label: "本月分钟已用完", tone: "danger" };
  return { label: "已开通", tone: "success" };
}

/** A member's seat in a few words: whether the line made one and the phone it rings. */
function seatText(binding: TelephonyBinding, mode: TelephonySettings["mode"]) {
  if (binding.seatStatus === "FAILED")
    return `建坐席失败：${binding.seatError ?? "线路没有说明原因"}`;
  if (binding.seatStatus === "PENDING") return "回拨小号待核验";
  if (binding.seatStatus === "READY")
    return `${mode === "MOCK" ? "模拟坐席" : "已建坐席"} · 接听手机 ${formatPhone(binding.phone)}`;
  return binding.phone
    ? `未建坐席 · 接听手机 ${formatPhone(binding.phone)}`
    : "未建坐席";
}

const PHONE_TYPES = new Set(["PHONE", "TEXT"]);

/**
 * Company outbound calling: the plan the platform assigned and this month's
 * use, which phone fields may be dialled, and who may call. The platform runs
 * the line and creates the seats; nothing here shows money or the account.
 */
export function TelephonySettingsPage({
  tenantCode,
  memberId,
}: {
  tenantCode: string;
  memberId: string;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const key = ["telephony-settings", tenantCode, memberId];
  const [groupId, setGroupId] = useState<string>();
  const membersKey = ["telephony-members", tenantCode, memberId, groupId];
  const settings = useQuery({
    queryKey: key,
    queryFn: () => telephonyApi.settings(tenantCode),
  });
  const open = Boolean(settings.data?.plan);
  const members = useQuery({
    queryKey: membersKey,
    queryFn: () => telephonyApi.members(tenantCode, groupId),
    enabled: open,
  });
  const objects = useQuery({
    queryKey: ["objects-accessible", tenantCode, memberId],
    queryFn: () => objectApi.listAccessible(tenantCode),
    enabled: open,
  });
  const schemas = useQueries({
    queries: (objects.data ?? []).map((object) => ({
      queryKey: ["object-runtime-schema", tenantCode, object.code, memberId],
      queryFn: () => objectApi.runtimeSchema(tenantCode, object.code),
    })),
  });
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<TelephonyBinding>();

  const editMember = (binding: TelephonyBinding) => {
    setError(undefined);
    setEditing(binding);
  };
  const fail = (cause: unknown) => {
    const apiError = toApiError(cause);
    // A full seat list is a 409 too, but its message says what to do.
    const conflict = apiError.status === 409 && !apiError.fieldErrors.telephony;
    setError(
      conflict
        ? "设置刚被其他管理员修改，已刷新为最新内容，请再试一次。"
        : apiError.message,
    );
    void settings.refetch();
    return { apiError, conflict };
  };
  const save = useMutation({
    mutationFn: (phoneFields: TelephonySettingsInput["phoneFields"]) =>
      telephonyApi.updateSettings(tenantCode, {
        version: settings.data?.version ?? 0,
        phoneFields,
      }),
    onMutate: () => setError(undefined),
    onSuccess: (result) => {
      client.setQueryData(key, result);
      void client.invalidateQueries({
        queryKey: ["telephony-runtime", tenantCode],
      });
      toast.success("已保存");
    },
    onError: fail,
  });
  const saveMember = useMutation({
    mutationFn: (binding: TelephonyBinding) =>
      telephonyApi.updateMember(tenantCode, binding.memberId, {
        version: binding.version,
        enabled: binding.enabled,
        allowManual: binding.enabled && binding.allowManual,
        allowPhoneChange: binding.enabled && binding.allowPhoneChange,
        phone: binding.phone.trim(),
      }),
    onMutate: () => setError(undefined),
    onSuccess: (result) => {
      client.setQueryData(
        membersKey,
        (current: { members: TelephonyBinding[] } | undefined) =>
          current && {
            members: current.members.map((entry) =>
              entry.memberId === result.memberId ? result : entry,
            ),
          },
      );
      void client.invalidateQueries({
        queryKey: ["telephony-members", tenantCode, memberId],
        refetchType: "none",
      });
      // The seat count lives on the settings.
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({
        queryKey: ["telephony-runtime", tenantCode],
      });
      setEditing(undefined);
      toast.success("已保存");
    },
    onError: async (cause, attempted) => {
      const { apiError, conflict } = fail(cause);
      const latest = await members.refetch();
      if (!latest.isSuccess) return;
      const saved = latest.data.members.find(
        (entry) => entry.memberId === attempted.memberId,
      );
      if (!saved) return;
      setEditing((draft) => {
        if (
          draft?.memberId !== attempted.memberId ||
          draft.version !== attempted.version
        )
          return draft;
        if (conflict) return saved;
        // A first refusal saves only its reason. Keep the draft phone for the retry.
        if (
          apiError.fieldErrors.seat?.includes("TELEPHONY_SEAT_FAILED") &&
          draft.version === 0 &&
          saved.version === 1 &&
          saved.seatStatus === "FAILED" &&
          !saved.enabled &&
          !saved.phone
        )
          return { ...draft, version: saved.version };
        return draft;
      });
    },
  });

  const state = settings.data;
  if (settings.isError)
    return (
      <Page width="settings">
        <PageHeader title="电话外呼" />
        <LoadError
          error={settings.error}
          retry={() => void settings.refetch()}
        />
      </Page>
    );
  if (!state)
    return (
      <Page width="settings">
        <PageHeader title="电话外呼" />
        <Skeleton active />
      </Page>
    );

  const status = serviceStatus(state);
  const header = (
    <PageHeader
      title="电话外呼"
      status={<StatusTag tone={status.tone}>{status.label}</StatusTag>}
    />
  );
  if (!state.plan)
    return (
      <Page width="settings">
        {header}
        <StatePanel
          title="电话外呼未开通"
          description="需要平台管理员为公司开通通话套餐。开通后可以在这里给成员开外呼。"
        />
      </Page>
    );

  const plan = state.plan;
  const usage = state.usage;
  const percent = usage.allowance
    ? Math.min(100, Math.round((usage.usedMinutes / usage.allowance) * 100))
    : 100;
  const saved = new Map(
    state.phoneFields.map((entry) => [entry.objectCode, entry.fieldKeys]),
  );
  const phoneObjects = (objects.data ?? []).flatMap((object, index) => {
    const schema = schemas[index]?.data;
    if (!schema) return [];
    const fields = schema.fields
      .filter((field) => PHONE_TYPES.has(field.type))
      .sort((a, b) =>
        a.type === b.type
          ? a.sortOrder - b.sortOrder
          : a.type === "PHONE"
            ? -1
            : 1,
      );
    return fields.length
      ? [{ code: object.code, name: object.name, fields }]
      : [];
  });
  /** The whole list with one table's fields replaced, minus fields that no longer exist. */
  const phoneFieldsWith = (objectCode: string, fieldKeys: string[]) =>
    phoneObjects
      .map((object) => ({
        objectCode: object.code,
        fieldKeys:
          object.code === objectCode
            ? fieldKeys
            : (saved.get(object.code) ?? []).filter((fieldKey) =>
                object.fields.some((field) => field.fieldKey === fieldKey),
              ),
      }))
      .filter((entry) => entry.fieldKeys.length);
  const bindings = members.data?.members ?? [];
  const errorNotice = error ? (
    <Alert
      className={styles.alert}
      type="error"
      showIcon
      closable
      title={error}
      onClose={() => setError(undefined)}
    />
  ) : null;

  return (
    <Page width="settings">
      {header}
      {editing ? null : errorNotice}
      <div className={styles.grid}>
        <div className={styles.column}>
          <PageSection title="套餐和用量">
            <div className={styles.group}>
              <SettingRow label="套餐">
                <span className={styles.text}>{plan.name}</span>
              </SettingRow>
              <SettingRow label="本月分钟">
                <div className={styles.usage}>
                  <span className={styles.text}>
                    {`${usage.usedMinutes} / ${usage.allowance} 分钟`}
                  </span>
                  <Progress
                    percent={percent}
                    size="small"
                    showInfo={false}
                    status={
                      usage.usedMinutes >= usage.allowance
                        ? "exception"
                        : "normal"
                    }
                  />
                </div>
              </SettingRow>
              <SettingRow label="坐席">
                <span className={styles.text}>
                  {`已开 ${usage.seatsEnabled} / ${plan.seats}`}
                </span>
              </SettingRow>
              {state.lineReady ? null : (
                <SettingRow label="线路">
                  <span className={styles.muted}>
                    员工暂时不能拨号，请联系平台管理员。
                  </span>
                </SettingRow>
              )}
            </div>
          </PageSection>

          <PageSection title="可拨打的客户字段">
            <div className={styles.group}>
              {objects.isError ? (
                <LoadError
                  error={objects.error}
                  retry={() => void objects.refetch()}
                />
              ) : objects.isPending || schemas.some((q) => q.isPending) ? (
                <Skeleton active paragraph={{ rows: 2 }} title={false} />
              ) : phoneObjects.length ? (
                phoneObjects.map((object) => {
                  const keys = saved.get(object.code) ?? [];
                  const current = keys.filter((fieldKey) =>
                    object.fields.some((field) => field.fieldKey === fieldKey),
                  );
                  const stale = keys.length - current.length;
                  return (
                    <SettingRow key={object.code} label={object.name}>
                      <div className={styles.fieldSelect}>
                        <Select
                          mode="multiple"
                          size="small"
                          aria-label={`${object.name}可拨打的字段`}
                          placeholder="不允许拨打"
                          value={current}
                          disabled={save.isPending}
                          onChange={(fieldKeys: string[]) =>
                            save.mutate(phoneFieldsWith(object.code, fieldKeys))
                          }
                          options={object.fields.map((field) => ({
                            value: field.fieldKey,
                            label: field.label,
                          }))}
                        />
                        {stale ? (
                          <Tooltip title="字段已删除或改了类型，下次保存时移除。">
                            <span>
                              <StatusTag tone="warning">
                                {stale} 个失效
                              </StatusTag>
                            </span>
                          </Tooltip>
                        ) : null}
                      </div>
                    </SettingRow>
                  );
                })
              ) : (
                <p className={styles.empty}>还没有带电话或文本字段的业务表。</p>
              )}
            </div>
          </PageSection>
        </div>

        <PageSection
          title="成员坐席"
          extra={
            <>
              <TelephonyGroupFilter
                tenantCode={tenantCode}
                admin
                value={groupId}
                onChange={setGroupId}
              />
              <span className={styles.count}>
                {`已开 ${usage.seatsEnabled} / ${plan.seats}`}
              </span>
            </>
          }
        >
          <div className={styles.group}>
            {members.isError ? (
              <LoadError
                error={members.error}
                retry={() => void members.refetch()}
              />
            ) : !members.data ? (
              <Skeleton active paragraph={{ rows: 3 }} title={false} />
            ) : !bindings.length ? (
              <p>当前小组暂无成员</p>
            ) : (
              <ul className={styles.members}>
                <li className={styles.memberHead} aria-hidden>
                  <span>成员</span>
                  <span>能力</span>
                  <span>坐席</span>
                  <span>外呼</span>
                </li>
                {bindings.map((binding) => (
                  <li key={binding.memberId} className={styles.member}>
                    <button
                      type="button"
                      className={styles.memberMain}
                      onClick={() => editMember(binding)}
                    >
                      <span className={styles.memberName}>
                        {binding.displayName}
                        {binding.status !== "ACTIVE" ? (
                          <StatusTag>已停用</StatusTag>
                        ) : null}
                      </span>
                      <span className={styles.abilities}>
                        {binding.allowManual ? <span>手动拨号</span> : null}
                        {binding.allowPhoneChange ? (
                          <span>自助换号</span>
                        ) : null}
                      </span>
                      <span className={styles.seatSummary}>
                        <span
                          className={
                            binding.seatStatus === "FAILED"
                              ? styles.failed
                              : styles.muted
                          }
                        >
                          {seatText(binding, state.mode)}
                        </span>
                        {state.mode === "YUNSHENG" && (
                          <CarrierHint phone={binding.phone} />
                        )}
                      </span>
                    </button>
                    <Switch
                      size="small"
                      aria-label={`${binding.displayName}外呼`}
                      checked={binding.enabled}
                      loading={
                        saveMember.isPending &&
                        saveMember.variables?.memberId === binding.memberId
                      }
                      onChange={(enabled) =>
                        enabled && !dialable(binding.phone)
                          ? editMember({ ...binding, enabled })
                          : saveMember.mutate({ ...binding, enabled })
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </PageSection>
      </div>

      <Modal
        title={editing ? `${editing.displayName}的外呼` : undefined}
        open={Boolean(editing)}
        width={400}
        okText="保存"
        cancelText="取消"
        confirmLoading={saveMember.isPending}
        okButtonProps={{
          disabled: Boolean(
            editing?.enabled && !dialable(editing.phone.trim()),
          ),
        }}
        onOk={() => editing && saveMember.mutate(editing)}
        onCancel={() => setEditing(undefined)}
        destroyOnHidden
      >
        {editing ? (
          <Form layout="vertical" className={styles.modalForm}>
            {errorNotice}
            <Form.Item
              label="接听手机"
              htmlFor="seat-phone"
              help={
                state.mode === "YUNSHENG" && editing.enabled
                  ? "接听手机可与登录号不同。当前线路仅支持电信。开通前请向云升确认接听号码资格，正式加白由云升服务群办理。"
                  : "填写员工接听电话的手机，可与登录号不同。"
              }
            >
              <Input
                id="seat-phone"
                autoFocus
                inputMode="numeric"
                autoComplete="off"
                maxLength={11}
                value={editing.phone}
                onChange={(event) =>
                  setEditing({ ...editing, phone: event.target.value })
                }
              />
            </Form.Item>
            {state.mode === "YUNSHENG" && <CarrierHint phone={editing.phone} />}
            {state.mode === "YUNSHENG" && editing.callbackNumber ? (
              <Form.Item label="回拨小号">
                <span>{formatPhone(editing.callbackNumber)}</span>
              </Form.Item>
            ) : null}
            {editing.enabled && editing.seatStatus === "PENDING" ? (
              <p className={styles.callNote}>
                请重新保存，核验线路分配的回拨小号。
              </p>
            ) : null}
            <div className={styles.modalSwitch}>
              <span>允许外呼</span>
              <Switch
                size="small"
                aria-label="允许外呼"
                checked={editing.enabled}
                onChange={(enabled) => setEditing({ ...editing, enabled })}
              />
            </div>
            <div className={styles.modalSwitch}>
              <span>允许手动拨号</span>
              <Switch
                size="small"
                aria-label="允许手动拨号"
                disabled={!editing.enabled}
                checked={editing.enabled && editing.allowManual}
                onChange={(allowManual) =>
                  setEditing({ ...editing, allowManual })
                }
              />
            </div>
            <p className={styles.callNote}>
              开启后可输入表外手机号，使用公司线路和套餐分钟。
            </p>
            <div className={styles.modalSwitch}>
              <span>允许自助换号</span>
              <Switch
                size="small"
                aria-label="允许自助换号"
                disabled={
                  !editing.enabled ||
                  (!state.phoneVerification && !editing.allowPhoneChange)
                }
                checked={editing.enabled && editing.allowPhoneChange}
                onChange={(allowPhoneChange) =>
                  setEditing({ ...editing, allowPhoneChange })
                }
              />
            </div>
            <p className={styles.callNote}>
              {!state.phoneVerification
                ? "平台尚未启用换号短信，暂时无法自助换号。"
                : state.phoneVerification === "SIMULATED"
                  ? "仅模拟换号，不发送短信。"
                  : "成员验证新号码后可自行更换接听手机，云升可能收取新坐席费。"}
              关闭外呼时同时取消两项授权。
            </p>
          </Form>
        ) : null}
      </Modal>
    </Page>
  );
}
