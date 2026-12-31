"use client";

import { Alert, Button, DatePicker, Input, Select } from "antd";
import { CalendarOutlined, PlusOutlined } from "@ant-design/icons";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import dayjs, { type Dayjs } from "dayjs";
import Link from "next/link";
import { useState } from "react";
import {
  followUpApi,
  followUpQueryKeys,
} from "@/features/follow-ups/follow-up-api";
import { recordPoolApi } from "@/features/records/record-pool-api";
import { toApiError } from "@/lib/api/api-error";
import { usePhoneMatches } from "./manual-number";
import { useWorkspacePhone } from "./phone-workspace";
import {
  telephonyApi,
  type TelephonyCall,
  type PhoneMatch,
} from "./telephony-api";
import styles from "./telephony.module.css";

type Props = { tenantCode: string; call: TelephonyCall };

function useSavedCall(tenantCode: string) {
  const client = useQueryClient();
  return async (saved: TelephonyCall) => {
    const queryKey = ["telephony-call", tenantCode, saved.id];
    // A poll started before this write must not restore a stale note or link.
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, saved);
    void client.invalidateQueries({
      queryKey: ["telephony-calls", tenantCode],
    });
  };
}

export function CallJournal({
  tenantCode,
  call,
  allowManual,
  showRecord = true,
  protectionBlocked = false,
}: Props & {
  allowManual: boolean;
  showRecord?: boolean;
  protectionBlocked?: boolean;
}) {
  const phone = useWorkspacePhone();
  const savedCall = useSavedCall(tenantCode);
  const [draft, setDraft] = useState<{ text: string; original: string }>();
  const note = useMutation({
    mutationFn: () =>
      telephonyApi.updateNote(tenantCode, call.id, {
        note: draft!.text,
        previousNote: draft!.original,
      }),
    onSuccess: savedCall,
  });
  if (!call.canAnnotate)
    return call.note ? <p className={styles.note}>{call.note}</p> : null;
  return (
    <>
      {call.unlinked ? (
        allowManual && call.calleePhone ? (
          <LinkRecord tenantCode={tenantCode} call={call} />
        ) : (
          <p className={styles.callNote}>未关联记录 · 需开通手动拨号后匹配</p>
        )
      ) : showRecord ? (
        <Link
          href={`/workspace/${tenantCode}/objects/${call.objectCode}/${call.recordId}`}
          onClick={() => phone?.minimize(true)}
        >
          查看记录 · {call.recordTitle}
        </Link>
      ) : null}
      <div className={styles.formSection}>
        <div className={styles.line}>
          <label htmlFor="call-note">通话纪要</label>
          {draft ? (
            <Button
              size="small"
              loading={note.isPending}
              onClick={() =>
                note.mutate(undefined, {
                  onSuccess: () => {
                    phone?.setDirty(false);
                    setDraft(undefined);
                  },
                })
              }
            >
              保存纪要
            </Button>
          ) : call.note ? (
            <span className={styles.muted}>已保存</span>
          ) : null}
        </div>
        <Input.TextArea
          id="call-note"
          autoSize={{ minRows: 2, maxRows: 5 }}
          maxLength={1000}
          disabled={note.isPending}
          value={draft?.text ?? call.note ?? ""}
          placeholder="记录沟通要点、客户需求或下次联系事项"
          onChange={(event) => {
            note.reset();
            const text = event.target.value;
            const original = draft?.original ?? call.note ?? "";
            setDraft(text === original ? undefined : { text, original });
            phone?.setDirty(text !== original);
          }}
        />
        {note.isSuccess && !draft && (
          <span role="status" className={styles.muted}>
            纪要已保存，客户保护期限未改变
          </span>
        )}
        {note.isError && (
          <Alert type="error" title={toApiError(note.error).message} />
        )}
      </div>
      {call.protection && call.recordId && call.objectCode && (
        <Protection
          tenantCode={tenantCode}
          call={call}
          editing={!!draft}
          blocked={protectionBlocked}
          onChanged={() => note.reset()}
        />
      )}
      {call.recordId && call.objectCode && (
        <ScheduleReminder call={call} tenantCode={tenantCode} />
      )}
    </>
  );
}

