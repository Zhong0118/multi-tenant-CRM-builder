"use client";

import { Button, Form, Space } from "antd";
import { UploadOutlined } from "@ant-design/icons";
import { useRef, useState } from "react";
import type { PublishedFieldView } from "@/features/objects/object-types";
import {
  type AttachmentItem,
  fileFormats,
  imageFormats,
  validateFieldFiles,
} from "./attachment-field-api";

export interface PendingFile {
  fieldId: string;
  file: File;
  formats: string;
  replaceId?: string;
}

// Keep files local until the record command succeeds. Cancel never writes a file.
export function AttachmentFormField({
  field,
  items,
  pending,
  onChange,
  disabled,
}: {
  field: PublishedFieldView;
  items: AttachmentItem[];
  pending: PendingFile[];
  onChange: (files: PendingFile[]) => void;
  disabled: boolean;
}) {
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const formats = field.config.display === "image" ? imageFormats : fileFormats;
  const limit = field.config.maxFiles ?? 10;
  const single = limit === 1;
  const selected = pending.filter((entry) => entry.fieldId === field.id);
  const remaining = single ? 1 : limit - items.length - selected.length;
  const editable = field.access === "EDIT" && !disabled;
  function select(files: File[]) {
    if (!files.length) return;
    try {
      validateFieldFiles(files, formats, remaining);
      const next = [
        ...(single
          ? pending.filter((entry) => entry.fieldId !== field.id)
          : pending),
        ...files.map((file) => ({
          file,
          fieldId: field.id,
          formats,
          replaceId: single ? items[0]?.id : undefined,
        })),
      ];
      if (
        next.length > 10 ||
        next.reduce((size, item) => size + item.file.size, 0) > 25 * 1024 * 1024
      )
        throw new Error("每条记录最多 10 个附件，合计不超过 25 MB。");
      onChange(next);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "文件不可用");
    }
  }
  return (
    <Form.Item
      label={field.label}
      htmlFor={"dynamic-field-" + field.fieldKey}
      validateStatus={error ? "error" : undefined}
      help={error || undefined}
      extra={
        field.config.help ||
        (editable ? "保存记录后上传，单个文件不超过 5 MB" : undefined)
      }
    >
      <Space orientation="vertical" size={4}>
        {items.map((item) => (
          <span key={item.id}>{item.filename}</span>
        ))}
        {!editable && !items.length && !selected.length && "—"}
        {selected.map((entry, i) => (
          <div key={i}>
            {entry.replaceId ? "待替换为 " : ""}
            {entry.file.name}
            {editable && (
              <Button
                size="small"
                type="link"
                onClick={() => {
                  onChange(pending.filter((item) => item !== entry));
                  setError("");
                }}
              >
                移除
              </Button>
            )}
          </div>
        ))}
        {editable && remaining > 0 && (
          <>
            <input
              hidden
              type="file"
              ref={picker}
              accept={formats}
              multiple={remaining > 1}
              id={"dynamic-field-" + field.fieldKey}
              aria-label={"选择" + field.label + "文件"}
              onChange={(e) => {
                select(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <Button
              icon={<UploadOutlined />}
              onClick={() => picker.current?.click()}
            >
              {single && (items.length || selected.length)
                ? "替换"
                : field.config.display === "image"
                  ? "选择图片"
                  : "选择文件"}
            </Button>
          </>
        )}
      </Space>
    </Form.Item>
  );
}
