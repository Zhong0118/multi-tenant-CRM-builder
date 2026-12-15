"use client";
import {
  BookOutlined,
  FileAddOutlined,
  FileSearchOutlined,
  LayoutOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Grid,
  Input,
  Segmented,
  Select,
  Table,
  Tabs,
} from "antd";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Page, PageToolbar } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { FileUpload } from "./file-upload";
import { FileDrawer } from "./file-detail";
import { FilePreview } from "./file-preview";
import { CollectionCandidates } from "./collection-candidates";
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
    description: "在文件详情的版本记录中，可将已解析的资料加入知识库",
    empty: "还没有可查看的文件",
  },
  COMPANY: {
    label: "公司知识库",
    description: "由管理员收录，仅展示当前生效的公司资料",
    empty: "公司知识库还没有生效的资料",
  },
  PERSONAL: {
    label: "我的知识库",
    description: "仅自己可见，业务表资料和附件仍按原权限读取",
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
    [draft, setDraft] = useState<string>(),
    [q, setQuery] = useState(""),
    [page, setPage] = useState(1),
    [limit, setLimit] = useState(20);
  const [selected, setSelected] = useState<{
      id: string;
      hitVersionId?: string;
    }>(),
    [uploading, setUploading] = useState(false);
  const { xl: wide, lg, sm, xs } = Grid.useBreakpoint();
  const [showPreview, setShowPreview] = useState(true);
  const [previewId, setPreviewId] = useState<string>();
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
  // Keep the last keyword list intact while a confirmed result is open.
  // An empty draft means the user cleared the field while editing.
  const search = draft ?? semantic?.q ?? q;
  // Retain only an id. A change of scope or revalidation must drop old text.
  const preview =
    wide && showPreview && data?.items.length
      ? (data.items.find((item) => item.id === previewId) ?? data.items[0])
      : undefined;
  const onPreviewDenied = useCallback(() => {
    setShowPreview(false);
    void client.resetQueries({ queryKey: [...key, "list"] });
  }, [client, key]);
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
        library ||
        (textEnabled &&
          item.status !== "WITHDRAWN" &&
          item.parseStatus === "READY")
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
    setPreviewId(undefined);
    setResult(undefined);
    setLibrary(next);
    setScope(source);
    setCategory(undefined);
    setQuery("");
    setDraft(undefined);
    setPage(1);
    setSelected(undefined);
    download.reset();
  }
  const filtered = Boolean(category || q || scope !== "ALL");
  const view = library ?? "FILES";
  const searching = Boolean(semantic || filtered);
  const empty = data?.total === 0 && !searching;
  const add = !library ? (
    <Button
      type="primary"
      icon={<UploadOutlined aria-hidden />}
      onClick={() => setUploading(true)}
    >
      上传文件
    </Button>
  ) : textEnabled && (library === "PERSONAL" || admin) ? (
    <Button
      type={empty ? "primary" : "default"}
      onClick={() =>
        switchView(undefined, library === "COMPANY" ? "COMPANY" : "ALL")
      }
    >
      {library === "COMPANY" ? "选择公司资料" : "从文件中选择"}
    </Button>
  ) : null;
  const fileScopes = Object.entries({ ALL: "全部", ...scopeLabel }).map(
    ([value, label]) => ({ value, label }),
  );
  function changeScope(value: string) {
    setPreviewId(undefined);
    setScope(value as Scope | "ALL");
    setPage(1);
  }
  const panel = (
    <>
      <PageToolbar
        ariaLabel="筛选与搜索"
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
                setPreviewId(undefined);
                setResult(undefined);
                setCategory(value);
                setPage(1);
              }}
            />
          ) : xs || (sm && !lg) ? (
            <Select
              aria-label="文件分类"
              className={styles.category}
              options={fileScopes}
              value={scope}
              onChange={changeScope}
            />
          ) : (
            <div className={styles.scopes}>
              <Segmented
                aria-label="文件分类"
                options={fileScopes}
                value={scope}
                onChange={changeScope}
              />
            </div>
          )
        }
        end={
          <div className={styles.searchTools}>
            <Input.Search
              className={styles.search}
              aria-label={library ? "搜索知识库" : "搜索文件"}
              value={search}
              onChange={(event) => setDraft(event.target.value)}
              allowClear
              maxLength={180}
              placeholder={
                !textEnabled
                  ? "搜索标题或文件名"
                  : library
                    ? "搜索关键词或完整编号"
                    : "搜索标题、文件名或正文"
              }
              onSearch={(value) => {
                setPreviewId(undefined);
                setResult(undefined);
                setDraft(undefined);
                setQuery(value.trim());
                setPage(1);
              }}
            />
            {wide && !empty && (
              <Button
                icon={<LayoutOutlined aria-hidden />}
                aria-pressed={showPreview}
                onClick={() => setShowPreview(!showPreview)}
              >
                {showPreview ? "收起预览" : "显示预览"}
              </Button>
            )}
          </div>
        }
      />
      {semantic && (
        <Alert
          className={styles.notice}
          type="info"
          title={
            <div className={styles.summary}>
              <strong>
                {resultLabels[resultMode]} · {semantic.q}
              </strong>
              <span className={styles.meta}>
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
                        setDraft(undefined);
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
            </div>
          }
          action={
            <Button
              size="small"
              onClick={() => {
                setPreviewId(undefined);
                setDraft(undefined);
                setResult(undefined);
              }}
            >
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
        <div className={preview ? styles.split : undefined}>
          <div className={styles.list}>
            <Table<FileItem>
              className={styles.table}
              size="middle"
              showHeader={!!data?.items.length}
              rowClassName={(item) =>
                preview?.id === item.id ? styles.selected : ""
              }
              onRow={(item) =>
                preview
                  ? {
                      onClick: (event) => {
                        if (!(event.target as HTMLElement).closest("button"))
                          setPreviewId(item.id);
                      },
                    }
                  : {}
              }
              rowKey="id"
              loading={query.isFetching}
              dataSource={data?.items ?? []}
              tableLayout="fixed"
              locale={{
                emptyText: query.isFetching ? null : (
                  <FileEmptyState
                    library={library}
                    searching={searching}
                    textEnabled={textEnabled}
                    admin={admin}
                    clear={() => switchView(library)}
                    add={add}
                  />
                ),
              }}
              pagination={
                semantic
                  ? false
                  : {
                      current: page,
                      pageSize: limit,
                      total: data?.total ?? 0,
                      hideOnSinglePage: limit === 20,
                      showSizeChanger: true,
                      onChange: (p, size) => {
                        setPreviewId(undefined);
                        setPage(size === limit ? p : 1);
                        setLimit(size);
                      },
                    }
              }
              columns={fileColumns(
                library,
                keyword,
                preview ? (item) => setPreviewId(item.id) : open,
                ({ id, versionId, filename }) =>
                  download.mutate({ id, versionId, filename }),
                preview?.id,
              )}
            />
            {library &&
              (library === "PERSONAL" || admin) &&
              textEnabled &&
              !searching &&
              data &&
              data.total < 4 && (
                <CollectionCandidates
                  library={library}
                  base={base}
                  queryKey={key}
                  refresh={refresh}
                />
              )}
          </div>
          {preview && (
            <FilePreview
              key={preview.versionId}
              base={base}
              queryKey={key}
              item={preview}
              library={library}
              textEnabled={textEnabled}
              keyword={keyword}
              open={() => open(preview)}
              onDenied={onPreviewDenied}
            />
          )}
        </div>
      )}
    </>
  );
  return (
    <Page className={styles.toolbar}>
      <PageHeader
        title="文件与知识库"
        count={data?.total}
        status={
          wide &&
          textEnabled && (
            <span className={styles.context}>{views[view].description}</span>
          )
        }
        description={
          !textEnabled &&
          "正文阅读和知识库已停用，仍可搜索标题、文件名和下载原件"
        }
        extra={
          library
            ? textEnabled &&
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
                      search={search}
                      admin={admin}
                      refresh={() =>
                        void client.resetQueries({ queryKey: key })
                      }
                      onResult={(page, q) => {
                        setPreviewId(undefined);
                        setDraft(undefined);
                        setResult({ page, q, updatedAt: query.dataUpdatedAt });
                      }}
                    />
                  )}
                  {!empty && add}
                </>
              )
            : !empty && add
        }
      />
      {!wide && library && textEnabled && (
        <p className={styles.hint}>{views[view].description}</p>
      )}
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

