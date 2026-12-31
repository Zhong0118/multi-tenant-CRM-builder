"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type {
  PublishedFieldView,
  RecordSummary,
} from "@/features/objects/object-types";
import { useWorkspacePhone } from "./phone-workspace";
import { CallButton } from "./call-button";
import type { CallTarget } from "./call-dialog";
import { telephonyApi, dialable, UNAVAILABLE_REASON } from "./telephony-api";
import { useTelephonyRuntime } from "./use-telephony";

export function useRecordCalling(
  tenantCode: string,
  objectCode: string,
  records: ReadonlyArray<Pick<RecordSummary, "id" | "version">>,
  recordId?: string,
) {
  const runtime = useTelephonyRuntime(tenantCode, objectCode, recordId).data;
  const workspace = useWorkspacePhone();
  const [target, setTarget] = useState<CallTarget | null>(null);
  const fields = new Set(
    runtime?.enabled ? runtime.fields.map((field) => field.fieldKey) : [],
  );
  const counts = useQuery({
    queryKey: [
      "telephony-calls",
      tenantCode,
      "counts",
      objectCode,
      runtime?.mode,
      // A number edit changes which calls count. Keep phone values out of cache keys.
      records.map(({ id, version }) => [id, version]),
    ],
    queryFn: () =>
      telephonyApi.callCounts(
        tenantCode,
        objectCode,
        records.map(({ id }) => id),
      ),
    enabled: !!fields.size && !!records.length,
    retry: false,
  });
  const byField = new Map(
    (counts.isError ? [] : (counts.data ?? [])).map((item) => [
      item.recordId + "." + item.fieldKey,
      item.count,
    ]),
  );
  const disabledReason = runtime?.available
    ? null
    : (UNAVAILABLE_REASON[runtime?.reason ?? ""] ?? "现在不能外呼");

  function renderButton(
    record: RecordSummary,
    field: Pick<PublishedFieldView, "fieldKey" | "label">,
  ) {
    if (!fields.has(field.fieldKey) || !dialable(record.values[field.fieldKey]))
      return null;
    return (
      <CallButton
        count={byField.get(record.id + "." + field.fieldKey)}
        label={`拨打${field.label}`}
        disabledReason={disabledReason}
        onCall={() =>
          (workspace?.open ?? setTarget)({
            objectCode,
            recordId: record.id,
            recordTitle: record.title,
            values: Object.fromEntries(
              [...fields].map((key) => [key, record.values[key]]),
            ),
            fieldKey: field.fieldKey,
          })
        }
      />
    );
  }

  return {
    renderButton,
    runtime,
    dialogProps: { tenantCode, target, onClose: () => setTarget(null) },
  };
}
