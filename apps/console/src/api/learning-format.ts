import type {
  CompanyKind, ConsoleSnapshot, DepartmentMemorySource, EvidenceSummary, EvolutionProposal,
  LearningCheck, MemoryPartition, MissionTree, ProposalView,
} from "@pios/contracts";

export interface PrivateScopeOption {
  readonly key: string;
  readonly departmentId: NonNullable<EvidenceSummary["departmentId"]>;
  readonly missionId: NonNullable<EvidenceSummary["missionId"]>;
  readonly label: string;
}

export const COMPANY_KIND_OPTIONS: readonly {
  readonly id: CompanyKind;
  readonly label: string;
  readonly desc: string;
}[] = [
  { id: "rule", label: "规矩", desc: "派司和所有小组必须遵守的硬性工作要求" },
  { id: "preference", label: "偏好", desc: "语气、格式或称呼等常用习惯" },
  { id: "verified", label: "已核验事实", desc: "经过你确认的背景事实与口径" },
];

export const PROPOSAL_KIND_OPTIONS: readonly {
  readonly id: EvolutionProposal["kind"];
  readonly label: string;
  readonly defaultSubject: string;
}[] = [
  { id: "sop", label: "标准做法", defaultSubject: "delivery-check" },
  { id: "rule", label: "工作规矩", defaultSubject: "work-rule" },
  { id: "skill", label: "成员技能", defaultSubject: "role-skill" },
  { id: "role", label: "成员要求", defaultSubject: "role-brief" },
  { id: "model", label: "模型建议", defaultSubject: "model-guide" },
  { id: "organization", label: "小组协作", defaultSubject: "team-collab" },
  { id: "software_proposal", label: "软件功能建议", defaultSubject: "app-idea" },
];

export const LEARNING_CHECK_OPTIONS: readonly {
  readonly id: LearningCheck;
  readonly label: string;
  readonly desc: string;
}[] = [
  { id: "sources", label: "依据", desc: "逐条核对事实来源" },
  { id: "format", label: "格式", desc: "检查结构排版清晰" },
  { id: "criteria", label: "验收项", desc: "逐项核对不漏要求" },
  { id: "numbers", label: "数字", desc: "复算数字与单位口径" },
  { id: "review", label: "复核", desc: "交稿前先做自查复核" },
  { id: "execution", label: "执行前提", desc: "动手前确认前置条件" },
  { id: "reconcile", label: "结果核实", desc: "外部步骤逐一核实回音" },
  { id: "revision", label: "版本差异", desc: "对照旧版明确改动范围" },
];

export function formatCompanyKindLabel(kind: CompanyKind): string {
  return COMPANY_KIND_OPTIONS.find(x => x.id === kind)?.label ?? "规矩";
}

export function formatProposalKindLabel(kind: EvolutionProposal["kind"]): string {
  return PROPOSAL_KIND_OPTIONS.find(x => x.id === kind)?.label ?? "改进建议";
}

export function formatCheckLabel(check: LearningCheck): string {
  return LEARNING_CHECK_OPTIONS.find(x => x.id === check)?.label ?? "核查项";
}

export function formatEvidenceKindLabel(kind: EvidenceSummary["kind"]): string {
  switch (kind) {
    case "task_return":
      return "组长退回返工";
    case "run_failure":
      return "执行中途失败";
    case "confirmed_effect":
      return "已核实外部结果";
    case "artifact_revision":
      return "成品返工差异";
  }
}

export function formatMemoryLayerLabel(scope: MemoryPartition): {
  readonly label: string;
  readonly tone: "accent" | "ok" | "warn" | "muted";
} {
  if (scope.layer === "company") {
    return { label: `全局 · ${formatCompanyKindLabel(scope.kind)}`, tone: "accent" };
  }
  if (scope.layer === "published") {
    return { label: "脱敏共享经验", tone: "ok" };
  }
  return { label: "小组私有核对", tone: "warn" };
}

