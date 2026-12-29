import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import { normalizeMemoryText, type ApprovalCard, type DepartmentId, type DepartmentMemoryView, type LearningCommand,
  type LearningReplies, type MemorySearch, type RecallPlan, type RunId } from "../../packages/contracts/src/index.ts";
import { normalizedDigest } from "../../packages/company/src/memory-query.ts";
import { departmentDocumentVersion } from "../../packages/learning/src/hindsight-adapter.ts";
import { departmentSemanticNamespace, learningPolicy, recall, semanticNamespace, type SemanticAdapter,
  type SemanticObservation } from "../../packages/learning/src/index.ts";
import type { Writer } from "../../packages/platform/src/index.ts";
import type { Runtime } from "../../packages/runtime/src/index.ts";
import type { ToolKit } from "../../packages/tools/src/index.ts";
import { createEvolutionEffects, reflectProposalsWithModel } from "./evolution-reflect.ts";
import { redactTraceText } from "./tool-trace.ts";

export type LearningOptions = Readonly<{ writer?: Writer; kit?: ToolKit; runtime?: Runtime }>;
type SemanticOptions = Readonly<{ localOnly?: boolean }>;
type RunSearch = MemorySearch & { runId: RunId };

async function bounded<T>(parent: AbortSignal | undefined, ms: number, fallback: T, invoke: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const timeout = AbortSignal.timeout(ms), signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  if (signal.aborted) return fallback;
  let stop = () => {};
  try {
    const expired = new Promise<T>(resolve => {
      stop = () => resolve(fallback);
      signal.addEventListener("abort", stop, { once: true });
    });
    const value = await Promise.race([expired, invoke(signal)]);
    return signal.aborted ? fallback : value;
  } catch { return fallback; }
  finally { signal.removeEventListener("abort", stop); }
}

