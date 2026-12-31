import type {
  ApprovalId, ArtifactId, DepartmentView, IncidentId, MissionId, ModelPick, RoleId, RoleView,
  RunId, TaskId,
} from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import type { OrganizationCockpitSummary } from "../api/cockpit-format.ts";
import type { RespondHeadDecisionInput } from "../api/host-head-decisions.ts";
import type { OwnerPendingSummary } from "../api/pending-inbox-format.ts";
import type {
  AggregatedSupervision, ClosedApprovalRecord, MissionSupervisionSummary, RoleSupervisionItem,
} from "../api/supervision-format.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { ChatApprovalInline } from "./ChatApprovalInline.tsx";
import { InlineConfirmCard, UnresolvedEffectCard } from "./ChatCards.tsx";
import { ClosedCardsHistoryDisclosure } from "./ClosedCardsHistoryDisclosure.tsx";
import { GlobalMissionsBoard } from "./GlobalMissionsBoard.tsx";
import { HeadDecisionCard } from "./HeadDecisionCard.tsx";
import { OrganizationCockpitStrip } from "./OrganizationCockpitStrip.tsx";
import { OwnerEscalationCardList } from "./OwnerEscalationCard.tsx";
import { StagePanel } from "./StagePanel.tsx";
import { RoleSupervisionPanel } from "./SupervisionStrip.tsx";

const NOOP_RETRY = async () => false;
const NOOP_RESOLVE = async () => false;
const NOOP_HEAD_DECISION = async () => false;

export interface StageSceneTabProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly channels: readonly ChannelOption[];
  readonly piSession: PiSessionActions;
  readonly cockpitSummary: OrganizationCockpitSummary;
  readonly pendingSummary: OwnerPendingSummary;
  readonly supervision: AggregatedSupervision;
  readonly closedApprovals: readonly ClosedApprovalRecord[];
  readonly approvalAuditPage?: ConsoleTransport["approvalAuditPage"];
  readonly activeRoleEntry: { readonly dept: DepartmentView; readonly role: RoleView } | null;
  readonly activeRoleSummary: RoleSupervisionItem | null;
  readonly activeRoleMissionSummary: MissionSupervisionSummary | null;
  readonly shouldShowRoleSupervision: boolean;
  readonly escalationBusyId: string | null;
  readonly headDecisionBusyId?: string | null | undefined;
  readonly onSelectRole: (roleId: RoleId) => void;
  readonly onOpenBrowserTakeover: (roleId: RoleId) => void;
  readonly onRespondApproval: (
    id: ApprovalId,
    approve: boolean,
    answer?: string,
    trustScope?: "once" | "mission",
  ) => void;
  readonly onRespondHeadDecision?: ((input: RespondHeadDecisionInput) => Promise<boolean>) | undefined;
  readonly onConfirmEffects: (missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onCancelMission?: ((id: MissionId) => void) | undefined;
  readonly onRestoreMission?: ((id: MissionId) => void) | undefined;
  readonly onGoFiles?: ((missionId: MissionId, artifactId?: ArtifactId | null) => void) | undefined;
  readonly onOpenBoard?: (() => void) | undefined;
  readonly onOwnerRetryTask?: ((taskId: TaskId, opts?: { readonly incidentId?: IncidentId; readonly selection?: ModelPick; readonly note?: string }) => Promise<boolean>) | undefined;
  readonly onOwnerResolveIncident?: ((incidentId: IncidentId, note?: string) => Promise<boolean>) | undefined;
}

