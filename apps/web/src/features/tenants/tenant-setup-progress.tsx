import {
  ProcessRail,
  type ProcessStep,
} from "@/components/workbench/process-rail";
import type { TenantBusinessConfigurationSummary } from "@/features/templates/template-types";

const invitationStatusText = {
  PENDING: "等待接受",
  ACCEPTED: "已接受",
  DECLINED: "已拒绝",
  REVOKED: "已撤销",
  EXPIRED: "已过期",
} as const;

export type TenantSetupInvitationStatus = keyof typeof invitationStatusText;
export type TenantSetupStatus = "DRAFT" | "ACTIVE" | "SUSPENDED" | "CLOSED";

interface TenantSetupInput {
  tenantStatus: TenantSetupStatus;
  invitationStatus?: TenantSetupInvitationStatus;
  activeAdminCount: number;
  objects: readonly Pick<
    TenantBusinessConfigurationSummary["objects"][number],
    "status" | "published"
  >[];
}

function tableSetupStep({ tenantStatus, objects }: TenantSetupInput): ProcessStep {
  const tables = objects.filter((table) => table.status !== "ARCHIVED");
  const published = tables.filter((table) => table.published).length;
  const drafts = tables.length - published;
  const enabled = tenantStatus === "ACTIVE";
  let description: string;
  if (tenantStatus === "CLOSED") {
    description = "公司已关闭，仅保留历史业务配置。";
  } else if (tenantStatus === "SUSPENDED") {
    description = "公司已暂停。重新启用后，由公司管理员继续配置与发布。";
  } else if (published) {
    description = drafts
      ? `已发布 ${published} 张业务表，另有 ${drafts} 张未发布`
      : `已发布 ${published} 张业务表，成员按权限使用`;
  } else if (drafts) {
    description = `已有 ${drafts} 张业务表草稿，待公司管理员发布`;
  } else if (objects.length) {
    description = "业务表均已停用，可由公司管理员恢复或新建";
  } else {
    description = enabled
      ? "可由公司管理员手工创建，模板不是必选项"
      : "可选应用模板，或启用后由管理员手工创建";
  }
  return {
    key: "tables",
    label: "创建并发布业务表",
    description,
    state: !enabled ? "upcoming" : published ? "complete" : "current",
  };
}

export function buildTenantSetupSteps(input: TenantSetupInput): ProcessStep[] {
  const invitationAccepted = input.activeAdminCount > 0;
  const companyEnabled = input.tenantStatus === "ACTIVE";
  const closed = input.tenantStatus === "CLOSED";

  return [
    {
      key: "created",
      label: "公司已创建",
      description: "草稿公司已建立，工作空间代码不可随意变更。",
      state: "complete",
    },
    {
      key: "invited",
      label: "邀请首位管理员",
      // A company can already have admins with no invitation row (seeded or
      // migrated); then this step is done, not waiting for an invitation.
      description: input.invitationStatus
        ? `邀请状态：${invitationStatusText[input.invitationStatus]}`
        : invitationAccepted
          ? "已有公司管理员，无邀请记录"
          : "尚未发出首位管理员邀请",
      state:
        input.invitationStatus || invitationAccepted ? "complete" : "current",
    },
    {
      key: "accepted",
      label: "管理员已接受",
      description: invitationAccepted
        ? `已有 ${input.activeAdminCount} 位有效公司管理员`
        : input.invitationStatus === "ACCEPTED"
          ? "邀请曾被接受，但当前没有有效公司管理员"
          : input.invitationStatus === "PENDING"
            ? "等待被邀请人注册或登录后接受"
            : input.invitationStatus
              ? `邀请${invitationStatusText[input.invitationStatus]}，无法启用`
              : "发出邀请后继续",
      state: invitationAccepted
        ? "complete"
        : input.invitationStatus
          ? "current"
          : "upcoming",
    },
    {
      key: "enabled",
      label: "公司已启用",
      description: closed
        ? "公司已关闭，不能重新启用"
        : companyEnabled
          ? "公司管理员可以进入工作空间"
          : invitationAccepted
            ? "管理员门槛已满足，可以启用公司"
            : "首位管理员接受后才会出现启用动作",
      state: companyEnabled
        ? "complete"
        : invitationAccepted && !closed
          ? "current"
          : "upcoming",
    },
    tableSetupStep(input),
  ];
}

export function TenantSetupProgress(input: TenantSetupInput) {
  return (
    <ProcessRail
      ariaLabel="公司开通进度"
      steps={buildTenantSetupSteps(input)}
    />
  );
}
