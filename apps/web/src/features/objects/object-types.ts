import type { components } from "@crm/contracts";

type Schemas = components["schemas"];

export type PublishedFieldType = Schemas["PublishedFieldResponseDto"]["type"];
export type PublishedFieldAccess = "EDIT" | "CREATE_ONLY" | "READ_ONLY" | "HIDDEN";
export type PublishedDataScope = "ALL" | "OWN" | "NONE";
export type RecordSortField = "updatedAt" | "createdAt" | "recordNo";
export type RecordListSortField = RecordSortField | string;
export type RecordSortDirection = "asc" | "desc";

export const SYSTEM_RECORD_SORT_FIELDS = [
  "nextFollowUpAt",
  "updatedAt",
  "createdAt",
  "recordNo",
] as const;

export const SORTABLE_FIELD_TYPES = [
  "TEXT",
  "PHONE",
  "EMAIL",
  "NUMBER",
  "MONEY",
  "DATE",
  "DATETIME",
  "SINGLE_SELECT",
] as const;

export const SEARCHABLE_FIELD_TYPES = [
  "TEXT",
  "TEXTAREA",
  "PHONE",
  "EMAIL",
] as const satisfies readonly PublishedFieldType[];

export function isSearchableFieldType(
  value: string,
): value is (typeof SEARCHABLE_FIELD_TYPES)[number] {
  return (SEARCHABLE_FIELD_TYPES as readonly string[]).includes(value);
}

export const PUBLISHED_FIELD_TYPES = [
  "TEXT",
  "TEXTAREA",
  "PHONE",
  "EMAIL",
  "NUMBER",
  "MONEY",
  "DATE",
  "DATETIME",
  "SINGLE_SELECT",
  "MULTI_SELECT",
  "MEMBER",
  "BOOLEAN",
  "ATTACHMENT",
] as const satisfies readonly PublishedFieldType[];

/**
 * The generated contract types `publication`, `object`, `defaultView`,
 * `actions` and `scopes` as `{ [key: string]: unknown }` because the API
 * declares them as free-form objects. These views narrow that response once,
 * at the boundary, so no page has to re-interpret the runtime schema.
 */
export interface PublishedFieldView {
  importManualOnly?: boolean;
  id: string;
  fieldKey: string;
  label: string;
  type: PublishedFieldType;
  required: boolean;
  defaultValue: unknown;
  validation: FieldValidationView;
  config: FieldConfigView;
  sortOrder: number;
  isSystem: boolean;
  access: PublishedFieldAccess;
}

export interface FieldValidationView {
  minLength?: number;
  maxLength?: number;
  country?: string;
  min?: number;
  max?: number;
  scale?: number;
}

export interface FieldConfigView {
  display?: "image" | "file";
  maxFiles?: number;
  dateInterpretation?: boolean;
  options?: SelectOptionConfig[];
  help?: string;
  placeholder?: string;
}

/** As stored in the published snapshot: a missing status means active. */
export interface SelectOptionConfig {
  key: string;
  label: string;
  status?: "ACTIVE" | "INACTIVE";
  color?: SelectOptionColor;
}

/** After normalization, every option states its status explicitly. */
export interface SelectOptionView {
  key: string;
  label: string;
  status: "ACTIVE" | "INACTIVE";
  color: SelectOptionColor;
}

export const SELECT_OPTION_COLORS = [
  "GRAY",
  "BLUE",
  "CYAN",
  "GREEN",
  "YELLOW",
  "ORANGE",
  "RED",
  "PURPLE",
  "PINK",
  "INDIGO",
  "TEAL",
  "BROWN",
] as const;

export type SelectOptionColor = (typeof SELECT_OPTION_COLORS)[number];

// Keep the legacy cycle stable when adding explicitly selectable colors.
const DEFAULT_SELECT_OPTION_COLORS: readonly SelectOptionColor[] = [
  "BLUE",
  "GREEN",
  "ORANGE",
  "PURPLE",
  "CYAN",
  "YELLOW",
  "RED",
];

export function defaultSelectOptionColor(index: number): SelectOptionColor {
  return DEFAULT_SELECT_OPTION_COLORS[
    Math.abs(index) % DEFAULT_SELECT_OPTION_COLORS.length
  ]!;
}

