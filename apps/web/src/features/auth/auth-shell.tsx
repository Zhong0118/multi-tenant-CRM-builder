"use client";

import { ArrowRightOutlined } from "@ant-design/icons";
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
  title: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <main className={styles.authPage}>
      <header className={styles.top}>
        <div className={styles.topInner}>
          <Link
            href="/"
            className={styles.authBrand}
            aria-label="百杰 CRM 首页"
          >
            <LogoMark />
            百杰 CRM
          </Link>
          <Link href="/#scenarios" className={styles.demoLink}>
            产品演示 <ArrowRightOutlined aria-hidden />
          </Link>
        </div>
      </header>
      <div className={styles.content}>
        <section className={styles.showcase} aria-label="产品介绍">
          <AuthPreview />
        </section>
        <section className={styles.formPanel} aria-labelledby="auth-title">
          <h1 id="auth-title" className={styles.formTitle}>
            {title}
          </h1>
          {children}
          <div className={styles.formFooter}>{footer}</div>
        </section>
      </div>
      <footer className={styles.filing}>
        <FilingLinks />
      </footer>
    </main>
  );
}
