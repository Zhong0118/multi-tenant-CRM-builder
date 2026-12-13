import { CheckOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";

import { AccountHeader } from "@/components/layout/account-header";
import styles from "./invitations.module.css";

export const inviteGuide =
  "接受后可在「我的工作区」查看公司。新公司需等待平台启用后才能进入。";

export function InvitationHeader({
  title,
  children,
  step,
}: {
  title: string;
  children: ReactNode;
  step?: 2 | 3;
}) {
  return (
    <AccountHeader
      title={title}
      steps={
        step && (
          <ol className={styles.progress} aria-label="加入公司">
            {["注册账号", "收到邀请", "确认加入"].map((label, index) => (
              <li
                key={label}
                aria-current={step === index + 1 ? "step" : undefined}
                data-done={index + 1 < step}
              >
                <span aria-hidden>
                  {index + 1 < step ? <CheckOutlined /> : index + 1}
                </span>
                {label}
              </li>
            ))}
          </ol>
        )
      }
    >
      {children}
    </AccountHeader>
  );
}
