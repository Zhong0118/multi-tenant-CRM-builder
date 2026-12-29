"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Modal } from "antd";

import { useToast } from "@/components/feedback/use-toast";
import { StatusTag } from "@/components/workbench/status-tag";
import { useCountdown, waitText } from "@/features/auth/form-support";
import { toApiError } from "@/lib/api/api-error";
import {
  dialable,
  formatPhone,
  telephonyApi,
  type TelephonyRuntime,
} from "./telephony-api";
import { CarrierHint } from "./carrier-hint";
import styles from "./telephony.module.css";

type SeatProps = { tenantCode: string; runtime: TelephonyRuntime };

function blockedReason(runtime: TelephonyRuntime) {
  const seat = runtime.seat;
  if (!seat?.enabled) return "请联系公司管理员为你开启外呼坐席。";
  if (!seat.allowPhoneChange)
    return "如需更换接听手机，请联系公司管理员开启自助换号。";
  if (!seat.phoneVerification) return "平台尚未配置换号短信，请联系管理员。";
  if (runtime.reason === "PLATFORM_NOT_READY")
    return "线路暂不可用，恢复后可更换接听手机。";
  return null;
}

const seatLabels = {
  READY: "已就绪",
  PENDING: "待核验",
  FAILED: "开通失败",
  NONE: "未开通",
};

