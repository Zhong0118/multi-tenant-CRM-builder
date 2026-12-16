import type { QueryClient } from "@tanstack/react-query";
import type { components } from "@crm/contracts";
import { browserApiOrigin } from "@/lib/api/api-origin";
import {
  accept,
  fileRequest,
  filesUrl,
  uploadBody,
} from "@/features/files/files-api";

export type AttachmentItem = components["schemas"]["AttachmentDto"];

export function attachmentUrl(
  tenantCode: string,
  objectCode: string,
  recordId: string,
) {
  return `${browserApiOrigin()}/api/v1/workspaces/${encodeURIComponent(tenantCode)}/objects/${encodeURIComponent(objectCode)}/records/${encodeURIComponent(recordId)}/attachments`;
}

export function attachmentQuery(
  tenantCode: string,
  objectCode: string,
  recordId: string,
) {
  return {
    queryKey: ["attachments", tenantCode, objectCode, recordId],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const response = await fileRequest(
        attachmentUrl(tenantCode, objectCode, recordId),
        { signal, cache: "no-store" },
      );
      return (await response.json()) as AttachmentItem[];
    },
  };
}

export function refreshAttachments(
  client: QueryClient,
  tenantCode: string,
  objectCode: string,
  recordId: string,
) {
  return Promise.all(
    [
      ["workspace", tenantCode, "records", objectCode],
      ["attachments", tenantCode, objectCode, recordId],
      ["workspace-files", tenantCode],
    ].map((queryKey) => client.invalidateQueries({ queryKey })),
  );
}

export const imageFormats = ".png,.jpg,.jpeg,.webp";
export const fileFormats = accept;

// Attachments uploaded before thumbnail support are validated on assignment.
export function isImageCandidate(item: AttachmentItem) {
  return (
    item.isImage ||
    imageFormats
      .split(",")
      .some((ext) => item.filename.toLowerCase().endsWith(ext))
  );
}

export function assignRecordAttachment(
  base: string,
  attachmentId: string,
  fieldId: string,
) {
  return fileRequest(`${base}/${attachmentId}/field`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fieldId,
    } satisfies components["schemas"]["AttachmentFieldDto"]),
  });
}

export function copyToRecord(
  tenantCode: string,
  fileId: string,
  input: components["schemas"]["CopyToRecordDto"],
) {
  return fileRequest(`${filesUrl(tenantCode)}/${fileId}/copy-to-record`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function validateFieldFiles(
  files: File[],
  formats: string,
  remaining: number,
) {
  if (files.length > remaining) {
    throw new Error(`当前还可添加 ${remaining} 个附件，请重新选择。`);
  }
  for (const file of files) {
    if (!file.size || file.size > 5 * 1024 * 1024) {
      throw new Error(`${file.name} 不能为空且不能超过 5 MB。`);
    }
    if (
      !formats.split(",").some((ext) => file.name.toLowerCase().endsWith(ext))
    ) {
      throw new Error(`${file.name} 的格式不受支持。`);
    }
  }
}

export async function uploadFieldFiles(
  base: string,
  fieldId: string,
  files: File[],
  formats: string,
  remaining: number,
  replaceId?: string,
) {
  validateFieldFiles(files, formats, replaceId ? 1 : remaining);
  const params = new URLSearchParams({ fieldId });
  if (replaceId) params.set("replaceId", replaceId);
  // One atomic write per file. Stop on failure and clearly report partial completion.
  for (const [index, file] of files.entries()) {
    try {
      await fileRequest(`${base}?${params}`, {
        method: "POST",
        body: uploadBody(file),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "上传失败";
      throw new Error(
        `${index ? `已上传 ${index} 个，` : ""}${file.name} 上传失败，${reason}`,
      );
    }
  }
}

export function reorderFieldFiles(
  base: string,
  fieldId: string,
  items: AttachmentItem[],
  from: number,
  to: number,
) {
  const ids = items.map((item) => item.id);
  ids.splice(to, 0, ...ids.splice(from, 1));
  return fileRequest(`${base}/order`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fieldId, ids }),
  });
}
