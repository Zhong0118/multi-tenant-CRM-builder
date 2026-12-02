"use client";
import { Alert, Button, Input, Modal, Radio, Select, Upload } from "antd";
import { UploadOutlined } from "@ant-design/icons";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import {
  accept,
  fileRequest,
  scopeLabel,
  uploadBody,
  type ObjectOption,
  type Scope,
} from "./files-api";
import styles from "./files.module.css";

export function FileUpload({
  admin,
  objects,
  base,
  close,
  saved,
}: {
  admin: boolean;
  objects: ObjectOption[];
  base: string;
  close: () => void;
  saved: () => void;
}) {
  const [scope, setScope] = useState<Exclude<Scope, "RECORD">>(
    admin ? "COMPANY" : "PERSONAL",
  );
  const [title, setTitle] = useState(""),
    [file, setFile] = useState<File>(),
    [object, setObject] = useState<string>(),
    [publish, setPublish] = useState(false);
  const mutation = useMutation({
    mutationFn: async () => {
      if (!file) return;
      const fields: Record<string, string> = { scope };
      if (title.trim()) fields.title = title.trim();
      if (scope === "OBJECT" && object) fields.objectCode = object;
      if (scope === "COMPANY")
        fields.status = admin && publish ? "PUBLISHED" : "DRAFT";
      await fileRequest(base, {
        method: "POST",
        body: uploadBody(file, fields),
      });
    },
    onSuccess: saved,
  });
  return (
    <Modal
      open
      title="上传文件"
      onCancel={close}
      onOk={() => mutation.mutate()}
      okText={scope === "COMPANY" && !admin ? "提交草稿" : "上传"}
      confirmLoading={mutation.isPending}
      okButtonProps={{ disabled: !file || (scope === "OBJECT" && !object) }}
    >
      <div className={styles.form}>
        <label>归属</label>
        <Radio.Group
          aria-label="文件归属"
          value={scope}
          onChange={(e) => setScope(e.target.value)}
          options={(admin
            ? (["COMPANY", "OBJECT", "PERSONAL"] as const)
            : (["PERSONAL", "COMPANY"] as const)
          ).map((value) => ({ value, label: scopeLabel[value] }))}
        />
        {scope === "OBJECT" && (
          <label>
            业务表
            <Select
              aria-label="业务表"
              value={object}
              onChange={setObject}
              options={objects.map((o) => ({ value: o.code, label: o.name }))}
            />
          </label>
        )}
        <label>
          标题
          <Input
            value={title}
            maxLength={180}
            placeholder="默认使用文件名"
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <Upload
          accept={accept}
          maxCount={1}
          beforeUpload={(f) => {
            setFile(f);
            return false;
          }}
          onRemove={() => setFile(undefined)}
        >
          <Button icon={<UploadOutlined />}>选择文件</Button>
        </Upload>
        {scope === "COMPANY" && admin && (
          <Radio.Group
            aria-label="发布状态"
            value={publish}
            onChange={(e) => setPublish(e.target.value)}
            options={[
              { label: "保存草稿", value: false },
              { label: "立即发布", value: true },
            ]}
          />
        )}
        {mutation.isError && (
          <Alert type="error" title={mutation.error.message} />
        )}
      </div>
    </Modal>
  );
}
