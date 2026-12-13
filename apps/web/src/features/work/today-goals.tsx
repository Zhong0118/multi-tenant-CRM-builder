"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { GOAL_METRICS, goalKeys, workGoalsApi } from "./work-goals-api";
import styles from "./today-goals.module.css";

export function TodayGoals({
  tenantCode,
  memberId,
}: {
  tenantCode: string;
  memberId: string;
}) {
  const progress = useQuery({
    queryKey: [...goalKeys.progress(tenantCode), "mine", memberId],
    queryFn: () => workGoalsApi.progress(tenantCode, "mine"),
    refetchInterval: 60_000,
  });
  if (progress.isError)
    return (
      <button
        type="button"
        className={styles.retry}
        onClick={() => void progress.refetch()}
      >
        今日目标读取失败，重试
      </button>
    );
  const items = progress.data?.items.filter(
    (item) => item.scheduledToday && item.memberId === memberId,
  );
  if (!items?.length) return null;
  return (
    <section className={styles.goals} aria-label="今日目标">
      <Link href={`/workspace/${tenantCode}/work`}>今日目标</Link>
      {items.map((item) => {
        const label = GOAL_METRICS.find(
          (metric) => metric.value === item.metric,
        )?.label;
        return (
          <div key={item.ruleId} title={label}>
            <span>{label}</span>
            <progress
              aria-label={label}
              value={Math.min(item.actual, item.target)}
              max={item.target}
            />
            <strong>
              {item.actual} / {item.target}
            </strong>
          </div>
        );
      })}
    </section>
  );
}
