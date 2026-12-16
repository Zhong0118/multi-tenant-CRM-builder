"use client";

import {
  Alert,
  Button,
  Form,
  Input,
  Radio,
  Select,
  Switch,
  Typography,
} from "antd";

import { useId } from "react";
import { OptionBadge } from "./option-badge";
import {
  fieldAccessOptions,
  FIELD_TYPE_LABELS,
  PUBLISHED_FIELD_TYPES,
  SELECT_OPTION_COLORS,
  SELECT_OPTION_COLOR_LABELS,
  defaultSelectOptionColor,
  selectOptions,
  type PublishedFieldAccess,
  type PublishedFieldType,
  type SelectOptionView,
} from "./object-types";
import type { ConfigurableFieldView } from "./configuration-view";

import styles from "./objects.module.css";

export interface FieldDraftValues {
  fieldKey: string;
  label: string;
  type: PublishedFieldType;
  required: boolean;
  employeeAccess: PublishedFieldAccess;
  options: SelectOptionView[];
  help: string;
  dateInterpretation?: boolean;
  display?: "image" | "file";
  maxFiles?: number;
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  scale?: number;
}

const SELECT_TYPES: PublishedFieldType[] = ["SINGLE_SELECT", "MULTI_SELECT"];
// Mirrors VALIDATION_KEYS_BY_FIELD_TYPE in the API's configuration policy:
// email has a fixed format and accepts no length rules.
const TEXT_TYPES: PublishedFieldType[] = ["TEXT", "TEXTAREA", "PHONE"];
const NUMERIC_TYPES: PublishedFieldType[] = ["NUMBER", "MONEY"];

const VALIDATION_KEYS_BY_TYPE: Partial<
  Record<PublishedFieldType, readonly string[]>
> = {
  TEXT: ["minLength", "maxLength"],
  TEXTAREA: ["minLength", "maxLength"],
  PHONE: ["minLength", "maxLength", "country"],
  NUMBER: ["min", "max", "scale"],
  MONEY: ["min", "max", "scale"],
};

export function isSelectType(type: PublishedFieldType): boolean {
  return SELECT_TYPES.includes(type);
}

/**
 * The validation and config a field saves for its *current* type. Values left
 * in the form from an earlier type (options after switching a select to text,
 * a length rule after switching text to a select) are dropped, because the API
 * refuses to publish a field carrying rules of another type. Keys the editor
 * does not manage, such as a phone's country or a placeholder, are kept.
 */
export function fieldSavePayload(
  values: FieldDraftValues,
  current: { validation: unknown; config: unknown },
): { validation: Record<string, unknown>; config: Record<string, unknown> } {
  const currentValidation = (current.validation ?? {}) as Record<
    string,
    unknown
  >;
  const validation: Record<string, unknown> = {};
  for (const key of VALIDATION_KEYS_BY_TYPE[values.type] ?? []) {
    const managed =
      key === "minLength"
        ? values.minLength
        : key === "maxLength"
          ? values.maxLength
          : key === "min"
            ? values.min
            : key === "max"
              ? values.max
              : key === "scale"
                ? values.scale
                : undefined;
    if (managed !== undefined) validation[key] = managed;
    else if (key === "country" && currentValidation[key] !== undefined) {
      validation[key] = currentValidation[key];
    }
  }
  const config = { ...((current.config ?? {}) as Record<string, unknown>) };
  if (isSelectType(values.type)) config.options = values.options;
  else delete config.options;
  if (values.type === "TEXT" && values.dateInterpretation)
    config.dateInterpretation = true;
  else delete config.dateInterpretation;
  if (values.type === "ATTACHMENT") {
    config.display = values.display ?? "file";
    config.maxFiles = values.maxFiles ?? 10;
  } else {
    delete config.display;
    delete config.maxFiles;
  }
  if (values.help.trim()) config.help = values.help.trim();
  else delete config.help;
  return { validation, config };
}

