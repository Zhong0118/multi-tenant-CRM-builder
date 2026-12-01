import type { TelephonyCall } from "./telephony-api";
import styles from "./telephony.module.css";

function recordingHref(call: TelephonyCall) {
  return call.mode === "YUNSHENG" && call.recordingUrl?.startsWith("https://")
    ? call.recordingUrl
    : null;
}

export function RecordingLink({ call }: { call: TelephonyCall }) {
  const href = recordingHref(call);
  if (!href) return null;
  return (
    <a
      className={styles.recording}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      录音链接
    </a>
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
