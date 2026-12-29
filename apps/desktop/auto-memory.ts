import { isReminderUtterance } from "./proactive-nlp.ts";
import { isMissionCompletionReceipt } from "./mission-completion-receipt.ts";
import type { CompanyStore } from "../../packages/company/src/index.ts";
import { normalizeMemoryText } from "../../packages/contracts/src/index.ts";
import type { ApprovalCard, ArtifactId, InboxMessage, MissionId, RoleVersion } from "../../packages/contracts/src/index.ts";
import { learningPolicy } from "../../packages/learning/src/index.ts";
import { isAsyncFollowup } from "./async-followup.ts";
import { distillExperienceFromEvidence } from "./auto-distill.ts";
export { distillExperienceFromEvidence } from "./auto-distill.ts";
import { saveCompanyMemory } from "./memory-tools.ts";

const markers = /^(?:(?:请|麻烦你?|帮我|给我)\s*)?(记住|切记|从现在起|以后|今后|统一按|不要再|务必遵循|长期偏好|我习惯|我偏好|请默认|默认按|一律按)[\s，、：,:]*/u;
const internal = /^(?:peer-inbound-|brain-escalate-|routine-|restart_resume_|proactive-reminder-|proactive-ack-)/;
const candidates = (value: string) => value.split(/[\n。！？；]+/u, 24).map(line => line.trim());

export function captureChatMemory(store: CompanyStore, chat: InboxMessage, role: RoleVersion,
  invalidate: (card: ApprovalCard) => void) {
  if (chat.ephemeral || chat.targetMissionId || isAsyncFollowup(chat) || isMissionCompletionReceipt(chat) || internal.test(chat.clientId)) return;
  const input = chat.content;
  const captured = new Set<string>();
  if (input.length > 800 || !learningPolicy.safeText(input)) return;
  const lines = candidates(input);
  const containsReminder = isReminderUtterance(input);
  if (containsReminder && lines.length === 1) return;
  for (const line of lines) {
    if (isReminderUtterance(line)) continue;
    // A mixed turn may contain a genuine standing rule. Require a clear long-term marker
    // rather than learning a fragment of a reminder split across two sentences.
    if (containsReminder && !/(?:以后|今后|从现在起|一律|统一按|长期偏好|务必遵循|我习惯|我偏好|请默认|默认按)/u.test(line)) continue;
    const match = markers.exec(line);
    if (!match) continue;
    const preserve = /^(?:统一按|不要再|务必遵循|请默认|默认按|一律按)$/u;
    let content = preserve.test(match[1]!) ? line : line.slice(match[0].length);
    const nested = markers.exec(content);
    if (nested && !preserve.test(nested[1]!)) content = content.slice(nested[0].length);
    const preference = /^(?:长期偏好|我习惯|我偏好)$/u;
    const kind = preference.test(match[1]!) || preference.test(nested?.[1] ?? "") ? "preference" : "rule";
    const clause = content.split(/[，,；;。！？!?：:]/u, 1)[0]!.trim();
    const short = Array.from(clause).slice(0, 28).join("").replace(/[\p{P}\s]+$/gu, "");
    const title = Array.from(short).length >= 4 ? short : "用户长期约定";
    const key = normalizeMemoryText(content);
    if (!key || captured.has(key) || isReminderUtterance(content) || content.length > 360 ||
        (kind === "rule" && content.length < 4) || !learningPolicy.safeMemory(title, content)) continue;
    if (role.kind === "executive") saveCompanyMemory(store, { title, content, kind }, invalidate);
    else {
      const owner = store.getRole(role.roleId);
      if (owner.status === "active" && owner.departmentId)
        store.rememberDepartmentMemory(owner.departmentId, { title, content, sourceKind: "auto_chat", sourceId: chat.id }, learningPolicy);
    }
    captured.add(key);
    if (captured.size === 2) break;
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
