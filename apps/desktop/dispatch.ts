import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { CompanyStore } from "../../packages/company/src/index.ts";
import { isCliKind, type IncidentId, type IncidentRecord, type MissionTree, type ModelRouteSnapshot,
  type Run, type RunInput, type Task, type TaskId } from "../../packages/contracts/src/index.ts";
import { AGY_MAX_CHARS, RuntimeError, toolSchemaChars, type DialogPromptLayout, type RunBinding, type RunInput as SessionInput,
  type Obj, type Runtime, type ToolReply } from "../../packages/runtime/src/index.ts";

const transportFailures = new Map<string, string>([
  ["upstream_unavailable", "上游服务暂不可用（如 502/503）"], ["rate_limited", "上游限流（429）"],
  ["quota_exhausted", "上游额度耗尽"], ["account_ineligible", "账号资格受限"],
  ["transport_failed", "连接中断"], ["connection_reset", "连接被重置"], ["request_timeout", "请求超时"],
  ["socket_timeout", "连接超时"], ["incomplete_stream", "上游未完成返回"],
  ["acp_bridge_unmounted", "工具通道未就绪"], ["acp_unknown_tool", "工具连接已失效"],
  ["acp_invalid_payload", "模型通道回包格式异常"],
  ["cli_closed", "CLI 连接中断"], ["acp_incomplete", "CLI 回合未结束"], ["empty_response", "上游未返回正文"],
]);
const hardLimit = (reason: string) => reason === "quota_exhausted" || reason === "account_ineligible";
const transientRetryable = new Set([...transportFailures.keys()].filter(reason => !hardLimit(reason)));
export const isTransientFailure = (reason: string) => transientRetryable.has(reason);
const defaultBackoff = [1_500, 4_000] as const;
const longRateLimitMs = 60_000;
const failureRank = (reason: string) => reason === "quota_exhausted" ? 3 : reason === "account_ineligible" ? 2 : reason === "rate_limited" ? 1 : 0;
const restartAudited = new Set(["task.git_diff", "task.git_merge", "task.git_rollback"]);
const continuationReads = new Set([
  "department.view", "artifact.read", "mission.origin_read", "task.inspect", "pi.read", "pi.find", "pi.grep", "pi.ls",
  "workspace.list", "workspace.read", "workspace.diff", "text.count", "pi.team.status", "pi.runtime.status", "pi.diagnostics.recent",
]);
const deliveryTools = new Set(["artifact.submit", "artifact.revise", "task.report", "mission.complete", "task.handoff", "task.request_decision"]);

function actionKey(name: string, args: Obj) {
  if (!continuationReads.has(name)) return name;
  const canonical = JSON.stringify(args, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const row = value as Obj;
    return Object.fromEntries(Object.keys(row).sort().map(key => [key, row[key]]));
  });
  return name + ":" + createHash("sha256").update(canonical).digest("hex");
}

