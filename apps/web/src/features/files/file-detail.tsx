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
import { useEffect, useState } from "react";
import {
  skipToken,
  useQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { PreviewButton } from "./document-preview";
import { FileReader } from "./file-reader";
import { VersionKnowledge } from "./version-knowledge";
import { DocumentOcr } from "./document-ocr";
import { SemanticIndex } from "./semantic-index";
import {
  accept,
  downloadFile,
  fetchFiles,
  fileAccessLost,
  fileQueryOptions,
  fileRequest,
  fileTextQuery,
  fileDownloadUrl,
  parseState,
  scopeLabel,
  statusLabel,
  unavailableOnRevocation,
  uploadBody,
  uploadSizeError,
  type FileDetail,
  type FileSearchHit,
  type FileVersion,
  type Library,
} from "./files-api";
import styles from "./files.module.css";

function readable(version: FileVersion) {
  return version.status !== "WITHDRAWN" && version.parseStatus === "READY";
}

export function FileDrawer({
  id,
  hitVersionId,
  searchHit,
  library,
  keyword,
  base,
  tenantCode,
  queryKey,
  admin,
  readOnly = false,
  textEnabled = true,
  onAccessLost,
  close,
  refresh,
}: {
  id: string;
  hitVersionId?: string;
  searchHit?: FileSearchHit | null;
  library?: Library;
  keyword: string;
  base: string;
  tenantCode: string;
  queryKey: string[];
  admin: boolean;
  readOnly?: boolean;
  textEnabled?: boolean;
  onAccessLost?: () => void;
  close: () => void;
  refresh: () => Promise<void>;
}) {
  const url = base + "/" + id;
  const client = useQueryClient();
  const download = useMutation({
    mutationFn: ({
      filename,
      versionId,
    }: {
      filename: string;
      versionId: string;
    }) => downloadFile(fileDownloadUrl(base, id, versionId, library), filename),
  });
  const accessLost = fileAccessLost(download.error);
  const query = useQuery<FileDetail | null>({
    ...fileQueryOptions,
    refetchInterval: (q) =>
      q.state.data?.versions.some((v) => v.parseQueued) ? 2500 : false,
    queryKey: [...queryKey, "detail", id, library, accessLost],
    queryFn: accessLost
      ? skipToken
      : ({ signal }) =>
          fetchFiles<FileDetail>(url, signal).catch(unavailableOnRevocation),
  });
  const file = accessLost ? null : query.isSuccess ? query.data : undefined;
  const [readingId, setReadingId] = useState(hitVersionId);
  // A library entry pins one selected, still readable version. The ordinary
  // file drawer may show other versions, but these must never be a fallback.
  const version = file?.versions.find(
    (v) =>
      v.id === (library ? hitVersionId : readingId) &&
      readable(v) &&
      (!library ||
        (v.knowledge?.library === library && v.knowledge.category !== null)),
  );
  const text = useQuery(
    fileTextQuery(queryKey, base, id, version?.id, library),
  );
  const unavailable =
    Boolean(file && (library || readingId) && !version) || text.data === null;
  const clearResults =
    file === null || unavailable || query.isError || text.isError;
  useEffect(() => {
    if (!clearResults) return;
    if (onAccessLost) {
      onAccessLost();
      return;
    }
    void client.resetQueries({ queryKey: [...queryKey, "list"] });
  }, [client, clearResults, onAccessLost, queryKey]);
  const [publishId, setPublishId] = useState<string>(),
    [from, setFrom] = useState(""),
    [until, setUntil] = useState("");
  const [sizeError, setSizeError] = useState<string>();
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
  function ocr(v: FileVersion) {
    if (
      !file ||
      !textEnabled ||
      readOnly ||
      v.status === "WITHDRAWN" ||
      v.parseQueued ||
      !(file.canManage || (file.scope === "COMPANY" && v.status === "DRAFT")) ||
      !(
        /\.(png|jpe?g|webp)$/i.test(v.filename) ||
        (/\.pdf$/i.test(v.filename) &&
          (v.parseStatus === "FAILED" || v.parserRevision === "vision-1"))
      )
    )
      return null;
    return (
      <DocumentOcr
        key={"ocr-" + v.id}
        fileUrl={url}
        version={v}
        queryKey={queryKey}
        refresh={refresh}
        onAccessLost={onAccessLost ?? close}
      />
    );
  }
  const publication = admin && file?.scope === "COMPANY" && file.canManage;
  const error = mutation.isError ? (
    <Alert type="error" title={mutation.error.message} />
  ) : null;
  function knowledgeActions(v: FileVersion) {
    return (
      readable(v) &&
      v.knowledge && (
        <VersionKnowledge
          key={"knowledge-" + v.id}
          version={v}
          knowledge={v.knowledge}
          base={base}
          url={url}
          queryKey={queryKey}
          disabled={mutation.isPending}
          onChange={async (removed) => {
            if (removed && library) close();
            await refresh();
          }}
        />
      )
    );
  }
  const downloadButton = file && (
    <>
      {(version?.status ?? file.status) !== "WITHDRAWN" && (
        <PreviewButton
          key={version?.id ?? file.versionId}
          url={fileDownloadUrl(
            base,
            id,
            version?.id ?? file.versionId,
            library,
          )}
          filename={version?.filename ?? file.filename}
        />
      )}
      <Button
        onClick={() =>
          download.mutate({
            filename: version?.filename ?? file.filename,
            versionId: version?.id ?? file.versionId,
          })
        }
        icon={<DownloadOutlined aria-hidden="true" />}
      >
        {version ? `下载 V${version.versionNumber} 原件` : "下载原件"}
      </Button>
    </>
  );
  const reader = version && text.data && (
    <FileReader
      key={version.id}
      version={version}
      text={text.data.text}
      keyword={version.id === hitVersionId ? keyword : ""}
      hit={version.id === hitVersionId ? searchHit : null}
    />
  );
  if (library || readOnly) {
    const failed = clearResults;
    const loading =
      query.isPending || query.isFetching || text.isPending || text.isFetching;
    return (
      <Drawer
        open
        title={failed || loading ? "知识库资料" : file?.title}
        onClose={close}
        size="large"
      >
        {failed ? (
          <Alert
            type="warning"
            title="暂时无法阅读这份知识库资料"
            description={
              download.error?.message ??
              query.error?.message ??
              text.error?.message ??
              "原版本可能已移出知识库或不再生效，请返回列表查看。"
            }
          />
        ) : loading ? (
          <Spin />
        ) : (
          file &&
          version &&
          text.data && (
            <>
              <Space wrap>
                <Tag>{scopeLabel[file.scope]}</Tag>
                {downloadButton}
              </Space>
              {download.isError && (
                <Alert type="error" title={download.error.message} />
              )}
              {ocr(version)}
              {!readOnly && knowledgeActions(version)}
              {!readOnly &&
                version.knowledge?.canManage &&
                version.knowledge.indexed && (
                  <SemanticIndex
                    key={"semantic-" + version.id}
                    fileUrl={url}
                    version={version}
                    queryKey={queryKey}
                    onAccessLost={() => {
                      close();
                      void client.resetQueries({
                        queryKey: [...queryKey, "list"],
                      });
                    }}
                  />
                )}
              {reader}
            </>
          )
        )}
      </Drawer>
    );
  }
  return (
    <Drawer open title={file?.title ?? "文件详情"} onClose={close} size="large">
      {query.isError || file === null ? (
        <Alert
          type="error"
          title={
            download.error?.message ??
            query.error?.message ??
            "该文件已不可访问"
          }
        />
      ) : query.isPending || query.isFetching ? (
        <Spin />
      ) : (
        file && (
          <>
            <Space wrap>
              <Tag>{scopeLabel[file.scope]}</Tag>
              <Tag>{parseState(version ?? file)}</Tag>
              {downloadButton}
              {file.scope === "RECORD" && file.recordId && file.objectCode && (
                <Link
                  href={`/workspace/${encodeURIComponent(tenantCode)}/objects/${encodeURIComponent(file.objectCode)}/${file.recordId}`}
                >
                  查看关联记录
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
            {unavailable ? (
              <Alert
                type="warning"
                title="该版本已不可阅读，请查看当前可用版本"
              />
            ) : (
              version &&
              (text.isError ? (
                <Alert type="error" title={text.error.message} />
              ) : text.isPending || text.isFetching ? (
                <Spin />
              ) : (
                reader
              ))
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
                      <Tag>{parseState(v)}</Tag>
                    </Space>
                    <div className={styles.meta}>
                      {v.byteSize.toLocaleString()} 字节
                      {v.effectiveFrom &&
                        ` · 生效 ${new Date(v.effectiveFrom).toLocaleString()}`}
                      {v.effectiveUntil &&
                        ` · 失效 ${new Date(v.effectiveUntil).toLocaleString()}`}
                    </div>
                    {(v.parseStatus === "FAILED" || v.parseError) &&
                      v.status !== "WITHDRAWN" && (
                        <Alert
                          type="warning"
                          title={
                            readable(v)
                              ? `重新解析失败，已保留原正文和索引。${v.parseError}`
                              : v.parseError?.startsWith("未发现文字层")
                                ? "未发现文字层，请检查是否为扫描件"
                                : (v.parseError ??
                                  "无法提取正文，仍可下载此版本")
                          }
                        />
                      )}
                    <Space wrap>
                      {readable(v) && (
                        <Button
                          onClick={() =>
                            setReadingId(readingId === v.id ? undefined : v.id)
                          }
                        >
                          {readingId === v.id ? "收起正文" : "阅读正文"}
                        </Button>
                      )}
                      {ocr(v)}
                      {v.status !== "WITHDRAWN" &&
                        v.parserRevision !== "vision-1" &&
                        !/\.(png|jpe?g|webp)$/i.test(v.filename) &&
                        textEnabled &&
                        !v.parseQueued &&
                        (v.parseStatus === "PENDING" ||
                          v.parseStatus === "READY" ||
                          v.parseStatus === "FAILED" ||
                          (v.parseStatus === "UNSUPPORTED" &&
                            /\.(docx|xlsx|pptx|csv)$/i.test(v.filename))) &&
                        (file.canManage ||
                          (file.scope === "COMPANY" &&
                            v.status === "DRAFT")) && (
                          <Button
                            disabled={mutation.isPending}
                            loading={
                              mutation.isPending &&
                              mutation.variables.suffix ===
                                "/versions/" + v.id + "/parse"
                            }
                            onClick={() =>
                              mutation.mutate({
                                suffix: "/versions/" + v.id + "/parse",
                                init: { method: "POST" },
                              })
                            }
                          >
                            {v.parseStatus === "UNSUPPORTED"
                              ? "补解析"
                              : v.parseStatus === "FAILED" || readable(v)
                                ? "重新解析"
                                : "解析正文"}
                          </Button>
                        )}
                      {v.status !== "WITHDRAWN" &&
                        v.id !== (version?.id ?? file.versionId) && (
                          <PreviewButton
                            url={fileDownloadUrl(base, id, v.id)}
                            filename={v.filename}
                          />
                        )}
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
                    {knowledgeActions(v)}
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
