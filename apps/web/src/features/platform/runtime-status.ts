import type { components } from "@crm/contracts";
import type { StatusTone } from "@/components/workbench/status-tag";

type Service = components["schemas"]["RuntimeServiceStatusDto"];

export function serviceBadge(service: Service): {
  label: string;
  tone: StatusTone;
} {
  switch (service.status) {
    case "READY":
      return {
        label: ["sms", "mail", "webOrigin"].includes(service.key)
          ? "已配置"
          : "已就绪",
        tone: "success",
      };
    case "PAUSED":
      return { label: "已暂停", tone: "neutral" };
    case "UNAVAILABLE":
      return { label: "未接入", tone: "neutral" };
    case "DEVELOPMENT":
      return { label: "开发模式", tone: "warning" };
    case "ACTION_REQUIRED":
      return {
        label: service.key === "mail" ? "需要配置" : "需要处理",
        tone: "danger",
      };
  }
}