/** Only the authenticated owner and the host's own prompt builder can reach these operations. */
export function createLearning(store: CompanyStore, semantic?: SemanticAdapter, options: LearningOptions = {}) {
  const local = store.learning(learningPolicy);
  const effectTracker = createEvolutionEffects(options.writer, local, options.kit);

  // At most one unreferenced timer per explicitly started host. Dormant stores and imports start nothing.
  let watching = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    if (!watching) return;
    clearTimeout(timer);
    const remaining = local.nextExpiry();
    if (remaining !== null) timer = setTimeout(() => {
      try { schedule(); }
      catch { /* A failed transaction cannot grant a hit. Rechecked on every read, write and startup. */ }
    }, Math.min(remaining, 2_147_000_000)).unref();
  }
  function observeExpiry() {
    watching = true;
    schedule();
    return () => { watching = false; clearTimeout(timer); };
  }

  function permanent(runId: RunId) {
    const { target, missionId } = store.getRun(runId);
    if ((target.kind === "chat" && store.getMessage(target.messageId).ephemeral) ||
      (missionId && store.getMessage(store.getMission(missionId).sourceMessageId).ephemeral))
      throw new CompanyError("denied", "No persistent context for this turn");
  }
  function brief(runId: RunId) {
    permanent(runId);
    return local.brief(runId);
  }
  function canQuery(query: string, options?: SemanticOptions) {
    const localAdapter = semantic?.isLocal?.() === true;
    return !!normalizeMemoryText(query) && (!options?.localOnly || localAdapter) &&
      (localAdapter ? learningPolicy.safeMemory("检索", query) : learningPolicy.publishable("检索", query, []));
  }
  async function search(request: MemorySearch, signal?: AbortSignal, options?: SemanticOptions) {
    if (request.runId !== undefined) permanent(request.runId);
    const plan = local.plan(request);
    const hits = semantic && canQuery(plan.query, options)
      ? await recall(semantic, store.instanceId, plan, signal) : [];
    // No transaction spans the adapter await. Re-derive the caller, scope, active sources and tombstones now.
    if (signal?.aborted) throw new CompanyError("unavailable", "Request ended");
    return local.search(request, hits);
  }
  function departmentFor(runId: RunId, requested?: DepartmentId) {
    const own = store.departmentMemoryScope(runId);
    if (requested !== undefined && requested !== own && store.getRoleVersion(store.getRun(runId).roleVersionId).kind !== "executive")
      throw new CompanyError("denied", "不能检索其他小组的记忆");
    const id = requested ?? own;
    if (id && store.getDepartment(id).lifecycle === "active") return id;
    if (requested !== undefined) throw new CompanyError("denied", "只允许检索在岗小组的记忆");
    return null;
  }
  const groupBank = (plan: RecallPlan, group: DepartmentId) => departmentSemanticNamespace(store.instanceId, plan.companyId, group);
  async function searchDepartment(request: RunSearch, signal?: AbortSignal, options?: SemanticOptions, requested?: DepartmentId) {
    const group = departmentFor(request.runId, requested);
    if (!group || request.layer !== undefined) return [];
    const plan = local.plan(request), { query, limit } = plan;
    const hits = semantic && canQuery(query, options) ? await bounded(signal, semantic.isLocal?.() === true ? 2400 : 800, [], signal =>
      semantic.recall({ namespace: groupBank(plan, group), query, limit, signal })) : [];
    signal?.throwIfAborted();
    if (departmentFor(request.runId, requested) !== group) return [];
    const checked = new Map<string, DepartmentMemoryView>();
    for (const hit of Array.isArray(hits) ? hits.slice(0, limit) : []) {
      try {
        const row = store.getDepartmentMemory(group, hit.sourceMemoryId, learningPolicy);
        if (row?.enabled && departmentDocumentVersion(row) === hit.version && normalizedDigest(row.content) === hit.normalizedDigest)
          checked.set(row.id, row);
      } catch { /* Stale or invalid rank hints never become results. */ }
    }
    for (const row of store.searchDepartmentMemories(group, query, limit, learningPolicy)) checked.set(row.id, row);
    return [...checked.values()].slice(0, limit);
  }
  function namespaces(plan: RecallPlan, group: DepartmentId | null) {
    return [...plan.layers.map(layer => semanticNamespace(store.instanceId, plan, layer)), ...(group ? [groupBank(plan, group)] : [])];
  }
  function derivedText(plan: RecallPlan, group: DepartmentId | null, text: string, max: number) {
    if (!learningPolicy.safeText(text) || local.withdrawnText(plan, group, text)) return "";
    return redactTraceText(text).trim().slice(0, max);
  }
  async function recallObservations(request: RunSearch, signal?: AbortSignal, options?: SemanticOptions): Promise<readonly SemanticObservation[]> {
    const group = departmentFor(request.runId), plan = local.plan(request);
    if (!semantic?.recallObservations || !canQuery(plan.query, options)) return [];
    const hits = await bounded(signal, semantic.isLocal?.() === true ? 2400 : 1100, [], signal => semantic.recallObservations!({
      query: plan.query, namespaces: namespaces(plan, group), limit: 3, signal,
    }));
    if (signal?.aborted || departmentFor(request.runId) !== group) return [];
    const live = local.plan(request);
    return hits.slice(0, 3).flatMap(hit => {
      if (hit.layer === "department" ? !group || hit.departmentId !== group : !live.layers.includes(hit.layer)) return [];
      const text = derivedText(live, group, hit.text, 260);
      return text ? [{ ...hit, text }] : [];
    });
  }
  async function reflectMemory(request: RunSearch, requested?: DepartmentId, signal?: AbortSignal, options?: SemanticOptions) {
    const group = departmentFor(request.runId, requested);
    const sharedPlan = () => {
      const plan = local.plan(request);
      return { ...plan, layers: plan.layers.filter(layer => layer !== "private") };
    };
    const plan = sharedPlan();
    if (!semantic?.reflect || !canQuery(plan.query, options)) return null;
    const result = await bounded(signal, 45_000, null, signal => semantic.reflect!({
      query: plan.query, namespaces: namespaces(plan, group), budget: "low", maxTokens: 1024, signal,
    }));
    if (!result || signal?.aborted || departmentFor(request.runId, requested) !== group) return null;
    const text = derivedText(sharedPlan(), group, result.text, 4096);
    return text ? { ...result, text } : null;
  }
  function listDepartment(c: Extract<LearningCommand, { kind: "memory.department.list" }>) {
    const { departmentId, query } = c;
    if (query !== undefined && (typeof query !== "string" || query.length > 256 || query.includes("\0")))
      throw new CompanyError("bad_request", "Invalid memory query");
    if (c.limit !== undefined && (!Number.isSafeInteger(c.limit) || c.limit < 1))
      throw new CompanyError("bad_request", "Invalid memory limit");
    const limit = Math.min(100, c.limit ?? 40);
    if (c.includeDisabled !== undefined && typeof c.includeDisabled !== "boolean")
      throw new CompanyError("bad_request", "Invalid disabled-memory filter");
    const read = (id: DepartmentId) => query !== undefined
      ? store.searchDepartmentMemories(id, query, limit, learningPolicy, c.includeDisabled)
      : store.listDepartmentMemories(id, limit, c.includeDisabled);
    if (departmentId !== undefined) return read(departmentId);
    return store.listActiveDepartmentIds().flatMap(read).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
  }
  async function execute(c: LearningCommand, invalidate: (card: ApprovalCard) => void, signal?: AbortSignal):
    Promise<LearningReplies[LearningCommand["kind"]]> {
    switch (c.kind) {
      case "rule.list": return local.rules();
      case "rule.put": case "rule.toggle": case "rule.revoke": {
        const result = local.changeRule(c);
        for (const card of result.invalidated) invalidate(card);
        return result.book;
      }
      case "memory.search": return search(c, signal);
      case "memory.promote": return local.promote(c);
      case "memory.department.list": return listDepartment(c);
      case "memory.department.toggle": return store.toggleDepartmentMemory(c.departmentId, c.id, c.enabled, learningPolicy);
      case "memory.department.revoke": return store.revokeDepartmentMemory(c.departmentId, c.id);
      case "evolution.list": return local.proposals();
      case "evolution.propose": return local.propose(c.clientId, c.proposal);
      case "evolution.verify": case "evolution.trial": case "evolution.adopt":
      case "evolution.revert": case "evolution.dismiss": {
        const record = local.transition(c);
        if (c.kind === "evolution.adopt") effectTracker.onAdopt(record, invalidate);
        if (c.kind === "evolution.revert") effectTracker.onRevert(record, invalidate);
        if (c.kind === "evolution.trial" || c.kind === "evolution.revert" || c.kind === "evolution.adopt") schedule();
        return record;
      }
    }
  }
  const reflect = (signal?: AbortSignal) => reflectProposalsWithModel(local, {
    store, ...(options.runtime ? { runtime: options.runtime } : {}), ...(signal ? { signal } : {}),
  });
  const effects = () => effectTracker.list();
  return Object.freeze({ brief, search, searchDepartment, recallObservations, reflectMemory, execute, observeExpiry, reflect, effects });
}
