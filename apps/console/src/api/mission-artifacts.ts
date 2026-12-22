import type {
  ArtifactId, ArtifactSummary, DepartmentView, Mission, MissionId,
} from "@pios/contracts";
import type { ConsoleProjection } from "./types.ts";

export function findMissionInProjection(
  data: Pick<ConsoleProjection, "snapshot" | "missionTrees" | "completedMissionTrees">,
  missionId: MissionId,
): Mission | null {
  return data.snapshot.missions.find(m => m.id === missionId)
    ?? data.snapshot.completedMissions?.find(m => m.id === missionId)
    ?? data.missionTrees[missionId]?.root
    ?? data.completedMissionTrees?.[missionId]?.root
    ?? null;
}

export function findMissionDepartment(
  data: Pick<ConsoleProjection, "snapshot" | "missionTrees" | "completedMissionTrees">,
  mission: Mission,
): DepartmentView | null {
  const direct = data.snapshot.departments.find(d => d.missionId === mission.id);
  if (direct) return direct;
  const activeTaskDeptId = data.snapshot.tasks.find(t => t.missionId === mission.id)?.departmentId;
  if (activeTaskDeptId) {
    const found = data.snapshot.departments.find(d => d.id === activeTaskDeptId);
    if (found) return found;
  }
  const tree = data.missionTrees[mission.id] ?? data.completedMissionTrees?.[mission.id];
  const treeTaskDeptId = tree?.tasks.find(t => Boolean(t.departmentId))?.departmentId;
  if (treeTaskDeptId) {
    return data.snapshot.departments.find(d => d.id === treeTaskDeptId) ?? null;
  }
  return null;
}

function compareArtifactsNewest(a: ArtifactSummary, b: ArtifactSummary): number {
  if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
  return b.version - a.version;
}

export function resolveMissionArtifactId(
  data: Pick<ConsoleProjection, "snapshot" | "artifacts" | "missionTrees" | "completedMissionTrees">,
  missionId?: MissionId | null,
  explicitArtifactId?: ArtifactId | null,
): ArtifactId | null {
  if (explicitArtifactId) return explicitArtifactId;
  if (!missionId) return null;

  const mission = findMissionInProjection(data, missionId);
  if (mission?.resultArtifactId) return mission.resultArtifactId;

  const tree = data.missionTrees[missionId] ?? data.completedMissionTrees?.[missionId];
  const seen = new Map<ArtifactId, ArtifactSummary>();
  for (const art of data.artifacts) {
    if (art.missionId === missionId) seen.set(art.id, art);
  }
  for (const art of data.snapshot.recent) {
    if (art.missionId === missionId && !seen.has(art.id)) seen.set(art.id, art);
  }
  for (const art of tree?.artifacts ?? []) {
    if (art.missionId === missionId && !seen.has(art.id)) seen.set(art.id, art);
  }

  const all = [...seen.values()];
  if (all.length === 0) return null;
  const deliverables = all.filter(a => a.kind === "deliverable").sort(compareArtifactsNewest);
  if (deliverables[0]) return deliverables[0].id;
  all.sort(compareArtifactsNewest);
  return all[0]?.id ?? null;
}
