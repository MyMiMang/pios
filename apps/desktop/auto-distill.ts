import type { CompanyStore } from "../../packages/company/src/index.ts";
import { reviewChecks } from "../../packages/company/src/evidence.ts";
import { findMergeCandidate } from "../../packages/company/src/memory-merge.ts";
import type { ApprovalCard, DepartmentId, EvidenceSummary, LearningCheck, MissionId, RunId } from "../../packages/contracts/src/index.ts";
import { learningPolicy } from "../../packages/learning/src/index.ts";
import { saveCompanyMemory } from "./memory-tools.ts";

const lessons = {
  criteria: { title: "交付前逐项核对验收要求", content: "交稿前把每项验收要求与成品中的对应内容逐一比对；对缺项先补齐，无法满足时标明差距。" },
  numbers: { title: "发布前复算数字和单位", content: "发布数据前用同一口径复算关键数字与合计，检查单位和统计期间，并标出不能确认的数值。" },
  sources: { title: "成品提交前追溯事实来源", content: "提交成品前为关键结论和数据列出可查的依据，逐项回查与结论是否一致，明确标注未证实之处。" },
  reconcile: { title: "继续工作前核实实际结果", content: "恢复工作前先比对已记录的操作和现场结果，分清已发生、未发生与尚不清楚的部分；结果不明时不重复操作。" },
  revision: { title: "修订交付前比对新旧版本", content: "交付修订稿前比对新版和上一正式版本，核对改动点、未改动约束和最终文件，说明仍未解决的部分。" },
  format: { title: "提交前核对成品格式", content: "交稿前按约定逐项核对章节、必须字段和表格结构，并打开最终成品检查呈现是否完整。" },
  review: { title: "返工前确认待修正事项", content: "开始返工前把反馈拆成可核对的问题清单，逐项确认修正结果；交回时明确仍未解决的部分。" },
} satisfies Partial<Record<LearningCheck, { title: string; content: string }>>;
type Topic = keyof typeof lessons;
type Sample = Readonly<{ id: string; departmentId: DepartmentId | null; createdAt: number }>;
type Result = { written: number; consolidated: number };
const defect = /程序缺陷|代码缺陷|软件缺陷|框架缺陷|程序错误|状态机异常|系统故障|软件故障|integrity.error|unexpected.host.failure|software defect|program bug/iu;
const lastScan = new WeakMap<CompanyStore, number>();
const softLimit = 24;
const topic = (check: LearningCheck): check is Topic => check !== "execution";

function collectSamples(store: CompanyStore, facts: readonly EvidenceSummary[]) {
  const samples = new Map<Topic, Map<string, Sample>>();
  function add(check: Topic, sample: Sample) {
    const group = samples.get(check) ?? new Map<string, Sample>();
    group.set(sample.id, sample);
    samples.set(check, group);
  }
  const reviewedRuns = new Set<RunId>();
  const trees = new Map<MissionId, ReturnType<CompanyStore["getMissionTree"]>>();
  for (const fact of facts) {
    if (fact.kind === "run_failure") continue;
    try {
      const [, key, rev] = fact.id.split(":");
      if (fact.kind === "task_return") {
        if (!fact.missionId) continue;
        const tree = trees.get(fact.missionId) ?? store.getMissionTree(fact.missionId);
        trees.set(fact.missionId, tree);
        const review = tree.reviews.find(item => item.taskId === key && item.targetRev === Number(rev) && item.decision === "return");
        const artifact = review && tree.artifacts.find(item => item.id === review.artifactId);
        if (!review || defect.test(review.note) || !artifact || artifact.verificationLevel === "unverified" || artifact.kind !== "deliverable") continue;
        reviewedRuns.add(artifact.runId);
      }
      for (const check of fact.checks) if (topic(check)) add(check, fact);
    } catch { /* A missing or unreadable source cannot produce a lesson. */ }
  }

  const diagnoses = store.listDiagnoses(60);
  const designRuns = new Set(diagnoses.filter(record => record.category === "design").map(record => record.runId));
  const recurring = new Map<string, { check: Topic; runs: Map<RunId, Sample> }>();
  for (const record of diagnoses) {
    if (record.category !== "experience" || designRuns.has(record.runId) || reviewedRuns.has(record.runId) ||
      defect.test(record.summary) || !learningPolicy.safeText(record.summary)) continue;
    try {
      const run = store.getRun(record.runId);
      if (!["succeeded", "failed", "paused"].includes(run.state) || run.pendingUnknownEffects.length || defect.test(run.failureKey ?? "")) continue;
      if (run.target.kind === "chat" && store.getMessage(run.target.messageId).ephemeral) continue;
      if (run.missionId && store.getMessage(store.getMission(run.missionId).sourceMessageId).ephemeral) continue;
      const departmentId = run.target.kind === "task" ? store.getTask(run.target.taskId).departmentId : store.getRole(run.roleId).departmentId;
      for (const check of reviewChecks(record.summary).filter(topic)) {
        const key = `${record.signal}:${check}`;
        const group = recurring.get(key) ?? { check, runs: new Map<RunId, Sample>() };
        group.runs.set(run.id, { id: record.id, departmentId, createdAt: record.createdAt });
        recurring.set(key, group);
      }
    } catch { /* Unavailable provenance does not count. */ }
  }
  for (const { check, runs } of recurring.values()) if (runs.size >= 2) for (const sample of runs.values()) add(check, sample);
  return samples;
}