export function StageSceneTab({
  isDemo,
  data,
  channels,
  piSession,
  cockpitSummary,
  pendingSummary,
  supervision,
  closedApprovals,
  approvalAuditPage,
  activeRoleEntry,
  activeRoleSummary,
  activeRoleMissionSummary,
  shouldShowRoleSupervision,
  escalationBusyId,
  headDecisionBusyId = null,
  onSelectRole,
  onOpenBrowserTakeover,
  onRespondApproval,
  onRespondHeadDecision,
  onConfirmEffects,
  onPauseMission,
  onResumeMission,
  onCancelMission,
  onRestoreMission,
  onGoFiles,
  onOpenBoard,
  onOwnerRetryTask,
  onOwnerResolveIncident,
}: StageSceneTabProps) {
  const {
    pendingApprovals, pendingChatApprovals, pendingHeadDecisions, awaitingTakeoverItems,
    ownerEscalatedIncidents: ownerEscalations, totalPending,
  } = pendingSummary;

  return (
    <StagePanel
      panelId="scene"
      title="现场"
      titleInTab
      badge={totalPending > 0 ? <span className="orca-side-badge tabular">{totalPending} 待确认</span> : undefined}
      dataAttrs={{ "data-stage-scene-tab": "true" }}
    >
      <OrganizationCockpitStrip summary={cockpitSummary} onSelectRole={onSelectRole} />
      {pendingHeadDecisions.map(decision => (
        <HeadDecisionCard
          key={decision.id}
          decision={decision}
          variant="panel"
          busy={headDecisionBusyId === decision.id}
          onRespond={onRespondHeadDecision ?? NOOP_HEAD_DECISION}
        />
      ))}
      {ownerEscalations.length > 0 && (
        <OwnerEscalationCardList
          incidents={ownerEscalations}
          snapshot={data.snapshot}
          unresolvedEffects={data.unresolvedEffects}
          channels={channels}
          busyId={escalationBusyId}
          popoverPlacement="below-right"
          onRetryTask={onOwnerRetryTask ?? NOOP_RETRY}
          onResolveIncident={onOwnerResolveIncident ?? NOOP_RESOLVE}
        />
      )}
      {awaitingTakeoverItems.length > 0 && (
        <div className="orca-insp-card is-warn" data-inspector-takeover-alert="true">
          <div className="orca-stage-card-head">
            <span className="orca-insp-label orca-stage-warn-label">需要人工接管内置浏览器</span>
            <span className="orca-side-badge tabular">{awaitingTakeoverItems.length}</span>
          </div>
          <div className="orca-stage-card-desc">
            {awaitingTakeoverItems.map(item => item.roleName).join("、")} 正在等待你接手验证或登录页面。
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-inspector-open-takeover="true"
            onClick={() => {
              const first = awaitingTakeoverItems[0];
              if (first) onOpenBrowserTakeover(first.roleId);
            }}
          >
            立即前往接管 →
          </button>
        </div>
      )}
      {pendingChatApprovals.length > 0 && (
        <ChatApprovalInline
          approvals={pendingChatApprovals}
          busyId={piSession.approvalBusyId}
          onRespond={(id, dec, scope) => piSession.respondChatApproval(id, dec, undefined, scope)}
        />
      )}
      {pendingApprovals.map(card => (
        <InlineConfirmCard
          key={card.id}
          approval={card}
          missionTrustable={piSession.approvalTrust?.missionTrustable}
          onRespond={onRespondApproval}
        />
      ))}
      {data.unresolvedEffects.map(u => (
        <UnresolvedEffectCard key={u.runId} item={u} onConfirm={onConfirmEffects} />
      ))}
      <GlobalMissionsBoard
        isDemo={isDemo}
        data={data}
        supervision={supervision}
        onSelectRole={onSelectRole}
        onPauseMission={onPauseMission}
        onResumeMission={onResumeMission}
        onCancelMission={onCancelMission}
        onRestoreMission={onRestoreMission}
        onGoFiles={onGoFiles}
        onOpenBoard={onOpenBoard}
      />
      {activeRoleEntry && shouldShowRoleSupervision && (
        <RoleSupervisionPanel
          compact
          roleLabel={activeRoleEntry.role.profile.title}
          roleKind={activeRoleEntry.role.kind}
          roleSummary={activeRoleSummary}
          missionSummary={activeRoleMissionSummary}
        />
      )}
      <ClosedCardsHistoryDisclosure
        resolvedIncidents={supervision.resolvedIncidents}
        closedApprovals={closedApprovals}
        approvalAuditPage={approvalAuditPage}
        auditCursor={data.snapshot.cursor}
      />
    </StagePanel>
  );
}
