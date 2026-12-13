import type { Metadata } from "next";
import Link from "next/link";

import { AuthShell } from "@/features/auth/auth-shell";
import { RegisterForm } from "@/features/auth/register-form";
import { invitationPath } from "@/lib/auth/post-login-route";

export const metadata: Metadata = {
  title: "创建账号",
  alternates: { canonical: "/register" },
};

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const returnTo = invitationPath((await searchParams).returnTo);
  return (
    <AuthShell
      title="创建个人账号"
      footer={
        <>
          已有账号？{" "}
          <Link
            href={
              returnTo
                ? `/login?${new URLSearchParams({ returnTo })}`
                : "/login"
            }
          >
            直接登录
          </Link>
        </>
      }
    >
      <RegisterForm returnTo={returnTo} />
    </AuthShell>
  );
}
