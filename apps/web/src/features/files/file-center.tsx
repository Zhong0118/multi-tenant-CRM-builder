"use client";
import { UploadOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Empty,
  Input,
  Segmented,
  Select,
  Table,
  Tabs,
} from "antd";
import { useMemo, useState } from "react";
import { Page, PageToolbar } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { FileUpload } from "./file-upload";
import { FileDrawer } from "./file-detail";
import { fileColumns } from "./file-columns";
import { SemanticControls } from "./semantic-controls";
import {
  downloadFile,
  fetchFiles,
  fileAccessLost,
  fileQueryOptions,
  filesUrl,
  scopeLabel,
  unavailableOnRevocation,
  type FilePage,
  type FileItem,
  type Library,
  type ObjectOption,
  type Scope,
} from "./files-api";
import styles from "./files.module.css";

const views = {
  FILES: {
    label: "全部文件",
    description: "打开文件，在版本记录中选择已解析的资料加入知识库",
    empty: "还没有可查看的文件",
  },
  COMPANY: {
    label: "公司知识库",
    description: "仅显示管理员收录且当前生效的公司资料",
    empty: "公司知识库还没有生效的资料",
  },
  PERSONAL: {
    label: "我的知识库",
    description: "仅你可见。业务表资料和记录附件仍按原权限读取。",
    empty: "我的知识库还没有资料",
  },
};

const resultLabels = {
  keyword: "已切换到关键词检索",
  hybrid: "混合检索",
  semantic: "语义检索",
} satisfies Record<NonNullable<FilePage["semanticMode"]>, string>;

interface FileCenterProps {
  tenantCode: string;
  memberId: string;
  admin: boolean;
  objects: ObjectOption[];
}

export function FileCenter(props: FileCenterProps) {
  return (
    <MemberFiles
      key={JSON.stringify([props.tenantCode, props.memberId])}
      {...props}
    />
  );
}

