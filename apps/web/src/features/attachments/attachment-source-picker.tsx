"use client";
import { FileOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Empty,
  Input,
  Modal,
  Pagination,
  Segmented,
  Spin,
} from "antd";
import { useState } from "react";
import { OVERLAY_SIZE } from "@/components/feedback/overlay-size";
import {
  type FileItem,
  type FilePage,
  fetchFiles,
  fileQueryOptions,
  filesUrl,
  scopeLabel,
} from "../files/files-api";
import {
  type AttachmentItem,
  assignRecordAttachment,
  attachmentQuery,
  attachmentUrl,
  copyToRecord,
  isImageCandidate,
  refreshAttachments,
} from "./attachment-field-api";
import { AttachmentThumbnail } from "./attachment-image-preview";
import styles from "./attachment-source-picker.module.css";

const pageSize = 6;

type Source = AttachmentItem | FileItem;
function sourceKey(item: Source) {
  // A newer version requires a fresh selection and sharing confirmation.
  return "versionId" in item ? item.versionId : item.id;
}

export function AttachmentSourcePicker({
  tenantCode,
  objectCode,
  recordId,
  fieldId,
  label,
  pictures,
  canManageRecord,
  onClose,
}: {
  tenantCode: string;
  objectCode: string;
  recordId: string;
  fieldId: string;
  label: string;
  pictures: boolean;
  canManageRecord: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [source, setSource] = useState<"record" | "files">("record");
  const [selected, setSelected] = useState<string>();
  const [q, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const files = !canManageRecord || source === "files";
  const base = attachmentUrl(tenantCode, objectCode, recordId);
  const attachments = useQuery({
    ...attachmentQuery(tenantCode, objectCode, recordId),
    ...fileQueryOptions,
    enabled: !files,
  });
  const library = useQuery({
    ...fileQueryOptions,
    enabled: files,
    queryKey: [
      "workspace-files",
      tenantCode,
      "copy-to-record",
      pictures,
      q,
      page,
    ],
    queryFn: ({ signal }) =>
      fetchFiles<FilePage>(
        filesUrl(tenantCode) +
          "?" +
          new URLSearchParams({
            copyToRecord: "true",
            ...(pictures && { imagesOnly: "true" }),
            q,
            page: String(page),
            limit: String(pageSize),
          }),
        signal,
      ),
  });
  const query = files ? library : attachments;
  const candidates: Source[] =
    !query.isSuccess || query.isFetching
      ? []
      : files
        ? (library.data?.items.filter(
            (item) => item.scope !== "RECORD" && item.canManage,
          ) ?? [])
        : (attachments.data?.filter(
            (item) => !item.fieldId && (!pictures || isImageCandidate(item)),
          ) ?? []);
  const choice = candidates.find((item) => sourceKey(item) === selected);
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: (item: Source) =>
      "versionId" in item
        ? copyToRecord(tenantCode, item.id, {
            objectCode,
            recordId,
            fieldId,
            versionId: item.versionId,
            confirmShare: true,
          })
        : assignRecordAttachment(base, item.id, fieldId),
    onSettled: async (_, error) => {
      await refreshAttachments(client, tenantCode, objectCode, recordId);
      if (!error) onClose();
    },
  });

  function resetChoice() {
    setSelected(undefined);
    mutation.reset();
  }

  return (
    <Modal
      open
      width={OVERLAY_SIZE.form}
      title={canManageRecord ? `添加到${label}` : `从文件中心添加到${label}`}
      onCancel={() => !mutation.isPending && onClose()}
      cancelText="取消"
      cancelButtonProps={{ disabled: mutation.isPending }}
      okText={files ? "确认共享副本" : "确认归类"}
      okButtonProps={{ disabled: !choice }}
      confirmLoading={mutation.isPending}
      onOk={() => choice && mutation.mutate(choice)}
    >
      <div className={styles.content}>
        {canManageRecord && (
          <Segmented<"record" | "files">
            block
            value={source}
            disabled={mutation.isPending}
            options={[
              { label: "本记录普通附件", value: "record" },
              { label: "文件中心", value: "files" },
            ]}
            onChange={(value) => {
              setSource(value);
              resetChoice();
            }}
          />
        )}
        {files && (
          <>
            <Input.Search
              allowClear
              maxLength={180}
              placeholder="按标题或文件名搜索"
              aria-label="搜索可复制的资料"
              disabled={mutation.isPending}
              defaultValue={q}
              onChange={() => setSelected(undefined)}
              onSearch={(value) => {
                setQuery(value.trim());
                setPage(1);
                resetChoice();
              }}
            />
            <div className={styles.note}>
              仅列出 5 MB 内可管理的个人资料、已生效公司资料和业务表资料。
              {pictures && "此列只接收图片。"}
            </div>
          </>
        )}
        {query.isError ? (
          <Alert
            type="error"
            title="文件加载失败"
            action={
              <Button size="small" onClick={() => void query.refetch()}>
                重试
              </Button>
            }
          />
        ) : query.isFetching ? (
          <Spin />
        ) : !candidates.length ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              files
                ? "没有可复制的资料"
                : pictures
                  ? "本记录没有可归类的普通图片附件"
                  : "本记录没有可归类的普通附件"
            }
          />
        ) : (
          <div
            className={styles.sources}
            role="radiogroup"
            aria-label={files ? "选择资料" : "选择普通附件"}
          >
            {candidates.map((item) => {
              const key = sourceKey(item);
              return (
                <label key={key}>
                  <input
                    type="radio"
                    name={`attachment-source-${fieldId}`}
                    checked={selected === key}
                    disabled={mutation.isPending}
                    onChange={() => {
                      setSelected(key);
                      mutation.reset();
                    }}
                  />
                  {"isImage" in item && item.isImage ? (
                    <AttachmentThumbnail src={`${base}/${item.id}/thumbnail`} />
                  ) : (
                    <FileOutlined />
                  )}
                  <span className={styles.identity}>
                    <span title={item.filename}>{item.filename}</span>
                    {"versionId" in item && (
                      <span className={styles.note} title={item.title}>
                        {item.objectName ?? scopeLabel[item.scope]} · V
                        {item.versionNumber} · {item.title}
                      </span>
                    )}
                  </span>
                  <span className={styles.note}>
                    {Math.ceil(item.byteSize / 1024)} KB
                  </span>
                </label>
              );
            })}
          </div>
        )}
        {files && !library.isError && library.data && (
          <Pagination
            size="small"
            hideOnSinglePage={page === 1}
            showSizeChanger={false}
            disabled={mutation.isPending}
            current={page}
            total={library.data.total}
            pageSize={pageSize}
            onChange={(next) => {
              setPage(next);
              resetChoice();
            }}
          />
        )}
        <div className={styles.notice}>
          {files
            ? "副本对能查看本记录和此列的成员开放。原件更新或撤回不会同步，删除副本不影响原件。"
            : "归类后，只有能查看本记录和此列的成员可以查看和下载该附件。不会额外占用附件额度。"}
        </div>
        {mutation.isError && (
          <Alert type="error" role="alert" title={mutation.error.message} />
        )}
      </div>
    </Modal>
  );
}
