import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PlatformAuditView } from "./platform-audit";
import {
  PlatformOperationsView,
  PlatformSettingsView,
} from "./platform-operations";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh }),
}));

describe("platform operations pages", () => {
  it("shows real audit fields and opens structured change details", () => {
    render(
      <PlatformAuditView
        data={{
          page: 1,
          limit: 20,
          total: 1,
          items: [
            {
              id: "audit-1",
              tenantId: "tenant-1",
              tenantName: "星云科技",
              actorType: "USER",
              actorId: "user-1",
              actorName: "平台管理员",
              action: "TENANT_STATUS_CHANGED",
              resourceType: "TENANT",
              resourceId: "tenant-1",
              before: { status: "DRAFT" },
              after: { status: "ACTIVE" },
              reason: "资料已确认",
              requestId: "req-1",
              ip: "203.0.113.8",
              createdAt: "2026-08-31T08:00:00.000Z",
            },
          ],
        }}
        tenants={[]}
        filters={{}}
      />,
    );

    const entry = screen.getByRole("button", { name: /平台管理员.*查看详情/ });
    expect(entry).toHaveTextContent("公司状态变更");
    expect(entry).toHaveTextContent("星云科技");
    expect(entry).toHaveTextContent("草稿 → 运行中");
    fireEvent.click(entry);
    const drawer = screen.getByRole("dialog");
    expect(within(drawer).getByText("资料已确认")).toBeInTheDocument();
    const changes = within(drawer).getByRole("table");
    expect(within(changes).getByText("状态")).toBeInTheDocument();
    expect(within(changes).getByText("草稿")).toBeInTheDocument();
    expect(within(changes).getByText("运行中")).toBeInTheDocument();
    // The stored snapshot stays available, folded under 原始数据.
    expect(within(drawer).getByText("原始数据")).toBeInTheDocument();
    expect(within(drawer).getByText(/"status": "DRAFT"/)).toBeInTheDocument();
  });

  it("labels persisted template applications as completed operations", () => {
    render(
      <PlatformOperationsView
        data={{
          page: 1,
          limit: 20,
          total: 1,
          items: [
            {
              id: "operation-1",
              kind: "TEMPLATE_APPLICATION",
              status: "SUCCEEDED",
              templateId: "template-1",
              templateName: "标准销售流程",
              templateVersionNo: 2,
              tenantId: "tenant-1",
              tenantName: "星云科技",
              tenantCode: "nebula",
              appliedByUserId: "user-1",
              appliedByName: "平台管理员",
              objectCount: 6,
              appliedAt: "2026-08-31T08:00:00.000Z",
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("应用「标准销售流程」v2")).toBeInTheDocument();
    expect(screen.getByText("已生成")).toBeInTheDocument();
    expect(screen.getByText("6 张业务表草稿")).toBeInTheDocument();
  });

  it("shows action-required runtime services without exposing secrets", () => {
    render(
      <PlatformSettingsView
        status={{
          environment: "production",
          apiResponse: { count: 0, p95Ms: null },
          mail: { ready: false, issues: ["MAIL_PROVIDER"] },
          services: [
            {
              key: "importWorker",
              label: "后台导入",
              status: "READY",
              detail: "最近一次成功轮询在 2 秒前",
            },
            {
              key: "sms",
              label: "短信验证码",
              status: "ACTION_REQUIRED",
              detail: "尚未接入生产短信供应商。",
            },
            {
              key: "database",
              label: "PostgreSQL 数据库",
              status: "READY",
              detail: "数据库实时探测成功。",
            },
          ],
          policies: {
            sessionTtlDays: 30,
            sessionHistoryRetentionDays: 90,
            verificationTtlMinutes: 10,
            verificationRetentionDays: 30,
          },
        }}
        checkedAt="2026-10-25T02:05:00.000Z"
      />,
    );

    expect(screen.getByText("系统运行中心")).toBeVisible();
    expect(screen.getByText("暂无样本")).toBeVisible();
    expect(screen.getByText("最近一次成功轮询在 2 秒前")).toBeVisible();
    expect(screen.getByText("只读")).toBeInTheDocument();
    expect(screen.getByText("1 项需要留意")).toBeInTheDocument();
    expect(screen.getByText(/北京时间 10:05/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("需要处理")).toBeInTheDocument();
    // Only the service with a problem explains itself.
    expect(screen.getByText("尚未接入生产短信供应商。")).toBeInTheDocument();
    expect(screen.queryByText("数据库实时探测成功。")).toBeNull();
    expect(
      screen.getByText("登录历史保留").nextElementSibling,
    ).toHaveTextContent("90 天");
  });

  it("separates the worker heartbeat, puts failures first and checks again on request", () => {
    render(
      <PlatformSettingsView
        governance={<div>邮件设置</div>}
        checkedAt="2026-10-25T02:05:24.000Z"
        status={{
          environment: "development",
          apiResponse: { count: 87, p95Ms: 163 },
          mail: { ready: true, issues: [] },
          services: [
            {
              key: "sms",
              label: "短信验证码",
              status: "DEVELOPMENT",
              detail: "当前使用开发验证码。",
            },
            {
              key: "mail",
              label: "邮件发送",
              status: "READY",
              detail: "邮件发送配置已就绪。",
            },
            {
              key: "importWorker",
              label: "后台导入",
              status: "ACTION_REQUIRED",
              detail: "未读到心跳，请检查导入进程和共享卷。",
            },
            {
              key: "redis",
              label: "Redis 限流",
              status: "ACTION_REQUIRED",
              detail: "Redis 探测失败或超时。",
            },
          ],
          policies: {
            sessionTtlDays: 30,
            sessionHistoryRetentionDays: 90,
            verificationTtlMinutes: 10,
            verificationRetentionDays: 30,
          },
        }}
      />,
    );

    expect(screen.getByText(/北京时间 10:05:24/)).toBeVisible();
    expect(screen.getByText("3 项需要留意")).toBeVisible();
    expect(screen.getByText("163 ms")).toBeVisible();
    expect(screen.getByText(/近 5 分钟 · 最近 87 次请求/)).toBeVisible();
    expect(
      screen.getByText("未读到心跳，请检查导入进程和共享卷。"),
    ).toBeVisible();
    const issues = screen.getByRole("list", { name: "待检查的服务" });
    const rows = within(issues).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("请检查 Redis 服务和连接配置");
    expect(rows[1]).toHaveTextContent("开发模式");
    expect(screen.getByRole("list", { name: "正常服务" })).toHaveTextContent(
      "邮件发送已配置",
    );
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
    expect(refresh).toHaveBeenCalledOnce();
  });
});
