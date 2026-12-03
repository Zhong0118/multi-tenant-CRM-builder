import { FileCenter } from "@/features/files/file-center";
import { requireRuntimeObjects } from "@/lib/auth/require-runtime-objects";
import { requireWorkspace } from "@/lib/auth/require-workspace";

export default async function FilesPage({
  params,
}: {
  params: Promise<{ tenantCode: string }>;
}) {
  const { tenantCode } = await params;
  const workspace = await requireWorkspace(tenantCode);
  const admin = workspace.role === "TENANT_ADMIN";
  const objects = admin ? await requireRuntimeObjects(tenantCode) : [];
  return (
    <FileCenter
      key={workspace.memberId}
      tenantCode={tenantCode}
      memberId={workspace.memberId}
      admin={admin}
      objects={objects.map(({ name, code }) => ({ name, code }))}
    />
  );
}