/** Why a select field cannot be saved as it is, or undefined when it can. */
export function selectOptionsProblem(
  values: FieldDraftValues,
): string | undefined {
  if (!isSelectType(values.type)) return undefined;
  if (values.options.length === 0)
    return "请至少添加一个选项，否则这个字段无法填写。";
  if (!values.options.some((option) => option.status === "ACTIVE")) {
    return "所有选项都已停用，这个字段将无法填写。请至少启用一个选项。";
  }
  if (
    values.options.some(
      (option) => option.label.trim() === "" || option.key.trim() === "",
    )
  ) {
    return "选项名称和选项键不能为空。";
  }
  if (
    new Set(values.options.map((option) => option.key)).size !==
    values.options.length
  ) {
    return "选项键不能重复。";
  }
  return undefined;
}

/**
 * The four parts of a field's configuration, shared by the drawer the template
 * designer uses and the inline panel the object designer uses: how it displays,
 * what it stores, how it is validated, and what an employee may do with it. A
 * published field key and type are stable identifiers, so they are shown but
 * not editable.
 */
export function FieldEditorSections({
  field,
  values,
  patch,
  readOnly = false,
  numbered = false,
}: {
  field: ConfigurableFieldView;
  values: FieldDraftValues;
  patch: (next: Partial<FieldDraftValues>) => void;
  /** An archived table is shown but cannot be changed. */
  readOnly?: boolean;
  numbered?: boolean;
}) {
  const fieldKeyLocked =
    field.publishedFieldKey === undefined || field.publishedFieldKey !== null;
  const typeLocked = field.publishedType !== null;
  return (
    <Form disabled={readOnly} component={false} layout="vertical">
      <section className={styles.drawerSection}>
        <DrawerSectionHeading
          number={numbered ? "01" : undefined}
          title="显示与标识"
          description="名称给人看，字段键供系统稳定识别。"
        />
        <div className={styles.drawerFormGrid}>
          <Form.Item label="字段名称" htmlFor="field-label">
            <Input
              id="field-label"
              value={values.label}
              onChange={(event) => patch({ label: event.target.value })}
            />
          </Form.Item>
          <Form.Item
            label="字段键"
            htmlFor="field-key"
            extra="在对象内唯一，发布后不再变更。"
          >
            <Input
              id="field-key"
              value={values.fieldKey}
              disabled={readOnly || fieldKeyLocked}
              onChange={(event) => patch({ fieldKey: event.target.value })}
            />
          </Form.Item>
        </div>
        <Form.Item
          label="辅助说明"
          htmlFor="field-help"
          extra="只解释输入规则，不要重复字段名称。"
        >
          <Input
            id="field-help"
            value={values.help}
            onChange={(event) => patch({ help: event.target.value })}
          />
        </Form.Item>
      </section>

      <section className={styles.drawerSection}>
        <DrawerSectionHeading
          number={numbered ? "02" : undefined}
          title="数据类型"
          description="类型决定输入控件和服务端校验方式，发布后会锁定。"
        />
        <div className={styles.drawerFormGrid}>
          <Form.Item label="数据类型" htmlFor="field-type">
            <Select
              id="field-type"
              virtual={false}
              value={values.type}
              disabled={readOnly || typeLocked}
              onChange={(type: PublishedFieldType) => {
                if (type === "ATTACHMENT") {
                  patch({
                    type,
                    required: false,
                    employeeAccess:
                      values.employeeAccess === "CREATE_ONLY"
                        ? "READ_ONLY"
                        : values.employeeAccess,
                  });
                } else {
                  patch(
                    isSelectType(type) && values.options.length === 0
                      ? { type, options: [newOption(0)] }
                      : { type },
                  );
                }
              }}
              options={PUBLISHED_FIELD_TYPES.map((type) => ({
                value: type,
                label: FIELD_TYPE_LABELS[type],
              }))}
            />
          </Form.Item>
          <Form.Item label="录入要求" htmlFor="field-required">
            <div className={styles.requiredControl}>
              <Switch
                id="field-required"
                aria-label="必填"
                disabled={readOnly || values.type === "ATTACHMENT"}
                checked={values.required}
                onChange={(required) => patch({ required })}
              />
              <span>{values.required ? "必须填写" : "可以留空"}</span>
            </div>
          </Form.Item>
        </div>
        <p className={styles.fieldTypeDescription}>
          {fieldTypeDescription(values.type)}
        </p>
        {values.type === "TEXT" ? (
          <Form.Item
            label="按日期排序和筛选"
            htmlFor="field-date-interpretation"
            extra="保留原始文本 按年/月/日识别日期 两位年份表示 2000–2099 未识别日期和空值排在最后"
          >
            <Switch
              id="field-date-interpretation"
              aria-label="按日期排序和筛选"
              checked={values.dateInterpretation ?? false}
              disabled={readOnly}
              onChange={(dateInterpretation) => patch({ dateInterpretation })}
            />
          </Form.Item>
        ) : null}
        {typeLocked ? (
          <p className={styles.lockNote}>字段发布后不能更改数据类型。</p>
        ) : null}
      </section>

      <section className={styles.drawerSection}>
        <DrawerSectionHeading
          number={numbered ? "03" : undefined}
          title={
            values.type === "ATTACHMENT"
              ? "附件设置"
              : SELECT_TYPES.includes(values.type)
                ? "选项设置"
                : "校验规则"
          }
          description={
            values.type === "ATTACHMENT"
              ? "每条记录的全部附件共用 10 个、25 MB 的限额，单个文件不超过 5 MB。"
              : "只配置这类数据真正需要的限制。"
          }
        />
        {values.type === "ATTACHMENT" ? (
          <>
            <AttachmentSettings
              display={values.display ?? "file"}
              maxFiles={values.maxFiles ?? 10}
              onChange={patch}
            />
            {typeLocked &&
            ((values.maxFiles ?? 10) < (field.config.maxFiles ?? 10) ||
              (values.display === "image" &&
                field.config.display !== "image")) ? (
              <Typography.Text type="secondary">
                发布后新上传的文件按新规则校验，已上传的文件会保留。
              </Typography.Text>
            ) : null}
          </>
        ) : null}
        {TEXT_TYPES.includes(values.type) ? (
          <div className={styles.formGrid}>
            <NumberField
              id="field-min-length"
              label="最少字符"
              value={values.minLength}
              onChange={(minLength) => patch({ minLength })}
            />
            <NumberField
              id="field-max-length"
              label="最多字符"
              value={values.maxLength}
              onChange={(maxLength) => patch({ maxLength })}
            />
          </div>
        ) : null}
        {NUMERIC_TYPES.includes(values.type) ? (
          <div className={styles.formGrid}>
            <NumberField
              id="field-min"
              label="最小值"
              value={values.min}
              onChange={(min) => patch({ min })}
            />
            <NumberField
              id="field-max"
              label="最大值"
              value={values.max}
              onChange={(max) => patch({ max })}
            />
            <NumberField
              id="field-scale"
              label="小数位"
              value={values.scale}
              onChange={(scale) => patch({ scale })}
            />
          </div>
        ) : null}
        {SELECT_TYPES.includes(values.type) ? (
          <>
            <OptionEditor
              disabled={readOnly}
              lockedKeys={typeLocked ? savedOptionKeys(field) : undefined}
              options={values.options}
              onChange={(options) => patch({ options })}
            />
            {selectOptionsProblem(values) ? (
              <Alert
                className={styles.optionProblem}
                type="warning"
                showIcon
                title={selectOptionsProblem(values)}
              />
            ) : null}
          </>
        ) : null}
        {values.type !== "ATTACHMENT" &&
        !TEXT_TYPES.includes(values.type) &&
        !NUMERIC_TYPES.includes(values.type) &&
        !SELECT_TYPES.includes(values.type) ? (
          <Typography.Paragraph type="secondary">
            该类型由服务端按固定规则校验，无需额外配置。
          </Typography.Paragraph>
        ) : null}
      </section>

      <section className={styles.drawerSection}>
        <DrawerSectionHeading
          number={numbered ? "04" : undefined}
          title="员工访问"
          description="控制普通员工能否读取或修改此字段，不影响管理员；列表列设置不能绕过此权限。停用字段则对所有角色生效。"
        />
        <Form.Item
          label="员工访问级别"
          htmlFor="field-access"
          extra={
            values.type === "ATTACHMENT"
              ? "员工需同时拥有记录和附件列的编辑权限，才能上传、替换或删除文件。"
              : "仅新建时可填写：首次保存后只读，未填写的内容也不能再补填。员工默认权限发布后生效；成员例外保存后立即生效。"
          }
        >
          <Radio.Group
            id="field-access"
            className={styles.accessChoices}
            value={values.employeeAccess}
            optionType="button"
            buttonStyle="solid"
            onChange={(event) =>
              patch({
                employeeAccess: event.target.value as PublishedFieldAccess,
              })
            }
            options={fieldAccessOptions(values.type)}
          />
        </Form.Item>
      </section>
    </Form>
  );
}

