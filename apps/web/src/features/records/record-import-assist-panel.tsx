"use client";

import {
  Alert,
  Button,
  Checkbox,
  Collapse,
  Popconfirm,
  Typography,
} from "antd";

import { AiBadge } from "@/components/ai/ai-badge";
import { AiSparkIcon } from "@/components/icons/ai-spark-icon";
import type { useRecordImportAssist } from "./use-record-import-assist";
import importStyles from "./record-import.module.css";

export function ImportAssistPanel({
  assist,
  columnsReady,
  headers,
  busy,
}: {
  assist: ReturnType<typeof useRecordImportAssist>;
  columnsReady: boolean;
  headers?: string[];
  busy: boolean;
}) {
  const { preview, current } = assist;
  return (
    <>
      {assist.notice && <Alert type="info" showIcon title={assist.notice} />}
      {preview && (
        <section aria-label="AI 文件对照" className={importStyles.assist}>
          <Typography.Paragraph className={importStyles.assistSummary}>
            <AiSparkIcon aria-hidden className={importStyles.aiMark} />
            {preview.unresolvedColumns && preview.unresolvedValues
              ? `还有列和 ${preview.unresolvedValues} 个取值没对上`
              : preview.unresolvedColumns
                ? "还有列没对上"
                : preview.unresolvedValues
                  ? `还有 ${preview.unresolvedValues} 个取值没对上`
                  : preview.needed
                    ? "表头或日期格式待确认"
                    : columnsReady
                      ? "已完成对照"
                      : "列对照待补全"}
          </Typography.Paragraph>
          {assist.pending ? (
            <>
              <span role="status">正在生成对照 · 已等 {assist.elapsed} 秒</span>{" "}
              <Button onClick={() => assist.cancel("已取消，手动对照已保留")}>
                取消生成
              </Button>
            </>
          ) : (
            !assist.attempted &&
            preview.needed && (
              <Button
                icon={<AiSparkIcon aria-hidden />}
                disabled={busy}
                onClick={() => void assist.generate()}
              >
                AI 帮我对列
              </Button>
            )
          )}
          {!assist.attempted && preview.needed && (
            <small>将发送打码后的表头与样例</small>
          )}
          {!assist.attempted && (
            <Collapse
              size="small"
              items={[
                {
                  key: "scope",
                  label: "查看发送范围",
                  children: (
                    <>
                      <p>
                        将发送打码后的表头与样例、低基数未解值及频数。取消勾选即可排除整列。
                      </p>
                      {preview.partial && (
                        <p>仅部分取值可提供建议，余项请手动核对</p>
                      )}
                      {preview.request.columns.map((column, i) => {
                        const label = headers?.[i] || column.header;
                        const privateColumn =
                          column.excluded && !assist.excluded.includes(i);
                        return (
                          <div key={i}>
                            <Checkbox
                              checked={
                                !privateColumn && !assist.excluded.includes(i)
                              }
                              disabled={busy || privateColumn}
                              onChange={(e) =>
                                assist.excludeColumn(i, !e.target.checked)
                              }
                            >
                              {label || "空表头"}（C{i + 1}） ·{" "}
                              {column.samples.length} 个样例 ·{" "}
                              {column.values?.length ?? 0} 个取值
                            </Checkbox>
                          </div>
                        );
                      })}
                    </>
                  ),
                },
              ]}
            />
          )}
          {current && (
            <small className={importStyles.generatedAt}>
              <AiBadge />
              {new Date(current.plan.generatedAt).toLocaleTimeString()}
            </small>
          )}
          {assist.canRestore &&
            (assist.draftChanged ? (
              <Popconfirm
                title="恢复后将覆盖生成建议以来的人工修改"
                onConfirm={assist.restore}
                okText="恢复"
                cancelText="取消"
              >
                <Button disabled={busy}>恢复到 AI 之前的对照</Button>
              </Popconfirm>
            ) : (
              <Button disabled={busy} onClick={assist.restore}>
                恢复到 AI 之前的对照
              </Button>
            ))}
        </section>
      )}
    </>
  );
}
