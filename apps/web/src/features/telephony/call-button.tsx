"use client";

import { PhoneOutlined } from "@ant-design/icons";
import { Button, Tooltip } from "antd";

import styles from "./telephony.module.css";

/** The small phone beside a number: dials it, or says why it can't. */
export function CallButton({
  count,
  label,
  disabledReason,
  onCall,
}: {
  count?: number;
  label: string;
  disabledReason?: string | null;
  onCall: () => void;
}) {
  return (
    <span className={styles.withCall}>
      <Tooltip title={disabledReason ?? label}>
        <Button
          type="text"
          size="small"
          className={styles.callButton}
          aria-label={label}
          icon={<PhoneOutlined aria-hidden />}
          disabled={Boolean(disabledReason)}
          onClick={(event) => {
            event.stopPropagation();
            onCall();
          }}
        />
      </Tooltip>
      {!!count && (
        <Tooltip title="当前线路下，这条记录的该字段累计拨号次数（所有成员，含未接通和失败）">
          <span className={styles.count}>{count}次</span>
        </Tooltip>
      )}
    </span>
  );
}
