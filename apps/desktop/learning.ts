import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { ApprovalCard, LearningCommand, LearningReplies, MemorySearch, RunId } from "../../packages/contracts/src/index.ts";
import { learningPolicy, recall, type SemanticAdapter } from "../../packages/learning/src/index.ts";
import type { Writer } from "../../packages/platform/src/index.ts";
import type { ToolKit } from "../../packages/tools/src/index.ts";
import { createEvolutionEffects, reflectProposals } from "./evolution-reflect.ts";

export type LearningOptions = Readonly<{ writer?: Writer; kit?: ToolKit }>;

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
  const reflect = () => reflectProposals(local);
  const effects = () => effectTracker.list();
  return Object.freeze({ brief, search, execute, observeExpiry, reflect, effects });
}