export const SELECT_OPTION_COLOR_LABELS: Record<SelectOptionColor, string> = {
  GRAY: "灰色",
  BLUE: "蓝色",
  CYAN: "青色",
  GREEN: "绿色",
  YELLOW: "黄色",
  ORANGE: "橙色",
  RED: "红色",
  PURPLE: "紫色",
  PINK: "粉色",
  INDIGO: "靛蓝",
  TEAL: "蓝绿",
  BROWN: "棕色",
};

export interface RuntimeObjectSchema {
  groupFieldAccess?: Record<string, PublishedFieldAccess> | null;
  queryFieldKeys?: string[];
  workflowEnabled?: boolean;
  publication: { number: number; publishedAt: string };
  object: {
    code: string;
    name: string;
    description: string | null;
    titleFieldKey: string;
    icon: string | null;
    sortOrder: number;
  };
  fields: PublishedFieldView[];
  defaultView: {
    code: string;
    name: string;
    columnFieldKeys: string[];
    searchFieldKeys?: string[];
    sort: { field: RecordListSortField; direction: RecordSortDirection };
  };
  actions: {
    canImport?: boolean;
    canExport?: boolean;
    canCreate: boolean;
    canRead: boolean;
    canUpdate: boolean;
    canDelete: boolean;
  };
  scopes: { read: PublishedDataScope | "GROUP"; update: PublishedDataScope };
}

export type RuntimeObjectNavigation =
  Schemas["RuntimeObjectNavigationResponseDto"];
export type RecordSummary = Schemas["RecordResponseDto"];
export type RecordPage = Schemas["RecordPageResponseDto"];

/**
 * Object configuration types. The API derives every fact the designer needs —
 * current publication number, whether the draft moved past the live version,
 * and the published type that locks a field — so these are read directly from
 * the generated contract without re-interpretation.
 */
export type ObjectLifecycle = Schemas["ObjectLifecycleResponseDto"];
export type ObjectDraft = Schemas["ObjectDraftResponseDto"];
export type ObjectDraftField = Schemas["ObjectDraftFieldResponseDto"];
export type ObjectDraftSummary = Schemas["ObjectDraftObjectResponseDto"];
export type ObjectPublication = Schemas["ObjectPublicationResponseDto"];
export type PublicationAnalysis = Schemas["PublicationAnalysisResponseDto"];
export type PublicationIssue = Schemas["PublicationIssueResponseDto"];
export type PublicationChange = Schemas["PublicationChangeResponseDto"];

export type CreateObjectInput = Schemas["CreateObjectDefinitionDto"];
export type UpdateObjectInput = Schemas["UpdateObjectDefinitionDto"];
export type CreateFieldInput = Schemas["CreateFieldDefinitionDto"];
export type UpdateFieldInput = Schemas["UpdateFieldDefinitionDto"];
export type DefaultViewInput = Schemas["DefaultViewDto"];
export type EmployeePermissionsInput = Schemas["EmployeePermissionsDto"];

/**
 * Object codes allow hyphens, field keys allow underscores. The server draws
 * the same line (`normalizeObjectCode` vs `normalizeFieldKey`). The object code
 * used to reuse the field-key pattern here, so the designer accepted
 * `customer_order` and the API rejected it as an unsupported character.
 */
export const OBJECT_CODE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const FIELD_KEY_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

export function objectStableId(tenantCode: string, objectCode: string): string {
  return `${tenantCode} + ${objectCode}`;
}

export function objectStableIdHelp(tenantCode: string): string {
  return `稳定标识是 ${tenantCode} + 业务表代码。业务表代码在公司内唯一，首次发布后不可修改。`;
}

/** Title fields must render as a single readable line. */
export const TITLE_FIELD_TYPES = [
  "TEXT",
  "PHONE",
  "EMAIL",
  "SINGLE_SELECT",
] as const satisfies readonly PublishedFieldType[];

/**
 * Business-facing names for field types. Navigation and configuration copy use
 * these; `PublishedFieldType` stays the stable identifier.
 */
export const FIELD_TYPE_LABELS: Record<PublishedFieldType, string> = {
  TEXT: "文本",
  TEXTAREA: "长文本",
  PHONE: "电话",
  EMAIL: "邮箱",
  NUMBER: "数字",
  MONEY: "金额",
  DATE: "日期",
  DATETIME: "日期时间",
  SINGLE_SELECT: "单选",
  MULTI_SELECT: "多选",
  MEMBER: "成员",
  BOOLEAN: "是否",
  ATTACHMENT: "附件",
};

