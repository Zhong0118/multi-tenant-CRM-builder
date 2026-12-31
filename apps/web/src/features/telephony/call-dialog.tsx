"use client";

import {
  CheckCircleFilled,
  CloseOutlined,
  MinusOutlined,
  PhoneOutlined,
  CloseCircleFilled,
  ExclamationCircleFilled,
  LoadingOutlined,
  MinusCircleFilled,
} from "@ant-design/icons";
import { Alert, Button, Popconfirm, Radio, Skeleton } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { formatDateTime } from "@/features/records/record-display-value";
import { toApiError, type ApiError } from "@/lib/api/api-error";

import {
  OPEN_STATUSES,
  CALL_STATUS,
  displayCallStatus,
  UNAVAILABLE_REASON,
  dialable,
  formatDuration,
  formatPhone,
  telephonyApi,
  type TelephonyCall,
} from "./telephony-api";
import { useTelephonyRuntime } from "./use-telephony";
import { MySeat } from "./my-seat";
import { CallJournal } from "./call-journal";
import {
  QueueTask,
  QueueActions,
  useQueueRecord,
  type CallQueue,
} from "./call-queue";
import { ManualNumber, extractNumbers } from "./manual-number";
import { useWorkspacePhone, type PhoneIntent } from "./phone-workspace";
import styles from "./telephony.module.css";

export interface CallTarget {
  objectCode: string;
  recordId: string;
  recordTitle: string;
  /** The record's values, so the dialog can show the number it will dial. */
  values: Record<string, unknown>;
  fieldKey?: string;
}

const RECONCILE_AFTER_MS = 60_000;

export function PhoneDock({ tenantCode }: { tenantCode: string }) {
  const phone = useWorkspacePhone();
  if (!phone?.intent) return null;
  return (
    <CallDialog
      key={phone.session}
      tenantCode={tenantCode}
      target={phone.intent}
      onClose={phone.close}
    />
  );
}

export function CallDialog({
  tenantCode,
  target,
  onClose,
  onFollowUp,
}: {
  tenantCode: string;
  target: PhoneIntent | null;
  onClose: () => void;
  onFollowUp?: () => void;
}) {
  if (!target) return null;
  const record =
    typeof target === "object" && "objectCode" in target ? target : undefined;
  const queue =
    typeof target === "object" && "tasks" in target ? target : undefined;
  const resumeId =
    typeof target === "object" && "resumeId" in target
      ? target.resumeId
      : undefined;
  return (
    <CallPanel
      key={JSON.stringify([
        tenantCode,
        record?.objectCode,
        record?.recordId,
        record?.fieldKey,
        resumeId,
        queue?.tasks[queue.index].id,
      ])}
      tenantCode={tenantCode}
      target={record}
      queue={queue}
      resumeId={resumeId}
      initialPhone={
        typeof target === "object" && "manualPhone" in target
          ? target.manualPhone
          : ""
      }
      onClose={onClose}
      onFollowUp={onFollowUp}
    />
  );
}

