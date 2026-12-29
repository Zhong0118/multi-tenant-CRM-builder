import type { ReactNode } from "react";
import type {
  PublishedFieldView,
  RecordPage,
  RecordSummary,
  RuntimeObjectSchema,
} from "@/features/objects/object-types";
import { recordFields } from "./record-access";
import { leadFieldKey } from "./record-card-fields";
import type { DynamicFieldMember } from "./dynamic-field";
import type { RecordQuery } from "./record-query-state";
import { RecordBoard } from "./record-board";
import { RecordCalendar } from "./record-calendar";
import { RecordOwner, displayValue } from "./record-display-value";
import styles from "./record-grouped-view.module.css";

export function RecordGroupedView({
  group,
  field,
  schema,
  page,
  fields,
  showOwner,
  members,
  currentMemberId,
  timeZone,
  loading,
  onGroup,
  recordPath,
  go,
  rowMenu,
  checkbox,
}: {
  group: NonNullable<RecordQuery["group"]>;
  field: PublishedFieldView;
  schema: RuntimeObjectSchema;
  page: RecordPage;
  fields: PublishedFieldView[];
  showOwner: boolean;
  members: DynamicFieldMember[];
  currentMemberId?: string;
  timeZone: string;
  loading: boolean;
  onGroup: (group: RecordQuery["group"]) => void;
  recordPath: (id: string) => string;
  go: (path: string) => void;
  rowMenu: (row: RecordSummary) => ReactNode;
  checkbox: (row: RecordSummary) => ReactNode;
}) {
  const properties = fields.filter(
    (f) =>
      f.fieldKey !== schema.object.titleFieldKey &&
      f.fieldKey !== field.fieldKey &&
      f.type !== "ATTACHMENT",
  );

  function renderRecord(row: RecordSummary, compact = false) {
    const path = recordPath(row.id);
    const link = (
      <a
        className={styles.link}
        href={path}
        title={row.title}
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
    if (compact && group.groupMonth) return link;

    const allowed = new Set(recordFields(schema, row).map((f) => f.fieldKey));
    const visible = properties
      .filter(
        (f) =>
          allowed.has(f.fieldKey) &&
          row.values[f.fieldKey] != null &&
          row.values[f.fieldKey] !== "",
      )
      .slice(0, compact ? 1 : 2);
    const lead = leadFieldKey(visible);
    const owner = row.inPublicPool ? (
      "公共池"
    ) : showOwner ? (
      <RecordOwner
        ownerMemberId={row.ownerMemberId}
        members={members}
        currentMemberId={currentMemberId}
      />
    ) : null;
    const inline = compact || Boolean(group.groupMonth);
    return (
      <div className={inline ? styles.inline : styles.summary}>
        <div className={styles.name}>
          {checkbox(row)}
          {link}
        </div>
        {visible.length > 0 && (
          <dl>
            {visible.map((f) => (
              <div key={f.fieldKey}>
                <dt>{f.label}</dt>
                <dd data-lead={f.fieldKey === lead || undefined}>
                  {displayValue(f, row.values[f.fieldKey], members, timeZone)}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <div className={styles.identity}>
          {owner}
          <span>#{row.recordNo}</span>
        </div>
        <div className={styles.menu}>{rowMenu(row)}</div>
      </div>
    );
  }

  const props = {
    schema,
    field,
    rows: page.items,
    groups: page.groups ?? [],
    selected: group.groupValue,
    loading,
    renderRecord,
    onSelect: (groupValue: string | undefined) =>
      onGroup({ ...group, groupValue }),
  };
  return group.groupMonth ? (
    <RecordCalendar
      {...props}
      timeZone={timeZone}
      month={group.groupMonth}
      onMonth={(groupMonth) =>
        onGroup({ groupField: group.groupField, groupMonth })
      }
    />
  ) : (
    <RecordBoard {...props} />
  );
}