export const FIELD_ACCESS_LABELS: Record<PublishedFieldAccess, string> = {
  EDIT: "可编辑",
  CREATE_ONLY: "仅新建时可填写",
  READ_ONLY: "只读",
  HIDDEN: "隐藏",
};

export function fieldAccessOptions(type: PublishedFieldType) {
  return FIELD_ACCESS.filter(
    (access) => type !== "ATTACHMENT" || access !== "CREATE_ONLY",
  ).map((access) => ({ value: access, label: FIELD_ACCESS_LABELS[access] }));
}

export const DATA_SCOPE_LABELS: Record<PublishedDataScope, string> = {
  ALL: "全部记录",
  OWN: "仅本人负责",
  NONE: "无权访问",
};

export const PUBLICATION_CHANGE_LABELS: Record<
  PublicationChange["kind"],
  string
> = {
  ADDED: "新增",
  UPDATED: "修改",
  INACTIVATED: "停用",
};

/**
 * A draft is either untouched since its last publication, carrying pending
 * edits, never published, or archived. Each state gets its own copy so the
 * list never implies a draft is live.
 */
export function objectStatusLabel(object: ObjectDraftSummary): string {
  if (object.status === "ARCHIVED") return "已停用";
  if (object.publicationNumber === null) return "未发布";
  return "使用中";
}

export function fieldTypeLabel(type: string): string {
  return FIELD_TYPE_LABELS[type as PublishedFieldType] ?? type;
}

export function parseRuntimeObjectSchema(
  response: Schemas["PublishedObjectSchemaResponseDto"],
): RuntimeObjectSchema {
  const publication = asObject(response.publication, "publication");
  const object = asObject(response.object, "object");
  const defaultView = asObject(response.defaultView, "defaultView");
  const sort = asObject(defaultView.sort, "defaultView.sort");
  const actions = asObject(response.actions, "actions");
  const scopes = asObject(response.scopes, "scopes");

  const fields = response.fields.map(parseField);
  const fieldKeys = new Set(fields.map((field) => field.fieldKey));
  const titleFieldKey = asString(object.titleFieldKey, "object.titleFieldKey");
  const columnFieldKeys = asStringArray(
    defaultView.columnFieldKeys,
    "defaultView.columnFieldKeys",
  );
  for (const fieldKey of columnFieldKeys) {
    if (!fieldKeys.has(fieldKey)) {
      invalid(`defaultView.columnFieldKeys 引用了未发布字段 ${fieldKey}`);
    }
  }
  const searchFieldKeys =
    defaultView.searchFieldKeys === undefined
      ? undefined
      : asStringArray(
          defaultView.searchFieldKeys,
          "defaultView.searchFieldKeys",
        );
  if (searchFieldKeys) {
    for (const fieldKey of searchFieldKeys) {
      if (!fieldKeys.has(fieldKey)) {
        invalid(`defaultView.searchFieldKeys 引用了未发布字段 ${fieldKey}`);
      }
    }
  }

  const groupFieldAccess =
    response.groupFieldAccess === undefined || response.groupFieldAccess === null
      ? response.groupFieldAccess
      : Object.fromEntries(
          Object.entries(asObject(response.groupFieldAccess, "groupFieldAccess"))
            .map(([key, access]) => [
              key,
              asMember(access, FIELD_ACCESS, `groupFieldAccess.${key}`),
            ]),
        );
  const queryFieldKeys = response.queryFieldKeys === undefined
    ? undefined
    : asStringArray(response.queryFieldKeys, "queryFieldKeys");
  if (queryFieldKeys?.some((key) => !fieldKeys.has(key))) {
    invalid("queryFieldKeys 引用了未发布字段");
  }

  const sortField = asString(sort.field, "defaultView.sort.field");
  if (
    !(SYSTEM_RECORD_SORT_FIELDS as readonly string[]).includes(sortField) &&
    !fields.some(
      (field) =>
        field.fieldKey === sortField &&
        (SORTABLE_FIELD_TYPES as readonly string[]).includes(field.type) &&
        (queryFieldKeys
          ? queryFieldKeys.includes(sortField)
          : field.access !== "HIDDEN"),
    )
  ) {
    invalid("defaultView.sort.field 必须引用可查询的排序字段");
  }

  return {
    ...(groupFieldAccess === undefined ? {} : { groupFieldAccess }),
    ...(queryFieldKeys === undefined ? {} : { queryFieldKeys }),
    publication: {
      number: asInteger(publication.number, "publication.number"),
      publishedAt: asString(publication.publishedAt, "publication.publishedAt"),
    },
    workflowEnabled:
      response.workflowEnabled === undefined
        ? undefined
        : asBoolean(response.workflowEnabled, "workflowEnabled"),
    object: {
      code: asString(object.code, "object.code"),
      name: asString(object.name, "object.name"),
      description: asNullableString(object.description, "object.description"),
      titleFieldKey,
      icon: asNullableString(object.icon, "object.icon"),
      sortOrder: asInteger(object.sortOrder, "object.sortOrder"),
    },
    fields,
    defaultView: {
      code: asString(defaultView.code, "defaultView.code"),
      name: asString(defaultView.name, "defaultView.name"),
      columnFieldKeys,
      ...(searchFieldKeys === undefined ? {} : { searchFieldKeys }),
      sort: {
        field: sortField,
        direction: asMember(
          sort.direction,
          ["asc", "desc"] as const,
          "defaultView.sort.direction",
        ),
      },
    },
    actions: {
      canImport: asBoolean(
        actions.canImport ?? actions.canCreate,
        "actions.canImport",
      ),
      canExport: asBoolean(
        actions.canExport ?? actions.canRead,
        "actions.canExport",
      ),
      canCreate: asBoolean(actions.canCreate, "actions.canCreate"),
      canRead: asBoolean(actions.canRead, "actions.canRead"),
      canUpdate: asBoolean(actions.canUpdate, "actions.canUpdate"),
      canDelete: asBoolean(actions.canDelete, "actions.canDelete"),
    },
    scopes: {
      read: asMember(scopes.read, [...SCOPES, "GROUP"] as const, "scopes.read"),
      update: asMember(scopes.update, SCOPES, "scopes.update"),
    },
  };
}

