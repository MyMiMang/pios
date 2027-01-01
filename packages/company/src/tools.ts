import {
  isParallelReadOnlyTool, type ApprovalAction, type ApprovalId, type ApprovalKind, type BrowserSessionView,
  type BrowserState, type BrowserTarget, type MissionId, type RunId, type SceneList, type ToolAuditEntry,
  type ToolOutcome, type ToolPolicy, type ToolSwitches, type WorkerScene,
} from "../../contracts/src/index.ts";
import { controlConflictWarning } from "../../platform/src/index.ts";
import { currentRun } from "./access.ts";
import { cancelRunCards, consumeApproval, createApproval, invalidatePolicyCards, requireOutboundAllowed } from "./approvals.ts";
import {
  all, change, denyUnless, emit, find, input, now, num, one, optional, requireThat, str,
  type Ledger, type Row,
} from "./ledger.ts";
import { company, run, runRow, version } from "./records.ts";
import { shape } from "./validate.ts";
import { watermark } from "./views.ts";
import { fullAccessState } from "./permissions.ts";

export function toolsPolicy(l: Ledger): ToolPolicy {
  const r = one(l, "SELECT * FROM tool_policies WHERE singleton=1");
  return {
    builtinBrowser: !!num(r, "builtin_browser"), assistantDesktop: !!num(r, "assistant_desktop"),
    hostControl: !!num(r, "host_control"), askBeforeOutbound: !!num(r, "ask_before_outbound"),
    askBeforeEditFile: !!num(r, "ask_before_edit_file"), rev: num(r, "rev"),
    conflictWarning: controlConflictWarning,
  };
}
export function setToolsPolicy(l: Ledger, expected: number, patch: Partial<ToolSwitches>) {
  shape(patch, ["builtinBrowser", "assistantDesktop", "hostControl", "askBeforeOutbound", "askBeforeEditFile"]);
  input(Object.keys(patch).length > 0 && Object.values(patch).every(v => typeof v === "boolean"));
  const before = toolsPolicy(l);
  requireThat(before.rev === expected, "Tool policy changed");
  const next = { ...before, ...patch };
  change(l, `UPDATE tool_policies SET builtin_browser=?,assistant_desktop=?,host_control=?,
    ask_before_outbound=?,ask_before_edit_file=?,rev=rev+1 WHERE singleton=1 AND rev=?`,
  Number(next.builtinBrowser), Number(next.assistantDesktop), Number(next.hostControl),
  Number(next.askBeforeOutbound), Number(next.askBeforeEditFile), expected);
  // A ticket is bound to a policy revision. Do not affect questions or business decisions.
  const invalidated = invalidatePolicyCards(l, "tools");
  const policy = toolsPolicy(l);
  if (find(l, "SELECT id FROM company"))
    emit(l, "company", company(l).id, policy.rev, "tools.policy.changed", "工具设置已更新", null, { policyRev: policy.rev });
  return { policy, invalidated };
}

