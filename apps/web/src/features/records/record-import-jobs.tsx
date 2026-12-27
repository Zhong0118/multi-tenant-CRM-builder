"use client";

import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Empty,
  Popconfirm,
  Progress,
  Space,
  Spin,
  Tag,
} from "antd";
import { toApiError } from "@/lib/api/api-error";
import { formatDateTime } from "./record-display-value";
import { downloadImportCsv, importCsv } from "./record-import-file";
import {
  importJobApi,
  type ImportJob,
  type JobAction,
  type JobScope,
} from "./record-import-job-api";
import styles from "./record-import.module.css";

const statuses = {
  STAGING: ["暂存中", "default"],
  QUEUED: ["排队中", "processing"],
  RUNNING: ["导入中", "processing"],
  PAUSED: ["已暂停", "default"],
  COMPLETED: ["已完成", "success"],
  FAILED: ["已中断", "error"],
  CANCELLED: ["已取消", "default"],
};

function active(job: ImportJob) {
  return job.status === "QUEUED" || job.status === "RUNNING";
}

type Action = Exclude<JobAction, "submit"> | "download";

function useImportJobs(
  scope: JobScope,
  memberKey: string,
  onRevoked?: () => void,
) {
  const client = useQueryClient();
  const { tenantCode, objectCode } = scope;
  const queryKey = [
    "workspace",
    tenantCode,
    "importJobs",
    objectCode,
    memberKey,
  ];
  const jobs = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      try {
        return await importJobApi.list(scope, signal);
      } catch (error) {
        if (!signal.aborted && toApiError(error).status === 403) onRevoked?.();
        throw error;
      }
    },
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      !query.state.error && query.state.data?.some(active) ? 2500 : false,
  });
  // Refresh the underlying table after a job stops, even if the drawer was closed.
  const created = jobs.data?.reduce(
    (sum, job) => (active(job) ? sum : sum + job.created),
    0,
  );
  useEffect(() => {
    if (created)
      void client.invalidateQueries({
        queryKey: ["workspace", tenantCode, "records", objectCode],
      });
  }, [client, tenantCode, objectCode, created]);

  return { jobs, client, queryKey };
}

// Only mount after this user opened the job panel or submitted a job.
export function ImportProgress({
  scope,
  memberKey,
  onOpen,
  onIdle,
}: {
  scope: JobScope;
  memberKey: string;
  onOpen: () => void;
  onIdle: () => void;
}) {
  const { jobs } = useImportJobs(scope, memberKey);
  const running = jobs.data?.filter(active);
  const idle = jobs.isError || running?.length === 0;
  useEffect(() => {
    if (idle) onIdle();
  }, [idle, onIdle]);
  if (idle || !running?.length) return null;
  const [job] = running;
  return (
    <Button onClick={onOpen} size="small">
      {running.length > 1
        ? `后台导入 · ${running.length} 个任务`
        : `后台导入 ${job.created + job.failed + job.skipped}/${job.total}`}
    </Button>
  );
}

