import { expect, it, vi } from "vitest";
import { summarizeImport } from "./record-import-batches";
import { submitImportJob } from "./record-import-job";
import { importJobApi, type ImportJob } from "./record-import-job-api";
import type { GroupedImportPlan } from "./record-import-groups";

it("stages excluded rows without cell values, keeps ownership and stops before final submit on close", async () => {
  const plan: GroupedImportPlan = {
    batchId: "file",
    matchFields: ["number"],
    rows: [
      {
        rowNumber: 3,
        values: { number: "private" },
        destination: { kind: "skip" },
      },
      {
        rowNumber: 5,
        values: { number: "bad" },
        destination: { kind: "default" },
      },
      {
        rowNumber: 6,
        values: { number: 6 },
        destination: { kind: "member", id: "m" },
      },
      {
        rowNumber: 7,
        values: { number: 7 },
        destination: { kind: "unassigned" },
      },
      ...Array.from({ length: 101 }, (_, i) => ({
        rowNumber: 10 + i,
        values: { number: 10 + i },
        destination: { kind: "pool" as const },
      })),
    ],
  };
  const job: ImportJob = {
    id: "job",
    total: plan.rows.length,
    created: 0,
    skipped: 0,
    failed: 0,
    staged: 0,
    status: "STAGING",
    retryable: false,
    createdAt: "2026-12-27T04:00:00Z",
    updatedAt: "2026-12-27T04:00:00Z",
  };
  const create = vi.spyOn(importJobApi, "create").mockResolvedValue(job);
  const stage = vi.spyOn(importJobApi, "stage").mockResolvedValue(job);
  const submit = vi.spyOn(importJobApi, "control");
  try {
    await submitImportJob({
      scope: { tenantCode: "demo", objectCode: "customer" },
      jobId: job.id,
      publicationNumber: 4,
      mapping: ["number"],
      plan,
      checked: summarizeImport(
        plan.rows.map(({ rowNumber }) => ({
          rowNumber,
          status:
            rowNumber === 3 ? "SKIPPED" : rowNumber === 5 ? "FAILED" : "READY",
        })),
      ),
      onProgress: vi.fn(),
      shouldStop: () => stage.mock.calls.length === 5,
    });
    const batches = stage.mock.calls.map(([, , part]) => part);
    expect(batches.map(({ part, rows }) => [part, rows.length])).toEqual([
      [0, 2],
      [1, 1],
      [2, 1],
      [3, 100],
      [4, 1],
    ]);
    expect(batches[0].rows).toEqual([
      { rowNumber: 3, excluded: "SKIPPED", values: {} },
      { rowNumber: 5, excluded: "FAILED", values: {} },
    ]);
    expect(batches[1].ownerMemberId).toBe("m");
    expect(batches[2].ownerMemberId).toBeNull();
    expect(batches[3].importToPool).toBe(true);
    expect(batches[4].importToPool).toBe(true);
    expect(submit).not.toHaveBeenCalled();
  } finally {
    create.mockRestore();
    stage.mockRestore();
    submit.mockRestore();
  }
});