/**
 * Reads the published option list of a select field. A missing status means
 * the option is active; inactive options stay readable so historical values
 * keep their label, but callers must not offer them for new writes.
 */
export function selectOptions(
  field: Pick<PublishedFieldView, "config">,
): SelectOptionView[] {
  const options = field.config.options;
  if (!Array.isArray(options)) return [];

  return options.flatMap((option, index) => {
    if (!isRecord(option)) return [];
    const { key, label, status, color } = option as Record<string, unknown>;
    if (typeof key !== "string" || typeof label !== "string") return [];
    return [
      {
        key,
        label,
        status: status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
        color: SELECT_OPTION_COLORS.includes(color as SelectOptionColor)
          ? (color as SelectOptionColor)
          : defaultSelectOptionColor(index),
      },
    ];
  });
}

const SCOPES = ["ALL", "OWN", "NONE"] as const;
const FIELD_ACCESS = ["EDIT", "CREATE_ONLY", "READ_ONLY", "HIDDEN"] as const;

function parseField(
  field: Schemas["PublishedFieldResponseDto"],
): PublishedFieldView {
  return {
    id: field.id,
    fieldKey: field.fieldKey,
    label: field.label,
    type: asMember(field.type, PUBLISHED_FIELD_TYPES, "field.type"),
    required: field.required,
    defaultValue: field.defaultValue,
    validation: field.validation as FieldValidationView,
    config: field.config as FieldConfigView,
    sortOrder: field.sortOrder,
    isSystem: field.isSystem,
    access: asMember(field.access, FIELD_ACCESS, "field.access"),
  };
}

function asObject(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) invalid(`${path} 不是对象`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    invalid(`${path} 不是非空字符串`);
  }
  return value;
}

function asNullableString(value: unknown, path: string): string | null {
  if (value !== null && typeof value !== "string") {
    invalid(`${path} 不是字符串或 null`);
  }
  return value;
}

function asInteger(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    invalid(`${path} 不是整数`);
  }
  return value;
}

function asBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") invalid(`${path} 不是布尔值`);
  return value;
}

function asStringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    invalid(`${path} 不是字符串数组`);
  }
  return value as string[];
}

function asMember<T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string,
): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    invalid(`${path} 不是 ${allowed.join(" | ")}`);
  }
  return value as T;
}

function invalid(reason: string): never {
  throw new Error(`运行时对象 Schema 无效：${reason}`);
}
