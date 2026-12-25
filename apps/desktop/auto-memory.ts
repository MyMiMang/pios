import { isMissionCompletionReceipt } from "./mission-completion-receipt.ts";
import type { CompanyStore } from "../../packages/company/src/index.ts";
import type { ApprovalCard, ArtifactId, InboxMessage, MissionId, RoleVersion } from "../../packages/contracts/src/index.ts";
import { learningPolicy } from "../../packages/learning/src/index.ts";
import { isAsyncFollowup } from "./async-followup.ts";
import { distillExperienceFromEvidence } from "./auto-distill.ts";
export { distillExperienceFromEvidence } from "./auto-distill.ts";
import { saveCompanyMemory } from "./memory-tools.ts";

const markers = /^(?:(?:请|麻烦你?|帮我|给我)\s*)?(记住|切记|从现在起|以后|今后|统一按|不要再|务必遵循|长期偏好)[\s，、：,:]*/u;
const internal = /^(?:brain-escalate-|routine-|restart_resume_)/;
const candidates = (value: string) => value.split(/[\n。！？；]+/u, 24).map(line => line.trim());

export function captureChatMemory(store: CompanyStore, chat: InboxMessage, role: RoleVersion,
  invalidate: (card: ApprovalCard) => void) {
  if (chat.ephemeral || chat.targetMissionId || isAsyncFollowup(chat) || isMissionCompletionReceipt(chat) || internal.test(chat.clientId)) return;
  const input = chat.content;
  const title = "用户长期约定";
  if (input.length > 800 || !learningPolicy.safeText(input)) return;
  for (const line of candidates(input)) {
    const match = markers.exec(line);
    if (!match) continue;
    const kind = match[1] === "长期偏好" ? "preference" : "rule";
    const preserve = /^(?:统一按|不要再|务必遵循)$/u;
    let content = preserve.test(match[1]!) ? line : line.slice(match[0].length);
    const nested = markers.exec(content);
    if (nested && !preserve.test(nested[1]!)) content = content.slice(nested[0].length);
    if (content.length < 4 || content.length > 360 || !learningPolicy.safeMemory(title, content)) continue;
    if (role.kind === "executive") saveCompanyMemory(store, { title, content, kind }, invalidate);
    else {
      const owner = store.getRole(role.roleId);
      if (owner.status === "active" && owner.departmentId)
        store.rememberDepartmentMemory(owner.departmentId, { title, content, sourceKind: "auto_chat", sourceId: chat.id }, learningPolicy);
    }
    return;
  }
}

export function captureMissionMemory(store: CompanyStore, missionId: MissionId, resultId: ArtifactId, reply: string,
  invalidate: (card: ApprovalCard) => void) {
  const { root, tasks } = store.getMissionTree(missionId);
  if (root.controlState !== "completed" || root.resultArtifactId !== resultId || store.getMessage(root.sourceMessageId).ephemeral) return;
  const title = root.title.trim();
  const artifactTitle = store.getArtifact(resultId).title;
  // Use the executive's delivered summary, never any group's private artifact body or transcript.
  const findings = candidates(reply).map(line => line.replace(/^(?:#+\s+|[-*]\s+|\d+[.、]\s*)/u, ""))
    .filter(line => line.length >= 4 && line.length <= 260 && learningPolicy.safeMemory(title, line)).slice(0, 3);
  const content = [`项目结项：${title}`,
    ...(learningPolicy.safeMemory(title, artifactTitle) ? [`验收交付：${artifactTitle}`] : []), ...findings].join("\n");
  if (learningPolicy.safeMemory(title, content)) {
    for (const group of new Set(tasks.filter(task => task.depth === 1 && task.state === "passed").map(task => task.departmentId))) {
      try { store.rememberDepartmentMemory(group, { title, content, sourceKind: "auto_mission", sourceId: missionId }, learningPolicy); }
      catch { /* A group or entry may no longer be writable; independent of delivery and other groups. */ }
    }
  }
  distillExperienceFromEvidence(store, invalidate);
}

export function deferMemory(isClosing: () => boolean, save: () => void) {
  setImmediate(() => {
    if (isClosing()) return;
    try { save(); } catch { /* Derived memory must not affect the committed run outcome. */ }
  });
}
