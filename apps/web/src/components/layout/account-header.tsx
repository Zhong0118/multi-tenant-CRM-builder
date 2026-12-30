import type { ReactNode } from "react";
import styles from "./account-header.module.css";

export function AccountHeader({
  title,
  children,
  steps,
}: {
  title: string;
  children: ReactNode;
  steps?: ReactNode;
}) {
  return (
    <header className={styles.header}>
      {steps}
      <h1>{title}</h1>
      <p>{children}</p>
    </header>
  );
}