export interface AttachmentSettingsValue {
  display: "image" | "file";
  maxFiles: number;
}

export function AttachmentSettings({
  display,
  maxFiles,
  onChange,
}: AttachmentSettingsValue & {
  onChange: (next: AttachmentSettingsValue) => void;
}) {
  const id = useId();
  return (
    <div className={styles.drawerFormGrid}>
      <Form.Item
        label="展示方式"
        htmlFor={`${id}-display`}
        extra={
          display === "image"
            ? "仅限 PNG、JPEG 和 WebP"
            : "文件名及数量，支持图片和文档"
        }
      >
        <Radio.Group
          id={`${id}-display`}
          aria-label="展示方式"
          value={display}
          optionType="button"
          buttonStyle="solid"
          onChange={(event) =>
            onChange({ display: event.target.value, maxFiles })
          }
          options={[
            { value: "file", label: "文件名" },
            { value: "image", label: "缩略图" },
          ]}
        />
      </Form.Item>
      <Form.Item
        label="每格最多上传"
        htmlFor={`${id}-max-files`}
        extra={
          maxFiles === 1 ? "适合封面、主图等单个附件" : "同一格内可上传多个附件"
        }
      >
        <Select
          id={`${id}-max-files`}
          virtual={false}
          value={maxFiles}
          onChange={(limit) => onChange({ display, maxFiles: limit })}
          options={Array.from({ length: 10 }, (_, index) => ({
            value: index + 1,
            label: `${index + 1} 个`,
          }))}
        />
      </Form.Item>
    </div>
  );
}

