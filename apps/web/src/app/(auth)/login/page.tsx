import type { Metadata } from "next";
import Link from "next/link";

import { AuthShell } from "@/features/auth/auth-shell";
import { LoginForm } from "@/features/auth/login-form";
import { invitationPath } from "@/lib/auth/post-login-route";

export const metadata: Metadata = {
  title: "登录",
  alternates: { canonical: "/login" },
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    returnTo?: string | string[];
    reset?: string | string[];
    reason?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const returnTo = Array.isArray(params.returnTo)
    ? params.returnTo[0]
    : params.returnTo;
  const invite = invitationPath(returnTo);
  return (
    <AuthShell
      title="登录"
      footer={
        <>
          还没有账号？{" "}
          <Link
            href={
              invite
                ? `/register?${new URLSearchParams({ returnTo: invite })}`
                : "/register"
            }
          >
            创建账号
          </Link>
        </>
      }
    >
      {invite ? <p>请用收到公司邀请的手机号登录</p> : null}
      <LoginForm
        returnTo={returnTo}
        notice={
          params.reset === "done"
            ? "密码已重置，所有设备已退出登录。请用新密码登录。"
            : undefined
        }
        signedOut={params.reason === "signed-out"}
      />
    </AuthShell>
  );
}
