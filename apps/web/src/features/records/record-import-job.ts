import type { RecordImportResult } from "./record-api";
import { nextImportRows } from "./record-import-batches";
import {
  groupImportRows,
  type GroupedImportPlan,
} from "./record-import-groups";
import {
  importJobApi,
  type JobScope,
  type JobPart,
} from "./record-import-job-api";

function* parts(
  plan: GroupedImportPlan,
  checked: RecordImportResult,
): Generator<JobPart> {
  const { groups, known } = groupImportRows({ plan, checked });
  // Preserve source row numbers in the report without staging rejected cell data.
  const excluded = Array.from(known.values(), ({ rowNumber, status }) => ({
    rowNumber,
    values: {},
    excluded: status === "FAILED" ? ("FAILED" as const) : ("SKIPPED" as const),
  }));
  let part = 0;
  for (let i = 0; i < excluded.length; i += 100) {
    yield { part: part++, rows: excluded.slice(i, i + 100) };
  }
  for (const input of groups.values()) {
    for (let i = 0; i < input.rows.length;) {
      const rows = nextImportRows(input, i);
      if (!rows.length) throw new Error("已检查的行超出暂存大小限制");
      yield {
        part: part++,
        rows,
        ...(input.ownerMemberId !== undefined
          ? { ownerMemberId: input.ownerMemberId }
          : {}),
        ...(input.importToPool ? { importToPool: true } : {}),
      };
      i += rows.length;
    }
  }
}

export async function submitImportJob({
  scope,
  jobId,
  plan,
  checked,
  mapping,
  publicationNumber,
  shouldStop,
  onProgress,
}: {
  scope: JobScope;
  jobId: string;
  plan: GroupedImportPlan;
  checked: RecordImportResult;
  mapping: string[];
  publicationNumber: number;
  shouldStop: () => boolean;
  onProgress: (staged: number) => void;
}) {
  const job = await importJobApi.create(scope, {
    jobId,
    batchId: plan.batchId,
    total: plan.rows.length,
    mapping,
    publicationNumber,
    matchFields: plan.matchFields,
  });
  if (shouldStop()) return;
  // A lost submit response can leave this exact attempt already running.
  if (job.status !== "STAGING") return job;
  onProgress(job.staged);
  let offset = 0;
  for (const part of parts(plan, checked)) {
    offset += part.rows.length;
    if (offset <= job.staged) continue;
    const staged = await importJobApi.stage(scope, job.id, part);
    if (shouldStop()) return;
    onProgress(staged.staged);
  }
  return importJobApi.control(scope, job.id, "submit");
}