export function MySeat({
  tenantCode,
  runtime,
  compact = false,
}: SeatProps & { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const seat = runtime.seat;
  const status = seat?.enabled ? seatLabels[seat.status] : "未开启";
  return (
    <>
      <Button
        size={compact ? "small" : "middle"}
        type={compact ? "link" : "default"}
        onClick={() => setOpen(true)}
      >
        {compact ? "更换" : "我的坐席"}
      </Button>
      {open && (
        <SeatDialog
          key={[tenantCode, runtime.mode, seat?.version].join("/")}
          tenantCode={tenantCode}
          runtime={runtime}
          status={status}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

function SeatDialog({
  tenantCode,
  runtime,
  status,
  close,
}: SeatProps & { status: string; close: () => void }) {
  const client = useQueryClient();
  const toast = useToast();
  const seat = runtime.seat;
  const blocked = blockedReason(runtime);
  const simulated = seat?.phoneVerification === "SIMULATED";
  const [value, setValue] = useState("");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [problem, setProblem] = useState("");
  const history = useQuery({
    queryKey: ["telephony-verified-phones", tenantCode, seat?.version],
    queryFn: () => telephonyApi.verifiedPhones(tenantCode),
    enabled: !blocked && runtime.mode === "YUNSHENG",
    gcTime: 0,
    retry: false,
  });
  function fillPhone(next: string) {
    setValue(next);
    setCode("");
    setProblem("");
  }
  const wait = useCountdown();
  const phone = value
    .normalize("NFKC")
    .replace(/[\s-]/g, "")
    .replace(/^\+86/, "");
  const unchanged = !!phone && phone === runtime.callerPhone;
  const valid = !!seat && !blocked && dialable(phone) && !unchanged;
  const target = { phone, version: seat?.version ?? 0, mode: runtime.mode };
  const refresh = () =>
    client.invalidateQueries({ queryKey: ["telephony-runtime", tenantCode] });
  function report(cause: unknown) {
    const error = toApiError(cause);
    if (error.status === 429 && error.retryAfterSeconds)
      wait.start(error.retryAfterSeconds);
    if (error.status === 403 || error.code === "CONFIG_VERSION_CONFLICT")
      void refresh();
    setProblem(error.message);
  }
  const send = useMutation({
    mutationFn: () => telephonyApi.requestSeatCode(tenantCode, target),
    onMutate: () => setProblem(""),
    onSuccess: () => {
      setCode("");
      setSentTo(phone);
      wait.start();
    },
    onError: report,
  });
  const change = useMutation({
    mutationFn: () =>
      telephonyApi.changeSeatPhone(tenantCode, { ...target, code }),
    onMutate: () => setProblem(""),
    onSuccess: () => {
      toast.success("接听手机已更新");
      close();
      void refresh();
      void client.invalidateQueries({
        queryKey: ["telephony-members", tenantCode],
      });
    },
    onError: (error) => {
      setCode("");
      report(error);
    },
  });
  const busy = send.isPending || change.isPending;
  return (
    <Modal
      open
      title="我的外呼坐席"
      width={432}
      closable={!busy}
      keyboard={!busy}
      mask={{ closable: !busy }}
      onCancel={close}
      footer={
        <div className={styles.callActions}>
          <Button disabled={busy} onClick={close}>
            {blocked ? "关闭" : "取消"}
          </Button>
          {!blocked && (
            <Button
              type="primary"
              loading={change.isPending}
              disabled={!valid || !/^\d{6}$/.test(code) || send.isPending}
              onClick={() => change.mutate()}
            >
              {simulated ? "确认模拟换号" : "验证并更换"}
            </Button>
          )}
        </div>
      }
    >
      <div className={styles.callBody}>
        <dl className={styles.callFacts}>
          <div>
            <dt>接听手机</dt>
            <dd>
              <span className={styles.phone}>
                {formatPhone(runtime.callerPhone) || "未设置"}
              </span>
              <StatusTag
                tone={
                  seat?.enabled && seat.status === "READY"
                    ? "success"
                    : "neutral"
                }
              >
                {status}
              </StatusTag>
            </dd>
          </div>
          {seat?.callbackNumber && (
            <div>
              <dt>回拨小号</dt>
              <dd>{formatPhone(seat.callbackNumber)}</dd>
            </div>
          )}
        </dl>
        {runtime.mode === "YUNSHENG" && (
          <CarrierHint phone={runtime.callerPhone} />
        )}
        {blocked ? (
          <p className={styles.callNote}>{blocked}</p>
        ) : (
          <>
            <p className={styles.callNote}>
              公司线路会先拨打这部手机。换号只影响当前公司的坐席，登录手机号保持不变。
            </p>
            <div className={styles.formSection}>
              {history.isError && (
                <span className={styles.muted}>
                  暂时无法读取历史号码，可手动输入
                </span>
              )}
              {!history.isError &&
                !history.isFetching &&
                !!history.data?.length && (
                  <>
                    <span>历史已核验号码</span>
                    <div className={styles.choices}>
                      {history.data.map((number) => (
                        <Button
                          key={number}
                          size="small"
                          disabled={busy}
                          onClick={() => fillPhone(number)}
                        >
                          {formatPhone(number)}
                        </Button>
                      ))}
                    </div>
                    <span className={styles.muted}>
                      仅回填号码。切回仍需 6
                      位短信验证码并重新核验云升用户和小号，可能产生费用。
                    </span>
                  </>
                )}
              <label htmlFor="new-seat-phone">新接听手机</label>
              <Input
                id="new-seat-phone"
                inputMode="tel"
                autoComplete="off"
                autoFocus
                placeholder="输入本人使用的手机号"
                maxLength={20}
                disabled={busy}
                value={value}
                onChange={(event) => fillPhone(event.target.value)}
              />
              {runtime.mode === "YUNSHENG" && <CarrierHint phone={phone} />}
              {unchanged && (
                <span className={styles.muted}>新号码与当前接听手机相同</span>
              )}
              {value && !dialable(phone) && (
                <span className={styles.muted}>
                  请输入完整的 11 位中国大陆手机号
                </span>
              )}
            </div>
            <div className={styles.formSection}>
              <label htmlFor="seat-phone-code">验证码</label>
              <div className={styles.line}>
                <Input
                  id="seat-phone-code"
                  className={styles.fill}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  placeholder="6 位验证码"
                  maxLength={6}
                  disabled={!valid || busy}
                  value={code}
                  onChange={(event) => {
                    setCode(event.target.value.replace(/\D/g, ""));
                    setProblem("");
                  }}
                />
                <Button
                  disabled={!valid || wait.seconds > 0 || change.isPending}
                  loading={send.isPending}
                  onClick={() => send.mutate()}
                >
                  {wait.seconds > 0
                    ? waitText(wait.seconds) + "后重发"
                    : "获取验证码"}
                </Button>
              </div>
              {sentTo && sentTo === phone && !problem && (
                <span role="status" className={styles.muted}>
                  {simulated
                    ? "模拟验证码已生成，请使用本地开发验证码。"
                    : "已发至 " + formatPhone(phone) + "，10 分钟内有效。"}
                </span>
              )}
            </div>
            {simulated ? (
              <p className={styles.callNote}>
                模拟线路不会发送真实短信，也不会开通云升坐席。
              </p>
            ) : (
              <Alert
                type="warning"
                showIcon
                title="请确认新号符合线路要求"
                description="请先向管理员核对新号的运营商和线路白名单。确认后将把姓名和新手机号提交给云升，可能新增坐席费用。旧号资源不会自动注销。"
              />
            )}
          </>
        )}
        {problem && <Alert type="error" showIcon title={problem} />}
      </div>
    </Modal>
  );
}
