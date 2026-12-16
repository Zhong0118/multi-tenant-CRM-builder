"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Empty, Modal, Popconfirm, Select, Upload } from "antd";
import {
  DownloadOutlined,
  PaperClipOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import {
  fileRequest,
  downloadFile,
  uploadBody,
} from "@/features/files/files-api";
import { OVERLAY_SIZE } from "@/components/feedback/overlay-size";
import { DocumentPreview, canPreviewDocument } from "../files/document-preview";
import {
  type AttachmentItem,
  assignRecordAttachment,
  isImageCandidate,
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
  const [assign, setAssign] = useState<{ id: string; fieldId?: string }>();
  const query = useQuery(attachmentQuery(tenantCode, objectCode, recordId));
  const mutation = useMutation({
    mutationFn: (
      input:
        { file: File } | { remove: string } | { id: string; fieldId: string },
    ) =>
      "fieldId" in input
        ? assignRecordAttachment(base, input.id, input.fieldId)
        : "remove" in input
          ? fileRequest(base + "/" + input.remove, { method: "DELETE" })
          : fileRequest(base, { method: "POST", body: uploadBody(input.file) }),
    onSuccess: () => {
      setError(undefined);
      setAssign(undefined);
    },
    onError: (e: Error) => setError(e.message),
    onSettled: () =>
      refreshAttachments(client, tenantCode, objectCode, recordId),
  });
  const items = query.isError
    ? []
    : (query.data?.filter(
        (item) =>
          !item.fieldId || fields.some((field) => field.id === item.fieldId),
      ) ?? []);
  const preview = items.find((item) => item.id === previewId);
  const ordinary =
    canUpdate &&
    canEditFields &&
    items.find((item) => item.id === assign?.id && !item.fieldId);
  const targets =
    canUpdate && canEditFields
      ? fields.filter(
          (field) =>
            field.access === "EDIT" &&
            items.filter((item) => item.fieldId === field.id).length <
              (field.config.maxFiles ?? 10),
        )
      : [];
  function availableFields(item: AttachmentItem) {
    return targets.filter(
      (field) => field.config.display !== "image" || isImageCandidate(item),
    );
  }
  const options = ordinary ? availableFields(ordinary) : [];
  const target = options.find((field) => field.id === assign?.fieldId);
  function download(item: AttachmentItem) {
    void downloadFile(`${base}/${item.id}`, item.filename).catch(
      (error: Error) => setError(error.message),
    );
  }
  const images = preview
    ? items.filter((item) => item.fieldId === preview.fieldId && item.isImage)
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
      {error && !ordinary && (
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
      ) : !query.isError && !items.length ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无附件" />
      ) : null}
      <ul className={styles.list}>
        {items.map((item) => {
          const field = fields.find((field) => field.id === item.fieldId);
          const canPreview = item.isImage || canPreviewDocument(item.filename);
          const canAssign = !item.fieldId && availableFields(item).length > 0;
          const writable = field
            ? canEditFields && field.access === "EDIT"
            : canUpdate;
          return (
            <li key={item.id}>
              <div>
                <Button
                  type="link"
                  className={styles.filename}
                  title={canPreview ? "预览" : "下载原件"}
                  onClick={() =>
                    canPreview ? setPreviewId(item.id) : download(item)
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
              <div className={styles.actions}>
                {canAssign && (
                  <Button
                    type="link"
                    size="small"
                    aria-label={`归类 ${item.filename}`}
                    disabled={mutation.isPending}
                    onClick={() => {
                      setError(undefined);
                      setAssign({ id: item.id });
                    }}
                  >
                    归类
                  </Button>
                )}
                <Button
                  type="text"
                  size="small"
                  title="下载原件"
                  aria-label={`下载原件 ${item.filename}`}
                  icon={<DownloadOutlined />}
                  onClick={() => download(item)}
                />
                {writable && (
                  <Popconfirm
                    title="删除这个附件？"
                    description="删除后无法再从本记录下载。如为副本，文件中心的原件不受影响。"
                    okText="删除"
                    cancelText="保留"
                    onConfirm={() => mutation.mutate({ remove: item.id })}
                  >
                    <Button
                      size="small"
                      type="text"
                      danger
                      disabled={mutation.isPending}
                    >
                      删除
                    </Button>
                  </Popconfirm>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {ordinary && (
        <Modal
          open
          title="归类到附件列"
          width={OVERLAY_SIZE.form}
          okText="确认归类"
          cancelText="取消"
          okButtonProps={{ disabled: !target }}
          confirmLoading={mutation.isPending}
          onOk={() =>
            target && mutation.mutate({ id: ordinary.id, fieldId: target.id })
          }
          onCancel={() => !mutation.isPending && setAssign(undefined)}
        >
          <p className={styles.source}>{ordinary.filename}</p>
          <Select
            className={styles.target}
            aria-label="选择附件列"
            placeholder="选择附件列"
            value={target?.id}
            disabled={mutation.isPending}
            options={options.map((field) => ({
              value: field.id,
              label: field.label,
            }))}
            onChange={(fieldId) => setAssign({ id: ordinary.id, fieldId })}
          />
          <p className={styles.hint}>
            仅列出可编辑、格式匹配且未满的附件列。归类后，只有能查看本记录和目标列的成员可以查看和下载这个附件。
          </p>
          {error && <Alert type="error" title={error} role="alert" />}
        </Modal>
      )}
      {preview && !preview.isImage && canPreviewDocument(preview.filename) && (
        <DocumentPreview
          url={`${base}/${preview.id}`}
          filename={preview.filename}
          onClose={() => setPreviewId(undefined)}
        />
      )}
      {preview?.isImage && (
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
