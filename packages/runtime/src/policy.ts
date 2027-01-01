import { isHostDriverCommandName, isLearningCommandName, isMcpInvocation, isSettingsCommandName, isStageCardCommandName,
  isToolsAdminCommandName, type RoleVersion, type Run } from "../../contracts/src/index.ts";
import { ensure, isObj } from "./guard.ts";
import type { RunContext } from "./protocol.ts";

const employee = ["artifact.submit", "artifact.revise", "artifact.read", "task.report_blocker", "approval.request", "skill.read"];
const department = [
  "task.request_decision",
  "staffing.assign", "role.configure", "role.retire", "task.depend", "task.review", "task.retry",
  "task.reassign", "task.cancel_subtask", "task.approve_scope", "task.git_diff", "task.git_merge", "task.git_rollback",
  "incident.escalate", "incident.resolve", "artifact.review", "artifact.read", "artifact.submit", "task.report_blocker", "task.report", "task.view", "mission.origin_read", "skill.read",
];
const project = ["department.assign", "role.configure", "task.review", "task.retry", "task.cancel_subtask",
  "incident.escalate", "incident.resolve", "artifact.read", "artifact.submit", "mission.complete", "mission.view", "mission.origin_read", "skill.read"];
const executive = ["mission.open", "department.archive", "department.view", "skill.read"];
const privateMcpChatTools = new Set(["pi.mcp.list", "pi.mcp.call"]);
const memoryTools = new Set(["pi.memory_recall", "pi.memory_remember", "pi.memory_forget", "pi.memory_reflect"]);
const stageTools = new Set(["pi.stage.present"]);
const executiveManagement = new Set(["pi.org.manage", "pi.routine.manage", "pi.reminder.manage", "pi.app.manage"]);
export const isExecutiveManagementTool = (name: string): boolean => executiveManagement.has(name);
const directChatPiTools = new Set([
  "pi.read", "pi.write", "pi.edit", "pi.patch", "pi.grep", "pi.find", "pi.ls", "pi.bash", "pi.terminal",
  ...memoryTools, "pi.attachment.read", "pi.vault.list", ...stageTools,
]);
export const HEAD_SELF_SERVICE_TOOLS = ["pi.team.inspect", "pi.team.resolve_incident", "pi.team.retry_task",
  "pi.team.reopen_review", "pi.team.control", "pi.team.retry_closure"] as const;
const headSelfServiceSet: ReadonlySet<string> = new Set(HEAD_SELF_SERVICE_TOOLS);
const teamChatTools = new Set(["pi.team.dispatch", "pi.team.status", ...HEAD_SELF_SERVICE_TOOLS]);
const qaRead = new Set(["pi.read", "pi.grep", "pi.find", "pi.ls", "workspace.list", "workspace.read", "workspace.diff", "text.count",
  "pi.memory_recall", "pi.memory_reflect", "host.screen", "host.input", "pi.host.app", "browser.open", "browser.snapshot", "browser.click",
  "browser.type", "desktop.attach", "desktop.detach", "desktop.screen", "desktop.input"]);
const reserved = new Set(["qa.record", ...employee, ...department, ...project, ...executive, ...teamChatTools]);
const runtimeOpsTools = new Set(["pi.runtime.status", "pi.runtime.probe", "pi.runtime.account_ops", "pi.diagnostics.recent",
  "pi.peer.list", "pi.peer.ping", "pi.peer.ask"]);
const isExecutionTool = (name: string) => !reserved.has(name) && !isExecutiveManagementTool(name) &&
  !runtimeOpsTools.has(name) && !isHostDriverCommandName(name) &&
  name !== "pi.app.restart" && !/^pi\.(?:missions?|runtime)\./.test(name) &&
  !isLearningCommandName(name) && !isSettingsCommandName(name) && !isStageCardCommandName(name) &&
  (!isToolsAdminCommandName(name) || isMcpInvocation(name) || privateMcpChatTools.has(name)) &&
  !/^(mission|task|department|staffing|role|artifact|approval|company|run|account|proxy|channel|runtime|events|console)\./.test(name);