function FileEmptyState({
  library,
  searching,
  textEnabled,
  admin,
  clear,
  add,
}: {
  library?: Library;
  searching: boolean;
  textEnabled: boolean;
  admin: boolean;
  clear: () => void;
  add: ReactNode;
}) {
  const view = library ?? "FILES";
  return (
    <div className={styles.empty}>
      {searching ? (
        <FileSearchOutlined aria-hidden />
      ) : library ? (
        <BookOutlined aria-hidden />
      ) : (
        <FileAddOutlined aria-hidden />
      )}
      <h2>{searching ? "没有匹配的资料" : views[view].empty}</h2>
      {searching ? (
        <Button onClick={clear}>清除筛选</Button>
      ) : library ? (
        <>
          <p>
            {library === "COMPANY"
              ? admin
                ? "选择已发布的公司资料，将生效版本加入知识库，供公司成员检索。"
                : "管理员发布并收录公司资料后，你可以在这里查阅。"
              : "可以收藏自己的资料、可读的业务表文件和记录附件。收藏不会改变原件权限。"}
          </p>
          {add}
        </>
      ) : (
        <>
          <p>
            {textEnabled
              ? "上传 TXT、Markdown 或带文字的 PDF 即可预览正文。其他格式可保存和下载原件。"
              : "可上传文件、保留多个版本并下载原件。"}
          </p>
          {add}
          <dl className={styles.guidance}>
            <dt>我的资料</dt>
            <dd>仅自己可见{textEnabled && "，可收录到我的知识库"}</dd>
            <dt>公司资料</dt>
            <dd>
              {admin ? "发布后供公司成员查看" : "先提交草稿，由管理员发布"}
            </dd>
            <dt>记录附件</dt>
            <dd>在业务记录中上传，随记录权限开放</dd>
          </dl>
        </>
      )}
    </div>
  );
}