export function formatDepartmentMemorySource(source: DepartmentMemorySource): {
  readonly label: string;
  readonly tone: "accent" | "ok" | "muted";
} {
  if (source === "auto_chat") return { label: "对话自动沉淀", tone: "accent" };
  if (source === "auto_mission") return { label: "结项自动沉淀", tone: "ok" };
  return { label: "成员主动记下", tone: "muted" };
}

export function formatProposalStatusInfo(p: ProposalView): {
  readonly label: string;
  readonly tone: "ok" | "warn" | "accent" | "muted";
} {
  if (p.status === "proposed") {
    return { label: "待核验", tone: "warn" };
  }
  if (p.status === "verified") {
    return { label: "已验证", tone: "accent" };
  }
  if (p.status === "trial") {
    if (p.trial?.closed === "exhausted") {
      return { label: `试用已用完（${p.trial.used} / ${p.trial.limit} 次）`, tone: "warn" };
    }
    if (p.trial?.closed === "expired") {
      return { label: `试用已到期（已用 ${p.trial.used} / ${p.trial.limit} 次）`, tone: "warn" };
    }
    if (p.active && p.trial) {
      return { label: `试用中（已用 ${p.trial.used} / ${p.trial.limit} 次）`, tone: "accent" };
    }
    return { label: "试用已结束", tone: "muted" };
  }
  if (p.status === "adopted") {
    return p.active ? { label: "生效中", tone: "ok" } : { label: "已失效", tone: "muted" };
  }
  if (p.status === "reverted") {
    return { label: "已撤回", tone: "muted" };
  }
  return { label: "已忽略", tone: "muted" };
}

export function formatShortDateTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

export function buildAutoRuleTitle(content: string): string {
  const clean = content.trim().replace(/\s+/g, " ");
  if (clean.length <= 16) return clean;
  return clean.slice(0, 16);
}

export function sanitizeSubjectSlug(raw: string): string {
  const lowered = raw.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (!lowered) return "";
  const prefixed = /^[a-z]/.test(lowered) ? lowered : `p-${lowered}`;
  return prefixed.slice(0, 48);
}

export function isValidSubjectSlug(slug: string): boolean {
  return /^[a-z][a-z0-9-]{0,47}$/.test(slug);
}

export function collectPrivateScopeOptions(params: {
  readonly snapshot: ConsoleSnapshot;
  readonly missionTrees: Readonly<Record<string, MissionTree>>;
  readonly completedTrees: Readonly<Record<string, MissionTree>>;
  readonly evidence: readonly EvidenceSummary[];
}): readonly PrivateScopeOption[] {
  const { snapshot, missionTrees, completedTrees, evidence } = params;
  const deptNames = new Map<string, string>();
  for (const d of snapshot.departments) deptNames.set(d.id, d.name);

  const missionTitles = new Map<string, string>();
  for (const m of snapshot.missions) missionTitles.set(m.id, m.title);
  for (const tree of Object.values(missionTrees)) missionTitles.set(tree.root.id, tree.root.title);
  for (const tree of Object.values(completedTrees)) missionTitles.set(tree.root.id, tree.root.title);

  const seen = new Map<string, PrivateScopeOption>();
  const add = (
    departmentId: PrivateScopeOption["departmentId"],
    missionId: PrivateScopeOption["missionId"],
  ) => {
    const key = `${departmentId}:${missionId}`;
    if (seen.has(key)) return;
    const deptLabel = deptNames.get(departmentId) ?? "部门";
    const missionLabel = missionTitles.get(missionId) ?? "历史项目";
    seen.set(key, { key, departmentId, missionId, label: `${deptLabel} · ${missionLabel}` });
  };

  for (const t of snapshot.tasks) add(t.departmentId, t.missionId);
  for (const tree of [...Object.values(missionTrees), ...Object.values(completedTrees)]) {
    for (const t of tree.tasks) add(t.departmentId, t.missionId);
  }
  for (const ev of evidence) {
    if (ev.departmentId && ev.missionId) add(ev.departmentId, ev.missionId);
  }
  return [...seen.values()];
}
