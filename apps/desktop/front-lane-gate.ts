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
const diagnostic = /卡死|卡住|崩溃|unknown[ _-]tool|context_budget_exceeded|连接已停止|断连|(?:失败|错误)日志|堆栈|stack trace|stderr|待确认卡|审批卡|未知副作用|unknown_effects|甩锅|为什么暂停|项目.{0,4}暂停|根因|机制问题|底层原因|源码排查|排查源码|为什么反复|架构问题|系统缺陷|异常工单/iu;
const fault = /报错|异常|超时|timeout|错误|故障|失败|打不开|没反应|无响应|不能用|error|exception|traceback/iu;
const system = /派司|pios|前台|侧车|大脑|任务|项目|审批|工具调用|服务端|客户端|接口|程序|系统/iu;
const literary = /翻译|写作|写.{0,12}(?:文章|故事|小说|文案|作文|诗)|润色|改写|造句|用英语怎么说|是什么意思/iu;
function needsDiagnosis(store: CompanyStore, message: MessageInput) {
  const text = message.content.trim();
  if (literary.test(text) && !/排查|修复|查一下|帮我查/iu.test(text)) return false;
  if (diagnostic.test(text)) return true;
  if (!fault.test(text)) return false;
  const help = /排查|修复|查一下|帮我查|解决|怎么回事|怎么办|什么原因/iu.test(text);
  if (system.test(text) || help || /报错了|反复报错|一直超时|出现异常|截图.{0,10}(?:报错|异常|超时)/iu.test(text) || /^(?:又|一直|突然)?(?:报错|异常|超时|timeout)(?:了)?[！!？?。]*$/iu.test(text)) return true;
  return message.importedFiles?.some(f => f.mediaType.startsWith("image/")) || message.attachments?.some(id => {
    try { return store.getArtifact(id).mediaType.startsWith("image/"); }
    catch { return false; } // Admission still validates the original attachment references.
  });
}

/** Build a bounded, read-only handoff only for an ordinary owner turn. */
export function evaluateFrontAutoEscalation(store: CompanyStore, message: MessageInput,
  workspaces?: MissionWorkspacesService, worktrees?: WorkerWorktreesService): string | null {
  if (typeof message.clientId !== "string" || typeof message.content !== "string" || message.ephemeral ||
    message.targetRoleId || message.targetMissionId || (message.chatLane ?? "front") !== "front" || internal.test(message.clientId)) return null;
  if (!needsDiagnosis(store, message)) return null;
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
