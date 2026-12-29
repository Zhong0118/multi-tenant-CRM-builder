import Link from "next/link";
import { Page, PageSection } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { requireRuntimeObjects } from "@/lib/auth/require-runtime-objects";
import { requireWorkspace } from "@/lib/auth/require-workspace";

import styles from "./import-export.module.css";

export default async function ImportExportPage({
  params,
}: {
  params: Promise<{ tenantCode: string }>;
}) {
  const { tenantCode } = await params;
  await requireWorkspace(tenantCode);
  const objects = await requireRuntimeObjects(tenantCode);
  return (
    <Page width="settings">
      <PageHeader
        title="导入导出"
        description="进入业务表，在「更多操作」中选择导入 Excel / CSV 或导出当前结果。可用操作取决于你的权限。"
      />
      <PageSection title="选择业务表">
        {objects.length ? (
          <ul className={styles.tables}>
            {objects.map((object) => (
              <li key={object.code}>
                <Link href={`/workspace/${tenantCode}/objects/${object.code}`}>
                  {object.name}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p>暂无可访问的业务表，请联系公司管理员</p>
        )}
      </PageSection>
    </Page>
  );
}