function MemberFiles({
  tenantCode,
  memberId,
  admin,
  objects,
}: FileCenterProps) {
  const [library, setLibrary] = useState<Library>(),
    [category, setCategory] = useState<string>(),
    [scope, setScope] = useState<Scope | "ALL">("ALL"),
    [search, setSearch] = useState(""),
    [q, setQuery] = useState(""),
    [page, setPage] = useState(1),
    [limit, setLimit] = useState(20);
  const [selected, setSelected] = useState<{
      id: string;
      hitVersionId?: string;
    }>(),
    [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<{
    page: FilePage;
    q: string;
    updatedAt: number;
  }>();
  const client = useQueryClient(),
    base = filesUrl(tenantCode),
    key = useMemo(
      () => ["workspace-files", tenantCode, memberId],
      [tenantCode, memberId],
    );
  const query = useQuery({
    ...fileQueryOptions,
    queryKey: [...key, "list", library, category, scope, q, page, limit],
    queryFn: ({ signal }) =>
      fetchFiles<FilePage>(
        base +
          "?" +
          new URLSearchParams({
            ...(library && { library }),
            ...(category && { category }),
            scope,
            q,
            page: String(page),
            limit: String(limit),
          }),
        signal,
      ).catch(unavailableOnRevocation),
  });
  const list = query.isFetching || query.isError ? undefined : query.data;
  // A manual search belongs to one verified library snapshot. Expire the
  // snippets on revalidation instead of resubmitting the user's paid query.
  const semantic =
    list?.semantic?.enabled && result?.updatedAt === query.dataUpdatedAt
      ? result
      : undefined;
  if (result && !semantic) {
    setResult(undefined);
    setSelected(undefined);
  }
  const data = semantic?.page ?? list;
  const resultMode = semantic?.page.semanticMode ?? "semantic";
  const keyword = semantic ? (resultMode === "keyword" ? semantic.q : "") : q;
  const textEnabled = query.data?.textEnabled !== false;
  // Look the location up in the live result. Never retain a private heading,
  // excerpt or matched terms in the selection after the source is removed.
  const selectedItem =
    selected &&
    (semantic?.page ?? query.data)?.items.find(
      (item) =>
        item.id === selected.id && item.versionId === selected.hitVersionId,
    );
  if (selected && (data === null || (library && data && !selectedItem)))
    setSelected(undefined);
  // Removing the last entry from a category or page can invalidate the
  // active filter. Never retain category labels from an earlier permission set.
  if (list && category && !list.categories?.includes(category)) {
    setCategory(undefined);
    setPage(1);
  } else if (list && page > 1 && !list.items.length) {
    setPage(1);
  }
  function open(item: FileItem) {
    setSelected({
      id: item.id,
      hitVersionId:
        library || (item.excerpt && item.status !== "WITHDRAWN")
          ? item.versionId
          : undefined,
    });
  }
  const download = useMutation({
    gcTime: 0,
    mutationFn: (item: Pick<FileItem, "id" | "versionId" | "filename">) =>
      downloadFile(
        base +
          "/" +
          item.id +
          "/download?" +
          new URLSearchParams({
            versionId: item.versionId,
            ...(library && { library }),
          }),
        item.filename,
      ),
    onError: (error) => {
      if (fileAccessLost(error))
        void client.resetQueries({ queryKey: [...key, "list"] });
    },
  });
  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: ["attachments", tenantCode] }),
    ]);
  }
  function switchView(next?: Library, source: Scope | "ALL" = "ALL") {
    setResult(undefined);
    setLibrary(next);
    setScope(source);
    setCategory(undefined);
    setQuery("");
    setSearch("");
    setPage(1);
    setSelected(undefined);
    download.reset();
  }
  const filtered = Boolean(category || q || scope !== "ALL");
  const view = library ?? "FILES";
  const panel = (
    <>
      <PageToolbar
        start={
          library ? (
            <Select
              aria-label="知识分类"
              className={styles.category}
              allowClear
              placeholder="全部分类"
              value={list ? category : undefined}
              loading={query.isFetching}
              options={list?.categories?.map((value) => ({
                value,
                label: value,
              }))}
              onChange={(value) => {
                setResult(undefined);
                setCategory(value);
                setPage(1);
              }}
            />
          ) : (
            <div className={styles.scopes}>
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
            </div>
          )
        }
        end={
          <Input.Search
            aria-label={library ? "搜索知识库" : "搜索文件"}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            allowClear
            maxLength={180}
            placeholder={
              !textEnabled
                ? "搜索标题或文件名"
                : library
                  ? "输入关键词或完整编号，如 退款 审批"
                  : "搜索标题、文件名或正文"
            }
            onSearch={(value) => {
              setResult(undefined);
              setQuery(value.trim());
              setPage(1);
            }}
          />
        }
      />
      {semantic && (
        <Alert
          type="info"
          title={
            <span className={styles.categoryText}>
              {resultLabels[resultMode]} · {semantic.q}
            </span>
          }
          description={
            <>
              <span>
                {semantic.page.semanticReason ??
                  (resultMode === "keyword"
                    ? "语义检索暂不可用"
                    : "相近内容可能与问题无关，请核对原文。")}
              </span>
              {semantic.page.total > semantic.page.items.length && (
                <div>
                  共有 {semantic.page.total} 份候选资料，显示前{" "}
                  {semantic.page.items.length} 份
                  {resultMode === "keyword" && (
                    <Button
                      type="link"
                      size="small"
                      onClick={() => {
                        setSearch(semantic.q);
                        setQuery(semantic.q);
                        setPage(1);
                        setResult(undefined);
                      }}
                    >
                      查看全部关键词结果
                    </Button>
                  )}
                </div>
              )}
            </>
          }
          action={
            <Button size="small" onClick={() => setResult(undefined)}>
              返回列表
            </Button>
          }
        />
      )}
      {download.isError && (
        <Alert type="error" title={download.error.message} />
      )}
      {query.isError || data === null ? (
        <Alert
          type="error"
          title={
            query.error?.message ?? "当前无法访问这些资料，请检查登录状态或权限"
          }
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      ) : (
        <Table<FileItem>
          className={styles.table}
          rowKey="id"
          loading={query.isFetching}
          dataSource={data?.items ?? []}
          tableLayout="fixed"
          locale={{
            emptyText: query.isFetching ? null : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  semantic || filtered ? "没有匹配的资料" : views[view].empty
                }
              >
                {!semantic && filtered && (
                  <Button onClick={() => switchView(library)}>清除筛选</Button>
                )}
              </Empty>
            ),
          }}
          pagination={
            semantic
              ? false
              : {
                  current: page,
                  pageSize: limit,
                  total: data?.total ?? 0,
                  showSizeChanger: true,
                  onChange: (p, size) => {
                    setPage(size === limit ? p : 1);
                    setLimit(size);
                  },
                }
          }
          columns={fileColumns(
            library,
            keyword,
            open,
            ({ id, versionId, filename }) =>
              download.mutate({ id, versionId, filename }),
          )}
        />
      )}
    </>
  );
  return (
    <Page>
      <PageHeader
        title="文件与知识库"
        count={data?.total}
        description={
          textEnabled
            ? views[view].description
            : "正文阅读和知识库已停用，仍可搜索标题、文件名和下载原件"
        }
        extra={
          library ? (
            textEnabled &&
            (list?.semantic || library === "PERSONAL" || admin) && (
              <>
                {list?.semantic && (
                  <SemanticControls
                    key={JSON.stringify([
                      library,
                      category,
                      list.semantic.modelKey,
                      query.dataUpdatedAt,
                    ])}
                    config={list.semantic}
                    base={base}
                    library={library}
                    category={category}
                    search={semantic && search === q ? semantic.q : search}
                    admin={admin}
                    refresh={() => void client.resetQueries({ queryKey: key })}
                    onResult={(page, q) =>
                      setResult({ page, q, updatedAt: query.dataUpdatedAt })
                    }
                  />
                )}
                {(library === "PERSONAL" || admin) && (
                  <Button
                    onClick={() =>
                      switchView(
                        undefined,
                        library === "COMPANY" ? "COMPANY" : "ALL",
                      )
                    }
                  >
                    {library === "COMPANY" ? "选择公司资料" : "从文件中选择"}
                  </Button>
                )}
              </>
            )
          ) : (
            <Button
              type="primary"
              icon={<UploadOutlined aria-hidden="true" />}
              onClick={() => setUploading(true)}
            >
              上传文件
            </Button>
          )
        }
      />
      <Tabs
        activeKey={view}
        onChange={(value) =>
          switchView(value === "FILES" ? undefined : (value as Library))
        }
        animated={false}
        tabBarGutter={22}
        destroyOnHidden
        items={Object.entries(views).map(([key, tab]) => ({
          key,
          label: tab.label,
          disabled: !textEnabled && key !== "FILES" && key !== view,
          children:
            key !== view ? null : library && !textEnabled ? (
              <Button onClick={() => switchView()}>返回全部文件</Button>
            ) : (
              panel
            ),
        }))}
      />
      {uploading && (
        <FileUpload
          admin={admin}
          objects={objects}
          base={base}
          close={() => setUploading(false)}
          saved={() => {
            setUploading(false);
            switchView();
            void refresh();
          }}
        />
      )}
      {selected && (
        <FileDrawer
          key={[view, selected.id, selected.hitVersionId].join("/")}
          id={selected.id}
          library={library}
          hitVersionId={selected.hitVersionId}
          searchHit={selectedItem?.searchHit}
          keyword={keyword}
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