function Protection({
  tenantCode,
  call,
  editing,
  blocked,
  onChanged,
}: Props & { editing: boolean; blocked: boolean; onChanged: () => void }) {
  const client = useQueryClient();
  const { stage, expiresAt, version } = call.protection!;
  const pending = stage === "PENDING_CONTACT";
  const ownershipKey = [
    "record-ownership",
    tenantCode,
    call.objectCode,
    call.recordId,
  ];
  const action = useMutation({
    mutationKey: ownershipKey,
    mutationFn: async () => {
      if (pending) {
        await recordPoolApi.changeOwnership(
          tenantCode,
          call.objectCode!,
          call.recordId!,
          { action: "CONFIRM_CONTACT", version },
        );
      } else {
        await telephonyApi.syncNote(tenantCode, call.id, {
          version,
          note: call.note!,
        });
      }
      return stage;
    },
    onError: (error) => {
      // Refresh stale protection or note data, never replay a write automatically.
      if (toApiError(error).status === 409) {
        return client.invalidateQueries({
          queryKey: ["telephony-call", tenantCode, call.id],
        });
      }
    },
    onSuccess: () => {
      onChanged();
      void client.invalidateQueries({
        queryKey: [
          "workspace",
          tenantCode,
          "objects",
          call.objectCode,
          "records",
          call.recordId,
        ],
      });
      void client.invalidateQueries({
        queryKey: ["workspace", tenantCode, "records", call.objectCode],
      });
      void client.invalidateQueries({
        queryKey: ["workspace", tenantCode, "call-queue"],
      });
      return Promise.all([
        client.invalidateQueries({ queryKey: ownershipKey }),
        client.invalidateQueries({
          queryKey: ["telephony-call", tenantCode, call.id],
        }),
      ]);
    },
  });
  return (
    <div className={styles.formSection}>
      <span>
        {pending ? "待联系" : "跟进中"} · 保护至{" "}
        {dayjs(expiresAt).format("YYYY-MM-DD HH:mm")}
      </span>
      {action.isSuccess && (
        <span role="status" className={styles.muted}>
          {action.data === "FOLLOWING" ? "已同步为人工跟进" : "已确认建立联系"}
        </span>
      )}
      {action.data !== stage && (
        <>
          {!pending && (!call.note || editing) && (
            <span className={styles.muted}>
              请先保存非空纪要，再同步为记录备注
            </span>
          )}
          <Button
            size="small"
            loading={action.isPending}
            disabled={blocked || editing || (!pending && !call.note)}
            onClick={() => action.mutate()}
          >
            {pending ? "确认建立联系" : "同步记为人工跟进以延长保护期"}
          </Button>
        </>
      )}
      {action.isError && (
        <Alert type="error" title={toApiError(action.error).message} />
      )}
    </div>
  );
}

