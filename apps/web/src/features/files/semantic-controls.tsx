import { Alert, Button, Input, Modal } from "antd";
import { useState } from "react";
import {
  fileRequest,
  type FilePage,
  type Library,
  type SemanticConfig,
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
  const action = useSemanticAction(refresh);
  const { modelKey, enabled } = config;
  const settings = dialog === "settings";
  const company = library === "COMPANY";
  const q = text.trim();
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
              : { library, category, q, modelKey },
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
      {company && admin && (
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
                <span>此设置影响公司知识库和每位成员的个人知识库。</span>
                {enabled ? (
                  <span>
                    暂停后，成员无法使用该模型检索或建立语义索引。关键词检索仍可用。
                  </span>
                ) : (
                  <span>
                    启用后，成员每次检索、资料管理者每份正文建索引前均需确认发送。调用模型会消耗
                    AI 额度。启用时不会自动发送资料。
                  </span>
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
                <span>
                  本次仅向此模型发送检索内容，会消耗 AI
                  额度。语义检索只覆盖已建立语义索引的资料，不可用时转为关键词检索。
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
