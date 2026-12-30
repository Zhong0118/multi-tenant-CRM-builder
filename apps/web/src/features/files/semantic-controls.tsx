import { Alert, Button, Input, Modal, Segmented, Switch } from "antd";
import { useState } from "react";
import {
  fileRequest,
  type FilePage,
  type Library,
  type SemanticConfig,
  type SemanticMode,
} from "./files-api";
import { useSemanticAction } from "./use-semantic-action";
import styles from "./files.module.css";

export function SemanticControls({
  config,
  base,
  library,
  category,
  admin,
  search,
  refresh,
  onResult,
}: {
  config: SemanticConfig;
  base: string;
  library: Library;
  category?: string;
  admin: boolean;
  search: string;
  refresh: () => void;
  onResult: (page: FilePage, q: string) => void;
}) {
  const [dialog, setDialog] = useState<"search" | "settings">();
  const [text, setText] = useState("");
  const [mode, setMode] = useState<SemanticMode>("hybrid");
  const action = useSemanticAction(refresh);
  const { modelKey, enabled } = config;
  const settings = dialog === "settings";
  const company = library === "COMPANY";
  const q = text.trim();
  function automate(checked: boolean) {
    void action.run(async (signal) => {
      await fileRequest(base + "/semantic-automation", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelKey, library, enabled: checked }),
        signal,
      });
      if (!signal.aborted) {
        refresh();
        setDialog(undefined);
      }
    });
  }
  function submit() {
    if (settings ? !(admin && company) : !(enabled && q)) return;
    void action.run(async (signal) => {
      const response = await fileRequest(
        base + (settings ? "/semantic-access" : "/semantic-search"),
        {
          method: settings ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            settings
              ? { modelKey, enabled: !enabled }
              : { library, category, q, modelKey, mode },
          ),
          signal,
          cache: "no-store",
        },
      );
      if (settings) {
        if (signal.aborted) return;
        refresh();
      } else {
        const page = (await response.json()) as FilePage;
        if (signal.aborted) return;
        onResult(page, q);
      }
      setText("");
      setDialog(undefined);
    });
  }

  return (
    <>
      {((company && admin) ||
        (!company && enabled && (config.canIndex || config.automatic))) && (
        <Button
          onClick={() => {
            action.clear();
            setDialog("settings");
          }}
        >
          语义检索设置
        </Button>
      )}
      {enabled && (
        <Button
          onClick={() => {
            action.clear();
            setText(search);
            setMode("hybrid");
            setDialog("search");
          }}
        >
          语义检索
        </Button>
      )}
      {dialog && (
        <Modal
          open
          title={settings ? "语义检索设置" : "按含义查找资料"}
          onCancel={() => {
            if (settings && action.pending) return;
            action.stop();
            setText("");
            setDialog(undefined);
          }}
          footer={settings && !company ? null : undefined}
          okText={settings ? (enabled ? "暂停使用" : "允许使用") : "确认检索"}
          okButtonProps={{ disabled: !settings && !q }}
          confirmLoading={action.pending}
          onOk={submit}
        >
          <div className={styles.form}>
            <strong className={styles.categoryText}>
              {config.provider} · {config.model}
            </strong>
            {settings ? (
              <>
                {enabled && (config.canIndex || config.automatic) && (
                  <>
                    <label>
                      <Switch
                        aria-label="新收录资料自动后台建索引"
                        checked={!!config.automatic}
                        loading={action.pending}
                        onChange={automate}
                      />{" "}
                      新收录资料自动后台建索引
                    </label>
                    <span>
                      开启后，{company ? "公司知识库" : "我的知识库"}
                      新收录或重建关键词索引的资料会分批发送正文给上方模型，消耗
                      AI
                      额度。关闭会取消未完成的自动任务，已发送的批次可能计费。
                    </span>
                  </>
                )}
                {company && (
                  <>
                    <span>
                      下方的模型使用授权影响公司库和每位成员的个人库。
                    </span>
                    {enabled ? (
                      <span>
                        暂停后，成员无法使用该模型检索或建立语义索引。关键词检索仍可用。
                      </span>
                    ) : (
                      <span>
                        启用后，每次检索和手动建索引前均需确认发送。调用模型会消耗
                        AI 额度。启用时不会自动发送资料。
                      </span>
                    )}
                  </>
                )}
              </>
            ) : (
              <>
                <label>
                  <span className={styles.categoryText}>
                    {company ? "公司知识库" : "我的知识库"} ·{" "}
                    {category ?? "全部分类"}
                  </span>
                  <Input
                    aria-label="语义检索内容"
                    autoFocus
                    value={text}
                    maxLength={180}
                    disabled={action.pending}
                    onChange={(event) => setText(event.target.value)}
                    placeholder="客户取消订单后如何退回款项"
                  />
                </label>
                <div>
                  <Segmented<SemanticMode>
                    block
                    aria-label="检索方式"
                    options={[
                      { label: "混合检索", value: "hybrid" },
                      { label: "仅语义", value: "semantic" },
                    ]}
                    value={mode}
                    onChange={setMode}
                    disabled={action.pending}
                  />
                  <div className={styles.meta}>
                    {mode === "hybrid"
                      ? "结合关键词和语义查找。识别到完整编号时仅做精确匹配，不调用模型。"
                      : "按含义查找，仅覆盖已建立语义索引的资料。"}
                  </div>
                </div>
                <span>
                  调用模型时仅发送上方检索内容，会消耗 AI
                  额度，可能产生费用。语义检索不可用时自动改用关键词。
                </span>
              </>
            )}
            {action.error && <Alert type="error" title={action.error} />}
          </div>
        </Modal>
      )}
    </>
  );
}
