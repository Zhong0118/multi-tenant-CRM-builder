import type { components } from "@crm/contracts";

export type WorkspaceView =
  components["schemas"]["WorkspaceSummaryResponseDto"];

export function isActiveWorkspace(workspace: WorkspaceView): boolean {
  return (
    workspace.tenantStatus === "ACTIVE" && workspace.memberStatus === "ACTIVE"
  );
}

/** Only the server decides whether to skip the chooser. Keep failures visible
 * even when the user happens to belong to another active company. */
export function workspaceDestination(
  workspaces: readonly WorkspaceView[],
  {
    unavailable,
    isPlatformAdmin,
  }: { unavailable: boolean; isPlatformAdmin: boolean },
): string | null {
  if (unavailable) return null;
  if (!workspaces.length && !isPlatformAdmin) return "/waiting";
  const active = workspaces.filter(isActiveWorkspace);
  return active.length === 1
    ? `/workspace/${encodeURIComponent(active[0].tenantCode)}`
    : null;
}

export function deniedWorkspaceRoute(
  workspaces: readonly WorkspaceView[],
): "/waiting" | "/workspaces?unavailable=1" {
  return workspaces.length === 0 ? "/waiting" : "/workspaces?unavailable=1";
}
