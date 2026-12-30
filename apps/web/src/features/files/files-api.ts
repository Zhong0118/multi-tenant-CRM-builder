import { skipToken } from "@tanstack/react-query";
import type { components } from "@crm/contracts";
import { browserApiOrigin } from "@/lib/api/api-origin";
import { toApiError } from "@/lib/api/api-error";

type Schemas = components["schemas"];
export type FileItem = Schemas["FileItemDto"];
export type FileSearchHit = NonNullable<FileItem["searchHit"]>;
export type FileDetail = Schemas["FileDetailDto"];
export type FileText = Schemas["FileTextDto"];
export type FileVersion = Schemas["FileVersionDto"];
export type Library = NonNullable<FileVersion["knowledge"]>["library"];
export type FilePage = Schemas["FilesPageDto"];
export type SemanticConfig = Schemas["FileSemanticConfigDto"];
export type SemanticMode = NonNullable<Schemas["FileSemanticQueryDto"]["mode"]>;
export type SemanticStatus = Schemas["FileSemanticStatusDto"];
export type OcrStatus = Schemas["FileOcrStatusDto"];
export type Scope = FileItem["scope"];
export const scopeLabel = {
  COMPANY: "公司资料",
  OBJECT: "业务表资料",
  RECORD: "记录附件",
  PERSONAL: "我的资料",
} satisfies Record<Scope, string>;
export const statusLabel = {
  DRAFT: "草稿",
  PUBLISHED: "已发布",
  WITHDRAWN: "已撤回",
};
export const parseLabel = {
  PENDING: "未解析",
  UNSUPPORTED: "暂不解析",
  PROCESSING: "解析中",
  READY: "已解析",
  FAILED: "解析失败",
};
export function parseState(version: FileVersion) {
  return version.parseQueued ? "解析中" : parseLabel[version.parseStatus];
}
export const accept =
  ".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,.docx,.xlsx,.pptx";
export type ObjectOption = { code: string; name: string };
export const filesUrl = (tenant: string) =>
  `${browserApiOrigin()}/api/v1/workspaces/${encodeURIComponent(tenant)}/files`;

export function fileDownloadUrl(
  base: string,
  id: string,
  versionId: string,
  library?: Library,
) {
  return (
    base +
    "/" +
    id +
    "/download?versionId=" +
    versionId +
    (library ? "&library=" + library : "")
  );
}

// Access to versions, search excerpts and record attachments can change independently.
export const fileQueryOptions = {
  gcTime: 0,
  staleTime: 0,
  refetchOnWindowFocus: "always",
  retry: false,
} as const;

export function fileTextQuery(
  key: string[],
  base: string,
  id: string,
  versionId?: string,
  library?: Library,
) {
  return {
    ...fileQueryOptions,
    queryKey: [...key, "text", id, versionId, library],
    queryFn: versionId
      ? ({ signal }: { signal: AbortSignal }) =>
          fetchFiles<FileText>(
            `${base}/${id}/versions/${versionId}/text` +
              (library ? "?library=" + library : ""),
            signal,
          ).catch(unavailableOnRevocation)
      : skipToken,
  } as const;
}
export async function fileRequest(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, credentials: "include" });
  if (!response.ok) {
    const error = toApiError(
      await response.json().catch(() => null),
      response.status,
    );
    throw Object.assign(new Error(error.message), { status: response.status });
  }
  return response;
}
export function fileAccessLost(error: unknown) {
  return (
    error instanceof Error &&
    "status" in error &&
    [401, 403, 404].includes(Number(error.status))
  );
}
// On failed refetch React Query keeps the previous data. A permission loss
// must replace cached content, even while a list or drawer is still mounted.
export function unavailableOnRevocation(error: unknown) {
  if (fileAccessLost(error)) return null;
  throw error;
}
export async function fetchFiles<
  T extends FileDetail | FilePage | FileText | SemanticStatus | OcrStatus,
>(url: string, signal: AbortSignal): Promise<T> {
  return (
    await fileRequest(url, { signal, cache: "no-store" })
  ).json() as Promise<T>;
}
export async function downloadFile(url: string, filename: string) {
  const response = await fileRequest(url);
  const blobUrl = URL.createObjectURL(await response.blob());
  try {
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = filename;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  }
}

export function uploadSizeError(file: File) {
  if (file.size === 0) return "文件不能为空";
  if (file.size > 20 * 1024 * 1024) return "文件大小不能超过 20 MB";
}

export function uploadBody(file: File, fields: Record<string, string> = {}) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  body.set("file", file);
  return body;
}
