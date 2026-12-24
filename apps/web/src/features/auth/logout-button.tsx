"use client";

import { LogoutOutlined } from "@ant-design/icons";
import { Button, message } from "antd";
import { useState } from "react";

import { browserApiClient } from "@/lib/api/browser-client";

export function useLogout() {
  const [loading, setLoading] = useState(false);

  async function logout() {
    setLoading(true);
    try {
      const { response } = await browserApiClient.POST("/api/v1/auth/logout");
      if (response.ok) {
        // The root QueryProvider survives client-side navigation. Leave this
        // document so a new login cannot reuse the previous member's data.
        window.location.replace("/login");
        return;
      }
      void message.error("退出失败，请稍后重试。");
    } catch {
      void message.error("退出失败，请稍后重试。");
    } finally {
      setLoading(false);
    }
  }

  return { logout, loading };
}

export function LogoutButton({
  iconOnly = false,
}: { iconOnly?: boolean } = {}) {
  const { logout, loading } = useLogout();

  return (
    <Button
      icon={<LogoutOutlined />}
      loading={loading}
      onClick={() => void logout()}
      aria-label="退出登录"
    >
      {iconOnly ? null : "退出登录"}
    </Button>
  );
}
