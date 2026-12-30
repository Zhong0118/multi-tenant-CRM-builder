import type { HTMLAttributes, TdHTMLAttributes } from "react";

import styles from "./stacked-table.module.css";

/** Put on a table (or its wrapper) whose rows should stack on a phone. */
export const stackedTable = styles.stacked;

/** For rows whose facts are a number or two: they share one line. */
export const compactTable = `${styles.stacked} ${styles.compact}`;

/**
 * Where a cell goes once its row is stacked. `label` repeats the column name
 * that the hidden header no longer shows; `start` and `end` share one line.
 */
export function stackedCell({
  label,
  place,
}: {
  label?: string;
  place?: "start" | "end" | "menu";
}) {
  return {
    "data-label": label,
    "data-place": place,
  } as HTMLAttributes<HTMLElement> & TdHTMLAttributes<HTMLElement>;
}
