"use client";

import { ReadOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Checkbox,
  Input,
  Modal,
  Segmented,
  Select,
  Switch,
} from "antd";
import { useState } from "react";
import type { components } from "@crm/contracts";
import { OVERLAY_SIZE } from "@/components/feedback/overlay-size";
import { browserApiOrigin } from "@/lib/api/api-origin";
import {
  fetchFiles,
  fileQueryOptions,
  fileRequest,
  filesUrl,
  type FilePage,
  type Library,
} from "@/features/files/files-api";
import { hitLocation } from "@/features/files/file-reader";
import { useSemanticAction } from "@/features/files/use-semantic-action";
import styles from "./knowledge.module.css";

type Schema = components["schemas"];
type Config = Schema["KnowledgeConfigDto"];
type Preview = Schema["KnowledgePreviewDto"];
type Props = {
  tenantCode: string;
  memberId: string;
  conversationId?: string;
  writingScope?: { value?: Library; change: (value?: Library) => void };
  draft: string;
  disabled: boolean;
  onComplete: (turn: Schema["KnowledgeTurnDto"]) => void;
};

export function KnowledgeLookup(props: Props) {
  const [open, setOpen] = useState(false);
  const base =
    browserApiOrigin() +
    "/api/v1/workspaces/" +
    encodeURIComponent(props.tenantCode) +
    "/ai/knowledge";
  const access = useQuery({
    ...fileQueryOptions,
    queryKey: ["ai-knowledge", props.tenantCode, props.memberId],
    queryFn: async ({ signal }) =>
      (
        await fileRequest(base, { signal, cache: "no-store" })
      ).json() as Promise<Config>,
  });
  const config = access.data;
  if (
    !config?.modelKey ||
    access.isError ||
    (!config.enabled && !config.canManage && !config.assistantEnabled)
  )
    return null;
  return (
    <>
      {props.writingScope && config.assistantEnabled && (
        <Select
          aria-label="写作查库范围"
          disabled={props.disabled}
          size="small"
          value={props.writingScope.value ?? "auto"}
          options={[
            { label: "自动查阅授权资料", value: "auto" },
            { label: "仅公司知识库", value: "COMPANY" },
            ...(config.personalEnabled
              ? [{ label: "仅我的知识库", value: "PERSONAL" }]
              : []),
          ]}
          onChange={(v) =>
            props.writingScope?.change(
              v === "COMPANY" || v === "PERSONAL" ? v : undefined,
            )
          }
        />
      )}
      <Button
        type="text"
        size="small"
        icon={<ReadOutlined aria-hidden />}
        disabled={access.isFetching || (props.disabled && !config.canManage)}
        onClick={() => setOpen(true)}
      >
        查知识库
      </Button>
      {open && (
        <KnowledgeDialog
          key={JSON.stringify([
            config.modelKey,
            config.rerankKey,
            config.enabled,
            config.canManage,
          ])}
          {...props}
          base={base}
          config={{ ...config, modelKey: config.modelKey }}
          verifiedAt={access.isFetching ? undefined : access.dataUpdatedAt}
          refresh={() => void access.refetch()}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

function KnowledgeDialog({
  tenantCode,
  memberId,
  conversationId,
  draft,
  disabled,
  onComplete,
  base,
  config,
  verifiedAt,
  refresh,
  close,
}: Props & {
  base: string;
  config: Config & { modelKey: string };
  verifiedAt?: number;
  refresh: () => void;
  close: () => void;
}) {
  const [settings, setSettings] = useState(!config.enabled);
  const [library, setLibrary] = useState<Library>("COMPANY");
  const [question, setQuestion] = useState(draft.trim());
  const [hybrid, setHybrid] = useState(false);
  // Confirmation tokens and excerpts live only for this dialog and question.
  const [result, setResult] = useState<{ at: number; page: Preview }>();
  const [checked, setChecked] = useState<number[]>([]);
  const preview =
    verifiedAt && result?.at === verifiedAt ? result.page : undefined;
  const chosen = preview?.items.filter((_, i) => checked.includes(i)) ?? [];
  const action = useSemanticAction(() => {
    reset();
    refresh();
  });
  const { modelKey, model, provider, enabled } = config;
  const q = question.trim();
  const embedding = useQuery({
    ...fileQueryOptions,
    queryKey: ["ai-knowledge-embedding", tenantCode, memberId, library],
    enabled: !settings && enabled,
    queryFn: async ({ signal }) =>
      (
        await fetchFiles<FilePage>(
          filesUrl(tenantCode) + "?library=" + library + "&limit=1",
          signal,
        )
      ).semantic ?? null,
  });
  const semantic =
    embedding.isSuccess && !embedding.isFetching && embedding.data?.enabled
      ? embedding.data
      : undefined;
  const canAsk =
    !!verifiedAt && !disabled && !action.pending && !!q && q.length <= 180;

  function reset() {
    setResult(undefined);
    setChecked([]);
    action.clear();
  }
  function toggle(library: Library, enabled: boolean) {
    if (!verifiedAt || action.pending) return;
    void action.run(async (signal) => {
      const body: Schema["AssistantKnowledgeAccessDto"] = {
        library,
        enabled,
        modelKey,
        rerankKey: config.rerankKey,
      };
      await fileRequest(base + "/assistant", {
        signal,
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!signal.aborted) refresh();
    });
  }
  function submit() {
    if (!verifiedAt || action.pending) return;
    if (!settings && (!canAsk || !enabled || (preview && !chosen.length)))
      return;
    void action.run(async (signal) => {
      const init = {
        signal,
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
      } as const;
      if (settings) {
        if (!config.canManage) return;
        await fileRequest(base, {
          ...init,
          method: "PUT",
          body: JSON.stringify({ enabled: !enabled, modelKey }),
        });
        if (!signal.aborted) {
          close();
          refresh();
        }
        return;
      }
      if (!preview) {
        const body: Schema["KnowledgePreviewQueryDto"] = {
          library,
          q,
          modelKey,
          ...(semantic && hybrid && { embeddingKey: semantic.modelKey }),
        };
        const page = (await (
          await fileRequest(base + "/preview", {
            ...init,
            method: "POST",
            body: JSON.stringify(body),
          })
        ).json()) as Preview;
        if (!signal.aborted) {
          setChecked([]);
          setResult({ at: verifiedAt, page });
        }
        return;
      }
      const body: Schema["KnowledgeAnswerDto"] = {
        library,
        q,
        modelKey,
        conversationId,
        passages: chosen.map(({ fileId, versionId, hit, token }) => ({
          fileId,
          versionId,
          start: hit.start,
          token,
        })),
      };
      const response = await fileRequest(base + "/answers", {
        ...init,
        method: "POST",
        body: JSON.stringify(body),
      }).catch((error: unknown) => {
        // A refused or expired confirmation must not leave stale excerpts
        // on screen, nor offer a blind retry of a potentially billed request.
        reset();
        refresh();
        throw error;
      });
      const turn = (await response.json()) as Schema["KnowledgeTurnDto"];
      if (!signal.aborted) {
        close();
        onComplete(turn);
      }
    });
  }

  return (
    <Modal
      open
      title={settings ? "知识库问答授权" : "查知识库"}
      width={OVERLAY_SIZE.drawer}
      onCancel={() => {
        if (!action.pending) close();
      }}
      closable={!action.pending}
      cancelButtonProps={{ disabled: action.pending }}
      confirmLoading={action.pending}
      onOk={submit}
      footer={settings ? null : undefined}
      okText={
        preview
          ? "确认发送并回答"
          : hybrid && semantic
            ? "确认混合检索"
            : "查找片段"
      }
      okButtonProps={{
        disabled:
          !verifiedAt ||
          (!settings && (!canAsk || (!!preview && !chosen.length))),
      }}
    >
      <div className={styles.body}>
        {settings ? (
          <>
            <strong>
              {provider} · {model}
            </strong>
            <div className={styles.row}>
              <strong>企业知识库 AI 问答</strong>
              <Switch
                aria-label="企业知识库 AI 问答"
                checked={config.assistantEnabled}
                disabled={!verifiedAt || action.pending || !config.canManage}
                onChange={(value) => toggle("COMPANY", value)}
              />
            </div>
            <span className={styles.meta}>
              开启后，主助手和「帮我写」可自动将公司知识库中可读的原文、邻段和表头发送给上述文字模型，无需逐次确认。语义检索可用时，还会向已授权的向量模型发送检索词。请核对外发许可、服务地域和费用。
            </span>
            {config.rerankModel && (
              <span className={styles.meta}>
                套餐支持精排时，检索词和候选片段（含本人允许参与的个人库资料）将发送给精排模型{" "}
                {config.rerankProvider} · {config.rerankModel}，并消耗 AI 额度。
              </span>
            )}
            {config.assistantEnabled && (
              <>
                <div className={styles.row}>
                  <strong>我的知识库参与问答</strong>
                  <Switch
                    aria-label="我的知识库参与问答"
                    checked={config.personalEnabled}
                    disabled={!verifiedAt || action.pending}
                    onChange={(value) => toggle("PERSONAL", value)}
                  />
                </div>
                <span className={styles.meta}>
                  允许主助手和「帮我写」查阅本人收录的个人文件、业务表资料和私人记录附件。涉及记录附件时，回答生成后会再次核验权限。公司关闭问答或切换模型后需重新开启。
                </span>
              </>
            )}
            {config.canManage && (
              <>
                <div className={styles.row}>
                  <strong>逐次确认问答</strong>
                  <Switch
                    aria-label="逐次确认问答"
                    checked={enabled}
                    disabled={!verifiedAt || action.pending}
                    onChange={submit}
                  />
                </div>
                <span className={styles.meta}>
                  独立授权成员手动选择公司库或个人库片段，逐次确认后将问题和原文发送给上述文字模型。
                </span>
              </>
            )}
            {enabled && (
              <Button
                disabled={action.pending}
                onClick={() => setSettings(false)}
              >
                返回查找
              </Button>
            )}
          </>
        ) : (
          <>
            <Segmented<Library>
              aria-label="查找范围"
              block
              disabled={action.pending}
              options={[
                { label: "公司知识库", value: "COMPANY" },
                { label: "我的知识库", value: "PERSONAL" },
              ]}
              value={library}
              onChange={(value) => {
                reset();
                setLibrary(value);
                setHybrid(false);
              }}
            />
            <Input.TextArea
              autoFocus
              aria-label="知识库问题"
              autoSize={{ minRows: 2, maxRows: 4 }}
              value={question}
              disabled={action.pending}
              placeholder="输入问题，例如，退款需要谁审批"
              maxLength={180}
              onChange={(event) => {
                reset();
                setQuestion(event.target.value);
              }}
            />
            {q.length > 180 && (
              <Alert type="warning" title="请将问题缩短至 180 个字符以内" />
            )}
            {semantic && (
              <Checkbox
                disabled={action.pending}
                checked={hybrid}
                onChange={(event) => {
                  reset();
                  setHybrid(event.target.checked);
                }}
              >
                使用混合检索
              </Checkbox>
            )}
            {!preview && (
              <span className={styles.meta}>
                {semantic && hybrid
                  ? "如需语义检索，只会向 " +
                    semantic.provider +
                    " · " +
                    semantic.model +
                    " 发送问题，可能产生费用。"
                  : "先用关键词在当前库查找，不调用模型。找到片段后由你决定发送哪些内容。"}
              </span>
            )}
            {preview?.reason && <Alert type="info" title={preview.reason} />}
            {preview &&
              (preview.items.length ? (
                <>
                  <div className={styles.row}>
                    <strong>选择原文片段 · {chosen.length} / 3</strong>
                    <Button
                      size="small"
                      type="link"
                      disabled={action.pending}
                      onClick={reset}
                    >
                      重新查找
                    </Button>
                  </div>
                  <div className={styles.passages}>
                    {preview.items.map((item, index) => {
                      const selected = checked.includes(index);
                      return (
                        <Checkbox
                          key={item.token}
                          className={styles.passage}
                          classNames={{ icon: styles.passageCheck }}
                          checked={selected}
                          disabled={
                            action.pending ||
                            (!selected && checked.length === 3)
                          }
                          onChange={() =>
                            setChecked(
                              selected
                                ? checked.filter((i) => i !== index)
                                : [...checked, index],
                            )
                          }
                        >
                          <span className={styles.passageTitle}>
                            <strong>{item.title}</strong>
                            <span className={styles.meta}>
                              V{item.versionNumber} ·{" "}
                              {hitLocation(item.filename, item.hit)}
                            </span>
                          </span>
                          <span className={styles.excerpt}>{item.text}</span>
                        </Checkbox>
                      );
                    })}
                  </div>
                  <div className={styles.meta}>
                    确认后仅将问题和所选片段发送给{" "}
                    <strong>
                      {provider} · {model}
                    </strong>
                    。
                    <br />
                    不附带当前记录或历史对话。回答会消耗 AI 额度，可能产生费用。
                  </div>
                </>
              ) : (
                <Alert
                  type="info"
                  title="没有可引用的片段，请调整问题或切换知识库"
                />
              ))}
            {(config.canManage || config.assistantEnabled) && (
              <Button
                className={styles.settings}
                type="link"
                size="small"
                disabled={action.pending}
                onClick={() => {
                  reset();
                  setSettings(true);
                }}
              >
                {config.canManage ? "管理问答授权" : "问答设置"}
              </Button>
            )}
          </>
        )}
        {action.error && <Alert type="error" title={action.error} />}
      </div>
    </Modal>
  );
}