function writeLessons(store: CompanyStore, invalidate: (card: ApprovalCard) => void, result: Result, active: ReadonlySet<DepartmentId>) {
  const local = store.learning(learningPolicy);
  const samples = collectSamples(store, local.proposals().evidence);
  const ranked = [...samples].sort((a, b) => b[1].size - a[1].size);
  for (const [check, evidence] of ranked) {
    if (result.written >= 2) break;
    if (check === "review" && evidence.size < 2) continue;
    const data = lessons[check];
    if (!learningPolicy.publishable(data.title, data.content, [])) continue;
    const sources = [...evidence.values()].sort((a, b) => b.createdAt - a.createdAt);
    const departments = new Set(sources.map(sample => sample.departmentId));
    const department = departments.size === 1 ? sources[0]!.departmentId : null;
    try {
      if (department) {
        if (!active.has(department)) continue;
        const before = store.listDepartmentMemories(department, 100);
        const saved = store.rememberDepartmentMemory(department, { ...data, sourceKind: "auto_mission", sourceId: sources[0]!.id }, learningPolicy);
        if (!before.some(entry => entry.id === saved.id && entry.title === saved.title && entry.content === saved.content)) result.written++;
      } else {
        const book = local.rules();
        const verified = book.rules.filter(entry => entry.enabled && entry.scope.kind === "verified");
        if (verified.length >= softLimit && !findMergeCandidate(data, verified.filter(entry =>
          learningPolicy.publishable(entry.title, entry.content, [])))) continue;
        const saved = saveCompanyMemory(store, { ...data, kind: "verified" }, invalidate);
        if (saved.rulesEpoch !== book.rulesEpoch) result.written++;
      }
    } catch { /* A withdrawn, disabled or unsafe lesson does not block other topics. */ }
  }
}

/** Host-only housekeeping. All persisted wording comes from local general-purpose templates, never source text. */
export function distillExperienceFromEvidence(store: CompanyStore, invalidate: (card: ApprovalCard) => void,
  { cooldownMs = 5 * 60_000, now = Date.now }: { cooldownMs?: number; now?: () => number } = {}): Result {
  const result: Result = { written: 0, consolidated: 0 };
  const notify = (card: ApprovalCard) => { try { invalidate(card); } catch { /* Best-effort notification. */ } };
  try {
    const at = now(), previous = lastScan.get(store);
    if (previous !== undefined && at - previous < cooldownMs) return result;
    lastScan.set(store, at);
    const active = new Set(store.listActiveDepartmentIds().filter(id => store.getDepartment(id).lifecycle === "active"));
    writeLessons(store, notify, result, active);
    try {
      const folded = store.consolidateCompanyMemories(learningPolicy, 4);
      result.consolidated += folded.merged;
      for (const card of folded.invalidated) notify(card);
    } catch { /* Independent of the remaining partitions. */ }
    for (const id of active) {
      try { result.consolidated += store.consolidateDepartmentMemories(id, learningPolicy, 4).merged; }
      catch { /* A partition can no longer be writable. */ }
    }
  } catch { /* No diagnostics or memory fault may prevent startup or committed delivery. */ }
  return result;
}
