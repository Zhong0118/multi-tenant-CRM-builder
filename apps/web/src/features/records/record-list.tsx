"use client";

import { AttachmentFieldCell } from "@/features/attachments/attachment-field-cell";
import { attachmentUrl } from "@/features/attachments/attachment-field-api";
import { useAiFeature } from "@/features/ai-governance/access";
import { DueLabel } from "@/components/workbench/due-label";
import { useNow } from "@/lib/format/use-now";
import {
  legacyFiltersToRule,
  type FilterPreviewRequest,
  type FilterRule,
} from "@crm/contracts";
import { CommunicationDraftDialog } from "./communication-draft";
import { previewRecordFilter } from "./filter-preview-api";
import { ListAssistantButton } from "@/features/ai/assistant-panel-button";
import { RecordFilterPanel, RecordFilterChips } from "./record-filter-panel";
import { RecordViewPicker } from "./record-views";
import {
  useRecordViews,
  type RecordView,
  type RecordViewDraft,
} from "./record-view-api";
import { canTransfer } from "@/features/objects/record-transfer-permissions";
import {
  CloseOutlined,
  ControlOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  EllipsisOutlined,
  ExportOutlined,
  FilterOutlined,
  InfoCircleOutlined,
  PlusOutlined,
  SearchOutlined,
  SettingOutlined,
  HistoryOutlined,
  UploadOutlined,
  UserSwitchOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Checkbox,
  Dropdown,
  Empty,
  Input,
  Pagination,
  Popover,
  Segmented,
  Select,
  Tooltip,
} from "antd";
import type { MenuProps } from "antd";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { PageHeader } from "@/components/layout/page-header";
import { StatusTag } from "@/components/workbench/status-tag";
import { ObjectIcon } from "@/components/navigation/object-icon";
import {
  SORTABLE_FIELD_TYPES,
  selectOptions,
  type PublishedFieldView,
  type RecordPage,
  type RecordSummary,
  type RuntimeObjectSchema,
} from "@/features/objects/object-types";
import { toApiError } from "@/lib/api/api-error";

import type { DynamicFieldMember } from "./dynamic-field";
import {
  canEditRecord,
  canEditRecordFields,
  queryFields,
  recordFields,
  visibleFields,
} from "./record-access";
import { recordApi as defaultRecordApi, type RecordApi } from "./record-api";
import {
  MAX_OWNER_ASSIGNMENT_RECORDS,
  RecordBatchAssignDrawer,
} from "./record-batch-assign";
import { RecordBatchEditDrawer } from "./record-batch-edit";
import {
  MAX_DELETE_RECORDS,
  RecordBatchDeleteDrawer,
} from "./record-batch-delete";
import { leadFieldKey, recordCardFields } from "./record-card-fields";
import { CellReaderProvider, RecordCellValue } from "./record-cell";
import { RecordGallery } from "./record-gallery";
import { RecordPresentationPicker } from "./record-presentation-picker";
import { RecordGroupedView } from "./record-grouped-view";
import { RecordListTable } from "./record-list-table";
import { CallDialog } from "@/features/telephony/call-dialog";
import { dialable } from "@/features/telephony/telephony-api";
import { useRecordCalling } from "@/features/telephony/use-record-calling";
import { useRecordListLayout } from "./use-record-list-layout";
import { useRecordSelection } from "./use-record-selection";
import { RecordDisplaySettings } from "./record-display-settings";
import {
  displayValue,
  formatDateTime,
  RecordOwner,
} from "./record-display-value";
import {
  CallQuickFilter,
  describeFilter,
  quickFilterValues,
  DateQuickFilter,
  isDateFilterField,
  filterableFields,
  OptionQuickFilter,
  RecordFilterPopover,
} from "./record-filter-controls";
import { ImportProgress } from "./record-import-jobs";
import { RecordImportDrawer } from "./record-import";
import { RecordOwnershipActions, RecordPoolStatus } from "./record-pool";
import {
  DEFAULT_POOL_LABELS,
  POOL_STAGES,
  POOL_LABEL_KEYS,
  type PoolStageFilter,
  type RecordPoolConfig,
} from "./record-pool-types";
import {
  DEFAULT_RECORD_QUERY,
  RECORD_CALL_LABELS,
  isPristineRecordQuery,
  recordQuerySearch,
  restrictRecordQuery,
  withFilter,
  type RecordFilterValue,
  type RecordQuery,
} from "./record-query-state";
import {
  RecordCommunicationDrawer,
  RecordCommunicationPreview,
} from "./record-communication-drawer";
import { duplicateFields, RecordDuplicatesDrawer } from "./record-duplicates";
import { RecordRecoveryDrawer } from "./record-recovery";
import { TransferredRecordsDrawer } from "./transferred-records";
import { RecordRowActions } from "./record-row-actions";

import rl from "./record-list.module.css";
import styles from "./records.module.css";
import { memberSelectOptions } from "@/components/identity/member-identity";
export { displayValue } from "./record-display-value";

export interface RecordListProps {
  tenantCode: string;
  currentMemberId?: string;
  schema: RuntimeObjectSchema;
  query: RecordQuery;
  initialPage: RecordPage;
  members?: DynamicFieldMember[];
  canFilterByOwner?: boolean;
  poolConfig?: RecordPoolConfig;
  onPoolSettings?: () => void;
  api?: RecordApi;
  navigate?: (path: string) => void;
}

const SEARCH_DEBOUNCE_MS = 300;

/**
 * The record register. Filters, sort and page live in the URL so returning from
 * a record keeps the context the member left. An `OWN` scope says so in the
 * title rather than offering an "all records" switch that would only fail.
 */
/** Values a half-width card cell would cut short: they get a line of their own. */
const CARD_LINE_TYPES = new Set([
  "PHONE",
  "EMAIL",
  "TEXTAREA",
  "MULTI_SELECT",
  "ATTACHMENT",
]);

