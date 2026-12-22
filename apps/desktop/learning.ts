import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { ApprovalCard, LearningCommand, LearningReplies, MemorySearch, RunId } from "../../packages/contracts/src/index.ts";
import { learningPolicy, recall, type SemanticAdapter } from "../../packages/learning/src/index.ts";
import type { Writer } from "../../packages/platform/src/index.ts";
import type { Runtime } from "../../packages/runtime/src/index.ts";
import type { ToolKit } from "../../packages/tools/src/index.ts";
import { createEvolutionEffects, reflectProposalsWithModel } from "./evolution-reflect.ts";

export type LearningOptions = Readonly<{ writer?: Writer; kit?: ToolKit; runtime?: Runtime }>;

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
  async function search(request: MemorySearch, signal?: AbortSignal, options?: Readonly<{ localOnly?: boolean }>) {
    if (request.runId !== undefined) permanent(request.runId);
    const plan = local.plan(request);
    const allowSemantic = !options?.localOnly || Boolean(semantic?.isLocal?.());
    const hits = semantic && allowSemantic && learningPolicy.publishable("检索", plan.query, [])
      ? await recall(semantic, store.instanceId, plan, signal) : [];
    // No transaction spans the adapter await. Re-derive the caller, scope, active sources and tombstones now.
    if (signal?.aborted) throw new CompanyError("unavailable", "Request ended");
    return local.search(request, hits);
  }
  function listDepartment(c: Extract<LearningCommand, { kind: "memory.department.list" }>) {
    const { departmentId, query } = c;
    if (query !== undefined && (typeof query !== "string" || query.length > 256 || query.includes("\0")))
      throw new CompanyError("bad_request", "Invalid memory query");
    if (c.limit !== undefined && (!Number.isSafeInteger(c.limit) || c.limit < 1))
      throw new CompanyError("bad_request", "Invalid memory limit");
    const limit = Math.min(100, c.limit ?? 40);
    const read = (id: NonNullable<typeof departmentId>) => query !== undefined
      ? store.searchDepartmentMemories(id, query, limit, learningPolicy) : store.listDepartmentMemories(id, limit);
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
  return Object.freeze({ brief, search, execute, observeExpiry, reflect, effects });
}
