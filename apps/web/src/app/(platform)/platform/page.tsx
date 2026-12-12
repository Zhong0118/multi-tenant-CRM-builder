import { PlatformOverview } from "@/features/tenants/platform-overview";
import { toApiError } from "@/lib/api/api-error";
import { createServerApiClient } from "@/lib/api/server-client";

export default async function PlatformPage() {
  const client = await createServerApiClient();
  const [summaryResult, tenantsResult, auditResult, runtime] =
    await Promise.all([
      client.GET("/api/v1/platform/tenants/summary"),
      client.GET("/api/v1/platform/tenants", {
        params: { query: { page: 1, limit: 8 } },
      }),
      client.GET("/api/v1/platform/audit", {
        params: { query: { page: 1, limit: 4 } },
      }),
      client.GET("/api/v1/platform/runtime-status").catch(() => null),
    ]);

  if (!summaryResult.data) {
    const apiError = toApiError(
      summaryResult.error,
      summaryResult.response.status,
    );
    throw Object.assign(new Error(apiError.message), apiError);
  }
  if (!tenantsResult.data) {
    const apiError = toApiError(
      tenantsResult.error,
      tenantsResult.response.status,
    );
    throw Object.assign(new Error(apiError.message), apiError);
  }

  return (
    <PlatformOverview
      summary={summaryResult.data}
      tenants={tenantsResult.data}
      services={runtime?.data?.services ?? null}
      earlierChanges={auditResult.data?.items.slice(1)}
      latestChange={
        auditResult.data ? (auditResult.data.items[0] ?? null) : "unavailable"
      }
    />
  );
}
