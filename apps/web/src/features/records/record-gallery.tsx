"use client";

import {
  AppstoreOutlined,
  DownOutlined,
  FileImageOutlined,
  LayoutOutlined,
  TableOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons";
import { Button, Dropdown, Select } from "antd";
import { useState, type ReactNode } from "react";

import {
  AttachmentImagePreview,
  AttachmentThumbnail,
  type ImageBrowse,
} from "@/features/attachments/attachment-image-preview";
import type {
  PublishedFieldView,
  RecordSummary,
  RuntimeObjectSchema,
} from "@/features/objects/object-types";

import type { DynamicFieldMember } from "./dynamic-field";
import { recordFields } from "./record-access";
import type {
  RecordDisplayPrefs,
  RecordPresentation,
} from "./record-display-prefs";
import { displayValue, RecordOwner } from "./record-display-value";
import styles from "./record-gallery.module.css";

const presentations = {
  table: { label: "表格", icon: <TableOutlined /> },
  gallery: { label: "画册", icon: <AppstoreOutlined /> },
  horizontal: { label: "横卡", icon: <UnorderedListOutlined /> },
  split: { label: "分栏", icon: <LayoutOutlined /> },
} satisfies Record<RecordPresentation, { label: string; icon: ReactNode }>;

export function RecordPresentationPicker({
  mode,
  covers,
  cover,
  onChange,
}: {
  mode: RecordPresentation;
  covers: PublishedFieldView[];
  cover?: PublishedFieldView;
  onChange: (prefs: Partial<RecordDisplayPrefs>) => void;
}) {
  const current = presentations[mode];
  return (
    <>
      <Dropdown
        trigger={["click"]}
        menu={{
          selectedKeys: [mode],
          items: (Object.keys(presentations) as RecordPresentation[]).map(
            (key) => ({
              key,
              ...presentations[key],
              onClick: () => onChange({ presentation: key }),
            }),
          ),
        }}
      >
        <Button
          aria-label={`切换展示方式，当前${current.label}`}
          icon={current.icon}
        >
          {current.label}
          <DownOutlined />
        </Button>
      </Dropdown>
      {mode !== "table" && covers.length > 1 && (
        <Select
          className={styles.coverSelect}
          aria-label="画册封面字段"
          prefix={<FileImageOutlined />}
          value={cover?.fieldKey}
          onChange={(coverField) => onChange({ coverField })}
          popupMatchSelectWidth={false}
          options={covers.map(({ fieldKey, label }) => ({
            value: fieldKey,
            label,
          }))}
        />
      )}
    </>
  );
}

export function RecordGallery({
  mode,
  schema,
  rows,
  fields,
  cover,
  browse,
  members,
  showOwner,
  currentMemberId,
  timeZone,
  recordPath,
  go,
  checkbox,
  rowMenu,
}: {
  mode: Exclude<RecordPresentation, "table">;
  schema: RuntimeObjectSchema;
  rows: RecordSummary[];
  fields: PublishedFieldView[];
  cover?: PublishedFieldView;
  browse?: ImageBrowse;
  members: DynamicFieldMember[];
  showOwner: boolean;
  currentMemberId?: string;
  timeZone: string;
  recordPath: (id: string) => string;
  go: (path: string) => void;
  checkbox: (row: RecordSummary) => ReactNode;
  rowMenu: (row: RecordSummary) => ReactNode;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const [previewId, setPreviewId] = useState<string>();
  const active = rows.find((row) => row.id === selectedId) ?? rows[0];
  const images = new Map(browse?.rows().map((row) => [row.id, row]));
  const preview = previewId ? images.get(previewId) : undefined;
  const split = mode === "split";
  const properties = fields.filter(
    (f) =>
      f.fieldKey !== schema.object.titleFieldKey && f.type !== "ATTACHMENT",
  );

  function picture(row: RecordSummary, compact = false) {
    if (!cover) return null;
    const source = images.get(row.id);
    if (!source?.images.length)
      return (
        <span className={styles.placeholder} aria-label="暂无图片">
          <FileImageOutlined />
        </span>
      );
    const thumb = (
      <AttachmentThumbnail
        src={`${source.base}/${source.images[0].id}/thumbnail`}
      />
    );
    if (compact) return thumb;
    return (
      <button
        type="button"
        className={styles.picture}
        aria-label={`预览 ${row.title} 的${cover.label}`}
        onClick={() => setPreviewId(row.id)}
      >
        {thumb}
        {source.images.length > 1 && (
          <span className={styles.more}>+{source.images.length - 1}</span>
        )}
      </button>
    );
  }

  function title(row: RecordSummary) {
    const path = recordPath(row.id);
    return (
      <a
        href={path}
        className={styles.title}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
            return;
          event.preventDefault();
          go(path);
        }}
      >
        {row.title}
      </a>
    );
  }

  function metadata(row: RecordSummary, limit: number) {
    const allowed = new Set(recordFields(schema, row).map((f) => f.fieldKey));
    const visible = properties
      .filter((f) => allowed.has(f.fieldKey))
      .slice(0, limit);
    if (!visible.length) return null;
    return (
      <dl className={styles.meta}>
        {visible.map((field) => (
          <div key={field.fieldKey}>
            <dt>{field.label}</dt>
            <dd>
              {displayValue(
                field,
                row.values[field.fieldKey],
                members,
                timeZone,
              )}
            </dd>
          </div>
        ))}
      </dl>
    );
  }

  function owner(row: RecordSummary) {
    if (row.inPublicPool) return <span>公共池</span>;
    return showOwner ? (
      <RecordOwner
        ownerMemberId={row.ownerMemberId}
        members={members}
        currentMemberId={currentMemberId}
      />
    ) : null;
  }

  return (
    <div className={styles[mode]} data-cover={Boolean(cover)}>
      <ul
        className={styles.list}
        aria-label={`${schema.object.name}记录${presentations[mode].label}`}
      >
        {rows.map((row) => (
          <li
            key={row.id}
            className={styles.card}
            data-active={split && row === active}
          >
            {checkbox(row)}
            {split ? (
              <>
                <button
                  type="button"
                  className={styles.pick}
                  aria-pressed={row === active}
                  onClick={() => setSelectedId(row.id)}
                >
                  {picture(row, true)}
                  <span>{row.title}</span>
                </button>
                {metadata(row, 2)}
                <span className={styles.owner}>{owner(row)}</span>
                {rowMenu(row)}
              </>
            ) : (
              <>
                {picture(row)}
                <div className={styles.body}>
                  <div className={styles.head}>
                    {title(row)}
                    {rowMenu(row)}
                  </div>
                  {metadata(row, 3)}
                  <div className={styles.foot}>
                    {owner(row)}
                    <span className={styles.number}>#{row.recordNo}</span>
                  </div>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
      {split && active && (
        <aside className={styles.detail} aria-label="所选记录">
          {picture(active)}
          <div className={styles.body}>
            <div className={styles.head}>
              {title(active)}
              <span className={styles.number}>#{active.recordNo}</span>
            </div>
            {metadata(active, 6)}
            <div className={styles.foot}>
              {owner(active)}
              <Button
                type="primary"
                size="small"
                onClick={() => go(recordPath(active.id))}
              >
                打开详情
              </Button>
            </div>
          </div>
        </aside>
      )}
      {preview && cover && (
        <AttachmentImagePreview
          initial={preview}
          initialIndex={0}
          label={cover.label}
          browse={browse}
          onClose={() => setPreviewId(undefined)}
        />
      )}
    </div>
  );
}
