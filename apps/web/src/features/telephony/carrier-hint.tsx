import { dialable } from "./telephony-api";
import styles from "./telephony.module.css";

// Prefix allocation is only a hint. Ported numbers may use another carrier.
export function CarrierHint({ phone }: { phone?: string | null }) {
  if (!dialable(phone)) return null;
  const prefix = phone.replace(/^\+86/, "").slice(0, 3);
  const telecom = [
    "133",
    "149",
    "153",
    "173",
    "177",
    "180",
    "181",
    "189",
    "190",
    "191",
    "193",
    "199",
  ].includes(prefix);
  return (
    <span className={styles.muted}>
      {telecom ? "号段参考：电信" : "非典型电信号段"}
      ，携号转网请以实际运营商为准
    </span>
  );
}