export function RecordList({
  tenantCode,
  currentMemberId,
  schema,
  query: requestedQuery,
  initialPage,
  members = [],
  canFilterByOwner = false,
  poolConfig,
  onPoolSettings,
  api = defaultRecordApi,
  navigate,
}: RecordListProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const route = restrictRecordQuery(requestedQuery, schema);
  const objectCode = schema.object.code;
  const listPath = `/workspace/${tenantCode}/objects/${objectCode}`;
  const queryDefaults: RecordQuery = {
    ...DEFAULT_RECORD_QUERY,
    sort: schema.defaultView.sort.field,
    direction: schema.defaultView.sort.direction,
  };
  const go = navigate ?? ((path: string) => router.replace(path));
  const viewQuery = useRecordViews(tenantCode, objectCode, currentMemberId);
  const views = viewQuery.data ?? [];
  const baseId = route.viewId ?? route.baseViewId;
  const activeView = baseId
    ? views.find((v) => v.id === baseId)
    : views.find((v) => v.code === "all");
  const pristine = isPristineRecordQuery(route, schema.defaultView.sort);
  const useDefaultView = pristine && Boolean(activeView?.available);
  const cleanView =
    (route.viewId || useDefaultView) && activeView?.available
      ? activeView
      : undefined;
  const request = useDefaultView ? { ...route, viewId: activeView!.id } : route;
  const query: RecordQuery = cleanView
    ? restrictRecordQuery(
        {
          ...route,
          ...cleanView.queryOptions,
          filterRule: cleanView.filterRule,
          sort: cleanView.sort?.field ?? route.sort,
          direction: cleanView.sort?.direction ?? route.direction,
        },
        schema,
      )
    : route;
  const queryScope = `${tenantCode}:${objectCode}:${recordQuerySearch(query, queryDefaults)}`;
  const [filterEdit, setFilterEdit] = useState<{
    scope: string;
    index: number;
  }>();
  if (filterEdit && filterEdit.scope !== queryScope) setFilterEdit(undefined);
  const [communicationRecord, setCommunicationRecord] =
    useState<RecordSummary>();
  const [error, setError] = useState<string>();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const displayTrigger = useRef<HTMLButtonElement>(null);
  const [duplicatesOpen, setDuplicatesOpen] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [transferredOpen, setTransferredOpen] = useState(false);
  const [importOpen, setImportOpen] = useState<false | "file" | "jobs">(false);
  const [watchScope, setWatchScope] = useState<string>();
  const importScope = JSON.stringify([tenantCode, objectCode, currentMemberId]);

  let rule = query.filterRule;
  if (!rule) {
    try {
      rule = legacyFiltersToRule(query.filters, queryFields(schema));
    } catch {
      /* The explicit legacy query continues to use the original record endpoint. */
    }
  }
  const emptyRule: FilterRule = { version: 1, match: "all", conditions: [] };
  const activeRule = rule ?? emptyRule;
  const baseBlocked = Boolean(
    (baseId && !activeView?.available) ||
    (pristine && activeView && !activeView.available),
  );
  const viewReady = !baseBlocked && Boolean(rule);
  const filterProps = {
    schema,
    members,
    isAdmin: canFilterByOwner,
    rule: activeRule,
    editIndex: filterEdit?.index ?? null,
    onEditIndex: (index: number | null) =>
      setFilterEdit(index === null ? undefined : { scope: queryScope, index }),
    onPreview: (input: FilterPreviewRequest, signal: AbortSignal) =>
      previewRecordFilter(
        tenantCode,
        objectCode,
        {
          ...input,
          ...(activeView?.available && { baseViewId: activeView.id }),
        },
        signal,
      ),
    onApply: (filterRule: FilterRule) =>
      apply({ ...query, filters: {}, filterRule, page: 1 }),
  };
  const records = useQuery({
    queryKey: ["workspace", tenantCode, "records", objectCode, request],
    queryFn: () => api.list(tenantCode, objectCode, request),
    enabled:
      viewReady &&
      ((query.scope !== "pool" &&
        query.poolStage !== "LEAD_POOL" &&
        query.poolStage !== "CUSTOMER_POOL") ||
        poolConfig?.enabled !== false),
    initialData: baseBlocked || useDefaultView ? undefined : initialPage,
    staleTime: 0,
  });
  const noRows = { ...initialPage, total: 0, items: [] };
  const page =
    !viewReady || records.isError
      ? noRows
      : (records.data ?? (useDefaultView ? noRows : initialPage));
  const calling = useRecordCalling(
    tenantCode,
    objectCode,
    page.items.map((row) => row.id),
  );
  const callFields = new Set(
    calling.runtime?.fields.map((field) => field.fieldKey),
  );
  const canFilterCalls = Boolean(
    (calling.runtime?.enabled || calling.runtime?.hasHistory) &&
    visibleFields(schema).some((field) => callFields.has(field.fieldKey)) &&
    (canFilterByOwner ||
      (query.scope !== "pool" &&
        query.poolStage !== "LEAD_POOL" &&
        query.poolStage !== "CUSTOMER_POOL")),
  );
  const layout = useRecordListLayout(
    tenantCode,
    currentMemberId,
    schema,
    activeView,
    Boolean(poolConfig?.enabled),
    canFilterCalls,
  );
  const dirty = Boolean(
    layout.layoutDraft ||
    route.baseViewId ||
    (!cleanView &&
      (route.search ||
        route.scope ||
        route.poolStage ||
        route.poolQuality ||
        route.ownerMemberId ||
        rule?.conditions.length ||
        route.sort !== queryDefaults.sort ||
        route.direction !== queryDefaults.direction)),
  );
  const exporting = useMutation({
    mutationFn: () =>
      api.export(tenantCode, objectCode, {
        ...(query.group && { group: query.group }),
        ...(query.callStatus && { callStatus: query.callStatus }),
        ...(request.viewId &&
          !layout.layoutDraft &&
          (layout.namedLayout || !layout.personalPrefs.columns.length) && {
            viewId: request.viewId,
          }),
        ...(query.filterRule && { filterRule: query.filterRule }),
        search: query.search,
        scope: query.scope,
        poolStage: query.poolStage,
        poolQuality: query.poolQuality,
        ownerMemberId: query.ownerMemberId,
        filters: query.filters,
        sort: query.sort,
        direction: query.direction,
        columns: layout.columnFieldKeys,
      }),
    onMutate: () => setError(undefined),
    onError: (caught) => {
      const apiError = toApiError(caught);
      setError(`${apiError.message}（请求编号：${apiError.requestId}）`);
    },
  });

  const remove = useMutation({
    mutationFn: (record: RecordSummary) =>
      api.remove(tenantCode, objectCode, record.id, record.version),
    onMutate: () => setError(undefined),
    onSuccess: async () => {
      const { data, isSuccess } = await records.refetch();
      if (isSuccess) {
        const lastPage = Math.max(1, Math.ceil(data.total / data.limit));
        if (request.page > lastPage)
          navigateQuery({ ...request, page: lastPage });
      }
      router.refresh();
    },
    onError: (caught) => {
      const apiError = toApiError(caught);
      setError(`${apiError.message}（请求编号：${apiError.requestId}）`);
    },
  });

  // Any other navigation (sort, filter, page) drops a search still being typed.
  const [navigation, setNavigation] = useState(0);
  function selectView(view: RecordView | undefined) {
    layout.discardDraft();
    setFilterEdit(undefined);
    navigateQuery({
      ...queryDefaults,
      limit: route.limit,
      group: route.group,
      viewId: view?.id,
    });
  }
  function apply(next: RecordQuery, fromSearch = false) {
    if (!viewReady) return;
    navigateQuery(
      {
        ...next,
        viewId: undefined,
        ...(activeView && {
          baseViewId: activeView.id,
          filterRule:
            next.filterRule ??
            legacyFiltersToRule(next.filters, queryFields(schema)),
        }),
      },
      fromSearch,
    );
  }
  function navigateQuery(next: RecordQuery, fromSearch = false) {
    setError(undefined);
    if (!fromSearch) setNavigation((count) => count + 1);
    const search = recordQuerySearch(
      restrictRecordQuery(next, schema),
      queryDefaults,
    );
    go(search === "" ? listPath : `${listPath}?${search}`);
  }

  function applyFieldFilter(
    fieldKey: string,
    value: RecordFilterValue | undefined,
  ) {
    const filters = { ...query.filters };
    if (value === undefined) delete filters[fieldKey];
    else filters[fieldKey] = value;
    if (query.filterRule) {
      if (!quickFilterValues(query, fieldKey)) return;
      const others = query.filterRule.conditions.filter(
        (term) => !("fieldKey" in term && term.fieldKey === fieldKey),
      );
      const addition =
        value === undefined
          ? []
          : legacyFiltersToRule({ [fieldKey]: value }, queryFields(schema))
              .conditions;
      apply({
        ...query,
        filters: {},
        page: 1,
        filterRule: {
          version: 1,
          match: "all",
          conditions: [...others, ...addition],
        },
      });
    } else apply(withFilter(query, { filters }));
  }

  function recordPath(recordId: string, mode?: "edit") {
    const params = new URLSearchParams(recordQuerySearch(route, queryDefaults));
    if (mode) params.set("mode", mode);
    const search = params.toString();
    return `${listPath}/${recordId}${search ? `?${search}` : ""}`;
  }

  const now = useNow();
  const timeZone =
    page.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  function nextContact(value?: string | null) {
    return value ? (
      <DueLabel
        dueAt={value}
        timeZone={timeZone}
        now={now}
        format="dateAndWeekday"
      />
    ) : (
      <span className={rl.emptyValue}>—</span>
    );
  }
  const [activityRecord, setActivityRecord] = useState<RecordSummary>();
  // The phone cards repeat every row and a desktop never shows them, so they
  // are only built on a narrow screen, after hydration. Until then a phone
  // shows the table (see .data:has(.cards) in the stylesheet).
  const showCards = useSyncExternalStore(
    subscribeWide,
    () => !isWide(),
    () => false,
  );
  const editableRecord = (row: RecordSummary) =>
    canEditRecordFields(schema, row, currentMemberId, canFilterByOwner);
  const mode = layout.personalPrefs.presentation ?? "table";
  const columns = new Map(
    layout.table.visibleColumns.map((f) => [f.fieldKey, f]),
  );
  const ordered = layout.table.tableOrder.flatMap(
    (key) => columns.get(key) ?? [],
  );
  const covers = ordered.filter(
    (field) => field.type === "ATTACHMENT" && field.config.display === "image",
  );
  const cover =
    covers.find((f) => f.fieldKey === layout.personalPrefs.coverField) ??
    covers[0];

  function attachmentColumn(field: PublishedFieldView) {
    const { fieldKey } = field;
    const access = (entry: RecordSummary) =>
      entry.inPublicPool && !canFilterByOwner
        ? undefined
        : recordFields(schema, entry).find((f) => f.fieldKey === fieldKey)
            ?.access;
    const attachments = (entry: RecordSummary) =>
      entry.attachmentFields && Object.hasOwn(entry.attachmentFields, fieldKey)
        ? entry.attachmentFields[fieldKey]
        : [];
    // Look at this column only. Neighbour pages use the exact list request,
    // including a named view, without moving the table or changing selection.
    function images(result: RecordPage) {
      return result.items.flatMap((entry) => {
        const files = attachments(entry).filter((item) => item.isImage);
        return files.length && access(entry)
          ? [
              {
                id: entry.id,
                title: entry.title,
                base: attachmentUrl(tenantCode, objectCode, entry.id),
                images: files,
              },
            ]
          : [];
      });
    }
    return {
      access,
      attachments,
      browse: {
        page: page.page,
        lastPage: Math.ceil(page.total / page.limit),
        rows: () => images(page),
        load: async (next: number, signal: AbortSignal) =>
          images(
            await api.list(
              tenantCode,
              objectCode,
              { ...request, page: next },
              signal,
            ),
          ),
      },
    };
  }

  function attachmentCell(row: RecordSummary, field: PublishedFieldView) {
    const { access, attachments, browse } = attachmentColumn(field);
    const grant = access(row);
    if (!grant) return null;
    return (
      <AttachmentFieldCell
        tenantCode={tenantCode}
        objectCode={objectCode}
        recordId={row.id}
        recordTitle={row.title}
        field={field}
        items={attachments(row)}
        canEdit={grant === "EDIT" && editableRecord(row)}
        canManageRecord={canEditRecord(
          schema,
          row,
          currentMemberId,
          canFilterByOwner,
        )}
        browse={browse}
      />
    );
  }
  const selection = useRecordSelection(
    queryScope,
    page.items,
    schema.actions,
    editableRecord,
  );
  const owned = schema.scopes.read === "OWN";
  const groupRead = schema.scopes.read === "GROUP";
  const queryableFields = queryFields(schema);
  const groupedField = queryableFields.find(
    (field) => field.fieldKey === query.group?.groupField,
  );
  const focused =
    query.group?.groupMonth !== undefined ||
    query.group?.groupValue !== undefined;
  function changeGroup(group: RecordQuery["group"]) {
    navigateQuery({ ...request, group, page: 1 });
  }
  const checkbox = (row: RecordSummary) =>
    selection.rowSelection && (
      <Checkbox {...selection.cardCheckboxProps(row)} />
    );
  const optionFilterFields = queryableFields.filter(
    (field) =>
      (field.type === "SINGLE_SELECT" || field.type === "MULTI_SELECT") &&
      selectOptions(field).some((option) => option.status === "ACTIVE"),
  );
  const searchFieldLabels = queryableFields
    .filter(
      (field) =>
        field.fieldKey === schema.object.titleFieldKey ||
        (schema.defaultView.columnFieldKeys.includes(field.fieldKey) &&
          (field.type === "TEXT" ||
            field.type === "TEXTAREA" ||
            field.type === "PHONE" ||
            field.type === "EMAIL")),
    )
    .map((field) => field.label);
  const searchLabel =
    searchFieldLabels.length > 0
      ? `搜索${searchFieldLabels.join("、")}`
      : `搜索${schema.object.name}标题`;

  const importAssist = useAiFeature("import_assist", false);
  const communication = useAiFeature("communication");
  const callAction = (
    row: RecordSummary,
    field: { fieldKey: string; label: string },
  ) =>
    row.inPublicPool && !canFilterByOwner
      ? null
      : calling.renderButton(row, field);
  const canCommunicate = (row: RecordSummary) =>
    communication &&
    canEditRecord(schema, row, currentMemberId, canFilterByOwner);

  function callDetail(
    row: RecordSummary,
    key: "lastCallStatus" | "lastCallAt",
  ) {
    if (
      (row.inPublicPool && !canFilterByOwner) ||
      !recordFields(schema, row).some(
        ({ fieldKey }) =>
          callFields.has(fieldKey) && dialable(row.values[fieldKey]),
      )
    )
      return "—";
    if (key === "lastCallAt")
      return row.lastCallAt ? formatDateTime(row.lastCallAt, timeZone) : "—";
    const status = row.lastCallStatus;
    if (!status) return "—";
    const tone = {
      CONNECTED: "success",
      NOT_CONNECTED: "warning",
      FAILED: "danger",
      NEVER_DIALED: "neutral",
      PENDING: "info",
    } as const;
    return (
      <StatusTag tone={tone[status]}>{RECORD_CALL_LABELS[status]}</StatusTag>
    );
  }

  const filtered = Boolean(
    query.filterRule?.conditions.length ||
    query.search ||
    query.ownerMemberId ||
    query.poolQuality ||
    query.callStatus ||
    Object.keys(query.filters).length > 0,
  );

  const emptyState =
    !viewReady || records.isError ? null : (
      <Empty
        description={
          filtered
            ? "当前筛选条件没有匹配的记录。"
            : query.scope === "pool"
              ? "公共池暂无记录，可由负责人释放或管理员移入"
              : schema.actions.canCreate
                ? "还没有记录，新建第一条。"
                : "还没有记录。"
        }
      >
        {filtered ? (
          <Button
            onClick={() =>
              apply({
                ...query,
                page: 1,
                search: undefined,
                ownerMemberId: undefined,
                poolQuality: undefined,
                callStatus: undefined,
                filterRule: query.filterRule ? emptyRule : undefined,
                filters: {},
              })
            }
          >
            清除条件
          </Button>
        ) : null}
      </Empty>
    );

  function rowMenu(row: RecordSummary) {
    return (
      <RecordRowActions
        key={`${row.id}:${row.version}`}
        record={row}
        editable={editableRecord(row)}
        editBlockedReason={row.inPublicPool ? "领取后可编辑" : "无编辑权限"}
        canDelete={schema.actions.canDelete}
        deleting={remove.isPending && remove.variables?.id === row.id}
        onView={() => go(recordPath(row.id))}
        onCommunicate={
          canCommunicate(row) ? () => setCommunicationRecord(row) : undefined
        }
        onActivity={
          row.latestActivity !== undefined
            ? () => setActivityRecord(row)
            : undefined
        }
        onEdit={() => go(recordPath(row.id, "edit"))}
        onDelete={() => remove.mutate(row)}
        tenantCode={tenantCode}
        objectCode={objectCode}
        schema={schema}
        config={poolConfig}
        currentMemberId={currentMemberId}
        isAdmin={canFilterByOwner}
        members={members}
        onChanged={async () => {
          const result = await records.refetch();
          if (result.isError) throw result.error;
          router.refresh();
        }}
      />
    );
  }

  const shortcuts = new Map(
    queryableFields.map((field) => [
      field.fieldKey,
      quickFilterValues(query, field.fieldKey),
    ]),
  );
  const quickFilterFields = optionFilterFields
    .filter((field) => shortcuts.get(field.fieldKey))
    .slice(0, 3);
  const conditionFields = filterableFields(
    queryableFields,
    schema.object.titleFieldKey,
  );
  const dateQuickField =
    conditionFields.find(
      (field) =>
        field.fieldKey === schema.defaultView.sort.field &&
        isDateFilterField(field) &&
        shortcuts.get(field.fieldKey),
    ) ??
    conditionFields.find(
      (field) => isDateFilterField(field) && shortcuts.get(field.fieldKey),
    );
  const chipFilterKeys = Object.keys(query.filters).filter(
    (key) =>
      key !== dateQuickField?.fieldKey &&
      !quickFilterFields.some((field) => field.fieldKey === key),
  );
  const conditionCount = Object.keys(query.filters).length;
  const anyCondition = Boolean(
    conditionCount ||
    query.filterRule?.conditions.length ||
    query.ownerMemberId ||
    query.poolQuality ||
    query.callStatus,
  );
  const clearConditions = () =>
    apply({
      ...withFilter(query, { filters: {}, ownerMemberId: undefined }),
      filterRule: query.filterRule ? emptyRule : undefined,
      poolQuality: undefined,
      callStatus: undefined,
    });
  const selectedCount = selection.records.length;
  const tooManyToEdit = selectedCount > 100;
  const tooManyToAssign = selectedCount > MAX_OWNER_ASSIGNMENT_RECORDS;
  const canAssign = canFilterByOwner && schema.actions.canUpdate;
  const canRestore = canAssign && schema.actions.canDelete;
  const canRestoreTransfers =
    canAssign &&
    schema.actions.canRead &&
    schema.scopes.read === "ALL" &&
    schema.scopes.update === "ALL";
  async function refreshRestoredRecords() {
    await queryClient.invalidateQueries({
      queryKey: ["workspace", tenantCode, "records", objectCode],
    });
    router.refresh();
  }
  const canMerge =
    canRestore &&
    schema.scopes.read === "ALL" &&
    schema.scopes.update === "ALL" &&
    duplicateFields(schema).length > 0;
  const draft: RecordViewDraft = {
    filterRule: activeRule,
    queryOptions: {
      search: query.search,
      scope: query.scope,
      poolStage: query.poolStage,
      poolQuality: query.poolQuality,
      ownerMemberId: query.ownerMemberId,
    },
    sort: { field: query.sort, direction: query.direction },
    ...layout.viewLayout,
  };

  const policy = { ...schema.actions, readScope: schema.scopes.read };
  const canImport = canTransfer(policy, "canImport");
  const canExport = canTransfer(policy, "canExport");
  const overflowItems: MenuProps["items"] = [
    ...(canImport
      ? [
          {
            key: "import",
            label: "导入 Excel / CSV",
            icon: <UploadOutlined aria-hidden />,
            onClick: () => {
              setError(undefined);
              setImportOpen("file");
            },
          },
        ]
      : []),
    ...(canExport
      ? [
          {
            key: "export",
            label: query.group?.groupMonth
              ? query.group.groupValue
                ? "导出当天记录"
                : "导出所选月份"
              : focused
                ? "导出当前分组"
                : "导出当前结果",
            icon: <DownloadOutlined aria-hidden />,
            disabled: page.total === 0 || exporting.isPending,
            onClick: () => exporting.mutate(),
          },
        ]
      : []),
    ...(canMerge
      ? [
          {
            key: "duplicates",
            label: "查重与合并",
            icon: <SearchOutlined aria-hidden />,
            onClick: () => setDuplicatesOpen(true),
          },
        ]
      : []),
    ...(canRestoreTransfers
      ? [
          {
            key: "transferred",
            label: "已转出记录",
            icon: <ExportOutlined aria-hidden />,
            onClick: () => setTransferredOpen(true),
          },
        ]
      : []),
    ...(canRestore
      ? [
          {
            key: "recovery",
            label: "回收站",
            icon: <HistoryOutlined aria-hidden />,
            onClick: () => setRecoveryOpen(true),
          },
        ]
      : []),
    ...(canFilterByOwner && onPoolSettings
      ? [
          { type: "divider" as const },
          {
            key: "pool",
            label: "公共池设置",
            icon: <SettingOutlined aria-hidden />,
            onClick: onPoolSettings,
          },
        ]
      : []),
  ];

  return (
    <CellReaderProvider>
      <div className={rl.page}>
        {!rule || (baseBlocked && !viewQuery.isPending) ? (
          <Alert
            type="warning"
            title="该视图条件不可用"
            action={
              <Button onClick={() => selectView(undefined)}>
                返回全部记录
              </Button>
            }
          />
        ) : null}
        {communicationRecord && (
          <CommunicationDraftDialog
            key={communicationRecord.id}
            tenantCode={tenantCode}
            objectCode={objectCode}
            recordId={communicationRecord.id}
            recordTitle={communicationRecord.title}
            fields={recordFields(schema, communicationRecord)}
            members={members}
            onClose={() => setCommunicationRecord(undefined)}
          />
        )}
        <CallDialog {...calling.dialogProps} />
        {activityRecord ? (
          <RecordCommunicationDrawer
            key={activityRecord.id}
            tenantCode={tenantCode}
            schema={schema}
            record={activityRecord}
            currentMemberId={currentMemberId}
            isAdmin={canFilterByOwner}
            api={api}
            onClose={() => setActivityRecord(undefined)}
            onCreated={async () => {
              await queryClient.invalidateQueries(
                { queryKey: ["workspace", tenantCode, "records", objectCode] },
                { throwOnError: true },
              );
            }}
          />
        ) : null}
        {error ? (
          <Alert
            type="error"
            showIcon
            title={error}
            className={rl.alert}
            closable
            onClose={() => setError(undefined)}
          />
        ) : null}
        <PageHeader
          title={
            <span className={rl.title}>
              <ObjectIcon name={schema.object.icon} />
              {owned && !poolConfig?.enabled
                ? `我的${schema.object.name}`
                : schema.object.name}
            </span>
          }
          count={page.total}
          status={
            schema.object.description ? (
              <Tooltip title={schema.object.description}>
                <button type="button" className={rl.about}>
                  <InfoCircleOutlined aria-hidden />
                  <span className={styles.visuallyHidden}>
                    {schema.object.description}
                  </span>
                </button>
              </Tooltip>
            ) : null
          }
          extra={
            <>
              {canImport &&
                currentMemberId &&
                !importOpen &&
                watchScope === importScope && (
                  <ImportProgress
                    scope={{ tenantCode, objectCode }}
                    memberKey={currentMemberId}
                    onOpen={() => setImportOpen("jobs")}
                    onIdle={() => setWatchScope(undefined)}
                  />
                )}
              <ListAssistantButton
                key={recordQuerySearch(route, queryDefaults)}
                tenantCode={tenantCode}
                memberId={currentMemberId}
                objectCode={objectCode}
                objectName={schema.object.name}
                view={activeView}
                ready={
                  !focused &&
                  !query.callStatus &&
                  viewReady &&
                  records.isSuccess
                }
                listTotal={page.total}
                appliedList={
                  cleanView
                    ? undefined
                    : { ...draft.queryOptions, filterRule: activeRule }
                }
                filter={filterProps}
              />
              {overflowItems.length > 0 && (
                <Dropdown
                  trigger={["click"]}
                  placement="bottomRight"
                  menu={{ items: overflowItems }}
                >
                  <Button
                    aria-label="更多操作"
                    icon={<EllipsisOutlined aria-hidden />}
                    loading={exporting.isPending}
                  />
                </Dropdown>
              )}
              {schema.actions.canCreate ? (
                <Button
                  type="primary"
                  className={rl.create}
                  aria-label={`新建${schema.object.name}`}
                  icon={<PlusOutlined aria-hidden />}
                  onClick={() => go(`${listPath}/new`)}
                >
                  <span className={rl.desktopOnly}>
                    新建{schema.object.name}
                  </span>
                </Button>
              ) : null}
            </>
          }
        />

        <div className={rl.viewRow}>
          <div className={rl.rowStart}>
            {poolConfig?.enabled ? (
              <Segmented
                className={rl.scope}
                aria-label="记录范围"
                value={
                  poolConfig.lifecycleEnabled
                    ? (query.poolStage ?? "all")
                    : (query.scope ??
                      (owned ? "mine" : groupRead ? "group" : "all"))
                }
                onChange={(value) => {
                  const view = String(value);
                  if (!poolConfig.lifecycleEnabled)
                    return apply({
                      ...query,
                      scope: view as RecordQuery["scope"],
                      callStatus:
                        view === "pool" && !canFilterByOwner
                          ? undefined
                          : query.callStatus,
                      poolStage: undefined,
                      page: 1,
                      ownerMemberId: undefined,
                    });
                  const privateStage = [
                    "PENDING_CONTACT",
                    "FOLLOWING",
                    "PROTECTED",
                  ].includes(view);
                  const publicStage =
                    view === "LEAD_POOL" || view === "CUSTOMER_POOL";
                  apply({
                    ...query,
                    poolStage:
                      view === "all" ? undefined : (view as PoolStageFilter),
                    callStatus:
                      publicStage && !canFilterByOwner
                        ? undefined
                        : query.callStatus,
                    scope: groupRead
                      ? !publicStage && query.scope === "group"
                        ? "group"
                        : "mine"
                      : privateStage && !canFilterByOwner
                        ? "mine"
                        : undefined,
                    page: 1,
                    ownerMemberId:
                      groupRead && !publicStage
                        ? query.ownerMemberId
                        : undefined,
                  });
                }}
                options={
                  poolConfig.lifecycleEnabled
                    ? [
                        ...POOL_STAGES.map((stage) => ({
                          value: stage,
                          label: (
                            <span className={rl.scopeLabel}>
                              <span>
                                {
                                  {
                                    ...DEFAULT_POOL_LABELS,
                                    ...poolConfig.labels,
                                  }[POOL_LABEL_KEYS[stage]]
                                }
                              </span>{" "}
                              {records.data?.poolCounts?.[stage] !==
                              undefined ? (
                                <span className={rl.scopeCount}>
                                  {records.data.poolCounts[stage]}
                                </span>
                              ) : null}
                            </span>
                          ),
                        })),
                        {
                          value: "LEGACY",
                          label: (
                            <span className={rl.scopeLabel}>
                              <span>旧记录</span>{" "}
                              {records.data?.poolCounts?.LEGACY !==
                              undefined ? (
                                <span className={rl.scopeCount}>
                                  {records.data.poolCounts.LEGACY}
                                </span>
                              ) : null}
                            </span>
                          ),
                        },
                        {
                          value: "all",
                          label:
                            canFilterByOwner || schema.scopes.read === "ALL"
                              ? "全部记录"
                              : "全部可见记录",
                        },
                      ]
                    : [
                        { value: "mine", label: "我的记录" },
                        { value: "pool", label: "公共池" },
                        ...(groupRead
                          ? [{ value: "group", label: "本组记录" }]
                          : []),
                        ...(schema.scopes.read === "ALL"
                          ? [{ value: "all", label: "全部记录" }]
                          : []),
                      ]
                }
              />
            ) : null}
            {currentMemberId ? (
              <RecordViewPicker
                tenantCode={tenantCode}
                memberId={currentMemberId}
                objectCode={objectCode}
                schema={schema}
                views={views}
                current={activeView}
                dirty={dirty}
                draft={draft}
                isAdmin={canFilterByOwner}
                onSelect={selectView}
              />
            ) : null}
            <RecordPresentationPicker
              mode={mode}
              group={query.group}
              fields={queryableFields}
              timeZone={timeZone}
              onGroup={changeGroup}
              covers={covers}
              cover={cover}
              onChange={layout.settings.onChange}
            />
          </div>
          <div className={rl.rowEnd}>
            <RecordSearch
              disabled={
                schema.queryFieldKeys !== undefined &&
                searchFieldLabels.length === 0
              }
              label={searchLabel}
              placeholder={`搜索${schema.object.name}`}
              value={query.search ?? ""}
              resetSignal={navigation}
              onSearch={(search) => apply(withFilter(query, { search }), true)}
            />
            {viewReady && (views.length || query.filterRule) ? (
              <RecordFilterPanel
                key={JSON.stringify([
                  tenantCode,
                  currentMemberId,
                  objectCode,
                  activeView?.id,
                ])}
                {...filterProps}
              />
            ) : null}
            <Popover
              trigger="click"
              placement="bottomRight"
              arrow={false}
              open={columnsOpen}
              destroyOnHidden
              fresh
              onOpenChange={setColumnsOpen}
              afterOpenChange={(open) => {
                if (!open && document.activeElement === document.body)
                  displayTrigger.current?.focus({ preventScroll: true });
              }}
              content={
                <>
                  {columnsOpen && (
                    <RecordDisplaySettings {...layout.settings} />
                  )}
                </>
              }
            >
              <Button
                ref={displayTrigger}
                type="text"
                icon={<ControlOutlined aria-hidden />}
                aria-label="显示设置"
                aria-expanded={columnsOpen}
              >
                <span className={rl.desktopOnly}>显示</span>
              </Button>
            </Popover>
          </div>
        </div>

        <div
          className={rl.conditionRow}
          role="group"
          aria-label={`${schema.object.name}筛选`}
        >
          <div className={rl.rowStart}>
            {groupRead &&
            currentMemberId &&
            query.scope !== "pool" &&
            query.poolStage !== "LEAD_POOL" &&
            query.poolStage !== "CUSTOMER_POOL" ? (
              <Select
                aria-label="按小组成员筛选"
                prefix="小组成员"
                variant="borderless"
                showSearch
                optionFilterProp="searchText"
                popupMatchSelectWidth={false}
                className={rl.quickFilter}
                value={
                  query.scope === "mine"
                    ? currentMemberId
                    : (query.ownerMemberId ?? "group")
                }
                onChange={(memberId: string) =>
                  apply({
                    ...query,
                    scope: memberId === currentMemberId ? "mine" : "group",
                    ownerMemberId:
                      memberId === currentMemberId || memberId === "group"
                        ? undefined
                        : memberId,
                    page: 1,
                  })
                }
                options={[
                  {
                    label: "小组成员",
                    options: memberSelectOptions(members, {
                      includeDisabled: true,
                      currentMemberId,
                    }),
                  },
                  { value: "group", label: "全部本组", searchText: "全部本组" },
                ]}
              />
            ) : null}
            {canFilterByOwner &&
            query.scope !== "pool" &&
            query.scope !== "mine" ? (
              <Select
                aria-label="按负责人筛选"
                placeholder="负责人"
                variant="borderless"
                allowClear
                showSearch
                optionFilterProp="searchText"
                popupMatchSelectWidth={false}
                className={rl.quickFilter}
                value={query.ownerMemberId}
                onChange={(next?: string) =>
                  apply(withFilter(query, { ownerMemberId: next }))
                }
                options={[
                  {
                    value: "unassigned",
                    label: "未指定负责人",
                    searchText: "未指定负责人",
                  },
                  // Filtering by a disabled member still finds the records they own.
                  ...memberSelectOptions(members, {
                    includeDisabled: true,
                    currentMemberId,
                  }),
                ]}
              />
            ) : null}
            <CallQuickFilter
              available={canFilterCalls}
              value={query.callStatus}
              onChange={(callStatus) =>
                navigateQuery({ ...request, callStatus, page: 1 })
              }
            />
            {poolConfig?.lifecycleEnabled ? (
              <Select
                aria-label="按资源质量筛选"
                allowClear
                variant="borderless"
                placeholder="资源质量"
                popupMatchSelectWidth={false}
                className={rl.quickFilter}
                value={query.poolQuality}
                onChange={(poolQuality) =>
                  apply({ ...query, poolQuality, page: 1 })
                }
                options={[
                  { value: "INVALID", label: "空号 / 无效" },
                  { value: "DUPLICATE", label: "重复" },
                  { value: "LOST", label: "丢单" },
                ]}
              />
            ) : null}
            {quickFilterFields.map((field) => (
              <OptionQuickFilter
                key={field.fieldKey}
                field={field}
                filters={shortcuts.get(field.fieldKey)!}
                onChange={applyFieldFilter}
              />
            ))}
            {dateQuickField ? (
              <DateQuickFilter
                field={dateQuickField}
                filters={shortcuts.get(dateQuickField.fieldKey)!}
                onChange={applyFieldFilter}
              />
            ) : null}
            {chipFilterKeys.map((key) => {
              const field = schema.fields.find(
                (candidate) => candidate.fieldKey === key,
              );
              const label = field?.label ?? key;
              return (
                <span key={key} className={rl.chip}>
                  <button
                    type="button"
                    className={rl.chipBody}
                    onClick={() => setFiltersOpen(true)}
                  >
                    <span className={rl.chipField}>{label}</span>
                    {field
                      ? describeFilter(field, query.filters[key], members)
                      : null}
                  </button>
                  <button
                    type="button"
                    className={rl.chipRemove}
                    aria-label={`删除条件 ${label}`}
                    onClick={() => applyFieldFilter(key, undefined)}
                  >
                    <CloseOutlined aria-hidden />
                  </button>
                </span>
              );
            })}
            {views.length || query.filterRule ? (
              <RecordFilterChips {...filterProps} />
            ) : !baseBlocked && conditionFields.length ? (
              <RecordFilterPopover
                fields={conditionFields}
                filters={query.filters}
                members={members}
                open={filtersOpen}
                onOpenChange={setFiltersOpen}
                onChange={applyFieldFilter}
              >
                <Button
                  type="text"
                  size="small"
                  className={rl.addFilter}
                  icon={<FilterOutlined aria-hidden />}
                  aria-expanded={filtersOpen}
                >
                  筛选{chipFilterKeys.length ? ` ${chipFilterKeys.length}` : ""}
                </Button>
              </RecordFilterPopover>
            ) : null}
          </div>
          <div className={rl.rowEnd}>
            {anyCondition ? (
              <Button
                type="text"
                size="small"
                className={rl.quiet}
                onClick={clearConditions}
              >
                清除
              </Button>
            ) : null}
            {/* A calendar is ordered by its days. The chosen sort stays in
                the query and applies again in the other views. */}
            {query.group?.groupMonth ? null : (
              <div
                className={rl.mobileSort}
                data-gallery={mode !== "table" || !!query.group}
              >
                <Select
                  aria-label="卡片排序字段"
                  value={query.sort}
                  onChange={(sort) => apply({ ...query, sort, page: 1 })}
                  options={[
                    { value: "recordNo", label: "业务编号" },
                    { value: "nextFollowUpAt", label: "下次跟进" },
                    { value: "createdAt", label: "创建时间" },
                    { value: "updatedAt", label: "更新时间" },
                    ...queryableFields
                      .filter((field) =>
                        (SORTABLE_FIELD_TYPES as readonly string[]).includes(
                          field.type,
                        ),
                      )
                      .map((field) => ({
                        value: field.fieldKey,
                        label: field.label,
                      })),
                  ]}
                />
                <Select
                  aria-label="卡片排序方向"
                  value={query.direction}
                  onChange={(direction) =>
                    apply({ ...query, direction, page: 1 })
                  }
                  options={[
                    { value: "asc", label: "升序" },
                    { value: "desc", label: "降序" },
                  ]}
                />
              </div>
            )}
          </div>
        </div>

        <section
          className={rl.data}
          data-gallery={
            !records.isError &&
            (!!query.group || (mode !== "table" && page.items.length > 0))
          }
          aria-label={`${schema.object.name}记录表`}
          data-header-tone={
            layout.personalPrefs.headerTone === "default"
              ? undefined
              : layout.personalPrefs.headerTone
          }
        >
          {records.isError ? (
            <Alert
              type="error"
              title="记录加载失败"
              description={toApiError(records.error).message}
              action={
                <Button
                  aria-label="重试"
                  loading={records.isFetching}
                  onClick={() => records.refetch()}
                >
                  重试
                </Button>
              }
            />
          ) : query.group && groupedField ? (
            <RecordGroupedView
              group={query.group}
              field={groupedField}
              schema={schema}
              page={page}
              fields={ordered}
              currentMemberId={currentMemberId}
              members={members}
              showOwner={layout.showOwner}
              timeZone={timeZone}
              loading={records.isFetching || !viewReady}
              onGroup={changeGroup}
              recordPath={recordPath}
              go={go}
              rowMenu={rowMenu}
              checkbox={checkbox}
            />
          ) : mode !== "table" ? (
            page.items.length ? (
              <RecordGallery
                key={JSON.stringify([
                  queryScope,
                  currentMemberId,
                  mode,
                  cover?.fieldKey,
                ])}
                mode={mode}
                schema={schema}
                rows={page.items}
                fields={ordered}
                cover={cover}
                browse={cover && attachmentColumn(cover).browse}
                members={members}
                currentMemberId={currentMemberId}
                showOwner={layout.showOwner}
                timeZone={timeZone}
                go={go}
                recordPath={recordPath}
                checkbox={checkbox}
                rowMenu={rowMenu}
              />
            ) : (
              emptyState
            )
          ) : page.items.length === 0 ? (
            <div className={rl.cards}>{emptyState}</div>
          ) : !showCards ? null : (
            <ul
              className={rl.cards}
              aria-label={`${schema.object.name}记录卡片`}
            >
              {page.items.map((row) => {
                const cardFields = recordCardFields(
                  {
                    ...schema,
                    fields: recordFields(schema, row),
                    groupFieldAccess: undefined,
                  },
                  layout.columnFieldKeys,
                );
                const leadKey = leadFieldKey(cardFields.extras);
                const ownerName = (
                  <RecordOwner
                    ownerMemberId={row.ownerMemberId}
                    members={members}
                    currentMemberId={currentMemberId}
                  />
                );
                return (
                  <li key={row.id} className={rl.card}>
                    <div className={rl.cardHeader}>
                      {selection.rowSelection ? (
                        <Checkbox {...selection.cardCheckboxProps(row)} />
                      ) : null}
                      <a
                        className={styles.recordTitle}
                        href={recordPath(row.id)}
                        onClick={(event) => {
                          event.preventDefault();
                          go(recordPath(row.id));
                        }}
                      >
                        {row.title}
                      </a>
                      {cardFields.status
                        ? displayValue(
                            cardFields.status,
                            row.values[cardFields.status.fieldKey],
                            members,
                          )
                        : null}
                      <span className={rl.cardNo} title="业务编号">
                        #{row.recordNo}
                      </span>
                      <span className={rl.cardMenu}>{rowMenu(row)}</span>
                    </div>
                    <dl className={rl.cardMeta}>
                      {canFilterCalls && layout.prefs.lastCallStatusVisible && (
                        <div>
                          <dt>最近通话结果</dt>
                          <dd>{callDetail(row, "lastCallStatus")}</dd>
                        </div>
                      )}
                      {canFilterCalls && layout.prefs.lastCallAtVisible && (
                        <div>
                          <dt>最近拨打时间</dt>
                          <dd>{callDetail(row, "lastCallAt")}</dd>
                        </div>
                      )}
                      {layout.prefs.nextFollowUpVisible && (
                        <div>
                          <dt>下次跟进</dt>
                          <dd>{nextContact(row.nextFollowUpAt)}</dd>
                        </div>
                      )}
                      {layout.showOwner ? (
                        <div>
                          <dt>负责人</dt>
                          <dd>{ownerName}</dd>
                        </div>
                      ) : null}
                      {cardFields.extras.map((field) => (
                        <div
                          key={field.fieldKey}
                          data-span={
                            CARD_LINE_TYPES.has(field.type) ? "full" : undefined
                          }
                        >
                          <dt>{field.label}</dt>
                          <dd
                            data-lead={
                              field.fieldKey === leadKey ? true : undefined
                            }
                          >
                            {field.type === "ATTACHMENT" ? (
                              attachmentCell(row, field)
                            ) : (
                              <RecordCellValue
                                field={field}
                                value={row.values[field.fieldKey]}
                                members={members}
                                density="compact"
                                width={160}
                                recordTitle={row.title}
                                currentMemberId={currentMemberId}
                                action={callAction(row, field)}
                              />
                            )}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    {layout.personalPrefs.activityVisible ? (
                      <RecordCommunicationPreview
                        record={row}
                        onOpen={() => setActivityRecord(row)}
                      />
                    ) : null}
                    {poolConfig?.enabled ? (
                      <div className={rl.cardPool}>
                        <RecordPoolStatus record={row} config={poolConfig} />
                        {/* On a phone, claiming from the pool is the card's main action. */}
                        <RecordOwnershipActions
                          key={`${row.id}:${row.version}`}
                          tenantCode={tenantCode}
                          objectCode={objectCode}
                          record={row}
                          schema={schema}
                          config={poolConfig}
                          currentMemberId={currentMemberId}
                          isAdmin={canFilterByOwner}
                          members={members}
                          onChanged={async () => {
                            const result = await records.refetch();
                            if (result.isError) throw result.error;
                            router.refresh();
                          }}
                        />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {!query.group && mode === "table" && (
            <RecordListTable
              callDetail={callDetail}
              schema={schema}
              layout={layout.table}
              rows={page.items}
              loading={records.isFetching}
              members={members}
              currentMemberId={currentMemberId}
              poolConfig={poolConfig}
              query={query}
              queryableFields={queryableFields}
              apply={apply}
              rowSelection={selection.rowSelection}
              emptyState={emptyState}
              recordPath={recordPath}
              go={go}
              canCommunicate={canCommunicate}
              onCommunicate={setCommunicationRecord}
              onActivity={setActivityRecord}
              rowMenu={rowMenu}
              attachmentCell={attachmentCell}
              nextContact={nextContact}
              callAction={callAction}
            />
          )}
        </section>

        <footer
          className={rl.footer}
          data-selecting={selectedCount > 0 ? "true" : undefined}
        >
          {selectedCount > 0 ? (
            <div className={rl.bulkBar} role="toolbar" aria-label="批量操作">
              <span className={rl.bulkCount}>已选 {selectedCount} 条</span>
              {tooManyToEdit || tooManyToAssign ? (
                <span className={rl.bulkLimit}>
                  批量修改每次最多 100 条，负责人分配每次最多{" "}
                  {MAX_OWNER_ASSIGNMENT_RECORDS} 条
                </span>
              ) : null}
              {schema.actions.canUpdate ? (
                <Button
                  size="small"
                  type="text"
                  icon={<EditOutlined aria-hidden />}
                  disabled={
                    tooManyToEdit ||
                    selection.records.some((row) => !editableRecord(row))
                  }
                  onClick={() => selection.open("edit")}
                >
                  批量修改
                </Button>
              ) : null}
              {canAssign ? (
                <Button
                  size="small"
                  type="text"
                  icon={<UserSwitchOutlined aria-hidden />}
                  disabled={tooManyToAssign}
                  onClick={() => selection.open("assign")}
                >
                  分配负责人
                </Button>
              ) : null}
              {schema.actions.canDelete ? (
                <Button
                  size="small"
                  type="text"
                  danger
                  icon={<DeleteOutlined aria-hidden />}
                  disabled={selectedCount > MAX_DELETE_RECORDS}
                  onClick={() => selection.open("delete")}
                >
                  批量删除
                </Button>
              ) : null}
              <Button
                size="small"
                type="text"
                className={rl.bulkClear}
                aria-label="取消选择"
                icon={<CloseOutlined aria-hidden />}
                onClick={selection.clear}
              />
            </div>
          ) : (
            <span className={rl.total}>共 {page.total} 条</span>
          )}
          <div className={rl.rowEnd}>
            <Select
              aria-label="每页条数"
              variant="borderless"
              size="small"
              className={rl.pageSize}
              value={page.limit}
              options={[20, 50, 100, 300, 500, 1000].map((value) => ({
                value,
                label: `${value} 条 / 页`,
              }))}
              onChange={(limit) =>
                navigateQuery({ ...request, limit, page: 1 })
              }
            />
            <Pagination
              size="small"
              current={page.page}
              pageSize={page.limit}
              total={page.total}
              showSizeChanger={false}
              hideOnSinglePage={false}
              onChange={(nextPage) =>
                navigateQuery({ ...request, page: nextPage })
              }
            />
          </div>
        </footer>

        {duplicatesOpen && canMerge && (
          <RecordDuplicatesDrawer
            key={listPath + ":" + schema.publication.number}
            tenantCode={tenantCode}
            schema={schema}
            members={members}
            api={api}
            timeZone={page.timeZone ?? undefined}
            onClose={() => setDuplicatesOpen(false)}
            onAccessLost={() => {
              setDuplicatesOpen(false);
              selection.close();
              setError("查重权限已变更，请重新确认访问权限。");
              router.refresh();
            }}
            onMerged={async () => {
              selection.close();
              await queryClient.invalidateQueries({
                queryKey: ["workspace", tenantCode, "records", objectCode],
              });
              router.refresh();
            }}
          />
        )}
        {transferredOpen && canRestoreTransfers && (
          <TransferredRecordsDrawer
            key={listPath}
            tenantCode={tenantCode}
            objectCode={objectCode}
            objectName={schema.object.name}
            timeZone={page.timeZone ?? undefined}
            onClose={() => setTransferredOpen(false)}
            onRestored={refreshRestoredRecords}
          />
        )}
        {recoveryOpen && canRestore && (
          <RecordRecoveryDrawer
            key={listPath}
            tenantCode={tenantCode}
            objectCode={objectCode}
            objectName={schema.object.name}
            timeZone={page.timeZone ?? undefined}
            onClose={() => setRecoveryOpen(false)}
            onRestored={refreshRestoredRecords}
          />
        )}
        {importOpen && !canImport && (
          <Alert type="warning" showIcon title="当前已无导入权限" />
        )}
        {canImport && importOpen ? (
          <RecordImportDrawer
            startOnJobs={importOpen === "jobs"}
            onWatchJobs={() => setWatchScope(importScope)}
            assistEnabled={importAssist}
            memberKey={currentMemberId}
            timeZone={page.timeZone ?? undefined}
            tenantCode={tenantCode}
            schema={schema}
            api={api}
            canChooseOwner={canFilterByOwner}
            poolConfig={poolConfig}
            members={members}
            onClose={() => setImportOpen(false)}
            onCompleted={async () => {
              await records.refetch();
              router.refresh();
            }}
          />
        ) : null}

        {selection.action?.kind === "assign" ? (
          <RecordBatchAssignDrawer
            tenantCode={tenantCode}
            objectCode={objectCode}
            records={selection.action.records}
            members={members}
            onClose={selection.close}
            onChanged={async () => {
              await records.refetch();
              router.refresh();
            }}
          />
        ) : null}
        {selection.action?.kind === "delete" ? (
          <RecordBatchDeleteDrawer
            tenantCode={tenantCode}
            objectCode={objectCode}
            records={selection.action.records}
            api={api}
            onChanged={async () => {
              const key = [
                "workspace",
                tenantCode,
                "records",
                objectCode,
                request,
              ];
              await queryClient.cancelQueries({ queryKey: key, exact: true });
              // A query refetch can pause indefinitely offline. This explicit
              // refresh must settle so deletion feedback remains dismissible.
              const result = await api.list(tenantCode, objectCode, request);
              queryClient.setQueryData(key, result);
              router.refresh();
            }}
            onClose={() => {
              selection.close();
              const lastPage = Math.max(1, Math.ceil(page.total / page.limit));
              if (request.page > lastPage)
                navigateQuery({ ...request, page: lastPage });
            }}
          />
        ) : null}
        {selection.action?.kind === "edit" && selectedCount > 0 ? (
          <RecordBatchEditDrawer
            tenantCode={tenantCode}
            schema={schema}
            records={selection.records}
            members={members}
            api={api}
            onClose={selection.close}
            onCompleted={async () => {
              selection.clear();
              await records.refetch();
              router.refresh();
            }}
          />
        ) : null}
      </div>
    </CellReaderProvider>
  );
}

/**
 * The search box keeps its own text while typing, so a keystroke re-renders
 * this input rather than every row; the list query changes after a pause.
 */
function RecordSearch({
  disabled,
  label,
  placeholder,
  value,
  resetSignal,
  onSearch,
}: {
  disabled?: boolean;
  label: string;
  placeholder: string;
  value: string;
  /** Changes whenever the list navigates for another reason. */
  resetSignal: number;
  onSearch: (search: string | undefined) => void;
}) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState({ value, resetSignal });
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);
  if (shown.value !== value || shown.resetSignal !== resetSignal) {
    // The URL changed underneath (back, a cleared filter) or the list moved
    // on (a sort): follow the URL and drop what was still being typed.
    setShown({ value, resetSignal });
    setText(value);
  }
  useEffect(() => {
    clearTimeout(debounce.current);
  }, [value, resetSignal]);
  useEffect(() => () => clearTimeout(debounce.current), []);
  const commit = (next: string) => {
    clearTimeout(debounce.current);
    onSearch(next.trim() || undefined);
  };
  return (
    <Input
      disabled={disabled}
      aria-label={label}
      title={label}
      placeholder={placeholder}
      allowClear
      prefix={<SearchOutlined aria-hidden />}
      value={text}
      className={rl.search}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        clearTimeout(debounce.current);
        debounce.current = setTimeout(() => commit(next), SEARCH_DEBOUNCE_MS);
      }}
      onPressEnter={() => commit(text)}
    />
  );
}

const WIDE = "(min-width: 768px)";

function isWide() {
  return (
    typeof window.matchMedia === "function" && window.matchMedia(WIDE).matches
  );
}

function subscribeWide(onChange: () => void) {
  if (typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia(WIDE);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