export function ImportJobs({
  scope,
  memberKey,
  timeZone,
  submittedId,
  onRevoked,
}: {
  scope: JobScope;
  memberKey: string;
  timeZone?: string;
  submittedId?: string;
  onRevoked: () => void;
}) {
  const { jobs, client, queryKey } = useImportJobs(scope, memberKey, onRevoked);
  const download = useRef<AbortController | null>(null);
  useEffect(() => () => download.current?.abort(), []);

  const execute = useMutation({
    // Never replay a control or download on reconnect after leaving the table.
    networkMode: "always",
    retry: false,
    mutationFn: async ({ id, action }: { id: string; action: Action }) => {
      if (action !== "download") {
        await importJobApi.control(scope, id, action);
        return;
      }
      const controller = new AbortController();
      download.current = controller;
      const rows = await importJobApi.results(scope, id, controller.signal);
      if (controller.signal.aborted) return;
      const status = {
        CREATED: "已新增",
        SKIPPED: "已跳过",
        FAILED: "失败",
        PENDING: "未处理",
      };
      downloadImportCsv(
        importCsv([
          ["源文件行号", "处理结果", "说明"],
          ...rows.map((item) => [
            String(item.rowNumber),
            status[item.status],
            item.message ?? "",
          ]),
        ]),
        `导入结果-${id.slice(0, 8)}.csv`,
      );
    },
    onError: (error) => {
      if (toApiError(error).status === 403) onRevoked();
    },
    onSettled: (_data, error, { action }) => {
      if (error || action !== "download")
        return client.invalidateQueries({ queryKey });
    },
  });

  return (
    <div className={styles.flow}>
      <div className={styles.footer}>
        <span>你在本表最近的 20 个任务，完成或取消后保留 7 天</span>
        <Button
          onClick={() => void jobs.refetch()}
          loading={jobs.isFetching && !jobs.data}
        >
          刷新
        </Button>
      </div>
      {submittedId && (
        <p role="status" className={styles.note}>
          任务 #{submittedId.slice(0, 8)} 已提交，可以关闭页面。返回本表的「导入
          Excel / CSV → 后台任务」即可查看进度。
        </p>
      )}
      {jobs.error ? (
        <Alert
          showIcon
          type="error"
          title="无法读取后台任务"
          description={toApiError(jobs.error).message}
        />
      ) : !jobs.data ? (
        <Spin />
      ) : !jobs.data.length ? (
        <Empty description="暂无后台导入任务" />
      ) : (
        <>
          {execute.error && (
            <Alert
              showIcon
              type="error"
              title="操作未完成"
              description={toApiError(execute.error).message}
            />
          )}
          {jobs.data.map((job) => {
            const { status, total, created, skipped, failed, staged } = job;
            const staging = status === "STAGING";
            const done = staging ? staged : created + skipped + failed;
            const retry = status === "FAILED" && job.retryable;
            const canCancel =
              staging || active(job) || retry || status === "PAUSED";
            const pending = execute.isPending;
            const delayed =
              active(job) &&
              !job.message &&
              jobs.dataUpdatedAt - Date.parse(job.updatedAt) > 120_000;
            const run = (action: Action) =>
              execute.mutate({ id: job.id, action });
            return (
              <section
                key={job.id}
                className={styles.step}
                aria-label={`任务 ${job.id.slice(0, 8)}`}
              >
                <h3 className={styles.stepTitle}>
                  <Tag color={statuses[status][1]}>{statuses[status][0]}</Tag>
                  {formatDateTime(job.createdAt, timeZone)}
                  <small>#{job.id.slice(0, 8)}</small>
                </h3>
                {staging ? (
                  <p className={styles.note}>
                    已暂存 {staged} / {total}{" "}
                    行。请在原页面继续提交。如果已关闭原页面，请取消任务并重选文件。
                  </p>
                ) : (
                  <p className={styles.verdictCounts}>
                    <span>
                      共 <b>{total}</b> 行
                    </span>
                    <span>
                      新增 <b>{created}</b>
                    </span>
                    <span>
                      跳过 <b>{skipped}</b>
                    </span>
                    <span data-tone={failed ? "danger" : undefined}>
                      失败 <b>{failed}</b>
                    </span>
                    <span>
                      未处理 <b>{total - done}</b>
                    </span>
                  </p>
                )}
                {(active(job) || staging || status === "PAUSED") && (
                  <Progress
                    percent={Math.floor((done / total) * 100)}
                    size="small"
                    status={active(job) ? "active" : "normal"}
                  />
                )}
                {job.message && <p className={styles.note}>{job.message}</p>}
                {delayed && (
                  <p className={styles.note}>
                    已超过两分钟没有进度，请联系管理员检查导入队列，避免重复提交。
                  </p>
                )}
                <Space wrap>
                  {active(job) && (
                    <Button
                      size="small"
                      disabled={pending}
                      aria-label="暂停"
                      onClick={() => run("pause")}
                    >
                      暂停
                    </Button>
                  )}
                  {(status === "PAUSED" || retry) && (
                    <Button
                      size="small"
                      disabled={pending}
                      onClick={() => run("resume")}
                    >
                      {retry ? "重试" : "继续导入"}
                    </Button>
                  )}
                  {!staging && staged === total && (
                    <Button
                      size="small"
                      disabled={pending}
                      onClick={() => run("download")}
                    >
                      下载结果
                    </Button>
                  )}
                  {canCancel && (
                    <Popconfirm
                      title="取消这个导入任务？"
                      description="已写入的记录会保留，剩余行将停止处理。"
                      onConfirm={() => run("cancel")}
                      okText="取消任务"
                      okButtonProps={{ danger: true }}
                      cancelText="返回"
                    >
                      <Button danger size="small" disabled={pending}>
                        取消任务
                      </Button>
                    </Popconfirm>
                  )}
                </Space>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
