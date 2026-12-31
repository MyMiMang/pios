import type {
  ArtifactId, DepartmentView, ImportedFileSummary, MissionId, ModelPick, RoleId, RoleView,
} from "@pios/contracts";
import { formatFullModelDisplay, type ChannelOption } from "../api/catalog.ts";
import type { ContextMenuPoint, MessageContextMenuRequest } from "../api/context-menu.ts";
import type { TeamProvisionDraft } from "../api/team-templates.ts";
import type { ConsoleProjection, StreamDraft, ToolTraceEntry } from "../api/types.ts";
import type { CoordinationActions } from "../state/useCoordinationState.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { DepartmentAgentChat } from "./DepartmentAgentChat.tsx";
import { RoleAvatar } from "./RoleAvatar.tsx";

interface AgentTabPaneProps {
  readonly mode: "brain" | "role";
  readonly data: ConsoleProjection;
  readonly activeRoleEntry: { readonly dept: DepartmentView; readonly role: RoleView } | null;
  readonly brainPick: ModelPick;
  readonly brainModelLabel: string;
  readonly channels: readonly ChannelOption[];
  readonly activeStreams: readonly StreamDraft[];
  readonly toolTraces: readonly ToolTraceEntry[];
  readonly coordination: CoordinationActions;
  readonly piSession: PiSessionActions;
  readonly permissions: PermissionsActions;
  readonly phase3: Phase3Actions;
  readonly workspaceDir: string | null;
  readonly departmentWorkspaces: Readonly<Record<string, string>>;
  readonly onOpenModelSettings: () => void;
  readonly onOpenRoleConfig: () => void;
  readonly onOpenTeamPlan: (draft: TeamProvisionDraft) => void;
  readonly onOpenBrowserTakeover?: ((roleId: RoleId) => void) | undefined;
  readonly onSelectRole: (roleId: RoleId) => void;
  readonly onGoFiles: (missionId?: MissionId, artifactId?: ArtifactId | null) => void;
  readonly onImportLocalFile: (file: File) => Promise<ImportedFileSummary | null>;
  readonly onRemoveImport: (id: string, name?: string) => Promise<boolean>;
  readonly onShowToast: (msg: string) => void;
  readonly onMessageContextMenu: (pos: ContextMenuPoint, req: MessageContextMenuRequest) => void;
}

export function AgentTabPane({
  mode,
  data,
  activeRoleEntry,
  brainPick,
  brainModelLabel,
  channels,
  activeStreams,
  toolTraces,
  coordination,
  piSession,
  permissions,
  phase3,
  workspaceDir,
  departmentWorkspaces,
  onOpenModelSettings,
  onOpenRoleConfig,
  onOpenTeamPlan,
  onOpenBrowserTakeover,
  onSelectRole,
  onGoFiles,
  onImportLocalFile,
  onRemoveImport,
  onShowToast,
  onMessageContextMenu,
}: AgentTabPaneProps) {
  if (mode === "role" && !activeRoleEntry) return null;

  const isBrain = mode === "brain";
  const role = isBrain ? data.snapshot.executive : activeRoleEntry!.role;
  const dept = isBrain ? null : activeRoleEntry!.dept;
  const displayName = isBrain ? "总控大脑" : role.profile.title;
  const modelLabel = isBrain ? brainModelLabel : formatFullModelDisplay(role.profile.modelRoute, channels);
  const deptDir = dept ? departmentWorkspaces[dept.id] : undefined;
  const effectiveWorkspaceDir = deptDir ?? workspaceDir;

  return (
    <>
      <div className="orca-subbar">
        <div className="orca-subbar-left">
          <RoleAvatar
            roleId={role.id}
            roleKind={isBrain ? "executive" : role.kind}
            departmentId={dept?.id}
            size="sm"
          />
          <span className="orca-subbar-title">{displayName}</span>
          <span className="orca-subbar-sub">
            {isBrain ? `${brainModelLabel} · 复杂方案与跨组统筹` : `${dept!.name} · ${modelLabel}`}
          </span>
        </div>
        <div className="orca-subbar-right">
          {isBrain ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenModelSettings}>
              模型分流 →
            </button>
          ) : (
            <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenRoleConfig}>
              成员配置
            </button>
          )}
        </div>
      </div>

      <DepartmentAgentChat
        key={isBrain ? "brain" : `role:${role.id}`}
        mode={mode}
        role={role}
        displayName={displayName}
        modelLabel={modelLabel}
        departmentArchived={dept ? dept.lifecycle === "archived" : false}
        department={dept}
        snapshot={data.snapshot}
        missionTrees={data.missionTrees}
        completedMissionTrees={data.completedMissionTrees}
        messageResults={data.messageResults}
        streams={activeStreams}
        toolTraces={toolTraces}
        channels={channels}
        fallbackModel={isBrain ? brainPick : role.profile.modelRoute}
        coordination={coordination}
        piSession={piSession}
        permissions={permissions}
        workspaceDir={effectiveWorkspaceDir}
        isDepartmentWorkspace={Boolean(deptDir)}
        scene={isBrain ? null : (data.scenes[role.id] ?? null)}
        phase3={phase3}
        onOpenTeamPlan={onOpenTeamPlan}
        onOpenBrowserTakeover={onOpenBrowserTakeover}
        onSelectRole={onSelectRole}
        onGoFiles={onGoFiles}
        onImportLocalFile={onImportLocalFile}
        onRemoveImport={onRemoveImport}
        onShowToast={onShowToast}
        onMessageContextMenu={onMessageContextMenu}
      />
    </>
  );
}
