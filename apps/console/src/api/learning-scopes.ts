import type { ConsoleSnapshot, EvidenceSummary, MissionTree } from "@pios/contracts";

export interface PrivateScopeOption {
  readonly key: string;
  readonly departmentId: NonNullable<EvidenceSummary["departmentId"]>;
  readonly missionId: NonNullable<EvidenceSummary["missionId"]>;
  readonly label: string;
}

export function buildAutoRuleTitle(content: string): string {
  const clean = content.trim().replace(/\s+/g, " ");
  if (clean.length <= 16) return clean;
  return clean.slice(0, 16);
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
