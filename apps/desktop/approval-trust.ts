import { CompanyError } from "../../packages/company/src/index.ts";
import type { ApprovalId, ApprovalTrustCategory as Category, ApprovalTrustGrantView, ApprovalTrustSnapshot,
  MissionId } from "../../packages/contracts/src/index.ts";

export const APPROVAL_TRUST_LABELS = Object.freeze({
  workspace_edit: "修改工作区文件", workspace_shell: "运行常规命令", browser_action: "操作内置浏览器",
  mcp_call: "调用外部扩展", app_manage: "管理应用配置与记忆",
} satisfies Record<Category, string>);

type Params = Readonly<Record<string, string>>;
const dangerous = [
  /\b(?:rm|rmdir|sudo|su|mkfs|shutdown|reboot|halt|kill|killall|pkill|chmod|chown|curl|wget|ssh|scp|rsync|osascript|security|launchctl|diskutil|remove-item|del|erase|format-volume|invoke-webrequest|invoke-restmethod|deploy|powershell|pwsh)\b/i,
  /\b(?:dd\s+if\s*=|reg(?:\.exe)?\s+delete\b|gh\s+(?:release|pr\s+merge)\b|(?:npm|pnpm|yarn)\s+publish\b)/i,
  /\bgit(?:\.exe)?\b[^\r\n;|&]*\b(?:push|reset|clean)\b/i,
];
export function isHighRiskShellCommand(parameters: Params) {
  return [parameters.command, parameters.cmd, parameters.input, parameters.summary].some(value => {
    if (!value) return false;
    const text = value.normalize("NFKC").replace(/\\\r?\n/g, "").replace(/['"`\\]/g, "");
    return dangerous.some(pattern => pattern.test(text));
  });
}
// Inspect original fields, never the truncated approval preview. Never retain stdin or code.
export function riskyOriginal(tool: string, args: Readonly<Record<string, unknown>>) {
  if (!["pi.bash", "pi.terminal", "sandbox.exec", "pi.mcp.call"].includes(tool)) return false;
  const fields = Object.fromEntries(Object.entries(args).filter((pair): pair is [string, string] => typeof pair[1] === "string"));
  if (tool === "pi.mcp.call") return unsafeMcp(fields);
  return isHighRiskShellCommand(fields) || (tool === "sandbox.exec" && isHighRiskShellCommand({ input: fields.code ?? "" }));
}
function unsafeMcp(p: Params) {
  return [p.toolName, p.tool, p.name, p.summary].some(v => v &&
    /\b(send|delete|remove|publish|pay|transfer|drop|destroy|post)\b/i.test(v.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2")));
}
export function classifyChatTrustCategory(tool: string, p: Params, forceConfirm = false): Category | null {
  if (forceConfirm) return null;
  switch (tool) {
    case "pi.write": case "pi.edit": case "pi.patch": return "workspace_edit";
    case "pi.bash": case "pi.terminal": return isHighRiskShellCommand(p) ? null : "workspace_shell";
    case "pi.browser.open": case "pi.browser.act": return "browser_action";
    case "pi.mcp.call": return unsafeMcp(p) ? null : "mcp_call";
    case "pi.org.manage": case "pi.routine.manage": case "pi.app.manage": case "pi.memory_remember": case "pi.stage.present": return "app_manage";
    default: return null;
  }
}
export function classifyMissionToolTrustCategory(tool: string, kind: string, p: Params, forceConfirm = false): Category | null {
  if (kind !== "tool" || forceConfirm || (p.egress !== undefined && p.egress !== "offline")) return null;
  switch (tool) {
    case "workspace.write": case "pi.write": case "pi.edit": case "pi.patch": return "workspace_edit";
    case "pi.bash": case "pi.terminal": case "sandbox.exec": return isHighRiskShellCommand(p) ? null : "workspace_shell";
    case "browser.open": case "browser.click": case "browser.type": return "browser_action";
    default: return null;
  }
}

type Grant = ApprovalTrustGrantView & { policyRev: number; missionEpoch?: number };
type Pending = Readonly<{ missionId: MissionId; missionEpoch: number; category: Category; label: string; expiresAt: number }>;
type Filter = Readonly<{ scope?: "session" | "mission" | "all"; category?: Category; missionId?: MissionId }>;
const key = (id: MissionId, epoch: number, category: Category) => `${id}:${epoch}:${category}`;
export type ApprovalTrustStore = ReturnType<typeof createApprovalTrustStore>;
export function createApprovalTrustStore() {
  const chat = new Map<Category, Grant>(), missions = new Map<string, Grant>(), pending = new Map<ApprovalId, Pending>();
  function prune() {
    const now = Date.now();
    for (const [id, p] of pending) if (p.expiresAt <= now) pending.delete(id);
  }
  function rememberPendingMissionCard(id: ApprovalId, missionId: MissionId, missionEpoch: number, category: Category, expiresAt: number) {
    prune();
    if (expiresAt <= Date.now()) return;
    if (pending.size >= 1024) pending.delete(pending.keys().next().value!);
    pending.set(id, Object.freeze({ missionId, missionEpoch, category, label: APPROVAL_TRUST_LABELS[category], expiresAt }));
  }
  function consumePendingMissionCard(id: ApprovalId) {
    prune();
    const p = pending.get(id);
    pending.delete(id);
    return p;
  }
  function grantChat(category: Category, policyRev: number) {
    chat.set(category, { scope: "session", category, label: APPROVAL_TRUST_LABELS[category], grantedAt: Date.now(), policyRev });
  }
  function grantMission(missionId: MissionId, missionEpoch: number, category: Category, policyRev: number) {
    missions.set(key(missionId, missionEpoch, category), { scope: "mission", missionId, missionEpoch,
      category, label: APPROVAL_TRUST_LABELS[category], grantedAt: Date.now(), policyRev });
  }
  function clear({ scope = "all", category, missionId }: Filter = {}) {
    if (!["session", "mission", "all"].includes(scope) || (category !== undefined &&
        (typeof category !== "string" || !Object.hasOwn(APPROVAL_TRUST_LABELS, category))) ||
        (missionId !== undefined && (typeof missionId !== "string" || !missionId.trim() || scope === "session")))
      throw new CompanyError("bad_request", "Invalid trust filter");
    if (scope !== "mission" && !missionId) { if (category) chat.delete(category); else chat.clear(); }
    if (scope !== "session") for (const [k, g] of missions) {
      if ((!category || category === g.category) && (!missionId || missionId === g.missionId)) missions.delete(k);
    }
  }
  function revokeMission(missionId: MissionId) {
    clear({ missionId });
    for (const [id, p] of pending) if (p.missionId === missionId) pending.delete(id);
  }
  function snapshot(rev: number, ids?: ReadonlySet<ApprovalId>): ApprovalTrustSnapshot {
    prune();
    const grants = [...chat.values(), ...missions.values()].filter(g => g.policyRev === rev)
      .map(({ policyRev, missionEpoch, ...view }) => Object.freeze(view));
    const missionTrustable = Object.fromEntries([...pending].filter(([id]) => !ids || ids.has(id))
      .map(([id, { category, label }]) => [id, Object.freeze({ category, label })]));
    return Object.freeze({ grants: Object.freeze(grants), missionTrustable: Object.freeze(missionTrustable) });
  }
  return Object.freeze({ grantChat, grantMission, rememberPendingMissionCard, consumePendingMissionCard, revokeMission, clear, snapshot,
    hasChatGrant: (category: Category, rev: number) => chat.get(category)?.policyRev === rev,
    hasMissionGrant: (id: MissionId, epoch: number, cat: Category, rev: number) => missions.get(key(id, epoch, cat))?.policyRev === rev,
    forgetPendingMissionCard: (id: ApprovalId) => { pending.delete(id); },
    reset: () => { clear(); pending.clear(); },
  });
}
