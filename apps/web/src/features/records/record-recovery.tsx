"use client";

import type { components } from "@crm/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Modal,
  Space,
  Table,
  Typography,
} from "antd";
import { useState } from "react";
import { OVERLAY_SIZE } from "@/components/feedback/overlay-size";
import { dataOrThrow } from "@/features/objects/object-api";
import { browserApiClient } from "@/lib/api/browser-client";
import { toApiError } from "@/lib/api/api-error";
import { formatDateTime } from "./record-display-value";

type Row = components["schemas"]["DeletedRecordDto"];
type Batch = components["schemas"]["RestoreRecordsDto"];
const path =
  "/api/v1/workspaces/{tenantCode}/objects/{objectCode}/deleted-records";

export function RecordRecoveryDrawer({
  tenantCode,
  objectCode,
  objectName,
  timeZone,
  onClose,
  onRestored,
}: {
  tenantCode: string;
  objectCode: string;
  objectName: string;
  timeZone?: string;
  onClose: () => void;
  onRestored: () => Promise<void>;
}) {
  const params = { path: { tenantCode, objectCode } };
  const [query, setQuery] = useState({ search: "", page: 1, limit: 20 });
  const [selected, setSelected] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [batch, setBatch] = useState<Pick<Batch, "publicationId" | "items">>();
  const [notice, setNotice] = useState<{ title: string; issues: string[] }>();
  const list = useQuery({
    queryKey: ["workspace", tenantCode, "deleted-records", objectCode, query],
    queryFn: async () =>
      dataOrThrow(
        await browserApiClient.GET(path, { params: { ...params, query } }),
      ),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const rows = list.data?.items ?? [];
  const items = rows.flatMap((row) =>
    row.deletionId && !row.conflict && selected.includes(row.deletionId)
      ? [
          {
            recordId: row.recordId,
            deletionId: row.deletionId,
            version: row.version,
          },
        ]
      : [],
  );
  const restore = useMutation({
    mutationFn: async (body: Batch) =>
      dataOrThrow(
        await browserApiClient.POST(`${path}/restore`, { params, body }),
      ),
    onSuccess: async (result) => {
      setBatch(undefined);
      setReason("");
      setSelected([]);
      setNotice({
        title: `已恢复 ${result.restored} 条，跳过 ${result.skipped} 条，冲突 ${result.conflicts} 条`,
        issues: result.items.flatMap((item) => {
          if (!item.message) return [];
          const row = rows.find((r) => r.recordId === item.recordId);
          return [
            `${row?.title ?? "记录"} #${row?.recordNo ?? "—"} · ${item.message}`,
          ];
        }),
      });
      const { data } = await list.refetch();
      if (data && query.page > 1 && data.items.length === 0)
        setQuery({
          ...query,
          page: Math.max(1, Math.ceil(data.total / query.limit)),
        });
      if (result.restored) await onRestored();
    },
  });
  function navigate(next: typeof query) {
    setQuery(next);
    setSelected([]);
    setNotice(undefined);
  }
  return (
    <Drawer
      open
      title={objectName + " · 回收站"}
      size={OVERLAY_SIZE.wide}
      onClose={() => {
        if (!restore.isPending) onClose();
      }}
      footer={
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Typography.Text type="secondary">
            已选 {items.length} 条，仅限当前页
          </Typography.Text>
          <Button
            type="primary"
            disabled={
              !items.length ||
              list.isFetching ||
              list.isError ||
              restore.isPending
            }
            onClick={() => {
              if (list.data) {
                restore.reset();
                setBatch({ items, publicationId: list.data.publicationId });
              }
            }}
          >
            恢复所选
          </Button>
        </div>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
        <Input.Search
          allowClear
          maxLength={100}
          placeholder="搜索记录标题或编号"
          aria-label="搜索已删除记录"
          onSearch={(s) => navigate({ ...query, page: 1, search: s.trim() })}
        />
        {notice && (
          <Alert
            type={notice.issues.length ? "warning" : "success"}
            showIcon
            title={notice.title}
            closable
            onClose={() => setNotice(undefined)}
            description={
              notice.issues.length ? (
                <div style={{ maxHeight: 130, overflow: "auto" }}>
                  {notice.issues.map((issue) => (
                    <div key={issue}>{issue}</div>
                  ))}
                </div>
              ) : undefined
            }
          />
        )}
        {list.isError ? (
          <Alert
            type="error"
            showIcon
            title={toApiError(list.error).message}
            action={<Button onClick={() => void list.refetch()}>重试</Button>}
          />
        ) : (
          <Table<Row>
            size="small"
            rowKey={(row) => row.deletionId ?? row.recordId}
            loading={list.isFetching}
            dataSource={rows}
            scroll={{ x: 600 }}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    query.search ? "没有匹配的已删除记录" : "回收站为空"
                  }
                />
              ),
            }}
            rowSelection={{
              selectedRowKeys: selected,
              onChange: (keys) => setSelected(keys.map(String)),
              getCheckboxProps: (row) => ({
                disabled: Boolean(row.conflict) || !row.deletionId,
                "aria-label": "选择 " + row.title,
              }),
            }}
            pagination={{
              current: query.page,
              pageSize: query.limit,
              total: list.data?.total ?? 0,
              showSizeChanger: true,
              pageSizeOptions: [20, 50, 100],
              showTotal: (total) => `共 ${total} 条`,
              onChange: (page, limit) =>
                navigate({
                  ...query,
                  page: query.limit === limit ? page : 1,
                  limit,
                }),
            }}
            columns={[
              {
                title: "记录 / 原归属",
                render: (_, r: Row) => (
                  <>
                    <div>{r.title}</div>
                    <Typography.Text type="secondary">
                      #{r.recordNo} ·{" "}
                      {r.inPublicPool ? "公共池" : (r.ownerName ?? "未指定")}
                    </Typography.Text>
                  </>
                ),
              },
              {
                title: "删除时间 / 操作人",
                width: 162,
                render: (_, r: Row) => (
                  <>
                    {formatDateTime(r.deletedAt, timeZone)}
                    <div>
                      <Typography.Text type="secondary">
                        {r.deletedBy ?? "未知"}
                      </Typography.Text>
                    </div>
                  </>
                ),
              },
              {
                title: "恢复检查",
                width: 222,
                render: (_, r: Row) =>
                  r.conflict ? (
                    <Typography.Text type="warning">
                      {r.conflict}
                    </Typography.Text>
                  ) : (
                    <>
                      {r.openFollowUps || r.attachments || r.relations
                        ? `${r.openFollowUps} 待办 · ${r.attachments} 附件 · ${r.relations} 关联`
                        : "可恢复"}
                      {r.hiddenRelations > 0 && (
                        <div>
                          <Typography.Text type="secondary">
                            其中 {r.hiddenRelations} 条关联记录未恢复
                          </Typography.Text>
                        </div>
                      )}
                    </>
                  ),
              },
            ]}
          />
        )}
      </Space>
      {batch && (
        <Modal
          open
          title={`恢复 ${batch.items.length} 条${objectName}记录？`}
          width={OVERLAY_SIZE.form}
          okText="确认恢复"
          cancelText="取消"
          confirmLoading={restore.isPending}
          okButtonProps={{ disabled: !reason.trim() }}
          onCancel={() => {
            if (!restore.isPending) {
              setBatch(undefined);
              setReason("");
            }
          }}
          onOk={() => {
            if (reason.trim() && !restore.isPending)
              restore.mutate({ ...batch, reason: reason.trim() });
          }}
        >
          <p>
            恢复后，记录和原有待办按当前权限重新可见。已删除的关联记录不会一并恢复，也不会重新执行自动化。
          </p>
          <Input.TextArea
            autoFocus
            aria-label="恢复原因"
            placeholder="填写恢复原因，将记入公司审计日志"
            rows={2}
            maxLength={200}
            showCount
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          {restore.isError && (
            <Alert type="error" title={toApiError(restore.error).message} />
          )}
        </Modal>
      )}
    </Drawer>
  );
}
