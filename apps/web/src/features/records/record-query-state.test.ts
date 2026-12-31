import { describe, expect, it } from "vitest";

import {
  DEFAULT_RECORD_QUERY,
  parseRecordQuery,
  recordRequestParameters,
  RecordViewUnavailableError,
  recordQuerySearch,
} from "./record-query-state";

describe("parseRecordQuery", () => {
  it("retains the temporary call filter on list pages, saved views and exports", () => {
    for (const query of [
      { ...DEFAULT_RECORD_QUERY, search: "明达", page: 3 },
      { ...DEFAULT_RECORD_QUERY, viewId: "shared", page: 2 },
    ]) {
      const scoped = { ...query, callStatus: "NOT_CONNECTED" as const };
      const params = new URLSearchParams(recordQuerySearch(scoped));
      const restored = parseRecordQuery(Object.fromEntries(params));
      expect(restored).toEqual(scoped);
      expect(recordRequestParameters(restored)).toMatchObject({
        ...recordRequestParameters(query),
        callStatus: "NOT_CONNECTED",
      });
    }
    expect(() => parseRecordQuery({ callStatus: "UNSUPPORTED" })).toThrow(
      RecordViewUnavailableError,
    );
  });

  it("keeps a focused day or the empty option on paging within a saved view", () => {
    for (const group of [
      {
        groupField: "signDate",
        groupMonth: "2026-12",
        groupValue: "2026-12-27",
      },
      { groupField: "stage", groupValue: "" },
    ]) {
      const query = {
        ...DEFAULT_RECORD_QUERY,
        group,
        page: 3,
        viewId: "shared",
      };
      const url = new URLSearchParams(recordQuerySearch(query));
      const restored = parseRecordQuery(Object.fromEntries(url));
      expect(restored).toEqual(query);
      expect(recordRequestParameters(restored)).toEqual({
        viewId: "shared",
        page: 3,
        limit: 20,
        ...group,
      });
    }
  });

  it("does not widen incomplete board and calendar filters", () => {
    expect(() => parseRecordQuery({ groupValue: "new" })).toThrow(
      RecordViewUnavailableError,
    );
    expect(() =>
      parseRecordQuery({
        viewId: "team",
        groupField: "date",
        groupMonth: "2026-13",
      }),
    ).toThrow(RecordViewUnavailableError);
  });
  it("falls back to the stable defaults when nothing is in the URL", () => {
    expect(parseRecordQuery({})).toEqual(DEFAULT_RECORD_QUERY);
  });

  it("reads a complete query from the URL", () => {
    expect(
      parseRecordQuery({
        page: "3",
        limit: "50",
        search: "百杰",
        ownerMemberId: "member-lin",
        sort: "recordNo",
        direction: "asc",
      }),
    ).toEqual({
      page: 3,
      limit: 50,
      search: "百杰",
      ownerMemberId: "member-lin",
      filters: {},
      sort: "recordNo",
      direction: "asc",
    });
  });

  it.each([20, 50, 100, 300, 500, 1000])(
    "preserves supported page size %i",
    (limit) => {
      expect(parseRecordQuery({ limit: String(limit) }).limit).toBe(limit);
    },
  );

  it("refuses a page or limit the API would reject", () => {
    expect(parseRecordQuery({ page: "0" }).page).toBe(1);
    expect(parseRecordQuery({ page: "-2" }).page).toBe(1);
    expect(parseRecordQuery({ page: "abc" }).page).toBe(1);
    expect(parseRecordQuery({ limit: "1001" }).limit).toBe(1000);
    expect(parseRecordQuery({ limit: "0" }).limit).toBe(
      DEFAULT_RECORD_QUERY.limit,
    );
  });

  it("ignores a sort or direction outside the published options", () => {
    expect(parseRecordQuery({ sort: "amount" }).sort).toBe(
      DEFAULT_RECORD_QUERY.sort,
    );
    expect(parseRecordQuery({ direction: "sideways" }).direction).toBe(
      DEFAULT_RECORD_QUERY.direction,
    );
  });

  it("keeps a published sortable field key from the URL", () => {
    expect(
      parseRecordQuery(
        { sort: "score", direction: "asc" },
        undefined,
        ["score"],
      ),
    ).toMatchObject({ sort: "score", direction: "asc" });
  });

  it("drops an empty search rather than filtering on nothing", () => {
    expect(parseRecordQuery({ search: "   " }).search).toBeUndefined();
  });

  it("round-trips dynamic option filters through one stable URL parameter", () => {
    const query = {
      ...DEFAULT_RECORD_QUERY,
      filters: {
        lead_status: ["new", "following"],
        priority: ["high"],
      },
    };

    expect(recordQuerySearch(query)).toBe(
      "filters=%7B%22lead_status%22%3A%5B%22new%22%2C%22following%22%5D%2C%22priority%22%3A%5B%22high%22%5D%7D",
    );
    expect(
      parseRecordQuery(
        Object.fromEntries(new URLSearchParams(recordQuerySearch(query))),
      ),
    ).toEqual(query);
  });

  it("ignores malformed dynamic filters instead of forwarding them", () => {
    expect(parseRecordQuery({ filters: "not-json" }).filters).toEqual({});
    expect(
      parseRecordQuery({ filters: '{"lead_status":"new"}' }).filters,
    ).toEqual({});
  });

  it("round-trips a published date range through the filters parameter", () => {
    const query = {
      ...DEFAULT_RECORD_QUERY,
      filters: {
        follow_up_on: { from: "2026-08-01", to: "2026-08-31" },
      },
    };

    expect(
      parseRecordQuery(
        Object.fromEntries(new URLSearchParams(recordQuerySearch(query))),
      ),
    ).toEqual(query);
  });

  it("rejects impossible calendar bounds and preserves new date shortcuts", () => {
    expect(
      parseRecordQuery({
        filters: JSON.stringify({ date: { from: "2026-02-31" } }),
      }).filters,
    ).toEqual({});
    for (const relative of ["yesterday", "last_month"]) {
      expect(
        parseRecordQuery({ filters: JSON.stringify({ date: { relative } }) })
          .filters,
      ).toEqual({ date: { relative } });
    }
  });

  it("keeps camelCase published field keys used by existing templates", () => {
    const query = {
      ...DEFAULT_RECORD_QUERY,
      filters: {
        closeDate: { from: "2026-09-01", to: "2026-09-30" },
      },
    };

    expect(
      parseRecordQuery(
        Object.fromEntries(new URLSearchParams(recordQuerySearch(query))),
      ),
    ).toEqual(query);
  });

  it("round-trips a published numeric range through the filters parameter", () => {
    const query = {
      ...DEFAULT_RECORD_QUERY,
      filters: {
        score: { min: 10, max: 80.5 },
      },
    };

    expect(
      parseRecordQuery(
        Object.fromEntries(new URLSearchParams(recordQuerySearch(query))),
      ),
    ).toEqual(query);
  });

  it("round-trips a published boolean filter through the filters parameter", () => {
    const query = {
      ...DEFAULT_RECORD_QUERY,
      filters: {
        is_active: true,
      },
    };

    expect(
      parseRecordQuery(
        Object.fromEntries(new URLSearchParams(recordQuerySearch(query))),
      ),
    ).toEqual(query);
  });

  it("round-trips a published member filter through the filters parameter", () => {
    const query = {
      ...DEFAULT_RECORD_QUERY,
      filters: {
        assignee: ["018f47a2-4b5c-7d8e-9f01-111111111111"],
      },
    };

    expect(
      parseRecordQuery(
        Object.fromEntries(new URLSearchParams(recordQuerySearch(query))),
      ),
    ).toEqual(query);
  });

  it("round-trips a published text contains filter through the filters parameter", () => {
    const query = {
      ...DEFAULT_RECORD_QUERY,
      filters: {
        notes: { contains: "重点" },
      },
    };

    expect(
      parseRecordQuery(
        Object.fromEntries(new URLSearchParams(recordQuerySearch(query))),
      ),
    ).toEqual(query);
  });

  it("round-trips a published presence filter through the filters parameter", () => {
    const query = {
      ...DEFAULT_RECORD_QUERY,
      filters: {
        email: { presence: "not_empty" as const },
        notes: { presence: "empty" as const },
      },
    };

    expect(
      parseRecordQuery(
        Object.fromEntries(new URLSearchParams(recordQuerySearch(query))),
      ),
    ).toEqual(query);
  });

  it("round-trips a published relative date filter through the filters parameter", () => {
    const query = {
      ...DEFAULT_RECORD_QUERY,
      filters: {
        follow_up_on: { relative: "past_7_days" as const },
      },
    };

    expect(
      parseRecordQuery(
        Object.fromEntries(new URLSearchParams(recordQuerySearch(query))),
      ),
    ).toEqual(query);
  });

  it("prefers the published default sort when the object supplies one", () => {
    expect(
      parseRecordQuery({}, { field: "recordNo", direction: "asc" }),
    ).toMatchObject({ sort: "recordNo", direction: "asc" });
  });
});

