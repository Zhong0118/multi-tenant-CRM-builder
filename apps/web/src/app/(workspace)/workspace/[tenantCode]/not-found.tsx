"use client";

import { useParams } from "next/navigation";

import { RouteNotFound } from "@/components/feedback/route-states";
import { Page } from "@/components/layout/page";

export default function WorkspaceNotFound() {
  const { tenantCode } = useParams<{ tenantCode: string }>();
  return (
    <Page>
      <RouteNotFound
        homeHref={`/workspace/${encodeURIComponent(tenantCode)}`}
        homeLabel="返回工作台"
      />
    </Page>
  );
}
