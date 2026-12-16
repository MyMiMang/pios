import type { EvidenceSummary, LearningCheck, ReplayResult } from "../../contracts/src/index.ts";

const checks = Object.freeze({
  sources: "列明事实依据，逐条核实出处",
  format: "按指定的结构和格式逐项核对",
  criteria: "对照原始验收项逐一检查缺漏",
  numbers: "复算数字并交叉核对单位与合计",
  review: "交付前对照退回意见独立复核",
  execution: "先核对执行前提，分步记录失败点，不自动重试",
  reconcile: "先取得真实执行结果，无法确认时交由本人核实",
  revision: "逐项对照前后版差异，核对修改要求",
} satisfies Record<LearningCheck, string>);

export function knownCheck(value: unknown): value is LearningCheck {
  return typeof value === "string" && Object.hasOwn(checks, value);
}
export function describe(check: LearningCheck) { return checks[check]; }

/** Measure deterministic coverage, not an LLM's prediction of future success. One case can need several checks. */
export function replay(next: readonly LearningCheck[], prior: readonly LearningCheck[],
  facts: readonly EvidenceSummary[]): ReplayResult {
  if (!facts.length || facts.some(f => !f.checks.length || !f.checks.every(knownCheck)))
    throw Error("Missing replay cases");
  const cases = facts.map(f => ({ id: f.id, missing: f.checks.filter(c => !next.includes(c)) }));
  const counterexamples = cases.filter(c => c.missing.length).map(c => c.id);
  const total = cases.length;
  const passed = total - counterexamples.length;
  const baseline = facts.filter(f => f.checks.every(c => prior.includes(c))).length / total;
  return { metric: "case_check_coverage", baseline, total, passed, passRate: passed / total, counterexamples, cases };
}