/** Failover keeps the ledger attempt and gateway; a new account must never re-run prior tools. */
export function attemptFailover(runtime: Runtime, r: Run, needsTools: boolean,
  options: { transientBackoffMs?: readonly number[] } = {}) {
  const provider = r.modelSnapshot.provider;
  const tried = new Set<string>(), skipped: string[] = [], executed = new Set<string>();
  const maxAccounts = 16;
  const backoffs = (options.transientBackoffMs ?? defaultBackoff).slice(0, defaultBackoff.length);
  let emitted = false, retryBoundary = false, sameRetries = 0, retries = 0, adapterRetried = false;
  let priorTools: ReadonlySet<string> = new Set(), original: ModelRouteSnapshot["sent"] | undefined;
  let transport: string | undefined, pinnedRetry: ModelRouteSnapshot | undefined;
  let lastFailure: RuntimeError | undefined;
  const backup = (route: ModelRouteSnapshot) => tried.size + 1 < maxAccounts && !!route.accountId &&
    runtime.autoFailover(provider, route.accountGeneration) &&
    runtime.hasCandidate(r.modelSnapshot, new Set([...tried, route.accountScope]), needsTools);
  function escalateApiFailure(store: CompanyStore, title: string, error: unknown) {
    if (!r.missionId || !(error instanceof RuntimeError) || (!hardLimit(error.reason) && error.reason !== "rate_limited") ||
        runtime.switchBarrier(provider)) return false;
    // A disabled switch, a per-turn attempt cap or short transport cooldown is not proof of exhaustion.
    const accounts = runtime.view().accounts.filter(a => a.channel === provider && a.configured);
    const now = Date.now();
    if (!accounts.length || !accounts.every(a => a.cooldownUntil !== null &&
      (a.cooldownReason === "quota_exhausted" || (a.cooldownReason === "rate_limited" && a.cooldownUntil - now >= longRateLimitMs)))) return false;
    const states = accounts.map(a => ({ id: a.id, priority: a.priority, health: a.health, state: a.quota.state,
      cooldownUntil: a.cooldownUntil, resetAt: [...new Set(a.quota.groups.flatMap(g => g.buckets.map(b => b.resetAt)).filter(Boolean))] }));
    const reason = `${title}（${provider}/${r.modelSnapshot.model}）：${transportFailures.get(error.reason)}，本轮已重试 ${retries} 次。` +
      "同渠道没有可用账号；未擅自更换模型，请检查账号或手动调整模型。";
    store.failRun(r.id, error.reason, { kind: "run_failed", severity: "error", escalatedTo: "owner",
      detail: { reason, role: title, channel: provider, model: r.modelSnapshot.model, retries,
        allAccountsExhausted: true, accountStates: JSON.stringify(states) } });
    return true;
  }
  return {
    session(binding: RunBinding) {
      retryBoundary = adapterRetried = false;
      priorTools = new Set(executed);
      let excluded: ReadonlySet<string> = tried;
      if (pinnedRetry) {
        const pin = pinnedRetry;
        pinnedRetry = undefined;
        const accounts = runtime.view().accounts.filter(a => a.channel === provider);
        if (!accounts.some(a => a.profileRef === pin.accountScope && a.generation === pin.accountGeneration))
          throw new RuntimeError("account_switching", "busy");
        excluded = new Set([...tried, ...accounts.filter(a => a.profileRef !== pin.accountScope).map(a => a.profileRef)]);
      }
      const session = runtime.createRunSession(binding, excluded, skipped, sameRetries);
      const route = session.context.modelRoute, sent = route.sent;
      transport = route.transport;
      if (original && (sent.provider !== original.provider || sent.model !== original.model ||
        sent.thinking !== original.thinking || sent.fast !== original.fast)) {
        session.abort();
        throw lastFailure ?? new RuntimeError("unexpected_model", "stale_version");
      }
      original ??= sent;
      return session;
    },
    hasBackupAccount: backup,
    markRetryBoundary() { retryBoundary = true; },
    recordRetry() { adapterRetried = true; retries++; },
    recordDelta(text: string) { if (text) emitted = true; },
    continuation(brief: Pick<SessionInput, "system" | "prompt" | "resumePrompt" | "images"> & DialogPromptLayout,
      tools: SessionInput["tools"], summary: string) {
      if (!tried.size) return brief;
      const { turnPrompt: _warmPrompt, ...cold } = brief;
      if (!priorTools.size) return cold;
      const { system, prompt } = cold;
      // Never transplant a native thread or raw tool output into another account. Preserve only the
      // same redacted action summary already suitable for chat history plus the original assignment.
      const note = "同模型备用账号已接手。保留已有进展，不得重放工具。请先核查，再继续交付。" + summary;
      const budget = transport === "antigravity" ? AGY_MAX_CHARS - system.length - 1 - toolSchemaChars(tools) : 262_144;
      const suffix = "\n\n" + note;
      return { ...cold, prompt: prompt.length + suffix.length <= budget ? prompt + suffix : prompt };
    },
    async invoke(name: string, args: Obj, call: () => Promise<ToolReply>): Promise<ToolReply> {
      const key = actionKey(name, args);
      // A fresh native session cannot prove equivalent external commands are distinct. Only new reads
      // and as-yet unused ledger delivery operations can continue after a handoff.
      if (priorTools.size && (priorTools.has(key) || (!continuationReads.has(name) && !deliveryTools.has(name)))) return { value: {
        ok: false, error: "已切换同模型备用账号。不要重放已调用工具；请依据已保留的进展继续核查或交付。", recoverable: true,
      } };
      executed.add(key);
      return call();
    },
    async retry(error: unknown, route: ModelRouteSnapshot, live: boolean, signal?: AbortSignal) {
      if (!(error instanceof RuntimeError) || !live || signal?.aborted) return false;
      const { code, reason } = error;
      const limited = hardLimit(reason) || reason === "rate_limited", transient = isTransientFailure(reason);
      const candidate = (limited || transient || code === "login_required" || code === "unauthorized") && backup(route);
      // CLI provider failures can hand off after tools only with the existing no-replay gateway restrictions.
      const provenBoundary = retryBoundary || (isCliKind(route.transport) && (limited || reason === "upstream_unavailable"));
      const canTry = !emitted && (!executed.size || provenBoundary);
      const ms = backoffs[sameRetries];
      // HTTP adapters already have their own bounded retry loop. Do not stack a second loop on it.
      if (canTry && !candidate && transient && !executed.size && !adapterRetried && ms !== undefined) {
        await delay(Number.isFinite(ms) ? Math.max(0, ms) : defaultBackoff[sameRetries], undefined, { signal });
        pinnedRetry = route;
        sameRetries++; retries++;
        return true;
      }
      if (reason === "account_ineligible" || code === "login_required") {
        if (isCliKind(route.transport)) runtime.markAccountFailure(provider, route.accountScope,
          reason === "account_ineligible" ? reason : "login_required");
      } else if (limited || transient) {
        const cooldown = reason === "quota_exhausted" || reason === "rate_limited" ? reason : "upstream_unavailable";
        runtime.markCooldown(provider, route.accountScope, cooldown, error.retryAfterMs, route.accountGeneration);
      }
      if (limited || transient) {
        if (!lastFailure || failureRank(lastFailure.reason) < failureRank(reason)) lastFailure = error;
      }
      if (!canTry || !candidate) return false;
      tried.add(route.accountScope);
      skipped.push(route.accountId!);
      retries++;
      return true;
    },
    failure(error: unknown) {
      return error instanceof RuntimeError && (transportFailures.has(error.reason) ||
        error.code === "login_required" || error.code === "unauthorized") ? lastFailure ?? error : error;
    },
    escalateApiFailure,
    settleCapacityFailure(store: CompanyStore, title: string, error: unknown) {
      if (escalateApiFailure(store, title, error)) return true;
      if (!r.missionId || !(error instanceof RuntimeError) || !hardLimit(error.reason)) return false;
      // A single account's hard limit is not a transient retry, nor an owner decision about the whole channel.
      store.failRun(r.id, error.reason, { kind: "run_failed", severity: "error", escalatedTo: "executive",
        detail: { reason: transportFailures.get(error.reason)!, allAccountsExhausted: false, retries } });
      return true;
    },
  };
}

