import type { Metadata } from "next";

import { LandingPage } from "@/features/landing/landing-page";

const TITLE = "百杰 CRM · 可配置的客户管理与销售工作台";
const DESCRIPTION =
  "按团队的销售流程配置业务表、字段权限和工作台。查看百杰 CRM 的真实界面，免登录体验 AI 辅助建表、跨表关联、公海领取、客户跟进与商机分析的操作示例。";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    locale: "zh_CN",
    url: "/",
    siteName: "百杰 CRM",
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: {
    card: "summary",
    title: TITLE,
    description: DESCRIPTION,
  },
};

export default function Home() {
  return <LandingPage />;
}