describe("recordQuerySearch", () => {
  it("writes nothing for a query that is entirely default", () => {
    expect(recordQuerySearch(DEFAULT_RECORD_QUERY)).toBe("");
  });

  it("writes only what differs from the defaults", () => {
    expect(
      recordQuerySearch({ ...DEFAULT_RECORD_QUERY, page: 2, search: "百杰" }),
    ).toBe("page=2&search=%E7%99%BE%E6%9D%B0");
  });

  it("round-trips a query through the URL unchanged", () => {
    const query = {
      page: 4,
      limit: 50,
      search: "上海",
      ownerMemberId: "member-lin",
      filters: { lead_status: ["new"] },
      sort: "createdAt" as const,
      direction: "asc" as const,
    };
    const parsed = parseRecordQuery(
      Object.fromEntries(new URLSearchParams(recordQuerySearch(query))),
    );

    expect(parsed).toEqual(query);
  });

  it("returns to the first page when a filter changes", () => {
    expect(
      recordQuerySearch({
        ...DEFAULT_RECORD_QUERY,
        page: 5,
        search: "百杰",
      }),
    ).toContain("page=5");
    expect(recordQuerySearch({ ...DEFAULT_RECORD_QUERY, search: "百杰" })).toBe(
      "search=%E7%99%BE%E6%9D%B0",
    );
  });
});

 describe("record pool scope", () => {
  it.each(["mine", "pool", "all"])("preserves %s through list and detail URLs", (scope) => {
    const query = parseRecordQuery({ scope, search: "客户", page: "3" });
    expect(query).toHaveProperty("scope", scope);
    expect(new URLSearchParams(recordQuerySearch(query)).get("scope")).toBe(scope);
  });
  it("ignores unsupported scopes and keeps omitted scope omitted", () => {
    expect(parseRecordQuery({ scope: "other" }).scope).toBeUndefined();
    expect(recordQuerySearch(parseRecordQuery({}))).not.toContain("scope");
  });
});

