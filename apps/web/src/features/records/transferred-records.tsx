"use client";

import type { components } from "@crm/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Drawer,
  Popconfirm,
  Space,
  Table,
  Typography,
} from "antd";
import Link from "next/link";
import { useState } from "react";
import { OVERLAY_SIZE } from "@/components/feedback/overlay-size";
import { dataOrThrow } from "@/features/objects/object-api";
import { browserApiClient } from "@/lib/api/browser-client";
import { toApiError } from "@/lib/api/api-error";
import { formatDateTime } from "./record-display-value";

type Row = components["schemas"]["TransferredRecordDto"];
const path =
  "/api/v1/workspaces/{tenantCode}/objects/{objectCode}/transferred-records";
const limit = 20;

export function TransferredRecordsDrawer({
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
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: [
      "workspace",
      tenantCode,
      "transferred-records",
      objectCode,
      page,
    ],
    queryFn: async () =>
      dataOrThrow(
        await browserApiClient.GET(path, {
          params: { path: { tenantCode, objectCode }, query: { page, limit } },
        }),
      ),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const restore = useMutation({
    mutationFn: async (row: Row) =>
      dataOrThrow(
        await browserApiClient.POST(`${path}/{recordId}/restore`, {
          params: { path: { tenantCode, objectCode, recordId: row.id } },
          body: { executionId: row.executionId },
        }),
      ),
    onSettled: async (result) => {
      const { data } = await list.refetch();
      if (data && page > 1 && !data.items.length)
        setPage(Math.max(1, Math.ceil(data.total / limit)));
      if (result) await onRestored();
    },
  });

  return (
    <Drawer
      open
      title={objectName + " · 已转出记录"}
      size={OVERLAY_SIZE.wide}
      onClose={() => {
        if (!restore.isPending) onClose();
      }}
    >
      <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
        <Typography.Text type="secondary">
          这些记录已通过自动化转出。点击标题查看原记录和历史，恢复显示后可在本表中再次找到它。
        </Typography.Text>
        {restore.isError && (
          <Alert
            type="error"
            showIcon
            title={toApiError(restore.error).message}
          />
        )}
        {restore.isSuccess && (
          <Alert
            type="success"
            showIcon
            title={
              restore.data.restored ? "已在本表恢复显示" : "该记录已恢复显示"
            }
          />
        )}
        {list.isError ? (
          <Alert
            type="error"
            showIcon
            title={toApiError(list.error).message}
            action={
              <Button size="small" onClick={() => void list.refetch()}>
                重试
              </Button>
            }
          />
        ) : (
          <Table<Row>
            size="small"
            rowKey="executionId"
            dataSource={list.data?.items}
            loading={list.isFetching}
            locale={{ emptyText: "暂无已转出记录" }}
            scroll={{ x: 620 }}
            pagination={{
              current: page,
              total: list.data?.total ?? 0,
              pageSize: limit,
              showSizeChanger: false,
              disabled: restore.isPending,
              onChange: (next) => {
                restore.reset();
                setPage(next);
              },
            }}
            columns={[
              {
                title: "原记录",
                render: (_, row) => (
                  <Link
                    prefetch={false}
                    href={`/workspace/${encodeURIComponent(tenantCode)}/objects/${encodeURIComponent(objectCode)}/${encodeURIComponent(row.id)}`}
                  >
                    {row.title || objectName} #{row.recordNo}
                  </Link>
                ),
              },
              { title: "转出规则", dataIndex: "ruleLabel" },
              {
                title: "转出时间",
                width: 170,
                render: (_, row) => formatDateTime(row.transferredAt, timeZone),
              },
              {
                title: "操作",
                width: 104,
                render: (_, row) => (
                  <Popconfirm
                    title={`在本表恢复显示 #${row.recordNo}？`}
                    description="只恢复原记录的显示，目标记录和业务历史保持不变。"
                    okText="确认恢复"
                    cancelText="取消"
                    onConfirm={() => restore.mutate(row)}
                  >
                    <Button
                      size="small"
                      disabled={list.isFetching || restore.isPending}
                      loading={
                        restore.isPending &&
                        restore.variables.executionId === row.executionId
                      }
                    >
                      恢复显示
                    </Button>
                  </Popconfirm>
                ),
              },
            ]}
          />
        )}
      </Space>
    </Drawer>
  );
}