export async function auditedProjectTool(store: CompanyStore, r: Run, name: string, call: () => Promise<ToolReply>) {
  if (!r.missionId || !restartAudited.has(name)) return call();
  store.beginRecoveryEffect(r.id, name);
  try { return await call(); }
  finally {
    // A synchronous return or exception is known. If the app exits mid-operation no closing
    // marker exists, so the recovery ledger still requires the owner to verify it.
    if (store.getRun(r.id).state === "running") store.finishRecoveryEffect(r.id, name);
  }
}

export function incidentInbox(tree: MissionTree, r: Run): IncidentRecord[] {
  const target = r.target;
  if (target.kind === "chat") return [];
  return tree.incidents.filter(i => i.state !== "resolved" && i.escalatedTo !== "owner" && i.supervisorRoleId === r.roleId &&
    (target.kind === "mission" || tree.tasks.some(t => t.id === i.taskId && t.parentTaskId === target.taskId)));
}

function covered(children: readonly Task[], criteria: readonly string[]) {
  if (!children.length) return true;
  if (!children.every(c => c.state === "passed" || c.state === "cancelled")) return false;
  const passed = children.filter(c => c.state === "passed");
  const ids = new Set(passed.flatMap(c => c.criteriaIds));
  return passed.length > 0 && criteria.every(id => ids.has(id));
}

export function blockedTaskIds(store: CompanyStore, tree: MissionTree): ReadonlySet<TaskId> {
  const blocked = new Set<TaskId>(tree.pendingHeadDecisions?.map(d => d.taskId));
  const last = new Map<TaskId, Run>();
  for (const run of tree.runs) if (run.target.kind === "task") {
    const id = run.target.taskId;
    last.set(id, run);
    if (run.pendingUnknownEffects.length) blocked.add(id);
  }
  for (const task of tree.tasks) {
    const run = last.get(task.id);
    // A queued head can be woken by an incident or a retry, but must not bypass a same-revision fuse.
    if ((task.depth === 2 || (task.depth === 1 && task.state === "queued")) &&
        run?.missionEpoch === tree.root.epoch && run.targetRev === task.rev && store.isRunCircuitOpen(run.id)) blocked.add(task.id);
  }
  return blocked;
}

