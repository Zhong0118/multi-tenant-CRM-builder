import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { get, refresh, push } = vi.hoisted(() => ({
  get: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
}));
vi.mock("@/lib/api/server-client", () => ({
  createServerApiClient: async () => ({ GET: get }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh }),
}));
vi.mock("@/features/platform/ai-governance/company", () => ({
  CompanyAi: () => null,
}));
vi.mock("@/features/platform/telephony/company-telephony", () => ({
  CompanyTelephony: () => null,
}));
vi.mock("@/features/templates/template-application", () => ({
  TenantBusinessConfiguration: () => null,
}));
vi.mock("./tenant-status-actions", () => ({ TenantStatusActions: () => null }));
import TenantsPage from "@/app/(platform)/platform/tenants/page";
import TenantDetailPage from "@/app/(platform)/platform/tenants/[tenantId]/page";

const company = {
  id: "a",
  name: "North & Co",
  code: "north",
  status: "DRAFT",
  activeAdminCount: 0,
};
const query = {
  status: "DRAFT",
  search: company.name,
  aiOrder: "desc",
  page: "2",
};
const suffix = "?status=DRAFT&search=North+%26+Co&aiOrder=desc&page=2";

beforeEach(() => {
  vi.clearAllMocks();
  get.mockImplementation(async (path: string) =>
    path.endsWith("/summary")
      ? {
          error: { message: "统计不可用" },
          response: new Response(null, { status: 503 }),
        }
      : {
          data: { items: [], page: 1, limit: 20, total: 0 },
          response: new Response(null, { status: 200 }),
        },
  );
});
describe("platform companies server page", () => {
  it.each([
    [{ from: "overview" }, "返回平台总览", "/platform"],
    [query, "返回公司列表", `/platform/tenants${suffix}`],
    [
      { from: "https://example.com", status: "unknown", page: "-1" },
      "返回公司列表",
      "/platform/tenants",
    ],
  ] as const)(
    "links the detail page back to its source for %o",
    async (params, label, href) => {
      get
        .mockResolvedValueOnce({ data: company, response: new Response() })
        .mockResolvedValueOnce({ data: { objects: [] } });
      render(
        await TenantDetailPage({
          params: Promise.resolve({ tenantId: "a" }),
          searchParams: Promise.resolve(params),
        }),
      );
      expect(screen.getByRole("link", { name: label })).toHaveAttribute(
        "href",
        href,
      );
    },
  );
  it("preserves the filtered page on detail links and row clicks, and keeps ordering while refining the search", async () => {
    get.mockResolvedValueOnce({
      data: { items: [company], page: 2, total: 21, limit: 20 },
    });
    render(await TenantsPage({ searchParams: Promise.resolve(query) }));
    expect(
      screen
        .getAllByRole("columnheader")
        .slice(0, 2)
        .map((th) => th.textContent),
    ).toEqual(["公司", "状态"]);
    const detail = `/platform/tenants/a${suffix}`;
    expect(screen.getByRole("link", { name: "North & Co" })).toHaveAttribute(
      "href",
      detail,
    );
    fireEvent.click(screen.getByText("north"));
    expect(push).toHaveBeenCalledWith(detail);
    expect(screen.getByRole("link", { name: "清除搜索" })).toHaveAttribute(
      "href",
      "/platform/tenants?status=DRAFT&aiOrder=desc",
    );
    expect(screen.getByRole("link", { name: "运行中" })).toHaveAttribute(
      "href",
      "/platform/tenants?status=ACTIVE&search=North+%26+Co&aiOrder=desc",
    );
    const form = new FormData(screen.getByRole<HTMLFormElement>("search"));
    expect(form.get("aiOrder")).toBe("desc");
    expect(get).toHaveBeenCalledTimes(1);
  });
  it("returns to the last remaining page of the same search when the final matching row changes status", async () => {
    get.mockResolvedValueOnce({
      data: { items: [], page: 3, total: 40, limit: 20 },
    });
    render(
      await TenantsPage({
        searchParams: Promise.resolve({
          status: "DRAFT",
          search: "North",
          aiOrder: "asc",
          page: "3",
        }),
      }),
    );
    expect(screen.getByRole("link", { name: "返回第 2 页" })).toHaveAttribute(
      "href",
      "/platform/tenants?status=DRAFT&search=North&aiOrder=asc&page=2",
    );
  });
  it("keeps status filters and retry when only the summary request fails", async () => {
    render(
      await TenantsPage({
        searchParams: Promise.resolve({ status: "ACTIVE" }),
      }),
    );
    const all = screen.getByRole("link", { name: "全部" });
    expect(all).toHaveAttribute("href", "/platform/tenants");
    expect(screen.getByRole("link", { name: "运行中" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByText("公司状态统计暂时无法读取")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新加载统计" }));
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("sorts usage on the server across pages", async () => {
    await TenantsPage({
      searchParams: Promise.resolve({
        aiOrder: "desc",
        page: "2",
        search: "租赁",
      }),
    });
    expect(get).toHaveBeenCalledWith("/api/v1/platform/tenants", {
      params: {
        query: { page: 2, limit: 20, search: "租赁", aiOrder: "desc" },
      },
    });
  });
  it("ignores repeated query parameters instead of throwing before fetching", async () => {
    await TenantsPage({
      searchParams: Promise.resolve({
        search: ["x", "y"],
        status: ["ACTIVE", "DRAFT"],
        page: ["2", "3"],
      }),
    });
    expect(get).toHaveBeenCalledWith("/api/v1/platform/tenants", {
      params: { query: { page: 1, limit: 20 } },
    });
  });
});