export const isRoleChatTool = (name: string, kind: "head" | "specialist") =>
  (kind === "head" && teamChatTools.has(name)) || (isExecutionTool(name) && (directChatPiTools.has(name) ||
    privateMcpChatTools.has(name) || /^pi\.(browser|desktop|host|mail)\./.test(name)));
export const depthOf = (role: RoleVersion) => role.kind === "executive" ? 0 : role.kind === "head" ? 1 : 2;

/** Domain commands are intrinsic to each office. Non-domain tools require an intersected host capability. */
export function allowedTools(role: RoleVersion, target: Run["target"], available: readonly string[], options?: Pick<RunContext, "qaVerification" | "qaShellSandboxAvailable">) {
  available = available.filter(name => !isStageCardCommandName(name));
  if (role.kind === "executive") {
    ensure(target.kind !== "task", "wrong_role", "denied");
    if (target.kind === "chat") {
      return [...executive, ...available.filter(n => isExecutiveManagementTool(n) || runtimeOpsTools.has(n) || privateMcpChatTools.has(n) || (n.startsWith("pi.") && !reserved.has(n) &&
        !isLearningCommandName(n) && !isSettingsCommandName(n) && !isToolsAdminCommandName(n)))];
    }
    return [...project, ...available.filter(n => memoryTools.has(n) || runtimeOpsTools.has(n) || stageTools.has(n))];
  }
  if (target.kind === "chat") {
    const kind = role.kind;
    return ["skill.read", ...available.filter(n => isRoleChatTool(n, kind))];
  }
  ensure(target.kind === "task", "wrong_role", "denied");
  const execution = available.filter(n => memoryTools.has(n) || stageTools.has(n) || (role.toolCaps.includes(n) && isExecutionTool(n)));
  const handoff = (role.kind === "head" || role.kind === "specialist") && available.includes("task.handoff") ? ["task.handoff"] : [];
  if (role.kind === "head") return [...department, ...handoff, ...available.filter(n => headSelfServiceSet.has(n)), ...execution];
  if (options?.qaVerification && role.kind === "specialist") return [...employee, ...handoff, "qa.record",
    ...execution.filter(n => qaRead.has(n) || (options.qaShellSandboxAvailable && ["pi.bash", "pi.terminal"].includes(n)))];
  const canReadArtifacts = role.toolCaps.includes("artifact.read") &&
    !role.toolCaps.some(name => name !== "artifact.read" && isToolsAdminCommandName(name));
  return [...employee.filter(n => n !== "artifact.read" || canReadArtifacts), ...handoff, ...execution];
}

export function assertTool(ctx: RunContext, name: string) {
  ensure((name !== "task.request_decision" || ctx.depth === 1) && !ctx.oneShot && !(ctx.ephemeral && isExecutiveManagementTool(name)) && !isHostDriverCommandName(name) && ctx.toolWhitelist.includes(name) &&
    allowedTools(ctx.role, ctx.target, ctx.toolWhitelist, ctx).includes(name), "tool_denied", "denied");
}

const protoKeys = new Set(["prototype", "constructor", "proto"]);

const forged = new Set(["runid", "instanceid", "companyid", "execsessionid", "missionepoch", "targetrev", "accountgeneration",
  "roleversionid", "actorid", "actorroleid", "reviewerrunid", "workspaceroot", "originpath",
  "toolwhitelist", "authoredby"]);

const executionBinding = new Set(["roleid", "missionid", "approvalid", "approvalkind",
  "policyrev", "expectedepoch", "abortsignal", "modelroute", "actiondigest"]);

/** Legitimate subject roleId (configure/retire/reuse) is not an actor. Actor fields never come from arguments. */
export function validateArguments(value: unknown, depth = 0, external: boolean | "third_party" = false) {
  ensure(depth < 24, "tool_arguments_too_deep");
  if (Array.isArray(value)) for (const child of value) validateArguments(child, depth + 1, external);
  else if (isObj(value)) for (const [key, child] of Object.entries(value)) {
    const folded = key.normalize("NFKC").replaceAll(/[-_]/g, "").toLowerCase();
    const blocked = protoKeys.has(folded) || (external !== "third_party" && (forged.has(folded) || (external && executionBinding.has(folded))));
    ensure(!blocked, "forged_identity", "denied");
    validateArguments(child, depth + 1, external);
  } else ensure(value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value), "invalid_argument");
}
