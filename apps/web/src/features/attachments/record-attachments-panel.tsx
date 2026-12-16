"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Empty, Popconfirm, Upload } from "antd";
import { PaperClipOutlined, UploadOutlined } from "@ant-design/icons";
import {
  fileRequest,
  downloadFile,
  uploadBody,
} from "@/features/files/files-api";
import {
  attachmentUrl,
  attachmentQuery,
  refreshAttachments,
  fileFormats,
} from "./attachment-field-api";
import { AttachmentImagePreview } from "./attachment-image-preview";
import type { PublishedFieldView } from "@/features/objects/object-types";
import styles from "./attachments.module.css";

export function RecordAttachmentsPanel({
  tenantCode,
  objectCode,
  recordId,
  recordTitle,
  canUpdate,
  fields = [],
  canEditFields,
}: {
  tenantCode: string;
  objectCode: string;
  recordId: string;
  recordTitle: string;
  canUpdate: boolean;
  fields?: PublishedFieldView[];
  canEditFields?: boolean;
}) {
  const base = attachmentUrl(tenantCode, objectCode, recordId);
  const client = useQueryClient();
  const [error, setError] = useState<string>();
  const [previewId, setPreviewId] = useState<string>();
  const query = useQuery(attachmentQuery(tenantCode, objectCode, recordId));
  const mutation = useMutation({
    mutationFn: (input: { file: File } | { remove: string }) =>
      "remove" in input
        ? fileRequest(base + "/" + input.remove, { method: "DELETE" })
        : fileRequest(base, { method: "POST", body: uploadBody(input.file) }),
    onSuccess: () => setError(undefined),
    onError: (e: Error) => setError(e.message),
    onSettled: () =>
      refreshAttachments(client, tenantCode, objectCode, recordId),
  });
  const preview =
    !query.isError && query.data?.find((item) => item.id === previewId);
  const images = preview
    ? query.data!.filter(
        (item) => item.fieldId === preview.fieldId && item.isImage,
      )
    : [];
  return (
    <section className={styles.panel} aria-label="记录附件">
      <header className={styles.heading}>
        <h2>
          <PaperClipOutlined /> 附件
        </h2>
        {canUpdate && (
          <Upload
            showUploadList={false}
            accept={fileFormats}
            beforeUpload={(file) => {
              if (file.size === 0 || file.size > 5 * 1024 * 1024) {
                setError("单个文件需大于 0 且不超过 5 MB");
                return false;
              }
              mutation.mutate({ file });
              return false;
            }}
          >
            <Button icon={<UploadOutlined />} loading={mutation.isPending}>
              上传附件
            </Button>
          </Upload>
        )}
      </header>
      <p className={styles.hint}>
        每条记录最多 10 个文件，单个不超过 5 MB，合计不超过 25 MB。
        {fields.length
          ? "在对应字段上传可限定查看权限。此处上传的普通附件对能查看记录的成员开放。"
          : "附件随记录权限开放。"}
      </p>
      {error && (
        <Alert
          type="error"
          title={error}
          closable
          onClose={() => setError(undefined)}
        />
      )}
      {query.isError && (
        <Alert
          type="error"
          title="附件加载失败"
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      )}
      {query.isLoading ? (
        <p>加载附件…</p>
      ) : query.data?.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无附件" />
      ) : null}
      <ul className={styles.list}>
        {!query.isError &&
          query.data?.map((item) => {
            const field = fields.find((field) => field.id === item.fieldId);
            if (item.fieldId && !field) return null;
            const writable = field
              ? canEditFields && field.access === "EDIT"
              : canUpdate;
            return (
              <li key={item.id}>
                <div>
                  <Button
                    type="link"
                    className={styles.filename}
                    onClick={() =>
                      item.isImage
                        ? setPreviewId(item.id)
                        : void downloadFile(
                            base + "/" + item.id,
                            item.filename,
                          ).catch((error: Error) => setError(error.message))
                    }
                  >
                    {item.filename}
                  </Button>
                  <span className={styles.hint}>
                    {field ? field.label + " · " : ""}
                    {Math.max(1, Math.ceil(item.byteSize / 1024))} KB ·{" "}
                    {new Date(item.createdAt).toLocaleDateString("zh-CN")}
                  </span>
                </div>
                {writable && (
                  <Popconfirm
                    title="删除这个附件？"
                    description="删除后无法再下载，操作会保留审计记录。"
                    okText="删除"
                    cancelText="保留"
                    onConfirm={() => mutation.mutate({ remove: item.id })}
                  >
                    <Button type="text" danger disabled={mutation.isPending}>
                      删除
                    </Button>
                  </Popconfirm>
                )}
              </li>
            );
          })}
      </ul>
      {preview && (
        <AttachmentImagePreview
          initial={{ id: recordId, title: recordTitle, base, images }}
          initialIndex={images.findIndex((item) => item.id === previewId)}
          label={
            fields.find((field) => field.id === preview.fieldId)?.label ??
            "附件"
          }
          onClose={() => setPreviewId(undefined)}
        />
      )}
    </section>
  );
}
