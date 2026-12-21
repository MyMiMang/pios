import { isHostDriverCommandName, isLearningCommandName, isMcpInvocation, isSettingsCommandName, isToolsAdminCommandName,
  type RoleVersion, type Run } from "../../contracts/src/index.ts";
import { ensure, isObj } from "./guard.ts";
import type { RunContext } from "./protocol.ts";

const employee = ["artifact.submit", "artifact.revise", "artifact.read", "task.report_blocker", "approval.request", "skill.read"];
const department = [
  "staffing.assign", "role.configure", "role.retire", "task.depend", "task.review", "task.retry", "task.switch_model",
  "task.reassign", "task.cancel_subtask", "task.approve_scope", "task.git_diff", "task.git_merge", "task.git_rollback",
  "incident.escalate", "incident.resolve", "artifact.review", "artifact.read", "task.report", "task.view", "skill.read",
];
const project = ["department.assign", "role.configure", "task.review", "task.retry", "task.switch_model", "task.cancel_subtask",
  "incident.escalate", "incident.resolve", "artifact.read", "mission.complete", "mission.view", "skill.read"];
const executive = ["mission.open", "department.archive", "department.view", "skill.read"];
const privateMcpChatTools = new Set(["pi.mcp.list", "pi.mcp.call"]);
const directChatPiTools = new Set([
  "pi.read", "pi.write", "pi.edit", "pi.grep", "pi.find", "pi.ls", "pi.bash",
  "pi.memory_recall", "pi.attachment.read",
]);
const reserved = new Set([...employee, ...department, ...project, ...executive]);
export const depthOf = (role: RoleVersion) => role.kind === "executive" ? 0 : role.kind === "head" ? 1 : 2;

/** Domain commands are intrinsic to each office. Non-domain tools require an intersected host capability. */
export function allowedTools(role: RoleVersion, target: Run["target"], available: readonly string[]) {
  if (role.kind === "executive") {
    ensure(target.kind !== "task", "wrong_role", "denied");
    if (target.kind === "chat") {
      return [...executive, ...available.filter(n => privateMcpChatTools.has(n) || (n.startsWith("pi.") && !reserved.has(n) &&
        !isLearningCommandName(n) && !isSettingsCommandName(n) && !isToolsAdminCommandName(n)))];
    }
    return [...project];
  }
  if (role.kind === "head") {
    if (target.kind === "chat") {
      return ["skill.read", ...available.filter(n => directChatPiTools.has(n))];
    }
    ensure(target.kind === "task", "wrong_role", "denied");
    return [...department];
  }
  if (role.kind === "specialist" && target.kind === "chat") {
    return ["skill.read", ...available.filter(n => directChatPiTools.has(n))];
  }
  ensure(role.kind === "specialist" && target.kind === "task", "wrong_role", "denied");
  const canReadArtifacts = role.toolCaps.includes("artifact.read") &&
    !role.toolCaps.some(name => name !== "artifact.read" && isToolsAdminCommandName(name));
  return [...employee.filter(n => n !== "artifact.read" || canReadArtifacts), ...available.filter(n => role.toolCaps.includes(n) && !reserved.has(n) && !isLearningCommandName(n) && !isSettingsCommandName(n) &&
    !privateMcpChatTools.has(n) && (!isToolsAdminCommandName(n) || isMcpInvocation(n)) &&
    !/^(mission|task|department|staffing|role|artifact|approval|company|run|account|proxy|channel|runtime|events|console)\./.test(n))];
}

export function assertTool(ctx: RunContext, name: string) {
  ensure(!ctx.oneShot && !isHostDriverCommandName(name) && ctx.toolWhitelist.includes(name) &&
    allowedTools(ctx.role, ctx.target, ctx.toolWhitelist).includes(name), "tool_denied", "denied");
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
