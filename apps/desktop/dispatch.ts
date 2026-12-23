import { createHash } from "node:crypto";
import type { CompanyStore } from "../../packages/company/src/index.ts";
import { isCliKind, type IncidentId, type IncidentRecord, type MissionTree, type ModelRouteSnapshot,
  type Run, type RunInput, type Task, type TaskId } from "../../packages/contracts/src/index.ts";
import { AGY_MAX_CHARS, RuntimeError, toolSchemaChars, type RunBinding, type RunInput as SessionInput,
  type Obj, type Runtime, type ToolReply } from "../../packages/runtime/src/index.ts";

const transportFailures = new Map<string, string>([
  ["upstream_unavailable", "上游服务暂不可用（如 502/503）"], ["rate_limited", "上游限流（429）"],
  ["quota_exhausted", "上游额度耗尽"], ["transport_failed", "连接中断"], ["connection_reset", "连接被重置"],
  ["request_timeout", "请求超时"], ["socket_timeout", "连接超时"], ["incomplete_stream", "上游未完成返回"],
]);
const retryOnce = new Set(["cli_closed", "acp_incomplete", "empty_response"]);
const restartAudited = new Set(["task.git_diff", "task.git_merge", "task.git_rollback"]);
const continuationReads = new Set([
  "department.view", "artifact.read", "task.inspect", "pi.read", "pi.find", "pi.grep", "pi.ls",
  "workspace.list", "workspace.read", "workspace.diff", "text.count", "pi.team.status", "pi.runtime.status", "pi.diagnostics.recent",
]);
const deliveryTools = new Set(["artifact.submit", "artifact.revise", "task.report", "mission.complete"]);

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
export function attemptFailover(runtime: Runtime, r: Run, needsTools: boolean) {
  const provider = r.modelSnapshot.provider;
  const tried = new Set<string>(), skipped: string[] = [], executed = new Set<string>();
  const maxAccounts = Math.min(16, runtime.accountCount(provider));
  let emitted = false, retryBoundary = false, sameRetries = 0, retries = 0;
  let priorTools: ReadonlySet<string> = new Set(), original: ModelRouteSnapshot["sent"] | undefined;
  let transport: string | undefined;
  let lastFailure: RuntimeError | undefined;
  const backup = (route: ModelRouteSnapshot) => tried.size + 1 < maxAccounts && !!route.accountId &&
    runtime.autoFailover(provider, route.accountGeneration) &&
    runtime.hasCandidate(r.modelSnapshot, new Set([...tried, route.accountScope]), needsTools);
  return {
    session(binding: RunBinding) {
      retryBoundary = false;
      priorTools = new Set(executed);
      const session = runtime.createRunSession(binding, tried, skipped, sameRetries);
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
    recordRetry() { retries++; },
    recordDelta(text: string) { if (text) emitted = true; },
    continuation(brief: Pick<SessionInput, "system" | "prompt" | "resumePrompt" | "images">,
      tools: SessionInput["tools"], summary: string) {
      if (!priorTools.size) return brief;
      const { system, prompt, images } = brief;
      // Never transplant a native thread or raw tool output into another account. Preserve only the
      // same redacted action summary already suitable for chat history plus the original assignment.
      const note = "同模型备用账号已接手。保留已有进展，不得重放工具。请先核查，再继续交付。" + summary;
      const budget = transport === "antigravity" ? AGY_MAX_CHARS - system.length - 1 - toolSchemaChars(tools) : 262_144;
      const suffix = "\n\n" + note;
      return { system, prompt: prompt.length + suffix.length <= budget ? prompt + suffix : prompt,
        ...(images ? { images } : {}) };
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
    retry(error: unknown, route: ModelRouteSnapshot, live: boolean) {
      if (!(error instanceof RuntimeError)) return false;
      const { code, reason } = error;
      const quota = code === "quota_exhausted" || code === "rate_limited";
      const transient = retryOnce.has(reason) || transportFailures.has(reason);
      const canTry = live && !emitted;
      if (canTry && retryOnce.has(reason) && !executed.size && sameRetries < 1 && !backup(route)) {
        sameRetries++; retries++;
        return true;
      }
      if (quota || transient) {
        runtime.markCooldown(provider, route.accountScope, quota ? code : "upstream_unavailable", error.retryAfterMs);
        if (!lastFailure || (lastFailure.code !== "quota_exhausted" && quota)) lastFailure = error;
      }
      // CLI adapters report terminal provider errors, not an HTTP dialog checkpoint. After host calls
      // we only transfer on a classified provider failure, never on ambiguous disconnection/auth failure.
      const provenBoundary = retryBoundary || (isCliKind(route.transport) &&
        (quota || reason === "upstream_unavailable"));
      if (!canTry || (executed.size && !provenBoundary) ||
        !(quota || transient || code === "login_required" || code === "unauthorized") || !backup(route)) return false;
      tried.add(route.accountScope);
      skipped.push(route.accountId!);
      retries++;
      return true;
    },
    failure(error: unknown) {
      return error instanceof RuntimeError && (transportFailures.has(error.reason) || retryOnce.has(error.reason) ||
        error.code === "login_required" || error.code === "unauthorized") ? lastFailure ?? error : error;
    },
    escalateApiFailure(store: CompanyStore, title: string, error: unknown) {
      if (!r.missionId || !(error instanceof RuntimeError) || !transportFailures.has(error.reason)) return false;
      const view = runtime.view(), channel = view.channels.find(c => c.id === provider);
      const limited = error.code === "quota_exhausted" || error.code === "rate_limited";
      if (!channel || (!limited && isCliKind(channel.kind))) return false;
      const accounts = limited ? view.accounts.filter(a => a.channel === provider).map(a => ({
        id: a.id, priority: a.priority, health: a.health, state: a.quota.state, cooldownUntil: a.cooldownUntil,
        resetAt: [...new Set(a.quota.groups.flatMap(g => g.buckets.map(b => b.resetAt)).filter(Boolean))],
      })) : [];
      const summary = accounts.map(a => {
        const timing = a.cooldownUntil ? `，冷却至 ${new Date(a.cooldownUntil).toISOString()}` : "";
        const reset = a.resetAt.length ? `，供应商重置 ${a.resetAt.join("、")}` : "";
        return `${a.id}：${a.health}/${a.state}${timing}${reset}`;
      }).join("；");
      const reason = `${title}（${provider}/${r.modelSnapshot.model}）：${transportFailures.get(error.reason)}，本轮已重试 ${retries} 次。` +
        (summary ? `同渠道账号：${summary}。` : "") + "未擅自更换模型，请检查中转站或手动重试/调整模型。";
      store.failRun(r.id, error.reason, { kind: "run_failed", severity: "error", escalatedTo: "owner",
        detail: { reason, role: title, channel: provider, model: r.modelSnapshot.model, retries,
          ...(accounts.length ? { accountStates: JSON.stringify(accounts) } : {}) } });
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
  const blocked = new Set<TaskId>();
  const last = new Map<TaskId, Run>();
  for (const run of tree.runs) if (run.target.kind === "task") {
    const id = run.target.taskId;
    last.set(id, run);
    if (run.pendingUnknownEffects.length) blocked.add(id);
  }
  for (const task of tree.tasks) {
    const run = last.get(task.id);
    // Leave the existing mission/head breaker handling in place. A worker fuse must not block other branches.
    if (task.depth === 2 && run?.missionEpoch === tree.root.epoch && run.targetRev === task.rev &&
        store.isRunCircuitOpen(run.id)) blocked.add(task.id);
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
    const exception = outstanding.some(i => i.supervisorRoleId === head.effectiveOwnerRoleId &&
      i.taskId !== null && byId.get(i.taskId)?.parentTaskId === head.id);
    // Supplements wake idle supervisors, never a specialist or a head who has already handed in work.
    // Keep normal child edges running and do not interrupt an executive already in final review.
    const wakeHead = runnable(head) && (exception || (!executiveBusy && hasSupplement(head.id)));
    if (wakeHead) queue(head);
    if (occupied(head.id) || head.state === "running") continue;
    const candidates = children.filter(runnable);
    for (const worker of candidates) queue(worker);
    if (wakeHead || exception || !runnable(head) || candidates.length || children.some(c => c.state === "running" || occupied(c.id))) continue;
    const freshRev = !current.some(r => r.target.kind === "task" && r.target.taskId === head.id && r.targetRev === head.rev);
    if (covered(children, head.criteriaIds) || children.some(c => c.state === "review") || freshRev) queue(head);
  }
  const executiveIncident = outstanding.some(i => i.supervisorRoleId === root.executiveRoleId);
  const lastExecutive = current.findLast(r => r.target.kind === "mission");
  const unresolvedOwner = tree.incidents.some(i => i.state !== "resolved" && i.escalatedTo === "owner");
  // An unresolved failure still needs attention. Once a transport failure is resolved (or the
  // project advances to a new revision), it must not permanently block final review in this epoch.
  const executiveBlocked = options?.canRetryClosure !== true &&
    lastExecutive?.state === "failed" && lastExecutive.targetRev === root.rev &&
    (!transportFailures.has(lastExecutive.failureKey ?? "") || !tree.incidents.some(i =>
      i.runId === lastExecutive.id && i.state === "resolved" && i.escalatedTo === "owner"));
  const normalReview = !all.length && !busy.length && !unresolvedOwner &&
    (covered(departments, root.acceptance.map(c => c.id)) || departments.some(t => t.state === "review"));
  if (!executiveBlocked && !unresolvedOwner && !executiveBusy && (executiveIncident || normalReview)) {
    all.push({ kind: "mission", missionId: root.id, expectedEpoch: root.epoch, expectedRev: root.rev });
  }
  return all;
}