function LinkRecord({ tenantCode, call }: Props) {
  const phone = useWorkspacePhone();
  const client = useQueryClient();
  const savedCall = useSavedCall(tenantCode);
  const matches = usePhoneMatches(tenantCode, call.calleePhone!);
  const [id, setId] = useState<string>();
  const items = matches.data?.items ?? [];
  const selected =
    items.find((item) => item.recordId === id) ??
    (items.length === 1 ? items[0] : undefined);
  const link = useMutation({
    mutationFn: ({ recordId, fieldKey, objectCode }: PhoneMatch) =>
      telephonyApi.linkCall(tenantCode, call.id, {
        recordId,
        fieldKey,
        objectCode,
      }),
    onSuccess: (saved, { objectCode }) => {
      void client.invalidateQueries({
        queryKey: ["workspace", tenantCode, "records", objectCode],
      });
      return savedCall(saved);
    },
    onError: () => void matches.refetch(),
  });
  return (
    <div className={styles.formSection}>
      <div className={styles.line}>
        <strong>关联业务记录</strong>
        <Button
          type="link"
          size="small"
          loading={matches.isFetching}
          onClick={() => void matches.refetch()}
        >
          重新匹配
        </Button>
      </div>
      {matches.isError ? (
        <span role="alert">匹配失败，请重试</span>
      ) : !matches.data ? (
        <span>正在匹配…</span>
      ) : items.length ? (
        <>
          <div className={styles.line}>
            <Select
              className={styles.fill}
              aria-label="选择同号记录"
              placeholder="多个同号记录，请选择"
              options={items.map((m) => ({
                label: m.objectName + " · " + m.title + " #" + m.recordNo,
                value: m.recordId,
              }))}
              value={selected?.recordId}
              onChange={setId}
            />
            <Button
              disabled={!selected}
              loading={link.isPending}
              onClick={() => link.mutate(selected!)}
            >
              确认关联
            </Button>
          </div>
          <span className={styles.muted}>
            关联后，能查看该记录及号码的成员也能看到话单和纪要。
          </span>
        </>
      ) : (
        <span className={styles.muted}>
          未找到同号记录。可先写纪要，稍后从通话记录关联。
        </span>
      )}
      {link.isError && (
        <Alert type="error" title={toApiError(link.error).message} />
      )}
      {phone && !!matches.data?.createTargets.length && (
        <div className={styles.choices}>
          {matches.data.createTargets.map((t) => (
            <Link
              key={t.objectCode + "." + t.fieldKey}
              href={`/workspace/${tenantCode}/objects/${t.objectCode}/new?fromCall=${call.id}`}
              onClick={() =>
                phone.startRecord({
                  objectCode: t.objectCode,
                  fieldKey: t.fieldKey,
                  phone: call.calleePhone!,
                  callId: call.id,
                })
              }
            >
              <PlusOutlined /> 新建{t.objectName} · {t.fieldLabel}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function ScheduleReminder({ tenantCode, call }: Props) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("电话回访");
  const [due, setDue] = useState<Dayjs | null>(null);
  const create = useMutation({
    mutationFn: () =>
      followUpApi.create(tenantCode, {
        objectCode: call.objectCode!,
        recordId: call.recordId!,
        title: title.trim(),
        dueAt: due!.toISOString(),
      }),
    onSuccess: () => {
      void client.invalidateQueries({
        queryKey: followUpQueryKeys.root(tenantCode),
      });
      void client.invalidateQueries({
        queryKey: ["workspace", tenantCode, "records", call.objectCode],
      });
    },
  });
  if (create.isSuccess)
    return (
      <p role="status" className={styles.callNote}>
        已安排 · {create.data.title} ·{" "}
        {dayjs(create.data.dueAt).format("MM-DD HH:mm")}
      </p>
    );
  if (!editing)
    return (
      <Button icon={<CalendarOutlined />} onClick={() => setEditing(true)}>
        安排下次跟进
      </Button>
    );
  return (
    <div className={styles.formSection}>
      <Input
        value={title}
        maxLength={100}
        aria-label="跟进内容"
        onChange={(e) => setTitle(e.target.value)}
        disabled={create.isPending}
      />
      <div className={styles.line}>
        <DatePicker
          showTime={{ format: "HH:mm" }}
          format="YYYY-MM-DD HH:mm"
          placeholder="选择回访时间"
          className={styles.fill}
          value={due}
          onChange={setDue}
          disabled={create.isPending}
          disabledDate={(date) => date.isBefore(dayjs(), "day")}
        />
        <Button
          disabled={!due || !due.isAfter(dayjs()) || !title.trim()}
          loading={create.isPending}
          onClick={() => create.mutate()}
        >
          创建待办
        </Button>
      </div>
      <div className={styles.choices}>
        <Button
          size="small"
          disabled={create.isPending}
          onClick={() => setDue(dayjs().add(1, "hour").startOf("minute"))}
        >
          一小时后
        </Button>
        <Button
          size="small"
          disabled={create.isPending}
          onClick={() => setDue(dayjs().add(1, "day").startOf("day").hour(9))}
        >
          明早九点
        </Button>
      </div>
      {due && !due.isAfter(dayjs()) && (
        <span role="alert">请选择未来的时间</span>
      )}
      {create.isError && (
        <Alert type="error" title={toApiError(create.error).message} />
      )}
    </div>
  );
}
