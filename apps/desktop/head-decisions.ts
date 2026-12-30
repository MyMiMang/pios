import { randomUUID } from "node:crypto";
import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CompanyError, type CompanyStore, type Disposition } from "../../packages/company/src/index.ts";
import type { HeadDecisionOption, HeadDecisionRecord, Run } from "../../packages/contracts/src/index.ts";
import { assertWriter, verifyChain, type Writer } from "../../packages/platform/src/index.ts";
import { privateDirectory } from "../../packages/platform/src/root.ts";
import { syncPointer } from "../../packages/platform/src/managed-install.ts";
import { redactToolText } from "../../packages/runtime/src/index.ts";

function check(value: unknown): asserts value {
  if (!value) throw new CompanyError("bad_request", "请提供有效的问题、事实依据和候选方案。");
}
function clean(value: unknown, limit: number) {
  check(typeof value === "string" && value.trim() && value.length <= limit && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));
  return value.trim();
}
function option(raw: unknown): HeadDecisionOption {
  check(raw && typeof raw === "object" && Object.getPrototypeOf(raw) === Object.prototype &&
    Object.keys(raw).every(k => ["id", "label", "description", "recommended"].includes(k)));
  const { id, label, description, recommended } = raw as Record<string, unknown>;
  check(recommended === undefined || typeof recommended === "boolean");
  return { id: clean(id, 80), label: clean(label, 200), ...(description === undefined ? {} : { description: clean(description, 400) }),
    ...(recommended === undefined ? {} : { recommended }) };
}
export function requestHeadDecision(store: CompanyStore, run: Run, args: Record<string, unknown>, conclusions: readonly string[] = []): Disposition {
  if (run.target.kind !== "task" || !run.missionId || store.getTask(run.target.taskId).depth !== 1)
    throw new CompanyError("denied", "仅项目组长可请老板拍板");
  const tree = store.getMissionTree(run.missionId), taskId = run.target.taskId;
  if (tree.unresolvedEffects.length || tree.runs.some(r => r.pendingUnknownEffects.length) ||
      tree.tasks.some(t => t.parentTaskId === taskId && !["passed", "cancelled"].includes(t.state)))
    throw new CompanyError("conflict", "请先收口子任务、核实未知副作用，再请老板拍板。");
  const { kind, summary, question, proposedPlan, nextStep, options = [] } = args;
  check(kind === "plan_challenge" || kind === "direction_choice" || kind === "clarification");
  check(Array.isArray(options) && options.length <= 4);
  const choices = options.map(option);
  check(new Set(choices.map(o => o.id)).size === choices.length);
  const toolConclusions = conclusions.slice(0, 16).map(line => redactToolText(line).slice(0, 220));
  const draft = { id: randomUUID(), kind, summary: clean(summary, 1600), question: clean(question, 400), options: choices,
    proposedPlan: proposedPlan === undefined || proposedPlan === "" ? null : clean(proposedPlan, 1200), nextStep: clean(nextStep, 500), toolConclusions };
  const artifact = store.submitArtifact(run.id, { title: "组长方案与拍板依据", kind: "draft", mediaType: "application/json", content: JSON.stringify(draft) });
  store.verifyArtifact(artifact.id, { level: "checked" });
  return { type: "await_decision", decisionId: draft.id, artifactId: artifact.id, checkpoint: {
    ...(toolConclusions.join("\n").trim() ? { toolConclusions: toolConclusions.join("\n").slice(0, 1800) } : {}),
  } };
}

// Single writer, synchronous critical section. SQLite is authoritative across a crash before rename.
export function mirrorHeadDecisions(writer: Writer, store: CompanyStore, notify: (d: HeadDecisionRecord) => void) {
  const dir = join(writer.root, "run"), path = join(dir, "head-decisions.json");
  let closed = false, writing = false, previous = new Map<string, string>(), cursor = store.decisionCursor(), dirty = true;
  function sync() {
    if (closed || writing) return;
    writing = true;
    try {
      while (cursor < store.decisionCursor()) {
        const page = store.getEventsAfter(cursor, 500);
        if (page.events.some(e => e.kind.startsWith("task.decision_") || (e.missionId && previous.size && /^(mission|task)\./.test(e.kind)))) dirty = true;
        cursor = page.nextCursor;
        if (!page.hasMore) break;
      }
      if (!dirty) return;
      const decisions = store.listHeadDecisions();
      if (!decisions.length && !previous.size && !existsSync(path)) { dirty = false; return; }
      const changed = decisions.filter(d => previous.get(d.id) !== d.state);
      if (!changed.length && previous.size) { dirty = false; return; }
      assertWriter(writer); privateDirectory(dir); verifyChain(path);
      const tmp = path + "." + randomUUID() + ".tmp";
      try { syncPointer(tmp, { decisions }); renameSync(tmp, path); }
      finally { rmSync(tmp, { force: true }); }
      previous = new Map(decisions.map(d => [d.id, d.state]));
      dirty = false;
      for (const d of changed) notify(d);
    } finally { writing = false; }
  }
  sync();
  const off = store.onCommit(() => { try { sync(); } catch { dirty = true; } });
  return () => { closed = true; off(); };
}
