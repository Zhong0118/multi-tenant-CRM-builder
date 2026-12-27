import type { ReactNode } from "react";
import type {
  PublishedFieldView,
  RecordPage,
  RecordSummary,
  RuntimeObjectSchema,
} from "@/features/objects/object-types";

export interface RecordBoardProps {
  schema: RuntimeObjectSchema;
  field: PublishedFieldView;
  rows: RecordSummary[];
  groups: NonNullable<RecordPage["groups"]>;
  selected: string | undefined;
  onSelect: (value: string | undefined) => void;
  renderRecord: (row: RecordSummary, compact?: boolean) => ReactNode;
  loading: boolean;
}

export interface RecordCalendarProps extends RecordBoardProps {
  timeZone: string;
  month: string;
  onMonth: (month: string) => void;
}
