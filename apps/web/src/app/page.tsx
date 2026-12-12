import type { Metadata } from "next";

import { LandingPage } from "@/features/landing/landing-page";

const TITLE = "百杰 CRM · 可配置的客户管理与销售工作台";
const DESCRIPTION =
  "按团队的销售流程配置业务表、字段权限和工作台。从公海领取、客户跟进到商机分析，查看百杰 CRM 的真实界面，无需登录即可试用示例。";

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
