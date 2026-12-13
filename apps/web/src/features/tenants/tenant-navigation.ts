import type { TenantStatus } from "./tenant-status";

export type TenantListParams = Partial<
  Record<"page" | "status" | "search" | "aiOrder", string | string[]>
>;

export type TenantFilters = {
  status?: TenantStatus;
  search?: string;
  aiOrder?: "asc" | "desc";
};

// Rebuild the return link from list parameters only, never an arbitrary URL.
export function tenantListState(params: TenantListParams) {
  const page =
    typeof params.page === "string" && /^\d+$/.test(params.page)
      ? Number(params.page)
      : 1;
  const statuses: TenantStatus[] = ["DRAFT", "ACTIVE", "SUSPENDED", "CLOSED"];
  const filters: TenantFilters = {
    status: statuses.find((status) => status === params.status),
    search:
      typeof params.search === "string"
        ? params.search.trim().slice(0, 200) || undefined
        : undefined,
    aiOrder:
      params.aiOrder === "asc" || params.aiOrder === "desc"
        ? params.aiOrder
        : undefined,
  };
  return { page: Number.isSafeInteger(page) && page > 0 ? page : 1, filters };
}

export function tenantQuery(filters: TenantFilters, page = 1) {
  const query = new URLSearchParams();
  if (filters.status) query.set("status", filters.status);
  if (filters.search) query.set("search", filters.search);
  if (filters.aiOrder) query.set("aiOrder", filters.aiOrder);
  if (page > 1) query.set("page", String(page));
  return query.size ? `?${query}` : "";
}

export function tenantsHref(filters: TenantFilters, page = 1) {
  return `/platform/tenants${tenantQuery(filters, page)}`;
}
