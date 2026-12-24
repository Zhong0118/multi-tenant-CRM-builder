"use client";

import { useAiFeature } from "@/features/ai-governance/access";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { PhoneDock } from "@/features/telephony/call-dialog";
import { PhoneWorkspace, PhoneShortcut } from "@/features/telephony/phone-workspace";
import { NotificationBell } from "@/features/notifications/notification-bell";
import { NavIcon } from "@/components/navigation/nav-icon";
import { ObjectIcon } from "@/components/navigation/object-icon";
import {
  isWorkspaceSettingsPath,
  workspaceNavigationGroups,
  workspaceSettingsNavigation,
} from "@/components/navigation/workspace-navigation";
import type { RuntimeObjectNavigation } from "@/features/objects/object-types";

import { AppShell, type ShellNavGroup, type ShellNavItem, type ShellUser } from "./app-shell";

export interface WorkspaceShellProps {
  children: ReactNode;
  tenantCode: string;
  tenantName: string;
  role: "TENANT_ADMIN" | "EMPLOYEE";
  user: ShellUser;
  businessObjects: RuntimeObjectNavigation[];
  /** The company can call, or has past calls to look back on. */
  calls?: boolean;
  /** The platform has given the company a plan, so 电话外呼 shows in settings. */
  telephony?: boolean;
}

/**
 * Daily work and company administration use two navigations, as in Linear and
 * Attio: the work sidebar lists the business tables, and "设置" swaps it for
 * the administration pages with a way back.
 */
export function WorkspaceShell({
  children,
  tenantCode,
  tenantName,
  role,
  user,
  businessObjects,
  calls = false,
  telephony = false,
}: WorkspaceShellProps) {
  const pathname = usePathname() ?? "";
  const root = `/workspace/${tenantCode}`;
  const navigation = workspaceNavigationGroups(tenantCode, role, { calls });
  const assistant = useAiFeature("assistant");
  const systemItems = (items: typeof navigation.work) => items.filter(item => assistant || item.href !== root + "/ai").map((item) => ({
    href: item.href,
    label: item.label,
    icon: <NavIcon name={item.icon} />,
  }));
  const inSettings = role === "TENANT_ADMIN" && isWorkspaceSettingsPath(tenantCode, pathname);

  const daily: ShellNavItem[] = systemItems(navigation.work);
  const callLog = daily.findIndex(item => item.href === root + "/calls");
  if (telephony && callLog >= 0) {
    daily.splice(callLog, 0, {
      key: "manual-call",
      label: "手动拨号",
      render: nav => <PhoneShortcut tenantCode={tenantCode} nav={nav} />,
    });
  }

  const workGroups: ShellNavGroup[] = [
    {
      ariaLabel: "工作",
      items: [
        daily[0],
        {
          key: "messages",
          label: "消息",
          render: (state) => <NotificationBell tenantCode={tenantCode} nav={state} />,
        },
        ...daily.slice(1),
      ],
    },
    {
      ariaLabel: "业务数据",
      items: businessObjects.map((object) => ({
        href: `${root}/objects/${object.code}`,
        label: object.name,
        icon: <ObjectIcon name={object.icon} />,
      })),
      emptyLabel:
        role === "TENANT_ADMIN"
          ? "还没有已发布的业务表"
          : "尚无已授权的业务对象",
      emptyHref:
        role === "TENANT_ADMIN"
          ? `${root}/settings/objects/new`
          : undefined,
      emptyActionLabel:
        role === "TENANT_ADMIN" ? "创建第一张业务表" : undefined,
    },
  ];

  const settingsGroups: ShellNavGroup[] = [
    {
      ariaLabel: "返回",
      hideLabel: true,
      items: [{
        href: root,
        label: "返回工作区",
        icon: <ArrowLeftOutlined />,
        subtle: true,
      }],
    },
    ...workspaceSettingsNavigation(tenantCode, { telephony }).map((group, index) => ({
      ariaLabel: group.label,
      // The overview needs no heading of its own above it.
      hideLabel: index === 0,
      items: systemItems(group.items),
    })),
  ];

  const shell = (
    <AppShell
      brand={tenantName}
      brandHref={root}
      navGroups={inSettings ? settingsGroups : workGroups}
      footerItems={!inSettings && navigation.admin.length ? systemItems(navigation.admin) : []}
      user={user}
      roleLabel={role === "TENANT_ADMIN" ? "公司管理员" : "员工"}
      showWorkspaceSwitch
    >
      {children}
      {calls && <PhoneDock tenantCode={tenantCode}/>}
    </AppShell>
  );
  return calls ? <PhoneWorkspace key={tenantCode}>{shell}</PhoneWorkspace> : shell;
}
