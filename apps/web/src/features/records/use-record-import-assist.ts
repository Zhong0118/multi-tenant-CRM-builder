"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ImportAssistPlan } from "@crm/contracts";

import type { RuntimeObjectSchema } from "@/features/objects/object-types";
import { toApiError } from "@/lib/api/api-error";
import type { ParsedCsv } from "./record-csv";
import {
  applyImportAdvice,
  buildImportHeaderEvidence,
  buildImportPreview,
  reviewImportPlan,
  type AdoptChoice,
  type AssistDraft,
  type ImportPreview,
} from "./record-import-assist";
import { requestImportAssist } from "./record-import-assist-api";
import type { ImportFile } from "./record-import-file";
import type { ImportDestination } from "./record-import-groups";
import { APPEND, SKIP } from "./record-import-mapping";

// Byte identity survives renames, sheet changes and reopening the drawer.
const attemptedFiles = new Set<string>();

export interface ImportMappingSnapshot {
  draft: AssistDraft;
  headerRow: number;
  autoHeader: boolean;
  headerLocked: boolean;
  ownerChoices: Map<string, ImportDestination>;
  ownerMemberId?: string;
  importToPool: boolean;
}

type AssistSnapshot = {
  scope: string;
  mapping: ImportMappingSnapshot;
  excluded: number[];
};
type Generated = {
  plan: ImportAssistPlan;
  preview: ImportPreview;
  scope: string;
};

interface ImportAssistOptions {
  tenantCode: string;
  memberKey?: string | null;
  schema: RuntimeObjectSchema;
  timeZone?: string;
  assistEnabled: boolean;
  canChooseOwner: boolean;
  source?: ImportFile;
  sheetName: string;
  parsed?: ParsedCsv;
  fileReady: boolean;
  importStarted: boolean;
  busy: boolean;
  revoked: boolean;
  mapping: ImportMappingSnapshot;
  onStart: () => void;
  onApply: (draft: AssistDraft) => void;
  onRestore: (mapping: ImportMappingSnapshot) => void;
  onRevoke: () => void;
}

