import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CompanyStore } from "../../packages/company/src/index.ts";
import {
  normalizeMemoryText, type ApprovalCard, type EvidenceId, type EvidenceSummary, type EvolutionProposal,
  type LearningCheck, type MemoryId, type ProposalInput, type ProposalView,
} from "../../packages/contracts/src/index.ts";
import type { EvolutionEffectView, EvolutionReflectResult } from "../../packages/contracts/src/phase3.ts";
import { learningPolicy } from "../../packages/learning/src/index.ts";
import { assertWriter, verifyChain, type Writer } from "../../packages/platform/src/index.ts";
import type { ToolKit } from "../../packages/tools/src/index.ts";

type LearningLedger = ReturnType<CompanyStore["learning"]>;

const SAFE_CHECK_LABEL: Readonly<Record<LearningCheck, string>> = {
  sources: "事实出处",
  format: "结构版式",
  criteria: "逐项完整度",
  numbers: "数字与单位",
  review: "独立复核",
  execution: "前置条件检查",
  reconcile: "真实结果记录",
  revision: "前后版差异比对",
};

type Template = Readonly<{
  kind: EvolutionProposal["kind"];
  subjectBase: string;
  title: string;
  problemSummary: string;
  proposedChange: (checks: readonly LearningCheck[]) => string;
}>;

const REFLECT_TEMPLATES: Readonly<Record<EvidenceSummary["kind"], Template>> = {
  task_return: {
    kind: "rule",
    subjectBase: "reflect-return",
    title: "交付前核对清单（退回复盘）",
    problemSummary: "近期交付出现退回记录，需在提交成品前补齐薄弱核对环节。",
    proposedChange: checks => "提交成品前逐条核对：" + checks.map(c => SAFE_CHECK_LABEL[c]).join("、") + "。",
  },
  run_failure: {
    kind: "sop",
    subjectBase: "reflect-failure",
    title: "执行前置核查流程（异常复盘）",
    problemSummary: "近期出现执行失败记录，需在开展步骤前核查必要前置条件并清晰留痕。",
    proposedChange: () => "开展步骤前先核查输入材料与环境状态，遇阻即停并清晰记录断点。",
  },
  confirmed_effect: {
    kind: "sop",
    subjectBase: "reflect-reconcile",
    title: "结果留痕与核对指引（复盘）",
    problemSummary: "近期存在待核实记录，需强化操作完成后的真实结果回查与摘要说明。",
    proposedChange: () => "涉及外部状态变化的步骤完成后先核查真实结果，并在汇报中写明核查依据。",
  },
  artifact_revision: {
    kind: "skill",
    subjectBase: "reflect-revision",
    title: "续改差异对照工作法（复盘）",
    problemSummary: "近期交付物经历多次修订，需在修改前逐项对照前后版本差异。",
    proposedChange: () => "修改交付物前先列出上一版与本次要求的差异清单，定稿前逐条回查。",
  },
};

function sanitizeSkillId(subject: string): string {
  const slug = subject.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-|-$/g, "").slice(0, 27);
  return "evo-" + (slug || "item");
}

