"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Form, Modal, Select, Space } from "antd";
import { useEffect, useState } from "react";

import type {
  PublishedFieldView,
  RecordSummary,
  RuntimeObjectSchema,
} from "@/features/objects/object-types";
import { toApiError } from "@/lib/api/api-error";

import {
  AttachmentFormField,
  type PendingFile,
} from "../attachments/attachment-form-field";
import {
  type AttachmentItem,
  attachmentUrl,
  refreshAttachments,
  uploadFieldFiles,
} from "../attachments/attachment-field-api";
import { DynamicField, type DynamicFieldMember } from "./dynamic-field";
import { recordApi as defaultRecordApi, type RecordApi } from "./record-api";

import { recordFields } from "./record-access";
import styles from "./records.module.css";
import { memberSelectOptions } from "@/components/identity/member-identity";

export interface RecordFormProps {
  tenantCode: string;
  schema: RuntimeObjectSchema;
  record?: RecordSummary;
  prefill?: { fieldKey: string; value: string };
  attachments?: AttachmentItem[];
  members?: DynamicFieldMember[];
  canChooseOwner?: boolean;
  saveBlocked?: boolean;
  api?: RecordApi;
  onSaved: (record: RecordSummary) => void | Promise<void>;
  onCancel?: () => void;
  /** What leaving the owner empty means on this table, when it differs from "unassigned". */
  ownerHint?: string;
  /** Told whether the form holds changes that are not saved yet. */
  onDirtyChange?: (dirty: boolean) => void;
}

/**
 * Builds a record from the published schema. Payloads include EDIT fields and,
 * during creation only, CREATE_ONLY fields. Read-only or hidden values are
 * never submitted.
 *
 * A failed save keeps every entered value. A version conflict is surfaced with
 * an explicit reload rather than overwriting whoever saved first.
 */
