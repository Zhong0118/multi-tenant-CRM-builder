"use client";

import { Button, Input } from "antd";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  type PhoneMatch,
  type TelephonyRuntime,
  formatPhone,
  telephonyApi,
} from "./telephony-api";
import styles from "./telephony.module.css";

/** Extract complete mainland mobile numbers from contact cards. Never combine separate lines. */
export function extractNumbers(text: string): string[] {
  const matches = text
    .normalize("NFKC")
    .matchAll(
      /(?<![\d+])(?:\+86[ \t-]*)?(1[3-9]\d[ \t-]*\d{4}[ \t-]*\d{4})(?!\d)/g,
    );
  return [...new Set(Array.from(matches, (m) => m[1].replace(/\D/g, "")))];
}

export function usePhoneMatches(tenantCode: string, phone: string) {
  const [ready, setReady] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setReady(phone), 300);
    return () => clearTimeout(timer);
  }, [phone]);
  return useQuery({
    queryKey: ["telephony-matches", tenantCode, phone],
    queryFn: () => telephonyApi.matches(tenantCode, phone),
    enabled: !!phone && phone === ready,
    retry: false,
    staleTime: 15_000,
    gcTime: 30_000,
  });
}

export function ManualNumber({
  tenantCode,
  value,
  mode,
  onSelect,
  selected,
  onChange,
  disabled,
}: {
  tenantCode: string;
  value: string;
  mode: TelephonyRuntime["mode"];
  selected?: string;
  onSelect: (match?: PhoneMatch) => void;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const numbers = extractNumbers(value);
  const phone = numbers.length === 1 ? numbers[0] : "";
  const matches = usePhoneMatches(tenantCode, phone);
  const recent = useQuery({
    queryKey: ["telephony-calls", tenantCode, "recent", mode],
    queryFn: () =>
      telephonyApi.calls(tenantCode, { mine: "true", mode, page: 1, limit: 5 }),
    enabled: !value,
    retry: false,
    gcTime: 0,
  });
  const calls =
    recent.data?.items.filter((call) => call.calleePhone && call.canAnnotate) ??
    [];
  return (
    <div className={styles.formSection}>
      <label htmlFor="call-phone">客户手机号</label>
      <Input
        id="call-phone"
        className={styles.numberInput}
        inputMode="tel"
        autoComplete="off"
        autoFocus
        allowClear
        maxLength={500}
        placeholder="输入手机号或粘贴联系人信息"
        value={value}
        disabled={disabled}
        onPaste={(event) => {
          const pasted = event.clipboardData.getData("text");
          const phones = extractNumbers(pasted);
          if (phones.length) {
            event.preventDefault();
            onChange(phones.join(" / "));
          }
        }}
        onChange={(event) => onChange(event.target.value)}
      />
      {numbers.length > 1 && (
        <div className={styles.choices}>
          <span>请选择一个号码</span>
          {numbers.map((number) => (
            <Button key={number} size="small" onClick={() => onChange(number)}>
              {formatPhone(number)}
            </Button>
          ))}
        </div>
      )}
      {value && !numbers.length && (
        <span className={styles.muted}>请输入完整的 11 位中国大陆手机号</span>
      )}
      {phone && (
        <div aria-live="polite">
          <strong className={styles.callee}>{formatPhone(phone)}</strong>
          <p className={styles.callNote}>
            {matches.isError
              ? "暂时无法查询记录，仍可拨打"
              : !matches.data
                ? "正在匹配可见记录…"
                : matches.data.items.length
                  ? "选择记录后直接关联，不选则通话后可关联"
                  : "未匹配到可见记录，可直接拨打"}
          </p>
          {!matches.isError &&
            matches.data?.items.map((item) => (
              <Button
                key={item.recordId}
                block
                size="small"
                className={styles.phoneOption}
                disabled={disabled}
                aria-pressed={selected === item.recordId}
                type={selected === item.recordId ? "primary" : "text"}
                onClick={() =>
                  onSelect(selected === item.recordId ? undefined : item)
                }
              >
                {item.objectName} · {item.title} #{item.recordNo}
              </Button>
            ))}
        </div>
      )}
      {!value && !recent.isError && !recent.isFetching && calls.length > 0 && (
        <div>
          <strong>最近拨号</strong>
          {calls.map((call) => (
            <Button
              key={call.id}
              block
              type="text"
              size="small"
              disabled={disabled}
              className={styles.phoneOption}
              onClick={() => onChange(call.calleePhone!)}
            >
              {formatPhone(call.calleePhone)} {call.recordTitle}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