function auditRow(r: Row): ToolAuditEntry {
  return { seq: num(r, "seq"), runId: str(r, "run_id"), toolName: str(r, "tool_name"),
    outcome: str(r, "outcome"), approvalId: optional(r, "approval_id"), createdAt: num(r, "created_at") };
}
// Only list/read enter the terminal lane without a ticket. Cursor serialization lives in the gateway.
const auditRead = (name: string) => name === "pi.terminal" || isParallelReadOnlyTool(name);
function openAuditState(l: Ledger, runId: RunId) {
  const openReads = new Map<string, number>();
  let openExclusive: ToolAuditEntry | null = null, last: ToolAuditEntry | null = null, totalOpenReads = 0;
  for (const row of all(l, "SELECT * FROM tool_audit_log WHERE run_id=? ORDER BY seq", runId)) {
    const entry = last = auditRow(row);
    const { toolName, approvalId, outcome } = entry;
    const read = !approvalId && auditRead(toolName);
    if (outcome === "waiting" || outcome === "unknown" || (outcome === "started" && !read)) openExclusive = entry;
    else if (outcome === "started") {
      openReads.set(toolName, (openReads.get(toolName) ?? 0) + 1);
      totalOpenReads++;
    } else if (openExclusive?.toolName === toolName && openExclusive.approvalId === approvalId &&
      openExclusive.outcome === (outcome === "denied" ? "waiting" : "started")) openExclusive = null;
    else if (read && outcome !== "denied") {
      const count = openReads.get(toolName) ?? 0;
      if (count > 1) openReads.set(toolName, count - 1);
      else openReads.delete(toolName);
      if (count) totalOpenReads--;
    }
  }
  return { openExclusive, openReads, totalOpenReads, last };
}
function audit(l: Ledger, runId: RunId, name: string, approval: ApprovalId | null, outcome: ToolOutcome, tier?: "B" | "C") {
  const record = run(l, runId);
  const kind = version(l, record.roleVersionId).kind;
  denyUnless(record.missionId && record.target.kind === "task" && (kind === "head" || kind === "specialist"));
  input(name.length <= 64 && /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(name));
  if (approval) requireThat(find(l, "SELECT id FROM approvals WHERE id=? AND run_id=?", approval, runId), "Wrong approval");
  change(l, "INSERT INTO tool_audit_log(run_id,tool_name,approval_id,outcome,created_at) VALUES(?,?,?,?,?)",
    runId, name, approval, outcome, now(l));
  emit(l, "run", runId, record.attempt, "tool." + outcome, "工具执行状态已更新", record.missionId, { tool: name, outcome, ...(tier && approval ? { approval, tier } : {}) });
}
type Permission = Readonly<{ kind: Exclude<ApprovalKind, "question">; action: ApprovalAction }>;
function liveTool(l: Ledger, runId: RunId, name: string, rev: number) {
  const actor = currentRun(l, runId);
  const immutable = version(l, actor.run.roleVersionId);
  const builtin = name === "pi.memory_recall" || name === "pi.memory_remember" ||
    name === "pi.memory_forget" || name === "pi.memory_reflect" || name === "pi.stage.present";
  denyUnless((actor.task?.depth === 2 && immutable.kind === "specialist" && (builtin || immutable.toolCaps.includes(name))) ||
    (actor.task?.depth === 1 && immutable.kind === "head" && (builtin || immutable.toolCaps.includes(name) || fullAccessState(l).enabled)));
  if (name === "pi.host.app") denyUnless(toolsPolicy(l).hostControl);
  const policy = toolsPolicy(l);
  requireThat(policy.rev === rev, "Tool policy changed");
  if (name.startsWith("host.")) denyUnless(policy.hostControl);
  if (name.startsWith("desktop.")) denyUnless(policy.assistantDesktop);
  if (name.startsWith("browser.")) denyUnless(policy.builtinBrowser);
  return actor;
}
function idleLane(state: ReturnType<typeof openAuditState>, parallelRead = false) {
  requireThat(!state.openExclusive && (parallelRead || state.totalOpenReads === 0), "Previous tool call is still unresolved");
}
function confirmPolicy(rules: readonly string[], name: string, detail: Permission) {
  if (name.startsWith("workspace.") || ["desktop.start", "desktop.stop", "desktop.attach", "desktop.detach"].includes(name))
    denyUnless(detail.kind === "tool");
  if (name === "host.input" || name === "desktop.input") denyUnless(detail.kind === "computer");
  if (name === "sandbox.exec") {
    denyUnless(detail.kind === "tool");
    if (detail.action.parameters.egress !== "offline") requireOutboundAllowed(rules);
  }
}
export type AskToolOptions = Readonly<{ forceConfirm?: boolean; sessionTrustNote?: string }>;
export function askTool(l: Ledger, runId: RunId, name: string, rev: number, details: Permission,
  options?: AskToolOptions) {
  if (options !== undefined) {
    shape(options, ["forceConfirm", "sessionTrustNote"]);
    input(options.sessionTrustNote === undefined || typeof options.sessionTrustNote === "string");
    input(options.forceConfirm === undefined || typeof options.forceConfirm === "boolean");
  }
  const actor = liveTool(l, runId, name, rev);
  idleLane(openAuditState(l, runId));
  confirmPolicy(actor.root!.hardConstraints, name, details);
  const sandboxEgress = name === "sandbox.exec" && details.action.parameters.egress !== "offline";
  const allowAuto = !sandboxEgress && !options?.forceConfirm;
  const ticket = createApproval(l, { runId, ...details, expiresAt: now(l) + 300_000 }, { allowAuto, ...(allowAuto && options?.sessionTrustNote ? { sessionTrustNote: options.sessionTrustNote } : {}) });
  audit(l, runId, name, ticket.id, "waiting");
  return ticket;
}

