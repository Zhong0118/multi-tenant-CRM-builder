import type {
  PublishedFieldView,
  RuntimeObjectSchema,
} from "@/features/objects/object-types";

import { visibleFields } from "./record-access";

export interface RecordCardFields {
  status?: PublishedFieldView;
  extras: PublishedFieldView[];
}

export function recordCardFields(
  schema: RuntimeObjectSchema,
  columnFieldKeys: string[] = schema.defaultView.columnFieldKeys,
): RecordCardFields {
  const visible = columnFieldKeys
    .map((fieldKey) =>
      visibleFields(schema).find((field) => field.fieldKey === fieldKey),
    )
    .filter((field): field is PublishedFieldView => field !== undefined);

  const status = visible.find((field) => field.type === "SINGLE_SELECT");
  const extras = visible
    .filter(
      (field) =>
        field.fieldKey !== schema.object.titleFieldKey &&
        field.fieldKey !== status?.fieldKey,
    )
    .filter((field, index) => index < 3 || field.type === "ATTACHMENT");

  return { status, extras };
}

/** The value a card leads with: an amount when it shows one, else a date. */
export function leadFieldKey(
  fields: Pick<PublishedFieldView, "fieldKey" | "type">[],
): string | undefined {
  return (
    fields.find((field) => field.type === "MONEY") ??
    fields.find((field) => field.type === "DATE" || field.type === "DATETIME")
  )?.fieldKey;
}