/** Work wakeups use durable edges; supervision also consumes each newly routed incident once. */
export function ready(tree: MissionTree, pending: ReadonlySet<IncidentId>,
  options?: { unmergedTaskIds?: ReadonlySet<TaskId>; canRetryClosure?: boolean; blockedTaskIds?: ReadonlySet<TaskId>; supersededTaskIds?: ReadonlySet<TaskId> }): RunInput[] {
  const { root, runs, dependencies } = tree;
  const tasks = tree.tasks.filter(t => !options?.supersededTaskIds?.has(t.id));
  if (root.controlState !== "active") return [];
  const current = runs.filter(r => r.missionEpoch === root.epoch);
  const busy = current.filter(r => ["queued", "running", "waiting_approval", "draining"].includes(r.state));
  const byId = new Map(tasks.map(t => [t.id, t]));
  const outstanding = tree.incidents.filter(i => pending.has(i.id));
  const dependenciesReady = (id: TaskId) =>
    dependencies.every(d => d.dependent !== id ||
      (byId.get(d.prerequisite)?.state === "passed" && !options?.unmergedTaskIds?.has(d.prerequisite)));
  const occupied = (id: TaskId) => busy.some(r => r.target.kind === "task" && r.target.taskId === id);
  const executiveBusy = busy.some(r => r.target.kind === "mission");
  const hasSupplement = (id: TaskId) => tree.supplements !== undefined &&
    (tree.supplements.consumedByTarget[id] ?? 0) < tree.supplements.latestCursor;
  const runnable = (item: Task) => (item.state === "queued" || item.state === "returned") &&
    !options?.blockedTaskIds?.has(item.id) && !occupied(item.id) && dependenciesReady(item.id);
  const all: RunInput[] = [];
  const queue = (t: Task) => all.push({ kind: "task", taskId: t.id, expectedEpoch: root.epoch, expectedRev: t.rev });
  const departments = tasks.filter(t => t.depth === 1);
  for (const head of departments) {
    if (!["queued", "returned", "failed", "running"].includes(head.state) || !dependenciesReady(head.id)) continue;
    const children = tasks.filter(t => t.parentTaskId === head.id);
    const lastHeadRun = current.findLast(r => r.target.kind === "task" && r.target.taskId === head.id && r.targetRev === head.rev);
    const checkpoint = lastHeadRun?.state === "succeeded" ? lastHeadRun.checkpoint : null;
    const decided = checkpoint?.kind === "owner_decision" && tree.ownerDecisions?.some(d => d.id === checkpoint.decisionId &&
      d.taskId === head.id && d.missionEpoch === root.epoch && d.targetRev === head.rev && d.outcome === "proceed");
    if (checkpoint?.kind === "owner_decision" && !decided) continue;
    const headRetryPending = head.state === "queued" && lastHeadRun?.state === "failed";
    const exception = outstanding.some(i => i.supervisorRoleId === head.effectiveOwnerRoleId &&
      i.taskId !== null && byId.get(i.taskId)?.parentTaskId === head.id);
    // A failed head still needs an explicit requeue. Supplements only wake idle supervisors.
    const headHandoffPending = lastHeadRun?.state === "succeeded" &&
      (lastHeadRun.checkpoint?.kind === "handoff" || lastHeadRun.checkpoint?.kind === "host_handoff");
    const wakeHead = runnable(head) && (decided || headRetryPending || headHandoffPending || exception || (!executiveBusy && hasSupplement(head.id)));
    if (wakeHead) queue(head);
    if (occupied(head.id) || head.state === "running") continue;
    const candidates = children.filter(runnable);
    for (const worker of candidates) queue(worker);
    if (wakeHead || exception || !runnable(head) || candidates.length || children.some(c => c.state === "running" || occupied(c.id))) continue;
    if (covered(children, head.criteriaIds) || children.some(c => c.state === "review") || !lastHeadRun) queue(head);
  }
  const executiveIncident = outstanding.some(i => i.supervisorRoleId === root.executiveRoleId);
  const lastExecutive = current.findLast(r => r.target.kind === "mission");
  const unacknowledgedClosureIncident = lastExecutive?.state === "failed" && lastExecutive.targetRev === root.rev &&
    tree.incidents.some(i => i.runId === lastExecutive.id && i.state !== "resolved" && i.state !== "acknowledged");
  const unresolvedOwner = tree.incidents.some(i => i.state !== "resolved" && i.escalatedTo === "owner");
  // An unresolved failure still needs attention. Once a transport failure is resolved (or the
  // project advances to a new revision), it must not permanently block final review in this epoch.
  const executiveBlocked = options?.canRetryClosure !== true &&
    lastExecutive?.state === "failed" && lastExecutive.targetRev === root.rev &&
    (!transportFailures.has(lastExecutive.failureKey ?? "") || !tree.incidents.some(i =>
      i.runId === lastExecutive.id && i.state === "resolved" && i.escalatedTo === "owner"));
  const normalReview = !tree.pendingHeadDecisions?.length && !all.length && !busy.length && !unresolvedOwner &&
    (covered(departments, root.acceptance.map(c => c.id)) || departments.some(t => t.state === "review"));
  if (!executiveBlocked && !unacknowledgedClosureIncident && !unresolvedOwner && !executiveBusy && (executiveIncident || normalReview)) {
    all.push({ kind: "mission", missionId: root.id, expectedEpoch: root.epoch, expectedRev: root.rev });
  }
  return all;
}