function CallPanel({
  tenantCode,
  target: initialTarget,
  queue,
  resumeId,
  initialPhone,
  onClose,
  onFollowUp,
}: {
  tenantCode: string;
  target?: CallTarget;
  queue?: CallQueue;
  resumeId?: string;
  initialPhone: string;
  onClose: () => void;
  onFollowUp?: () => void;
}) {
  const workspace = useWorkspacePhone();
  const task = queue?.tasks[queue.index];
  const detail = useQueueRecord(tenantCode, task);
  const [match, setMatch] = useState<CallTarget>();
  const target: CallTarget | undefined = task
    ? {
        objectCode: task.objectCode,
        recordId: task.recordId,
        recordTitle: task.recordTitle,
        values: detail.data?.values ?? {},
      }
    : (initialTarget ?? match);
  const [text, setText] = useState(initialPhone);
  const numbers = extractNumbers(text);
  const manualNumber = numbers.length === 1 ? numbers[0] : undefined;
  const client = useQueryClient();
  const runtime = useTelephonyRuntime(
    tenantCode,
    target?.objectCode,
    target?.recordId,
  );
  // Retry the same confirmed numbers with the same ID, even after switching fields.
  const requestIds = useRef(new Map<string, string>());
  const [chosen, setChosen] = useState(target?.fieldKey);
  const [callId, setCallId] = useState<string | undefined>(resumeId);
  // A blocked attempt did not place a new call. Keep its target and input intact.
  const [blockingId, setBlockingId] = useState<string>();
  const [error, setError] = useState<string>();
  const [now, setNow] = useState(() => Date.now());

  const options = (runtime.data?.fields ?? []).filter((field) =>
    dialable(target?.values[field.fieldKey]),
  );
  const selectedField =
    options.find((field) => field.fieldKey === chosen) ?? options[0];
  const fieldKey = selectedField?.fieldKey;
  const shownCallId = blockingId ?? callId ?? selectedField?.openCallId;

  const call = useQuery({
    queryKey: ["telephony-call", tenantCode, shownCallId],
    queryFn: () => telephonyApi.call(tenantCode, shownCallId!),
    enabled: Boolean(shownCallId),
    // Re-opened calls need a fresh projection after a transfer or deletion.
    staleTime: 0,
    refetchInterval: (query) =>
      query.state.data && OPEN_STATUSES.has(query.state.data.status)
        ? 2_000
        : false,
  });
  const status = call.data?.status;
  const open = status ? OPEN_STATUSES.has(status) : false;
  const reconcileAt =
    call.data?.canManageCall &&
    call.data.mode === "YUNSHENG" &&
    (open || status === "ENDED")
      ? Date.parse(call.data.createdAt) + RECONCILE_AFTER_MS
      : null;
  const canReconcile = reconcileAt !== null && now >= reconcileAt;
  // An early local close stops polling. Still reveal 补查话单 at the one-minute mark.
  const tick = open || (reconcileAt !== null && now < reconcileAt);

  const recordId = call.data?.recordId;
  const objectCode = call.data?.objectCode;

  // A finished call wrote its outcome to the record and the call log.
  useEffect(() => {
    if (!status || open) return;
    void client.invalidateQueries({
      queryKey: ["telephony-calls", tenantCode],
    });
    void client.invalidateQueries({
      queryKey: ["telephony-runtime", tenantCode],
    });
    if (!recordId || !objectCode) return;
    void client.invalidateQueries({
      queryKey: ["workspace", tenantCode, "records", objectCode],
    });
    void client.invalidateQueries({
      queryKey: [
        "workspace",
        tenantCode,
        "objects",
        objectCode,
        "records",
        recordId,
        "activities",
      ],
    });
  }, [client, open, status, objectCode, recordId, tenantCode]);

  useEffect(() => {
    if (!tick) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [tick]);

  const dial = useMutation({
    mutationFn: () => {
      const confirmation = {
        mode: runtime.data!.mode,
        callerPhone: runtime.data!.callerPhone ?? "",
        calleePhone: target ? String(target.values[fieldKey!]) : manualNumber!,
      };
      const key = JSON.stringify([
        target?.objectCode,
        target?.recordId,
        fieldKey,
        confirmation,
      ]);
      const requestId = requestIds.current.get(key) ?? crypto.randomUUID();
      requestIds.current.set(key, requestId);
      if (!target)
        return telephonyApi.manualCall(tenantCode, { requestId, confirmation });
      return telephonyApi.createCall(tenantCode, {
        requestId,
        objectCode: target.objectCode,
        recordId: target.recordId,
        fieldKey: fieldKey!,
        ...(task && { followUpId: task.id, followUpVersion: task.version }),
        confirmation,
      });
    },
    onMutate: () => setError(undefined),
    onSuccess: (result) => {
      client.setQueryData(["telephony-call", tenantCode, result.id], result);
      setCallId(result.id);
      if (result.objectCode && OPEN_STATUSES.has(result.status)) {
        void client.invalidateQueries({
          queryKey: ["workspace", tenantCode, "records", result.objectCode],
        });
      }
      void client.invalidateQueries({
        queryKey: ["telephony-calls", tenantCode],
      });
      void client.invalidateQueries({
        queryKey: ["telephony-runtime", tenantCode],
      });
    },
    onError: (cause) => {
      const apiError = cause instanceof Error ? null : (cause as ApiError);
      if (!apiError || apiError.status >= 500) {
        setError(
          apiError?.message && apiError.status !== 500
            ? apiError.message
            : "网络中断，不确定是否已拨出。再点「呼叫」不会重复拨号。",
        );
        return;
      }
      // Another open call, or the numbers changed: show what is true now.
      if (apiError.status === 409) {
        void runtime.refetch();
        if (task) void detail.refetch();
        const previous = apiError.fieldErrors?.openCallId?.[0];
        if (
          previous &&
          apiError.fieldErrors.call?.includes("TELEPHONY_CALL_OPEN")
        ) {
          setBlockingId(previous);
          return;
        }
      }
      setError(apiError.message);
    },
  });
  const resolve = useMutation({
    mutationFn: (action: "close" | "reconcile") =>
      action === "close"
        ? telephonyApi.closeCall(tenantCode, shownCallId!)
        : telephonyApi.reconcileCall(tenantCode, shownCallId!),
    onMutate: () => setError(undefined),
    onSuccess: async (result) => {
      // An in-flight status poll must not restore an open call after a write.
      const queryKey = ["telephony-call", tenantCode, result.id];
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, result);
    },
  });

  const title =
    call.data && workspace?.minimized
      ? (CALL_STATUS[displayCallStatus(call.data, now)]?.label ?? "通话详情")
      : blockingId
        ? "上一通电话"
        : queue
          ? `连续回访 · ${queue.index + 1} / ${queue.tasks.length}`
          : target
            ? "拨给 " + target.recordTitle
            : shownCallId
              ? "通话详情"
              : "手动拨号";
  return (
    <aside
      aria-label="电话面板"
      className={styles.dock}
      data-phone-dock
      data-mini={!!workspace?.minimized}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && workspace)
          workspace.minimize(true);
      }}
    >
      <header className={styles.dockHead}>
        <button
          type="button"
          className={styles.dockTitle}
          onClick={() => workspace?.minimize(!workspace.minimized)}
          aria-expanded={!workspace?.minimized}
        >
          <PhoneOutlined />
          <span aria-live="polite">{title}</span>
        </button>
        {workspace && !workspace.minimized && (
          <Button
            type="text"
            size="small"
            aria-label="收起拨号面板"
            icon={<MinusOutlined />}
            onClick={() => workspace.minimize(true)}
          />
        )}
        <Button
          type="text"
          size="small"
          aria-label="关闭拨号面板"
          disabled={dial.isPending}
          icon={<CloseOutlined />}
          onClick={onClose}
        />
      </header>
      {queue && (
        <progress
          className={styles.progress}
          aria-label="回访进度"
          max={queue.tasks.length}
          value={queue.index + 1}
        />
      )}
      <div hidden={workspace?.minimized} className={styles.dockContent}>
        {blockingId && (
          <div className={styles.line}>
            <span className={styles.callNote}>本次未拨出，请先核对上一通</span>
            <Button
              type="link"
              size="small"
              disabled={resolve.isPending}
              onClick={() => {
                setBlockingId(undefined);
                resolve.reset();
              }}
            >
              返回拨号
            </Button>
          </div>
        )}
        {queue &&
          !blockingId &&
          detail.data &&
          !detail.isError &&
          !runtime.isError && (
            <QueueTask
              tenantCode={tenantCode}
              queue={queue}
              record={detail.data}
            />
          )}
        {match && !shownCallId && (
          <Button
            type="link"
            size="small"
            disabled={dial.isPending}
            onClick={() => {
              setMatch(undefined);
              setError(undefined);
            }}
          >
            返回手动拨号
          </Button>
        )}
        {content()}
        {queue && !blockingId && (
          <QueueActions
            tenantCode={tenantCode}
            queue={queue}
            busy={dial.isPending || (!!callId && open)}
            noNumber={
              !!detail.data &&
              !!runtime.data?.available &&
              !fieldKey &&
              !shownCallId
            }
            canComplete={
              !!callId &&
              call.data?.id === callId &&
              !call.isError &&
              call.data.canAnnotate &&
              call.data.recordId === task?.recordId &&
              (status === "CONNECTED" || status === "NOT_CONNECTED")
            }
          />
        )}
      </div>
    </aside>
  );

  function content() {
    if (runtime.isError && !shownCallId)
      return (
        <Alert
          type="error"
          showIcon
          title={toApiError(runtime.error).message}
        />
      );

    if (shownCallId) {
      if (
        !call.data ||
        ((blockingId || resumeId) &&
          (!call.isFetchedAfterMount || call.isError)) ||
        (call.isError && toApiError(call.error).status < 500)
      )
        return call.isError ? (
          <Alert
            type="error"
            showIcon
            title={toApiError(call.error).message}
            action={
              <Button size="small" onClick={() => void call.refetch()}>
                重试
              </Button>
            }
          />
        ) : (
          <Skeleton active paragraph={{ rows: 1 }} />
        );
      const canClose =
        open && (call.data.canManageCall ?? call.data.canAnnotate);
      const showNavigation = !blockingId && !queue;
      const canWait = open && !canReconcile && !blockingId;
      const message =
        resolve.isError && (canClose || canReconcile)
          ? toApiError(resolve.error).message
          : error;
      return (
        <div className={styles.callBody}>
          {!blockingId && callId === undefined && open ? (
            <p className={styles.callNote}>你还有一通电话没有结束：</p>
          ) : null}
          <CallOutcome call={call.data} now={now} />
          {call.isError && (
            <Alert
              type="warning"
              title="暂时无法更新通话状态"
              action={
                <Button size="small" onClick={() => void call.refetch()}>
                  刷新
                </Button>
              }
            />
          )}
          {!blockingId && (
            <CallJournal
              key={call.data.id}
              call={call.data}
              tenantCode={tenantCode}
              protectionBlocked={call.isRefetching || call.isError}
              allowManual={!!runtime.data?.allowManual}
              showRecord={!queue}
            />
          )}
          {message && <Alert type="error" showIcon title={message} />}
          {(showNavigation || canWait || canClose || canReconcile) && (
            <div
              className={
                queue
                  ? styles.callActions
                  : `${styles.callActions} ${styles.dockFoot}`
              }
            >
              {showNavigation && workspace && runtime.data?.allowManual && (
                <Button onClick={workspace.next}>下一通</Button>
              )}
              {canWait && (
                <Button
                  onClick={() =>
                    workspace ? workspace.minimize(true) : onClose()
                  }
                >
                  后台等待
                </Button>
              )}
              {canReconcile && (
                <Button
                  loading={
                    resolve.isPending && resolve.variables === "reconcile"
                  }
                  disabled={resolve.isPending}
                  onClick={() => resolve.mutate("reconcile")}
                >
                  补查话单
                </Button>
              )}
              {canClose && (
                <Popconfirm
                  title="确认手机通话已结束？"
                  description="这里只停止等待，不会挂断电话或自动重拨。"
                  placement="topRight"
                  okText="确认结束"
                  cancelText="取消"
                  disabled={resolve.isPending}
                  onConfirm={() => resolve.mutate("close")}
                >
                  <Button
                    danger
                    loading={resolve.isPending && resolve.variables === "close"}
                    disabled={resolve.isPending}
                  >
                    已挂断，结束等待
                  </Button>
                </Popconfirm>
              )}
              {!open && showNavigation && (
                <>
                  {onFollowUp && callId !== undefined ? (
                    <Button
                      onClick={() => {
                        onClose();
                        onFollowUp();
                      }}
                    >
                      写跟进
                    </Button>
                  ) : null}
                  <Button type="primary" onClick={onClose}>
                    完成
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      );
    }

    if (task && detail.isError)
      return (
        <Alert type="error" showIcon title={toApiError(detail.error).message} />
      );
    if (task && !detail.data)
      return <Skeleton active paragraph={{ rows: 1 }} />;

    const state = runtime.data;
    if (!state) return <Skeleton active paragraph={{ rows: 2 }} />;
    if (!target && !state.allowManual)
      return (
        <p className={styles.callNote}>
          请联系公司管理员为你的坐席开启手动拨号。
        </p>
      );
    if (!state.available)
      return (
        <div className={styles.callBody}>
          <p className={styles.callNote}>
            {UNAVAILABLE_REASON[state.reason ?? ""] ?? "现在不能外呼"}
          </p>
          {!queue && (
            <div className={`${styles.callActions} ${styles.dockFoot}`}>
              <Button onClick={onClose}>关闭</Button>
            </div>
          )}
        </div>
      );
    if (target && !fieldKey)
      return (
        <div className={styles.callBody}>
          <p className={styles.callNote}>这条记录没有可拨打的手机号。</p>
          {!queue && (
            <div className={`${styles.callActions} ${styles.dockFoot}`}>
              <Button onClick={onClose}>关闭</Button>
            </div>
          )}
        </div>
      );

    return (
      <div className={styles.callBody}>
        {(!target || match) && (
          <ManualNumber
            tenantCode={tenantCode}
            value={text}
            mode={state.mode}
            selected={match?.recordId}
            onSelect={(item) => {
              setError(undefined);
              setMatch(
                item
                  ? {
                      objectCode: item.objectCode,
                      recordId: item.recordId,
                      recordTitle: item.title,
                      fieldKey: item.fieldKey,
                      values: { [item.fieldKey]: manualNumber },
                    }
                  : undefined,
              );
            }}
            disabled={dial.isPending}
            onChange={(value) => {
              setMatch(undefined);
              setText(value);
              setError(undefined);
            }}
          />
        )}
        <dl className={styles.callFacts}>
          {target && fieldKey && (
            <div>
              <dt>客户电话</dt>
              <dd>
                {options.length > 1 ? (
                  <Radio.Group
                    className={styles.callChoices}
                    value={fieldKey}
                    onChange={(event) =>
                      setChosen(event.target.value as string)
                    }
                    options={options.map((field) => ({
                      value: field.fieldKey,
                      label: (
                        <span className={styles.callChoice}>
                          <span>
                            {formatPhone(String(target.values[field.fieldKey]))}
                          </span>
                          <span className={styles.muted}>{field.label}</span>
                        </span>
                      ),
                    }))}
                  />
                ) : (
                  <>
                    <span className={styles.callee}>
                      {formatPhone(String(target.values[fieldKey]))}
                    </span>
                    <span className={styles.muted}>{options[0].label}</span>
                  </>
                )}
              </dd>
            </div>
          )}
          <div>
            <dt>接听手机</dt>
            <dd>
              <span className={styles.phone}>
                {formatPhone(state.callerPhone)}
              </span>
              {state.seat?.allowPhoneChange && !dial.isPending && (
                <MySeat tenantCode={tenantCode} runtime={state} compact />
              )}
            </dd>
          </div>
        </dl>
        <p className={styles.callNote}>
          {state.mode === "MOCK"
            ? queue
              ? "模拟线路不会拨给客户。点击完成待办仍会更新任务状态。"
              : "模拟线路：不会拨出真实电话。"
            : "线路先用回拨小号呼叫你的接听手机，接听后再拨给客户。"}
        </p>
        {error ? <Alert type="error" showIcon title={error} /> : null}
        <div className={queue ? undefined : styles.dockFoot}>
          <Button
            type="primary"
            block
            disabled={!target && !manualNumber}
            loading={dial.isPending}
            onClick={() => dial.mutate()}
          >
            呼叫
          </Button>
        </div>
      </div>
    );
  }
}

const OUTCOME: Record<
  string,
  { icon: ReactNode; tone: string; title: (call: TelephonyCall) => string }
> = {
  REQUESTED: {
    icon: <LoadingOutlined />,
    tone: "info",
    title: () => "正在提交…",
  },
  ACCEPTED: {
    icon: <LoadingOutlined />,
    tone: "info",
    title: (call) =>
      call.mode === "MOCK" ? "正在模拟回拨…" : "线路已受理，等待话单",
  },
  UNKNOWN: {
    icon: <ExclamationCircleFilled />,
    tone: "warning",
    title: () => "还没有收到有效话单，待核实",
  },
  CONNECTED: {
    icon: <CheckCircleFilled />,
    tone: "success",
    title: (call) =>
      call.durationSeconds
        ? `已接通 · ${formatDuration(call.durationSeconds)}`
        : "已接通",
  },
  NOT_CONNECTED: {
    icon: <MinusCircleFilled />,
    tone: "neutral",
    title: () => "未接通",
  },
  ENDED: {
    icon: <MinusCircleFilled />,
    tone: "neutral",
    title: () => "已结束",
  },
  FAILED: {
    icon: <CloseCircleFilled />,
    tone: "danger",
    title: () => "线路拒绝",
  },
};

/** Who was called, how it stands and for how long, then what to do or expect. */
function CallOutcome({ call, now }: { call: TelephonyCall; now: number }) {
  const status = displayCallStatus(call, now);
  const pending = status === "UNKNOWN";
  const elapsed = OPEN_STATUSES.has(status)
    ? now - Date.parse(call.createdAt)
    : undefined;
  const outcome = OUTCOME[status] ?? OUTCOME.ENDED;
  let detail;
  if (pending)
    detail = "收到话单后会自动更新。接通结果、计费和录音以线路回传为准。";
  else if (call.status === "ENDED" && call.mode === "YUNSHENG")
    detail = "已停止等待。接通结果、计费和录音以线路回传为准。";
  else if (call.status === "FAILED")
    detail = call.failureReason ?? "线路没有说明原因";
  else if (call.status === "ACCEPTED")
    detail =
      call.mode === "MOCK"
        ? "不会拨出真实电话"
        : elapsed !== undefined && elapsed >= RECONCILE_AFTER_MS
          ? "如果仍在通话，请继续等待。"
          : "请先接听回拨，再由线路拨给客户";
  return (
    <div className={styles.outcome} data-tone={outcome.tone}>
      {(pending || call.status === "ENDED") && (
        <time className={styles.muted} dateTime={call.createdAt}>
          发起时间 · {formatDateTime(call.createdAt)}
        </time>
      )}
      {call.calleePhone && (
        <p className={styles.outcomeWho}>
          <span className={styles.callee}>{formatPhone(call.calleePhone)}</span>
          {call.recordTitle && (
            <span className={styles.muted}>{call.recordTitle}</span>
          )}
        </p>
      )}
      <div className={styles.outcomeState}>
        <div role="status">
          <span className={styles.outcomeIcon} aria-hidden>
            {outcome.icon}
          </span>
          <strong>
            {call.mode === "MOCK" ? "模拟通话 · " : ""}
            {outcome.title(call)}
          </strong>
        </div>
        {elapsed !== undefined && elapsed < 3_600_000 && (
          <span className={styles.elapsed} role="timer" aria-label="已等待">
            {clock(elapsed)}
          </span>
        )}
      </div>
      {detail && <p className={styles.muted}>{detail}</p>}
    </div>
  );
}

function clock(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
