"use client";
import { DownloadOutlined, UploadOutlined } from "@ant-design/icons";
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Upload,
} from "antd";
import Link from "next/link";
import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  accept,
  downloadFile,
  fetchFiles,
  fileRequest,
  parseLabel,
  scopeLabel,
  statusLabel,
  uploadBody,
  uploadSizeError,
  type FileDetail,
} from "./files-api";
import styles from "./files.module.css";

export function FileDrawer({
  id,
  base,
  tenantCode,
  queryKey,
  admin,
  close,
  refresh,
}: {
  id: string;
  base: string;
  tenantCode: string;
  queryKey: string[];
  admin: boolean;
  close: () => void;
  refresh: () => Promise<void>;
}) {
  const url = base + "/" + id;
  const query = useQuery({
    queryKey: [...queryKey, "detail", id],
    queryFn: () => fetchFiles<FileDetail>(url),
  });
  const [publishId, setPublishId] = useState<string>(),
    [from, setFrom] = useState(""),
    [until, setUntil] = useState("");
  const [sizeError, setSizeError] = useState<string>();
  const download = useMutation({
    mutationFn: ({
      filename,
      versionId,
    }: {
      filename: string;
      versionId?: string;
    }) =>
      downloadFile(
        url + "/download" + (versionId ? "?versionId=" + versionId : ""),
        filename,
      ),
  });
  const mutation = useMutation({
    mutationFn: async ({
      suffix,
      init,
    }: {
      suffix: string;
      init: RequestInit;
    }) => {
      await fileRequest(url + suffix, init);
    },
    onSuccess: async (_, action) => {
      if (action.init.method === "DELETE") close();
      setPublishId(undefined);
      await refresh();
    },
  });
  const file = query.data;
  const publication = admin && file?.scope === "COMPANY" && file.canManage;
  const error = mutation.isError ? (
    <Alert type="error" title={mutation.error.message} />
  ) : null;
  return (
    <Drawer open title={file?.title ?? "文件详情"} onClose={close} size="large">
      {query.isError ? (
        <Alert type="error" title={query.error.message} />
      ) : query.isPending ? (
        <Spin />
      ) : (
        file && (
          <>
            <Space wrap>
              <Tag>{scopeLabel[file.scope]}</Tag>
              <Tag>{parseLabel[file.parseStatus]}</Tag>
              <Button
                onClick={() => download.mutate({ filename: file.filename })}
                icon={<DownloadOutlined />}
              >
                下载原件
              </Button>
              {file.scope === "RECORD" && file.recordId && file.objectCode && (
                <Link
                  href={`/workspace/${encodeURIComponent(tenantCode)}/objects/${encodeURIComponent(file.objectCode)}/${file.recordId}`}
                >
                  查看客户记录
                </Link>
              )}
              {file.canManage && file.scope !== "RECORD" && (
                <Upload
                  accept={accept}
                  showUploadList={false}
                  beforeUpload={(f) => {
                    const error = uploadSizeError(f);
                    setSizeError(error);
                    if (error) return Upload.LIST_IGNORE;
                    mutation.mutate({
                      suffix: "/versions",
                      init: { method: "POST", body: uploadBody(f) },
                    });
                    return false;
                  }}
                >
                  <Button
                    disabled={mutation.isPending}
                    icon={<UploadOutlined />}
                  >
                    上传新版本
                  </Button>
                </Upload>
              )}
              {file.canManage && (
                <Popconfirm
                  title="删除此文件及所有版本？"
                  onConfirm={() =>
                    mutation.mutate({ suffix: "", init: { method: "DELETE" } })
                  }
                >
                  <Button danger disabled={mutation.isPending}>
                    删除文件
                  </Button>
                </Popconfirm>
              )}
            </Space>
            {sizeError && <Alert type="error" title={sizeError} />}
            {download.isError && (
              <Alert type="error" title={download.error.message} />
            )}
            <h3 className={styles.heading}>版本记录</h3>
            {file.versions.length === 0 ? (
              <Empty />
            ) : (
              <ul className={styles.versions}>
                {file.versions.map((v) => (
                  <li key={v.id}>
                    <Space wrap>
                      <strong>
                        V{v.versionNumber} · {v.filename}
                      </strong>
                      <Tag>{statusLabel[v.status]}</Tag>
                      <Tag>{parseLabel[v.parseStatus]}</Tag>
                    </Space>
                    <div className={styles.meta}>
                      {v.byteSize.toLocaleString()} 字节
                      {v.effectiveFrom &&
                        ` · 生效 ${new Date(v.effectiveFrom).toLocaleString()}`}
                      {v.effectiveUntil &&
                        ` · 失效 ${new Date(v.effectiveUntil).toLocaleString()}`}
                    </div>
                    <Space>
                      <Button
                        type="link"
                        onClick={() =>
                          download.mutate({
                            filename: v.filename,
                            versionId: v.id,
                          })
                        }
                      >
                        下载此版本
                      </Button>
                      {publication && v.status === "DRAFT" && (
                        <Button
                          disabled={mutation.isPending}
                          onClick={() => {
                            mutation.reset();
                            setFrom("");
                            setUntil("");
                            setPublishId(v.id);
                          }}
                        >
                          发布
                        </Button>
                      )}
                      {publication && v.status === "PUBLISHED" && (
                        <Popconfirm
                          title="撤回此版本？"
                          description="如果撤回的是当前生效版本，员工将无法查阅该版本，旧版也不会自动恢复。"
                          onConfirm={() =>
                            mutation.mutate({
                              suffix: "/versions/" + v.id + "/withdraw",
                              init: { method: "POST" },
                            })
                          }
                        >
                          <Button disabled={mutation.isPending}>撤回</Button>
                        </Popconfirm>
                      )}
                    </Space>
                  </li>
                ))}
              </ul>
            )}
          </>
        )
      )}
      {!publishId && error}
      <Modal
        open={Boolean(publishId)}
        title="发布公司资料"
        okText="确认发布"
        onCancel={() => setPublishId(undefined)}
        confirmLoading={mutation.isPending}
        okButtonProps={{ disabled: Boolean(from && until && until <= from) }}
        onOk={() =>
          mutation.mutate({
            suffix: "/versions/" + publishId + "/publish",
            init: {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                effectiveFrom: from ? new Date(from).toISOString() : undefined,
                effectiveUntil: until
                  ? new Date(until).toISOString()
                  : undefined,
              }),
            },
          })
        }
      >
        <div className={styles.form}>
          <label>
            生效时间
            <Input
              type="datetime-local"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            失效时间
            <Input
              type="datetime-local"
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          </label>
          {error}
        </div>
      </Modal>
    </Drawer>
  );
}