export function RecordForm({
  tenantCode,
  schema,
  record,
  prefill,
  attachments,
  members = [],
  canChooseOwner = false,
  saveBlocked = false,
  api = defaultRecordApi,
  onSaved,
  onCancel,
  ownerHint,
  onDirtyChange,
}: RecordFormProps) {
  const client = useQueryClient();
  const [pending, setPending] = useState<PendingFile[]>([]);
  const [partial, setPartial] = useState<{
    saved: RecordSummary;
    error: string;
  }>();
  const fields = recordFields(schema, record);
  const editable = fields.filter(
    (field) =>
      field.type !== "ATTACHMENT" &&
      (field.access === "EDIT" || (!record && field.access === "CREATE_ONLY")),
  );
  const [values, setValues] = useState<Record<string, unknown>>(() => ({
    ...initialValues(schema, record),
    ...(!record && prefill ? { [prefill.fieldKey]: prefill.value } : {}),
  }));
  const [owner, setOwner] = useState<string | undefined>(
    record?.ownerMemberId ?? undefined,
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState<string>();
  const [conflicted, setConflicted] = useState(false);
  const [refreshWarning, setRefreshWarning] = useState(false);
  const [committed, setCommitted] = useState(false);
  const mode = record ? "UPDATE" : "CREATE";
  const objectCode = schema.object.code;
  const canSave = record
    ? schema.actions.canUpdate && (record.canEditFields ?? true)
    : schema.actions.canCreate;

  async function finish(saved: RecordSummary) {
    setPartial(undefined);
    try {
      await onSaved(saved);
    } catch {
      setRefreshWarning(true);
    }
  }
  const uploads = useMutation({
    mutationFn: async (saved: RecordSummary) => {
      const base = attachmentUrl(tenantCode, objectCode, saved.id);
      for (const entry of pending) {
        await uploadFieldFiles(
          base,
          entry.fieldId,
          [entry.file],
          entry.formats,
          1,
          entry.replaceId,
        );
        setPending((current) => current.filter((item) => item !== entry));
      }
    },
    onSuccess: (_, saved) => finish(saved),
    onError: (error, saved) => setPartial({ saved, error: error.message }),
    onSettled: (_result, _error, saved) =>
      refreshAttachments(client, tenantCode, objectCode, saved.id),
  });

  const save = useMutation({
    mutationFn: () =>
      record
        ? api.update(tenantCode, objectCode, record.id, {
            version: record.version,
            values: payload(editable, values),
            ...(canChooseOwner ? { ownerMemberId: owner ?? null } : {}),
          })
        : api.create(tenantCode, objectCode, {
            values: payload(editable, values),
            ...(canChooseOwner && owner ? { ownerMemberId: owner } : {}),
          }),
    onSuccess: async (saved) => {
      setCommitted(true);
      setSummary(undefined);
      setConflicted(false);
      if (pending.length) uploads.mutate(saved);
      else await finish(saved);
    },
    onError: (caught) => {
      const apiError = toApiError(caught);
      const conflict =
        apiError.code === "RECORD_VERSION_CONFLICT" || apiError.status === 409;
      const errors = Object.fromEntries(
        Object.entries(apiError.fieldErrors).map(([key, messages]) => [
          key,
          messages.join("；"),
        ]),
      );
      const marked = fields.filter((field) => errors[field.fieldKey]);
      setConflicted(conflict);
      setFieldErrors(errors);
      if (!conflict && marked.length > 0) {
        // The reasons sit under each field; up here only say which ones, so
        // a long form can be scanned without a request id to decode.
        setSummary(
          `有 ${marked.length} 个字段需要修改：${marked
            .map((field) => field.label)
            .join("、")}。原因已标在字段下方。`,
        );
        focusField(marked[0].fieldKey);
      } else
        setSummary(`${apiError.message}（请求编号：${apiError.requestId}）`);
    },
  });

  const [modal, modalHolder] = Modal.useModal();
  const [pristine] = useState(() =>
    JSON.stringify({
      values: initialValues(schema, record),
      owner: record?.ownerMemberId ?? undefined,
    }),
  );
  // An ordinary update can finish after its editor closes. Creation navigates
  // on success, and staged files need this form for upload and retry.
  const cancelDisabled =
    uploads.isPending || (save.isPending && (!record || pending.length > 0));
  const valuesChanged = JSON.stringify({ values, owner }) !== pristine;
  const dirty =
    !committed && !save.isPending && (pending.length > 0 || valuesChanged);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // Reloading or closing the tab with unsaved edits asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function cancel() {
    if (!onCancel) return;
    if (!dirty) return onCancel();
    void modal.confirm({
      title: "放弃未保存的修改？",
      content: "刚才的修改还没有保存，离开后会丢失。",
      okText: "放弃修改",
      okButtonProps: { danger: true },
      autoFocusButton: "cancel",
      cancelText: "继续编辑",
      onOk: onCancel,
    });
  }

  function focusField(fieldKey: string) {
    const control = document.getElementById(`dynamic-field-${fieldKey}`);
    control?.scrollIntoView?.({ block: "center" });
    control?.focus({ preventScroll: true });
  }

  function submit() {
    if (!canSave || saveBlocked || committed || save.isPending) return;
    const missing = editable.filter(
      (field) => field.required && isEmpty(values[field.fieldKey]),
    );
    if (missing.length > 0) {
      setFieldErrors(
        Object.fromEntries(
          missing.map((field) => [field.fieldKey, `请填写${field.label}。`]),
        ),
      );
      // Each field says what it needs; focus goes to the first one.
      setSummary(undefined);
      focusField(missing[0].fieldKey);
      return;
    }
    setFieldErrors({});
    setSummary(undefined);
    // A teammate may be allowed to edit only this column. Don't send an
    // empty JSON patch or advance the record version for a file-only edit.
    if (record && pending.length && !valuesChanged) {
      setCommitted(true);
      uploads.mutate(record);
      return;
    }
    save.mutate();
  }

  return (
    <div className={styles.form}>
      {refreshWarning ? (
        <Alert
          type="warning"
          showIcon
          title="记录已保存，但刷新暂时失败。请重新载入查看最新记录，不要重复提交。"
        />
      ) : null}
      {summary ? (
        <Alert
          type="error"
          showIcon
          title={summary}
          action={
            conflicted ? (
              <Button size="small" onClick={() => window.location.reload()}>
                重新载入记录
              </Button>
            ) : undefined
          }
        />
      ) : null}

      <Form component={false} layout="vertical">
        <div className={styles.formGrid}>
          {fields.map((field) =>
            field.type === "ATTACHMENT" ? (
              <AttachmentFormField
                key={field.id}
                field={field}
                items={
                  attachments?.filter((item) => item.fieldId === field.id) ??
                  record?.attachmentFields?.[field.fieldKey] ??
                  []
                }
                pending={pending}
                onChange={setPending}
                disabled={
                  !canSave ||
                  save.isPending ||
                  committed ||
                  !schema.actions.canUpdate
                }
              />
            ) : (
              <DynamicField
                mode={mode}
                key={field.id}
                field={field}
                value={values[field.fieldKey] ?? null}
                members={members}
                error={fieldErrors[field.fieldKey]}
                disabled={!canSave || save.isPending || committed}
                onChange={(next) =>
                  setValues((current) => ({
                    ...current,
                    [field.fieldKey]: next,
                  }))
                }
              />
            ),
          )}

          {canChooseOwner ? (
            <Form.Item label="负责人" htmlFor="record-owner" extra={ownerHint}>
              <Select
                id="record-owner"
                placeholder="暂不指定"
                disabled={!canSave || save.isPending || committed}
                allowClear
                showSearch
                optionFilterProp="searchText"
                value={owner}
                onChange={(next?: string) => setOwner(next)}
                options={memberSelectOptions(members, { selected: owner })}
              />
            </Form.Item>
          ) : null}
        </div>
      </Form>

      {partial ? (
        <Alert
          type="warning"
          showIcon
          title="记录已保存，仍有附件未上传"
          description={partial.error}
          action={
            <Space>
              <Button
                loading={uploads.isPending}
                onClick={() => uploads.mutate(partial.saved)}
              >
                重试剩余附件
              </Button>
              <Button
                disabled={uploads.isPending}
                onClick={() => void finish(partial.saved)}
              >
                查看已保存的记录
              </Button>
            </Space>
          }
        />
      ) : (
        <Space>
          <Button
            type="primary"
            loading={save.isPending || uploads.isPending}
            disabled={!canSave || saveBlocked || committed}
            onClick={submit}
          >
            {mode === "CREATE" ? "创建记录" : "保存修改"}
          </Button>
          {onCancel ? (
            <Button disabled={cancelDisabled} onClick={cancel}>
              取消
            </Button>
          ) : null}
        </Space>
      )}
      {modalHolder}
    </div>
  );
}

function initialValues(
  schema: RuntimeObjectSchema,
  record?: RecordSummary,
): Record<string, unknown> {
  if (record) return { ...record.values };
  return Object.fromEntries(
    schema.fields
      .filter(
        (field) =>
          (field.access === "EDIT" || field.access === "CREATE_ONLY") &&
          field.defaultValue !== null,
      )
      .map((field) => [field.fieldKey, field.defaultValue]),
  );
}

/**
 * An untouched optional field is omitted rather than sent as null: on update a
 * missing key means "leave as it was", while an explicit null clears the value.
 */
function payload(
  editable: PublishedFieldView[],
  values: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    editable
      .filter((field) => values[field.fieldKey] !== undefined)
      .map((field) => [field.fieldKey, values[field.fieldKey]]),
  );
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  return Array.isArray(value) && value.length === 0;
}
