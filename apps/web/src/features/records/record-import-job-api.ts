import type { components } from "@crm/contracts";
import { dataOrThrow } from "@/features/objects/object-api";
import { browserApiClient } from "@/lib/api/browser-client";

type Schemas = components["schemas"];
export type ImportJob = Schemas["ImportJobDto"];
export type JobPart = Schemas["ImportJobPartDto"];
export type JobAction = Schemas["ImportJobControlDto"]["action"];
export type JobScope = { tenantCode: string; objectCode: string };

const jobs =
  "/api/v1/workspaces/{tenantCode}/objects/{objectCode}/records/import-jobs";

export const importJobApi = {
  async list(path: JobScope, signal: AbortSignal) {
    return dataOrThrow(
      await browserApiClient.GET(jobs, { params: { path }, signal }),
    );
  },
  async create(path: JobScope, body: Schemas["CreateImportJobDto"]) {
    return dataOrThrow(
      await browserApiClient.POST(jobs, { params: { path }, body }),
    );
  },
  async stage(scope: JobScope, jobId: string, body: JobPart) {
    return dataOrThrow(
      await browserApiClient.POST(`${jobs}/{jobId}/parts`, {
        params: { path: { ...scope, jobId } },
        body,
      }),
    );
  },
  async control(scope: JobScope, jobId: string, action: JobAction) {
    return dataOrThrow(
      await browserApiClient.POST(`${jobs}/{jobId}/control`, {
        params: { path: { ...scope, jobId } },
        body: { action },
      }),
    );
  },
  async results(scope: JobScope, jobId: string, signal: AbortSignal) {
    return dataOrThrow(
      await browserApiClient.GET(`${jobs}/{jobId}/results`, {
        params: { path: { ...scope, jobId } },
        signal,
      }),
    );
  },
};