/** Authorization and the durable start record commit together, before the first OS call. */
export function beginTool(l: Ledger, runId: RunId, name: string, rev: number, ticket: (Permission & { id: ApprovalId }) | null, tier?: "B" | "C") {
  const actor = liveTool(l, runId, name, rev);
  const state = openAuditState(l, runId), prior = state.openExclusive;
  requireThat(prior?.outcome !== "started", "Action already in flight");
  if (ticket) {
    requireThat(state.totalOpenReads === 0 && prior?.outcome === "waiting" && prior.toolName === name &&
      prior.approvalId === ticket.id, "Wrong action");
    confirmPolicy(actor.root!.hardConstraints, name, ticket);
    consumeApproval(l, ticket.id, runId, ticket.kind, ticket.action);
  } else {
    idleLane(state, auditRead(name));
    denyUnless(!["host.input", "desktop.input", "desktop.start", "desktop.stop", "desktop.attach", "desktop.detach",
      "workspace.write", "browser.open", "browser.type", "browser.click", "pi.memory_remember", "pi.memory_forget"].includes(name));
  }
  audit(l, runId, name, ticket?.id ?? null, "started", tier);
}
export function endTool(l: Ledger, runId: RunId, name: string, approval: ApprovalId | null,
  outcome: Exclude<ToolOutcome, "waiting" | "started">) {
  const state = openAuditState(l, runId), prior = state.openExclusive;
  if (outcome === "succeeded") currentRun(l, runId);
  if (outcome === "denied" && !approval) idleLane(state);
  else if (!approval && auditRead(name) && (outcome === "succeeded" || outcome === "failed"))
    requireThat(!prior && (state.openReads.get(name) ?? 0) > 0, "Not the live action");
  else
    requireThat(prior?.toolName === name && prior.approvalId === approval &&
      (outcome === "denied" ? prior.outcome === "waiting" : prior.outcome === "started"), "Not the live action");
  if (outcome === "denied" && approval && prior?.outcome === "waiting" &&
      find(l, "SELECT 1 FROM approvals WHERE id=? AND state='approved' AND consumed_at IS NULL", approval)) cancelRunCards(l, runId, "approval_action_ended");
  audit(l, runId, name, approval, outcome);
}

/** On loss of the host, a durable start without a terminal result is not proof of failure. */
export function settleInterruptedTool(l: Ledger, runId: RunId) {
  const { openExclusive, openReads } = openAuditState(l, runId);
  for (const [name, count] of openReads)
    for (let i = 0; i < count; i++) audit(l, runId, name, null, "failed");
  if (!openExclusive) return null;
  const { outcome, approvalId, toolName } = openExclusive;
  if (outcome === "waiting") audit(l, runId, toolName, approvalId, "denied");
  if (outcome === "started") audit(l, runId, toolName, approvalId, approvalId ? "unknown" : "failed");
  return (outcome === "unknown" || outcome === "started") && approvalId ? toolName + ":" + approvalId : null;
}

