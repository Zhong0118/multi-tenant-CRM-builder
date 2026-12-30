"use client";

import {
  ArrowRightOutlined,
  BarChartOutlined,
  HistoryOutlined,
  TableOutlined,
} from "@ant-design/icons";
import Link from "next/link";

import styles from "./ai-assistant.module.css";
import { KnowledgeSources } from "./knowledge-citations";
import { sourceHref } from "./ai-copy";
import type { AiSourceSummary } from "./ai-types";

export function SourceCard({
  tenantCode,
  conversationId,
  source,
}: {
  tenantCode: string;
  conversationId?: string;
  source: AiSourceSummary;
}) {
  if(source.kind==="KNOWLEDGE") return conversationId ? (
    <KnowledgeSources tenantCode={tenantCode} conversationId={conversationId} citations={[source]} />
  ) : null;
  const href = sourceHref(tenantCode, source);
  const title =
    source.kind === "AGGREGATE"
      ? `${source.objectName} · ${source.label}`
      : source.kind === "TIMELINE"
        ? `${source.objectName}${source.recordTitle ? ` · ${source.recordTitle}` : ""}`
        : source.objectName;
  const detail =
    source.kind === "AGGREGATE"
      ? formatAggregate(source.value)
      : source.kind === "RECORDS"
        ? `${source.count} 条记录`
        : `${source.count} 条${source.briefKey==="followups" ? "跟进":"活动"}`;
  const Glyph =
    source.kind === "AGGREGATE"
      ? BarChartOutlined
      : source.kind === "TIMELINE"
        ? HistoryOutlined
        : TableOutlined;
  return (
    <Link className={styles.sourceCard} href={href}>
      <span className={styles.sourceGlyph} aria-hidden>
        <Glyph />
      </span>
      <span>
        <span className={styles.sourceTitle}>{title}</span>
        <span className={styles.sourceDetail}>{detail}</span>
      </span>
      <span className={styles.sourceArrow} aria-hidden>
        <ArrowRightOutlined />
      </span>
    </Link>
  );
}

/** A plain number from the API reads with grouping (255,000); anything else as given. */
function formatAggregate(value: unknown): string {
  const text = String(value ?? "");
  const number = /^(-?)(\d+)(\.\d+)?$/.exec(text);
  return number
    ? `${number[1]}${number[2].replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${number[3] ?? ""}`
    : text;
}
