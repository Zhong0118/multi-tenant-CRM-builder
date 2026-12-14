"use client";
import { UploadOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Segmented, Table, Tag } from "antd";
import { useMemo, useState } from "react";
import { Page, PageToolbar } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { FileUpload } from "./file-upload";
import { FileDrawer } from "./file-detail";
import { Highlight } from "./file-reader";
import {
  downloadFile,
  fetchFiles,
  fileQueryOptions,
  filesUrl,
  parseLabel,
  scopeLabel,
  statusLabel,
  type FilePage,
  type FileItem,
  type ObjectOption,
  type Scope,
} from "./files-api";
import styles from "./files.module.css";

export function FileCenter({
  tenantCode,
  memberId,
  admin,
  objects,
}: {
  tenantCode: string;
  memberId: string;
  admin: boolean;
  objects: ObjectOption[];
}) {
  const [scope, setScope] = useState<Scope | "ALL">("ALL"),
    [q, setQuery] = useState(""),
    [page, setPage] = useState(1),
    [limit, setLimit] = useState(20);
  const [selected, setSelected] = useState<{
      id: string;
      hitVersionId?: string;
    }>(),
    [uploading, setUploading] = useState(false);
  const client = useQueryClient(),
    base = filesUrl(tenantCode),
    key = useMemo(
      () => ["workspace-files", tenantCode, memberId],
      [tenantCode, memberId],
    );
  const query = useQuery({
    ...fileQueryOptions,
    queryKey: [...key, "list", scope, q, page, limit],
    queryFn: ({ signal }) =>
      fetchFiles<FilePage>(
        base +
          "?" +
          new URLSearchParams({
            scope,
            q,
            page: String(page),
            limit: String(limit),
          }),
        signal,
      ),
  });
  function open(item: FileItem) {
    setSelected({
      id: item.id,
      hitVersionId:
        item.excerpt && item.status !== "WITHDRAWN"
          ? item.versionId
          : undefined,
    });
  }
  const download = useMutation({
    mutationFn: (item: FileItem) =>
      downloadFile(
        base + "/" + item.id + "/download?versionId=" + item.versionId,
        item.filename,
      ),
  });
  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: ["attachments", tenantCode] }),
    ]);
  }
  return (
    <Page>
      <PageHeader
        title="文件"
        count={query.data?.total}
        extra={
          <Button
            type="primary"
            icon={<UploadOutlined />}
            onClick={() => setUploading(true)}
          >
            上传文件
          </Button>
        }
      />
      <PageToolbar
        start={
          <Segmented
            aria-label="文件分类"
            options={Object.entries({ ALL: "全部", ...scopeLabel }).map(
              ([value, label]) => ({ value, label }),
            )}
            value={scope}
            onChange={(value) => {
              setScope(value as Scope | "ALL");
              setPage(1);
            }}
          />
        }
        end={
          <Input.Search
            aria-label="搜索文件"
            allowClear
            maxLength={180}
            placeholder="搜索标题、文件名或正文"
            onSearch={(value) => {
              setQuery(value.trim());
              setPage(1);
            }}
          />
        }
      />
      {download.isError && (
        <Alert type="error" title={download.error.message} />
      )}
      {query.isError ? (
        <Alert type="error" title={query.error.message} />
      ) : (
        <Table<FileItem>
          className={styles.table}
          rowKey="id"
          loading={query.isFetching}
          dataSource={query.isFetching ? [] : (query.data?.items ?? [])}
          scroll={{ x: 720 }}
          pagination={{
            current: page,
            pageSize: limit,
            total: query.data?.total ?? 0,
            showSizeChanger: true,
            onChange: (p, size) => {
              setPage(size === limit ? p : 1);
              setLimit(size);
            },
          }}
          columns={[
            {
              title: "文件",
              key: "title",
              render: (_, item) => (
                <>
                  <Button
                    type="link"
                    className={styles.title}
                    onClick={() => open(item)}
                  >
                    {item.title}
                  </Button>
                  {item.filename !== item.title && (
                    <div className={styles.meta}>{item.filename}</div>
                  )}
                  {item.excerpt && item.status !== "WITHDRAWN" && (
                    <button
                      type="button"
                      className={styles.excerpt}
                      onClick={() => open(item)}
                    >
                      <Highlight text={item.excerpt} keyword={q} />
                    </button>
                  )}
                </>
              ),
            },
            {
              title: "归属",
              key: "scope",
              render: (_, item) => (
                <>
                  {scopeLabel[item.scope]}
                  {item.objectName && (
                    <div className={styles.meta}>
                      {[item.objectName, item.recordTitle]
                        .filter(Boolean)
                        .join(" / ")}
                    </div>
                  )}
                </>
              ),
            },
            {
              title: "版本",
              key: "version",
              render: (_, item) =>
                `V${item.versionNumber} · ${statusLabel[item.status]}`,
            },
            {
              title: "解析状态",
              key: "parseStatus",
              render: (_, item) => <Tag>{parseLabel[item.parseStatus]}</Tag>,
            },
            {
              title: "更新时间",
              key: "updatedAt",
              render: (_, item) => new Date(item.updatedAt).toLocaleString(),
            },
            {
              title: "原件",
              key: "download",
              render: (_, item) => (
                <Button type="link" onClick={() => download.mutate(item)}>
                  下载
                </Button>
              ),
            },
          ]}
        />
      )}
      {uploading && (
        <FileUpload
          admin={admin}
          objects={objects}
          base={base}
          close={() => setUploading(false)}
          saved={() => {
            setUploading(false);
            setPage(1);
            void refresh();
          }}
        />
      )}
      {selected && (
        <FileDrawer
          key={selected.id}
          id={selected.id}
          hitVersionId={selected.hitVersionId}
          keyword={q}
          base={base}
          queryKey={key}
          tenantCode={tenantCode}
          admin={admin}
          close={() => setSelected(undefined)}
          refresh={refresh}
        />
      )}
    </Page>
  );
}