function DrawerSectionHeading({
  number,
  title,
  description,
}: {
  /** Shown only where the sections really are read in order, as in the drawer. */
  number?: string;
  title: string;
  description: string;
}) {
  return (
    <div
      className={`${styles.drawerSectionHeading} ${number ? "" : styles.drawerSectionHeadingPlain}`}
    >
      {number ? <span>{number}</span> : null}
      <div>
        <strong>{title}</strong>
        <p>{description}</p>
      </div>
    </div>
  );
}

function fieldTypeDescription(type: PublishedFieldType): string {
  const descriptions: Record<PublishedFieldType, string> = {
    TEXT: "适合名称、编号等单行文字。",
    TEXTAREA: "适合备注、需求说明等多行内容。",
    NUMBER: "只接受数字，可进一步限制范围和小数位。",
    MONEY: "用于金额，列表和详情会按金额语义展示。",
    DATE: "只记录日期，不包含具体时间。",
    DATETIME: "记录精确日期和时间。",
    BOOLEAN: "用于是/否、完成/未完成等二选一状态。",
    ATTACHMENT: "记录保存后可在表格中上传图片或文件，附件列可以留空。",
    SINGLE_SELECT: "从预设选项中选择一个值。",
    MULTI_SELECT: "可以同时选择多个预设值。",
    PHONE: "用于电话号码并按电话号码规则校验。",
    EMAIL: "用于电子邮箱并检查基本格式。",
    MEMBER: "从当前公司的有效成员中选择一人。",
  };
  return descriptions[type];
}

function NumberField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value?: number;
  onChange: (value?: number) => void;
}) {
  return (
    <Form.Item label={label} htmlFor={id}>
      <Input
        id={id}
        inputMode="numeric"
        value={value === undefined ? "" : String(value)}
        onChange={(event) => {
          const raw = event.target.value.trim();
          if (raw === "") return onChange(undefined);
          const parsed = Number(raw);
          onChange(Number.isFinite(parsed) ? parsed : undefined);
        }}
      />
    </Form.Item>
  );
}

/**
 * Option keys are stable once published, so an option in use can only be
 * retired, never deleted or renamed into a different meaning.
 */
