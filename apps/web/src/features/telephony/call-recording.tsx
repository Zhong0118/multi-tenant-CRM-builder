"use client";
import { useState } from "react";
import { Button } from "antd";
import type { TelephonyCall } from "./telephony-api";
import styles from "./telephony.module.css";

type Recording = Pick<TelephonyCall, "mode"> & { recordingUrl?: string | null };
export function recordingHref(call: Recording) {
  return call.mode === "YUNSHENG" && call.recordingUrl?.startsWith("https://")
    ? call.recordingUrl
    : null;
}

export function RecordingLink({ call }: { call: Recording }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const href = recordingHref(call);
  if (!href) return null;
  return (
    <span className={styles.player}>
      <Button
        type="link"
        size="small"
        aria-expanded={open}
        onClick={() => {
          setFailed(false);
          setOpen(!open);
        }}
      >
        {open ? "收起" : "试播"}
      </Button>{" "}
      <a
        className={styles.recording}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
      >
        录音链接
      </a>
      {open &&
        (failed ? (
          <span role="alert">试播失败，请在新窗口打开录音链接</span>
        ) : (
          <audio
            controls
            preload="none"
            aria-label="通话录音"
            src={href}
            onError={() => setFailed(true)}
          />
        ))}
    </span>
  );
}

export function RecordingNote({ calls }: { calls?: TelephonyCall[] }) {
  if (!calls?.some(recordingHref)) return null;
  return (
    <p className={styles.callNote}>
      录音链接由线路预先生成。若暂时无法播放，可在通话结束后 30、60、120
      分钟重试。
    </p>
  );
}
