import type {
  DepartmentId, LearningPolicy, MemorySearch, ProposalInput, ProposalStep, PromotionInput, RecallHit, RecallPlan, RuleChange, RunId, TaskId,
} from "../../contracts/src/index.ts";
import { expireDue } from "./approvals.ts";
import { departmentIndexStamp, indexDepartmentEntries } from "./department-memory.ts";
import { listProposals, propose, transition } from "./evolution.ts";
import { find, read, requireThat, write, type Ledger } from "./ledger.ts";
import { captureReview, changeRule, promote } from "./memory.ts";
import { indexEntries, localSearch, recallPlan, ruleBook, withdrawnText } from "./memory-query.ts";
import { expireTrials, learningBrief, nextExpiry } from "./trials.ts";

/** Bind only deterministic policy functions. No IO-capable plugin and no SQL handle leave this layer. */
export function learningLedger(l: Ledger, policy: LearningPolicy) {
  function ready() {
    requireThat(l.db.isOpen && !l.db.isTransaction, "Closed or reentrant ledger");
    expireDue(l);
    expireTrials(l);
  }
  const query = <T>(fn: () => T) => { ready(); return read(l, fn); };
  const apply = <T>(fn: () => T) => { ready(); return write(l, fn); };
  return Object.freeze({
    nextExpiry: () => nextExpiry(l),
    indexEntries: () => read(l, () => indexEntries(l, policy)),
    indexDepartmentEntries: () => read(l, () => indexDepartmentEntries(l, policy)),
    departmentIndexStamp: () => read(l, () => departmentIndexStamp(l)),
    indexChanged: (after: number) => read(l, () => {
      const cursor = Number(find(l, "SELECT MAX(seq) AS high FROM events")?.high ?? 0);
      const changed = cursor > after && !!find(l,
        "SELECT 1 FROM events WHERE seq>? AND entity_type='memory' LIMIT 1", after);
      return { cursor, changed };
    }),
    rules: () => query(() => ruleBook(l)),
    changeRule: (change: RuleChange) => apply(() => changeRule(l, change, policy)),
    plan: (request: MemorySearch) => query(() => recallPlan(l, request)),
    withdrawnText: (plan: RecallPlan, departmentId: DepartmentId | null, text: string): boolean =>
      read(l, () => withdrawnText(l, plan, departmentId, text)),
    search: (request: MemorySearch, hits: readonly RecallHit[] = []) => query(() => localSearch(l, request, hits, policy)),
    captureReview: (runId: RunId, taskId: TaskId, rev: number) => apply(() => captureReview(l, runId, taskId, rev)),
    promote: (data: PromotionInput) => apply(() => promote(l, data, policy)),
    proposals: () => query(() => listProposals(l, policy)),
    propose: (clientId: string, data: ProposalInput) => apply(() => propose(l, clientId, data, policy)),
    transition: (step: ProposalStep) => apply(() => transition(l, step, policy)),
    brief: (runId: RunId) => apply(() => learningBrief(l, runId, policy)),
  });
}