it("round trips lifecycle and legacy views without losing unassigned ownership", () => {
  for (const poolStage of [
    "LEAD_POOL",
    "CUSTOMER_POOL",
    "PENDING_CONTACT",
    "FOLLOWING",
    "PROTECTED",
    "LEGACY",
  ]) {
    const parsed = parseRecordQuery({ poolStage, ownerMemberId: "unassigned" });
    expect(parsed).toMatchObject({ poolStage, ownerMemberId: "unassigned" });
    expect(
      new URLSearchParams(recordQuerySearch(parsed)).get("poolStage"),
    ).toBe(poolStage);
  }
  expect(parseRecordQuery({ poolStage: "invented" })).not.toHaveProperty(
    "poolStage",
    "invented",
  );
});

it("round trips resource quality filters and drops invalid quality", () => {
  const query = parseRecordQuery({ poolQuality: "INVALID" });
  expect(query).toMatchObject({ poolQuality: "INVALID" });
  expect(new URLSearchParams(recordQuerySearch(query)).get("poolQuality")).toBe("INVALID");
  expect(parseRecordQuery({ poolQuality: "unknown" })).not.toHaveProperty("poolQuality", "unknown");
});

it("removes stale query fields after a group column permission change", async () => {
  const { restrictRecordQuery } = await import("./record-query-state");
  const query = {
    ...DEFAULT_RECORD_QUERY,
    search: "机密",
    sort: "secret",
    filters: { secret: ["yes"], name: { contains: "公开" } },
  };
  const schema = {
    scopes: { read: "ALL", update: "ALL" },
    queryFieldKeys: ["name"],
    fields: [{ fieldKey: "name", type: "TEXT" }],
    object: { titleFieldKey: "name" },
    defaultView: { sort: { field: "updatedAt", direction: "desc" } },
  } as unknown as import("@/features/objects/object-types").RuntimeObjectSchema;
  expect(restrictRecordQuery(query, schema)).toEqual({
    ...query,
    sort: "updatedAt",
    filters: { name: { contains: "公开" } },
  });
  expect(
    restrictRecordQuery(query, { ...schema, queryFieldKeys: [] }),
  ).toMatchObject({ search: undefined, sort: "updatedAt", filters: {} });
  expect(
    restrictRecordQuery(query, { ...schema, queryFieldKeys: undefined }),
  ).toBe(query);
});
describe("saved view and preview URLs", () => {
  const viewId = "f5000000-0000-4000-8000-000000000001";
  const filterRule = {
    version: 1 as const,
    match: "any" as const,
    conditions: [
      {
        match: "all" as const,
        conditions: [
          { fieldKey: "$owner", operator: "in" as const, value: ["$me"] },
        ],
      },
      { fieldKey: "$followUp", operator: "dueThroughToday" as const },
    ],
  };
  it("serializes an authoritative saved view with pagination alone", () => {
    const clean = {
      ...DEFAULT_RECORD_QUERY,
      viewId,
      filterRule,
      search: "draft",
      page: 2,
    };
    const url = new URLSearchParams(recordQuerySearch(clean));
    expect(Object.fromEntries(url)).toEqual({ viewId, page: "2" });
    expect(
      parseRecordQuery({
        viewId,
        page: "2",
        search: "stale",
        filters: "invalid",
      }),
    ).toEqual({ ...DEFAULT_RECORD_QUERY, viewId, page: 2 });
  });
  it("round-trips the nested preview, dirty reference and next follow-up sort", () => {
    const dirty = {
      ...DEFAULT_RECORD_QUERY,
      filterRule,
      baseViewId: viewId,
      search: "客户",
      sort: "nextFollowUpAt",
    };
    const url = new URLSearchParams(recordQuerySearch(dirty));
    expect(url.get("filters")).toBe(JSON.stringify(filterRule));
    expect(url.has("viewId")).toBe(false);
    expect(parseRecordQuery(Object.fromEntries(url))).toEqual(dirty);
  });
  it("keeps a user with an unusable explicit preview from loading all rows", () => {
    for (const params of [
      { filters: '{"version":2,"match":"all","conditions":[]}' },
      { filters: '{"version":1,"match":"any","conditions":[]}' },
      { filters: '{"version":1,' },
      { filters: '{"version":"1"}' },
      { filters: '{"match":"any"}' },
      { baseViewId: viewId },
      { baseViewId: viewId, filters: "{}" },
      { viewId: "" },
    ])
      expect(() => parseRecordQuery(params)).toThrow("该视图条件不可用");
  });
});

it("fails closed on a nested preview when a group loses a query field", async () => {
  const { restrictRecordQuery } = await import("./record-query-state");
  const schema = {
    fields: [],
    scopes: { read: "GROUP" },
    queryFieldKeys: ["public"],
    defaultView: { sort: { field: "updatedAt" } },
  } as unknown as import("@/features/objects/object-types").RuntimeObjectSchema;
  expect(() =>
    restrictRecordQuery(
      {
        ...DEFAULT_RECORD_QUERY,
        filterRule: {
          version: 1,
          match: "any",
          conditions: [
            {
              match: "all",
              conditions: [{ fieldKey: "private", operator: "empty" }],
            },
          ],
        },
      },
      schema,
    ),
  ).toThrow("该视图条件不可用");
});
