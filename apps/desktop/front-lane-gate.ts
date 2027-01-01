import type { CompanyStore } from "../../packages/company/src/index.ts";
import type { ChatLane, MessageInput, Run } from "../../packages/contracts/src/index.ts";
import type { RunContext } from "../../packages/runtime/src/index.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";
import type { WorkerWorktreesService } from "./worker-worktree.ts";

export const FRONT_LANE_BLOCKED_TOOLS: ReadonlySet<string> = new Set([
  "pi.bash", "pi.edit", "pi.write", "pi.patch", "pi.terminal",
]);
export const FRONT_LANE_BLOCKED_MISSION_CONTROL_ACTIONS: ReadonlySet<string> = new Set([
  "confirm_effects", "resolve_incident", "resume",
]);

export function isFrontLane(options: {
  roleKind?: RunContext["role"]["kind"]; targetKind?: Run["target"]["kind"]; chatLane?: ChatLane | undefined;
}) {
  return options.roleKind === "executive" && options.targetKind === "chat" && (options.chatLane ?? "front") === "front";
}

const internal = /^(?:peer-inbound-|routine-|restart_resume_|brain-|async-followup-|mission-receipt-|proactive-|voice-mode:|standing-route-)/iu;
const diagnostic = /报错|异常|崩溃|卡死|卡住|超时|timeout|unknown[ _-]tool|context_budget_exceeded|连接已停止|断连|失败日志|堆栈|stack trace|stderr|待确认卡|审批卡|未知副作用|unknown_effects|甩锅|为什么暂停|项目暂停|根因|机制问题|底层原因|源码排查|为什么反复|架构问题|系统缺陷/iu;
const imageCue = /错误|怎么回事|看看这个|故障|失败|截图|系统提示|error|exception|traceback/iu;

/** Build a bounded, read-only handoff only for an ordinary owner turn. */
export function evaluateFrontAutoEscalation(store: CompanyStore, message: MessageInput,
  workspaces?: MissionWorkspacesService, worktrees?: WorkerWorktreesService): string | null {
  if (typeof message.clientId !== "string" || typeof message.content !== "string" || message.ephemeral ||
    message.targetRoleId || message.targetMissionId || (message.chatLane ?? "front") !== "front" || internal.test(message.clientId)) return null;
  if (!diagnostic.test(message.content)) {
    if (!imageCue.test(message.content)) return null;
    const image = message.importedFiles?.some(f => f.mediaType.startsWith("image/")) ||
      message.attachments?.some(id => store.getArtifact(id).mediaType.startsWith("image/"));
    if (!image) return null;
  }
  const { missions, waiting } = store.getConsoleSnapshot();
  const projects = missions.filter(m => m.controlState === "active" || m.controlState === "paused").slice(0, 8)
    .map(({ id, title, controlState }) => {
      const incidents = store.listIncidents({ missionId: id, activeOnly: true });
      return { id, title: title.slice(0, 100), controlState, workspaceBound: Boolean(workspaces?.getForMission(id)),
        worktreeCount: worktrees?.forMission(id).length,
        incidents: incidents.slice(-4).map(({ id, kind, state }) => ({ id, kind, state })) };
    });
  const pendingApprovals = waiting.slice(-8).map(({ id, kind, missionId }) => ({ id, kind, missionId }));
  return `只读现场快照（项目、未解工单、待审卡，仅供核查）：${JSON.stringify({ projects, pendingApprovals })}`;
}