function browserRow(row: Row): BrowserSessionView {
  return { runId: str(row, "run_id"), missionId: str(row, "mission_id"), state: str(row, "state"),
    currentUrl: str(row, "current_url"), title: str(row, "title"),
    takeoverReason: optional(row, "takeover_reason"), updatedAt: num(row, "updated_at") };
}
export function browserView(l: Ledger, runId: RunId) {
  const row = find(l, "SELECT * FROM browser_sessions WHERE run_id=?", runId);
  return row ? browserRow(row) : null;
}
export function recordBrowser(l: Ledger, target: BrowserTarget, expected: BrowserState | null,
  next: Pick<BrowserSessionView, "state" | "currentUrl" | "title" | "takeoverReason">) {
  const { runId, missionId, expectedEpoch } = target;
  const r = run(l, runId);
  requireThat(r.missionId === missionId && r.missionEpoch === expectedEpoch, "Wrong session");
  const before = browserView(l, runId);
  if (next.state === "closed" && before?.state === "closed") return before;
  requireThat((before?.state ?? null) === expected, "Browser ownership changed");
  if (next.state !== "closed") {
    const actor = currentRun(l, runId, r.state === "waiting_approval" ? r.state : "running");
    denyUnless((actor.task?.depth === 1 || actor.task?.depth === 2) && toolsPolicy(l).builtinBrowser);
  }
  const { state, currentUrl, title, takeoverReason } = next;
  input(!/[?#@\s]/.test(currentUrl) && !/[\u0000-\u001f]/.test(title));
  if (expected === null)
    change(l, "INSERT INTO browser_sessions VALUES(?,?,?,?,?,?,?)", runId, missionId, state, currentUrl, title, takeoverReason, now(l));
  else
    change(l, `UPDATE browser_sessions SET state=?,current_url=?,title=?,takeover_reason=?,updated_at=?
      WHERE run_id=? AND mission_id=? AND state=?`, state, currentUrl, title, takeoverReason, now(l), runId, missionId, expected);
  emit(l, "run", runId, r.attempt, "browser." + state,
    state === "takeover_requested" ? "网页需要你亲自处理" : "浏览器状态已更新", missionId, { state, takeoverReason });
  return browserView(l, runId)!;
}

/** Seal on pause/boot in the ledger transaction; actual engine teardown follows the commit. */
export function closeBrowsers(l: Ledger, mission?: MissionId) {
  for (const row of all(l, "SELECT * FROM browser_sessions WHERE state!='closed'" + (mission ? " AND mission_id=?" : ""),
    ...(mission ? [mission] : []))) {
    const v = browserRow(row);
    recordBrowser(l, { ...v, expectedEpoch: run(l, v.runId).missionEpoch! }, v.state,
      { state: "closed", currentUrl: "", title: "", takeoverReason: null });
  }
}
export function scenes(l: Ledger): SceneList {
  const rows = all(l, `SELECT r.* FROM runs r JOIN tasks t ON t.id=r.task_id
    WHERE (t.depth=2 OR t.depth=1 AND (EXISTS (SELECT 1 FROM tool_audit_log x WHERE x.run_id=r.id)
      OR EXISTS (SELECT 1 FROM browser_sessions b WHERE b.run_id=r.id)))
    AND r.state IN ('queued','running','waiting_approval','draining') ORDER BY r.rowid`);
  const scenes = rows.map((row): WorkerScene => {
    const r = runRow(row);
    requireThat(r.target.kind === "task" && r.missionId && r.missionEpoch !== null, "Invalid scene");
    const browser = browserView(l, r.id);
    const { last, openExclusive, openReads } = openAuditState(l, r.id);
    const step = r.state !== "running" ? r.state : openExclusive?.outcome === "started" ? openExclusive.toolName
      : openReads.keys().next().value ?? "model";
    return { runId: r.id, missionId: r.missionId, missionEpoch: r.missionEpoch, taskId: r.target.taskId,
      roleId: r.roleId, roleTitle: version(l, r.roleVersionId).title, model: r.modelSnapshot, state: r.state,
      step, lastTool: last, browser, awaitingTakeover: browser?.state === "takeover_requested", screenshotIndex: null };
  });
  return { cursor: watermark(l), policy: toolsPolicy(l), scenes };
}
