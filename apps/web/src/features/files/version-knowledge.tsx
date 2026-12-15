"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, AutoComplete, Button, Input, Modal, Popconfirm } from "antd";
import { useId, useState } from "react";
import {
  fetchFiles,
  fileAccessLost,
  fileQueryOptions,
  fileRequest,
  type FilePage,
  type FileVersion,
  type Library,
} from "./files-api";
import styles from "./version-knowledge.module.css";

function CategoryField({
  base,
  queryKey,
  library,
  value,
  onChange,
}: {
  base: string;
  queryKey: string[];
  library: Library;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const categories = useQuery({
    ...fileQueryOptions,
    queryKey: [...queryKey, "list", "categories", library],
    queryFn: async ({ signal }) => {
      const page = await fetchFiles<FilePage>(
        base + "?library=" + library + "&limit=1",
        signal,
      );
      return page.categories ?? [];
    },
  });
  return (
    <div className={styles.field}>
      <label htmlFor={id}>知识库分类</label>
      <AutoComplete<string>
        id={id}
        value={value}
        onChange={onChange}
        showSearch={{ filterOption: true }}
        options={
          categories.isSuccess && !categories.isFetching
            ? categories.data.map((value) => ({ value }))
            : []
        }
      >
        <Input maxLength={40} placeholder="选择或输入分类，留空归入未分类" />
      </AutoComplete>
    </div>
  );
}

export function VersionKnowledge({
  version,
  knowledge,
  base,
  url,
  queryKey,
  disabled,
  onChange,
}: {
  version: Pick<FileVersion, "id" | "filename" | "versionNumber">;
  knowledge: NonNullable<FileVersion["knowledge"]>;
  base: string;
  url: string;
  queryKey: string[];
  disabled: boolean;
  onChange: (removed: boolean) => Promise<void>;
}) {
  const { library, category, canManage } = knowledge;
  const company = library === "COMPANY";
  const label = company ? "公司知识库" : "我的知识库";
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const mutation = useMutation({
    mutationFn: async (change: { category: string | null } | "index") => {
      const path = url + "/versions/" + version.id + "/knowledge";
      if (change === "index") {
        await fileRequest(path + "/index", { method: "PUT" });
        return;
      }
      await fileRequest(
        path,
        change.category === null
          ? { method: "DELETE" }
          : {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(change),
            },
      );
    },
    onSuccess: async (_, change) => {
      setEditing(false);
      await onChange(change !== "index" && change.category === null);
    },
    onError: async (error) => {
      if (fileAccessLost(error)) {
        setEditing(false);
        await onChange(true);
      } else if ("status" in error && error.status === 400) {
        // A newer release can retire this version while the dialog is open.
        // Refresh the pinned read too, never apply this edit to the new release.
        await onChange(false);
      }
    },
  });
  if (!canManage && !category) return null;
  const action = category ? "调整分类" : "加入" + label;
  const busy = disabled || mutation.isPending;
  const failure = mutation.isError && (
    <Alert type="error" title={mutation.error.message} />
  );
  return (
    <div className={styles.actions}>
      {category && (
        <span>
          {label} · {category}
        </span>
      )}
      {canManage && (
        <>
          {category && knowledge.indexed === false && (
            <Button
              size="small"
              disabled={busy}
              loading={mutation.isPending && mutation.variables === "index"}
              onClick={() => mutation.mutate("index")}
            >
              补建关键词索引
            </Button>
          )}
          <Button
            size="small"
            disabled={busy}
            onClick={() => {
              mutation.reset();
              setName(category ?? "");
              setEditing(true);
            }}
          >
            {action}
          </Button>
          {category && (
            <Popconfirm
              title={"将 V" + version.versionNumber + " 移出" + label + "？"}
              description={
                company
                  ? "公司成员将无法在知识库中检索此版本。文件和原有访问权限保留。"
                  : "仅移除你的收藏，原件和访问权限保留。"
              }
              okText="确认移出"
              onConfirm={() => mutation.mutate({ category: null })}
            >
              <Button size="small" type="text" disabled={busy}>
                移出知识库
              </Button>
            </Popconfirm>
          )}
          {editing ? (
            <Modal
              open
              title={action}
              onCancel={() => setEditing(false)}
              okText={category ? "保存分类" : "确认加入"}
              onOk={() => mutation.mutate({ category: name.trim() })}
              confirmLoading={mutation.isPending}
              okButtonProps={{ disabled: busy }}
            >
              <strong className={styles.filename}>
                V{version.versionNumber} · {version.filename}
              </strong>
              <p className={styles.hint}>
                {company
                  ? "本公司成员可在公司知识库检索此版本。新版生效后需重新收录。"
                  : "这条收藏仅你可见。失去原件访问权限后，收藏也将不可见。"}
              </p>
              <CategoryField
                base={base}
                queryKey={queryKey}
                library={library}
                value={name}
                onChange={setName}
              />
              {failure}
            </Modal>
          ) : (
            failure
          )}
        </>
      )}
    </div>
  );
}
