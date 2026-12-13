import type { ReactNode } from "react";
import styles from "./account-header.module.css";

export function AccountHeader({
  title,
  children,
  steps,
  settings = false,
}: {
  title: string;
  children: ReactNode;
  steps?: ReactNode;
  settings?: boolean;
}) {
  return (
    <header
      className={
        settings ? `${styles.header} ${styles.settings}` : styles.header
      }
    >
      {steps}
      <h1>{title}</h1>
      <p>{children}</p>
    </header>
  );
}
