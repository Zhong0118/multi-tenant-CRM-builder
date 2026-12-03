import type { components } from "@crm/contracts";
import { browserApiOrigin } from "@/lib/api/api-origin";
import { toApiError } from "@/lib/api/api-error";

type Schemas = components["schemas"];
export type FileItem = Schemas["FileItemDto"];
export type FileDetail = Schemas["FileDetailDto"];
export type FilePage = Schemas["FilesPageDto"];
export type Scope = FileItem["scope"];
export const scopeLabel = {
  COMPANY: "公司资料",
  OBJECT: "业务表资料",
  RECORD: "客户附件",
  PERSONAL: "我的资料",
} satisfies Record<Scope, string>;
export const statusLabel = {
  DRAFT: "草稿",
  PUBLISHED: "已发布",
  WITHDRAWN: "已撤回",
};
export const parseLabel = {
  PENDING: "待解析",
  UNSUPPORTED: "暂不解析",
  PROCESSING: "解析中",
  READY: "已解析",
  FAILED: "解析失败",
};
export const accept = ".pdf,.png,.jpg,.jpeg,.txt,.md,.csv,.docx,.xlsx";
export type ObjectOption = { code: string; name: string };
export const filesUrl = (tenant: string) =>
  `${browserApiOrigin()}/api/v1/workspaces/${encodeURIComponent(tenant)}/files`;
export async function fileRequest(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, credentials: "include" });
  if (!response.ok)
    throw new Error(
      toApiError(await response.json().catch(() => null), response.status)
        .message,
    );
  return response;
}
export async function fetchFiles<T extends FileDetail | FilePage>(
  url: string,
): Promise<T> {
  return (await fileRequest(url)).json() as Promise<T>;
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
