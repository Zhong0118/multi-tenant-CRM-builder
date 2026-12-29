import type { ReactNode } from "react";

import styles from "./empty-state.module.css";

/**
 * Nothing to show in one block of a page: a line of text where the first row
 * would be, and optionally the next step. A whole page without content uses
 * StatePanel instead.
 */
export function EmptyState({
  title,
  hint,
  action,
}: {
  title: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={styles.empty}>
      <div>
        <p className={styles.title}>{title}</p>
        {hint ? <p className={styles.hint}>{hint}</p> : null}
      </div>
      {action}
    </div>
  );
}