function OptionEditor({
  disabled = false,
  lockedKeys,
  options,
  onChange,
}: {
  disabled?: boolean;
  /** Keys a published field already offered: records may hold them. */
  lockedKeys?: ReadonlySet<string>;
  options: SelectOptionView[];
  onChange: (options: SelectOptionView[]) => void;
}) {
  return (
    <div className={styles.optionEditor}>
      <div className={styles.optionEditorHeader} aria-hidden>
        <span>选项名称</span>
        <span>选项键</span>
        <span>颜色</span>
        <span>启用</span>
      </div>
      {options.map((option, index) => (
        <div key={index} className={styles.optionEditorRow}>
          <Input
            aria-label={`选项名称 ${option.key}`}
            value={option.label}
            onChange={(event) => {
              const next = [...options];
              next[index] = { ...option, label: event.target.value };
              onChange(next);
            }}
          />
          <Input
            aria-label={`选项键 ${option.key}`}
            className={styles.optionKeyInput}
            value={option.key}
            readOnly={lockedKeys?.has(option.key)}
            title={
              lockedKeys?.has(option.key)
                ? "已发布字段的选项键不能修改；不再使用时请停用。"
                : undefined
            }
            onChange={(event) => {
              const next = [...options];
              next[index] = {
                ...option,
                key: event.target.value
                  .toLowerCase()
                  .replace(/[^a-z0-9_-]/g, ""),
              };
              onChange(next);
            }}
          />
          <Select
            aria-label={`选项颜色 ${option.key}`}
            value={option.color}
            onChange={(color) => {
              const next = [...options];
              next[index] = { ...option, color };
              onChange(next);
            }}
            options={SELECT_OPTION_COLORS.map((color) => ({
              value: color,
              label: (
                <OptionBadge
                  option={{
                    label: SELECT_OPTION_COLOR_LABELS[color],
                    color,
                    status: "ACTIVE",
                  }}
                />
              ),
            }))}
          />
          {/* A switch shows the option's state; a link reading "停用" next to a
              状态 heading was read as the state and clicked to "enable" it. */}
          <Switch
            size="small"
            disabled={disabled}
            checked={option.status === "ACTIVE"}
            aria-label={`${option.status === "ACTIVE" ? "停用" : "恢复"}选项 ${option.key}`}
            onChange={(active) => {
              const next = [...options];
              next[index] = {
                ...option,
                status: active ? "ACTIVE" : "INACTIVE",
              };
              onChange(next);
            }}
          />
        </div>
      ))}
      <Button
        className={styles.addOptionButton}
        disabled={disabled}
        onClick={() =>
          onChange([...options, newOption(options.length, options)])
        }
      >
        添加选项
      </Button>
    </div>
  );
}

function savedOptionKeys(field: ConfigurableFieldView): ReadonlySet<string> {
  return new Set(
    selectOptions({ config: field.config as never }).map(
      (option) => option.key,
    ),
  );
}

/** A new active option whose key does not collide with the existing ones. */
function newOption(
  index: number,
  existing: SelectOptionView[] = [],
): SelectOptionView {
  let number = index + 1;
  while (existing.some((option) => option.key === `option_${number}`))
    number += 1;
  return {
    key: `option_${number}`,
    label: `选项 ${number}`,
    status: "ACTIVE",
    color: defaultSelectOptionColor(index),
  };
}

export function initialValues(field: ConfigurableFieldView): FieldDraftValues {
  const validation = field.validation as Record<string, unknown>;
  return {
    fieldKey: field.fieldKey,
    label: field.label,
    type: field.type as PublishedFieldType,
    required: field.required,
    employeeAccess: field.employeeAccess as PublishedFieldAccess,
    options: selectOptions({ config: field.config as never }),
    dateInterpretation: field.config.dateInterpretation === true,
    display: field.config.display ?? "file",
    maxFiles: field.config.maxFiles ?? 10,
    help: readString(field.config as Record<string, unknown>, "help") ?? "",
    minLength: readNumber(validation, "minLength"),
    maxLength: readNumber(validation, "maxLength"),
    min: readNumber(validation, "min"),
    max: readNumber(validation, "max"),
    scale: readNumber(validation, "scale"),
  };
}

function readString(
  source: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = source[key];
  return typeof value === "string" ? value : undefined;
}

function readNumber(
  source: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}