function stableHash(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Synthesize 1-3 grounded, deduplicated proposals from uncovered real evidence. Never fabricates without evidence. */
export function reflectProposals(local: LearningLedger): EvolutionReflectResult {
  const view = local.proposals();
  const covered = new Set<EvidenceId>();
  const trialSubjects = new Set<string>();
  for (const prop of view.proposals) {
    if (prop.status !== "dismissed" && prop.status !== "reverted") {
      for (const evId of prop.evidence) covered.add(evId);
    }
    if (prop.status === "trial") trialSubjects.add(prop.subject);
  }
  const fresh = view.evidence.filter(e => !covered.has(e.id));
  if (!fresh.length) return Object.freeze({ created: Object.freeze([]), skippedReason: "no_new_evidence" });

  const grouped = new Map<EvidenceSummary["kind"], EvidenceSummary[]>();
  for (const item of fresh) {
    const list = grouped.get(item.kind) ?? [];
    if (list.length < 8) list.push(item);
    grouped.set(item.kind, list);
  }

  const created: ProposalView[] = [];
  for (const [evKind, items] of grouped) {
    if (created.length >= 3) break;
    const tpl = REFLECT_TEMPLATES[evKind];
    const checks = [...new Set(items.flatMap(i => i.checks))].slice(0, 8);
    if (!checks.length) continue;
    const evidenceIds = items.map(i => i.id).sort();
    const digest = stableHash([evKind, evidenceIds]);
    const subject = trialSubjects.has(tpl.subjectBase)
      ? `${tpl.subjectBase}-${digest.slice(0, 6)}`
      : tpl.subjectBase;
    const draft: ProposalInput = {
      kind: tpl.kind,
      subject,
      title: tpl.title,
      problemSummary: tpl.problemSummary,
      proposedChange: tpl.proposedChange(checks),
      patch: { checks },
      evidence: evidenceIds,
    };
    if (!learningPolicy.publishable(draft.title, draft.proposedChange, []) || !learningPolicy.permits(draft)) continue;
    const clientId = "reflect-" + digest.slice(0, 24);
    try {
      const proposal = local.propose(clientId, draft);
      created.push(proposal);
    } catch {
      // Idempotent / conflict / trial collision: skip cleanly without corrupting ledger.
    }
  }
  return Object.freeze({
    created: Object.freeze(created),
    skippedReason: created.length ? null : "no_new_evidence",
  });
}

type StoredEffect = {
  proposalId: ProposalView["id"];
  kind: EvolutionProposal["kind"];
  subject: string;
  title: string;
  status: "active" | "reverted";
  ruleId: MemoryId | null;
  skillId: string | null;
  skillVersion: number | null;
  previousSkillBody: string | null;
  appliedAt: number;
  revertedAt: number | null;
};

/** Tracks real side-effects (company rule toggle / skill version publish) applied on evolution.adopt and undone on revert. */
export function createEvolutionEffects(writer: Writer | undefined, local: LearningLedger, kit?: ToolKit) {
  function filePath(): string | null {
    if (!writer) return null;
    assertWriter(writer);
    return join(writer.root, "evolution-effects.json");
  }

  function loadAll(): StoredEffect[] {
    const path = filePath();
    if (!path || !existsSync(path)) return [];
    verifyChain(path);
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 1_048_576) return [];
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
      return Array.isArray(parsed) ? (parsed as StoredEffect[]) : [];
    } catch {
      return [];
    }
  }

  function saveAll(items: readonly StoredEffect[]): void {
    const path = filePath();
    if (!path) return;
    verifyChain(path);
    if (existsSync(path)) {
      const st = lstatSync(path);
      if (st.isSymbolicLink() || !st.isFile()) return;
    }
    const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    verifyChain(tmp);
    writeFileSync(tmp, JSON.stringify(items, null, 2), { mode: 0o600 });
    try { renameSync(tmp, path); }
    catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  function toView(item: StoredEffect): EvolutionEffectView {
    return Object.freeze({
      proposalId: item.proposalId,
      kind: item.kind,
      subject: item.subject,
      title: item.title,
      status: item.status,
      ruleId: item.ruleId,
      skillId: item.skillId,
      skillVersion: item.skillVersion,
      appliedAt: item.appliedAt,
      revertedAt: item.revertedAt,
    });
  }

  function list(): readonly EvolutionEffectView[] {
    return Object.freeze(loadAll().map(toView).sort((a, b) => b.appliedAt - a.appliedAt));
  }

  function onAdopt(record: ProposalView, invalidate: (card: ApprovalCard) => void): void {
    if (record.kind === "software_proposal") return;
    let ruleId: MemoryId | null = null;
    let skillId: string | null = null;
    let skillVersion: number | null = null;
    let previousSkillBody: string | null = null;

    if (record.kind === "skill") {
      if (!kit?.skills) return;
      const id = sanitizeSkillId(record.subject);
      let expectedVersion = 0;
      try {
        const existing = kit.skills.get(id);
        expectedVersion = existing.version;
        previousSkillBody = existing.body;
      } catch { /* first version */ }
      try {
        const safeDescription = JSON.stringify(record.title.replace(/[\r\n]+/g, " ").slice(0, 120));
        const body = `---\nname: ${id}\ndescription: ${safeDescription}\n---\n\n# ${record.title}\n\n${record.proposedChange}\n`;
        const published = kit.skills.publish(id, body, expectedVersion);
        skillId = id;
        skillVersion = published.version;
      } catch {
        // Side effect failed; do not record a fabricated active effect entry.
        return;
      }
    } else {
      try {
        const book = local.rules();
        const targetNorm = normalizeMemoryText(record.proposedChange);
        const existing = book.rules.find(r => normalizeMemoryText(r.content) === targetNorm);
        if (existing) {
          if (!existing.enabled) {
            const res = local.changeRule({
              kind: "rule.toggle", expectedRulesEpoch: book.rulesEpoch,
              id: existing.id, expectedRev: existing.rev, enabled: true,
            });
            for (const card of res.invalidated) invalidate(card);
          }
          ruleId = existing.id;
        } else {
          const title = ("改进：" + record.title).slice(0, 120);
          const res = local.changeRule({
            kind: "rule.put", expectedRulesEpoch: book.rulesEpoch,
            companyKind: "rule", title, content: record.proposedChange,
          });
          for (const card of res.invalidated) invalidate(card);
          const createdRule = res.book.rules.find(r => normalizeMemoryText(r.content) === targetNorm);
          ruleId = createdRule?.id ?? null;
        }
      } catch {
        // Side effect failed; do not record a fabricated active effect entry.
        return;
      }
    }

    if (ruleId === null && skillId === null) return;
    const items = loadAll().filter(i => i.proposalId !== record.id);
    items.push({
      proposalId: record.id,
      kind: record.kind,
      subject: record.subject,
      title: record.title,
      status: "active",
      ruleId,
      skillId,
      skillVersion,
      previousSkillBody,
      appliedAt: Date.now(),
      revertedAt: null,
    });
    saveAll(items);
  }

  function onRevert(record: ProposalView, invalidate: (card: ApprovalCard) => void): void {
    const items = loadAll();
    const entry = items.find(i => i.proposalId === record.id && i.status === "active");
    if (!entry) return;

    if (entry.ruleId) {
      try {
        const book = local.rules();
        const current = book.rules.find(r => r.id === entry.ruleId);
        // Disable rather than revoke so we never tombstone proposedChange text for future proposals.
        if (current && current.enabled) {
          const res = local.changeRule({
            kind: "rule.toggle", expectedRulesEpoch: book.rulesEpoch,
            id: current.id, expectedRev: current.rev, enabled: false,
          });
          for (const card of res.invalidated) invalidate(card);
        }
      } catch { /* ignore if already toggled/revoked by owner */ }
    }
    if (entry.skillId && kit?.skills) {
      try {
        const current = kit.skills.get(entry.skillId);
        const rollbackBody = entry.previousSkillBody ?? `# ${entry.title}（已撤回）\n`;
        const published = kit.skills.publish(entry.skillId, rollbackBody, current.version);
        entry.skillVersion = published.version;
      } catch { /* ignore if registry unavailable */ }
    }
    entry.status = "reverted";
    entry.revertedAt = Date.now();
    saveAll(items);
  }

  return Object.freeze({ list, onAdopt, onRevert });
}