export function useRecordImportAssist({
  tenantCode,
  memberKey,
  schema,
  timeZone,
  assistEnabled,
  canChooseOwner,
  source,
  sheetName,
  parsed,
  fileReady,
  importStarted,
  busy,
  revoked,
  mapping,
  onStart,
  onApply,
  onRestore,
  onRevoke,
}: ImportAssistOptions) {
  const { draft, headerRow } = mapping;
  const [evidence, setEvidence] = useState<{
    parsed: ParsedCsv;
    hashes: string[];
  }>();
  const [fileKey, setFileKey] = useState("");
  const [excluded, setExcluded] = useState<number[]>([]);
  const [adoptedColumns, setAdoptedColumns] = useState<string[]>([]);
  const [generated, setGenerated] = useState<Generated>();
  // Which columns AI set, and to what — kept after later hand edits so the
  // status column still tells AI picks from rule matches.
  const [aiMapped, setAiMapped] = useState<{
    scope: string;
    keys: Record<number, string>;
  }>();
  const [snapshot, setSnapshot] = useState<AssistSnapshot>();
  const [draftChanged, setDraftChanged] = useState(false);
  const [started, setStarted] = useState<number>();
  const [elapsed, setElapsed] = useState(0);
  const [aiNotice, setAiNotice] = useState("");
  const [featureDenied, setFeatureDenied] = useState(false);
  const assistScope = JSON.stringify([
    tenantCode,
    memberKey,
    schema.object.code,
    schema.publication.number,
    schema.fields,
    schema.queryFieldKeys,
    assistEnabled,
    canChooseOwner,
  ]);
  const controller = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      if (controller.current) {
        controller.current.abort();
        controller.current = null;
        setStarted(undefined);
      }
    },
    [assistScope],
  );
  useEffect(() => {
    if (started === undefined) return;
    const timer = setInterval(
      () => setElapsed(Math.floor((Date.now() - started) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, [started]);
  useEffect(() => {
    if (!source || !parsed || !assistEnabled) return;
    let active = true;
    void buildImportHeaderEvidence(source, sheetName, headerRow)
      .then((hashes) => {
        if (active) setEvidence({ parsed, hashes });
      })
      .catch(() => {
        if (active) setEvidence(undefined);
      });
    return () => {
      active = false;
    };
  }, [source, sheetName, headerRow, parsed, assistEnabled]);
  const preview = useMemo(
    () =>
      source &&
      assistEnabled &&
      !featureDenied &&
      !revoked &&
      fileReady &&
      !importStarted &&
      evidence &&
      evidence.parsed === parsed
        ? buildImportPreview({
            headerEvidence: evidence.hashes,
            file: source,
            sheet: sheetName,
            headerRow,
            fields: schema.fields,
            draft,
            excluded,
            admin: canChooseOwner,
          })
        : undefined,
    [
      source,
      assistEnabled,
      featureDenied,
      revoked,
      fileReady,
      importStarted,
      evidence,
      sheetName,
      headerRow,
      parsed,
      schema.fields,
      draft,
      excluded,
      canChooseOwner,
    ],
  );
  const attempted = attemptedFiles.has(fileKey);
  const current =
    generated?.scope === assistScope && assistEnabled && !importStarted
      ? generated
      : undefined;
  // Once rows are in, the AI plan can no longer be acted on, but the status
  // column still says where each mapping came from.
  const origin =
    generated?.scope === assistScope && assistEnabled ? generated : undefined;
  function markAi(next: AssistDraft, plan: ImportAssistPlan, merge: boolean) {
    const keys: Record<number, string> = {};
    for (const advice of plan.columns) {
      const target = advice.target;
      if (target.mode === "skip") continue;
      const index = Number(advice.col.slice(1)) - 1;
      const key =
        target.mode === "append" ? APPEND + target.field : target.field;
      if (next.mapping[index] === key) keys[index] = key;
    }
    setAiMapped((previous) => ({
      scope: assistScope,
      keys:
        merge && previous?.scope === assistScope
          ? { ...previous.keys, ...keys }
          : keys,
    }));
  }
  async function generate() {
    if (
      !source ||
      !preview?.needed ||
      !fileKey ||
      attemptedFiles.has(fileKey) ||
      busy ||
      !assistEnabled ||
      featureDenied ||
      revoked ||
      importStarted
    )
      return;
    attemptedFiles.add(fileKey);
    try {
      sessionStorage.setItem("crm.importAssist." + fileKey, "1");
    } catch {
      /* The in-memory reservation still covers this page. */
    }
    const abort = new AbortController();
    controller.current = abort;
    const before = { scope: assistScope, mapping, excluded };
    setAdoptedColumns([]);
    setAiNotice("");
    setElapsed(0);
    setStarted(Date.now());
    onStart();
    try {
      const response = await requestImportAssist(
        tenantCode,
        schema.object.code,
        preview.request,
        abort.signal,
      );
      if (abort.signal.aborted || controller.current !== abort) return;
      const plan = reviewImportPlan(
        response,
        preview,
        source,
        sheetName,
        schema.fields,
        timeZone,
      );
      setGenerated({ plan, preview, scope: assistScope });
      setSnapshot(before);
      setDraftChanged(false);
      const next = applyImportAdvice(
        draft,
        preview,
        plan,
        schema.fields,
        undefined,
        schema.queryFieldKeys,
      );
      markAi(next, plan, false);
      onApply(next);
    } catch (e) {
      if (abort.signal.aborted || controller.current !== abort) return;
      const error = toApiError(e);
      if (error.code === "AI_PROVIDER_TIMEOUT") {
        attemptedFiles.delete(fileKey);
        try {
          sessionStorage.removeItem("crm.importAssist." + fileKey);
        } catch {
          /* In-memory tracking still allows a manual retry. */
        }
        setAiNotice("AI 这次没来得及给出建议，可以手动对照或再试一次");
        return;
      }
      if (error.status === 403) {
        if (
          ["OBJECT_ACTION_FORBIDDEN", "WORKSPACE_FORBIDDEN"].includes(
            error.code,
          )
        )
          onRevoke();
        else setFeatureDenied(true);
      }
      setAiNotice(error.message + " 手动对照已保留");
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setStarted(undefined);
      }
    }
  }
  function adopt(choice?: AdoptChoice) {
    if (!current || !source || busy || revoked || importStarted) return;
    if (choice && !choice.value)
      setAdoptedColumns((cols) => [...cols, choice.column]);
    const next = applyImportAdvice(
      draft,
      current.preview,
      current.plan,
      schema.fields,
      choice,
      schema.queryFieldKeys,
    );
    markAi(next, current.plan, true);
    onApply(next);
  }

  function restore() {
    if (
      !snapshot ||
      snapshot.scope !== assistScope ||
      !source ||
      busy ||
      importStarted
    )
      return;
    onRestore(snapshot.mapping);
    setExcluded(snapshot.excluded);
    setSnapshot(undefined);
    setGenerated(undefined);
    setAiMapped(undefined);
    setAiNotice("已恢复到 AI 之前的对照");
  }

  function selectFile(identity: string) {
    const attemptKey = JSON.stringify([tenantCode, memberKey, identity]);
    try {
      if (sessionStorage.getItem("crm.importAssist." + attemptKey))
        attemptedFiles.add(attemptKey);
    } catch {
      /* Storage can be disabled in an embedded browser. */
    }
    setFileKey(attemptKey);
  }

  function cancelAssist(message = "") {
    controller.current?.abort();
    controller.current = null;
    setStarted(undefined);
    setAiNotice(message);
  }
  function draftEdited() {
    if (controller.current) cancelAssist("草稿已更改，请手动核对");
    if (snapshot) setDraftChanged(true);
    setGenerated(undefined);
  }
  function newSelection() {
    cancelAssist();
    setAiMapped(undefined);
    setSnapshot(undefined);
    setDraftChanged(false);
    setExcluded([]);
    setGenerated(undefined);
  }

  function columnAdvice(index: number) {
    const col = "C" + (index + 1);
    const advice = current?.plan.columns.find((entry) => entry.col === col);
    const adopted = adoptedColumns.includes(col);
    const needsReview = advice?.confidence === "review" && !adopted;
    const fromAi =
      origin?.plan.columns.some(
        (entry) =>
          entry.col === col && (entry.confidence !== "review" || adopted),
      ) ||
      (aiMapped?.scope === assistScope &&
        draft.mapping[index] !== SKIP &&
        aiMapped.keys[index] === draft.mapping[index]);
    return { advice, needsReview, fromAi };
  }

  function excludeColumn(index: number, exclude: boolean) {
    setExcluded((previous) =>
      exclude
        ? [...previous, index]
        : previous.filter((value) => value !== index),
    );
  }

  return {
    fileKey,
    selectFile,
    newSelection,
    draftEdited,
    preview,
    current,
    attempted,
    excluded,
    excludeColumn,
    columnAdvice,
    pending: started !== undefined,
    isPending: () => controller.current !== null,
    elapsed,
    notice: aiNotice,
    canRestore: snapshot?.scope === assistScope,
    draftChanged,
    generate,
    cancel: cancelAssist,
    adopt,
    restore,
  };
}
