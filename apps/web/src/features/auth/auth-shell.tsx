"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { LogoMark } from "@/components/brand/logo-mark";
import { FilingLinks } from "@/components/legal/filing-links";

import { AuthPreview } from "./auth-preview";
import styles from "./auth.module.css";

export function AuthShell({
  title,
  children,
  footer,
}: {
  /** No longer rendered: the page title already names the step. */
  eyebrow?: string;
  title: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <main className={styles.authPage}>
      <Link href="/" className={styles.authBrand} aria-label="百杰 CRM 首页">
        <LogoMark />
        百杰 CRM
      </Link>
      <section className={styles.showcase} aria-label="产品介绍">
        <div className={styles.showcaseBody}>
          <p className={styles.showcaseTitle}>今天要跟进哪些客户？</p>
          <p className={styles.showcaseText}>
            从待办打开客户记录，记下沟通结果，约好下次联系。
          </p>
          <AuthPreview />
        </div>
      </section>
      <section className={styles.formPanel} aria-labelledby="auth-title">
        <div className={styles.formCard}>
          <h1 id="auth-title" className={styles.formTitle}>
            {title}
          </h1>
          {children}
          <div className={styles.formFooter}>{footer}</div>
        </div>
        <footer className={styles.filing}>
          <FilingLinks />
        </footer>
      </section>
    </main>
  );
}
