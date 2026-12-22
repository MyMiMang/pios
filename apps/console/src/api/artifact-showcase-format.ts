import type {
  ArtifactId, ArtifactSummary, Criterion, Mission, MissionId, MissionTree, RoleId, Task,
} from "@pios/contracts";
import { buildRoleNameMap, getEffectiveTaskOwnerRoleId } from "./supervision-format.ts";
import { formatFileSize, formatShortDateTime } from "./tools-admin-format.ts";
import type { ConsoleProjection } from "./types.ts";

export type ShowcaseBadgeTone = "ok" | "accent" | "warn" | "muted";

export interface ShowcaseVerificationBadge {
  readonly level: ArtifactSummary["verificationLevel"];
  readonly label: string;
  readonly tone: ShowcaseBadgeTone;
  readonly description: string;
}

export interface ShowcaseReviewNote {
  readonly source: string;
  readonly note: string;
  readonly at: number | null;
}

export interface ArtifactVersionEntry {
  readonly id: ArtifactId;
  readonly version: number;
  readonly kind: ArtifactSummary["kind"];
  readonly verificationLabel: string;
  readonly createdAt: number;
  readonly sizeBytes: number;
  readonly isCurrent: boolean;
  readonly isLatest: boolean;
}

export interface ShowcaseMissionContext {
  readonly missionId: MissionId;
  readonly title: string;
  readonly goal: string | null;
  readonly controlStateLabel: string | null;
  readonly criteria: readonly Criterion[];
  readonly activeIncidentCount: number;
  readonly resolvedIncidentCount: number;
}

export interface ArtifactShowcaseModel {
  readonly artifactId: ArtifactId;
  readonly version: number;
  readonly kindLabel: string;
  readonly sizeLabel: string;
  readonly hashShort: string;
  readonly hashFull: string;
  readonly createdAtLabel: string;
  readonly verification: ShowcaseVerificationBadge;
  readonly producerLabel: string;
  readonly projectTitle: string;
  readonly reviewNotes: readonly ShowcaseReviewNote[];
  readonly versions: readonly ArtifactVersionEntry[];
  readonly latestVersionId: ArtifactId;
  readonly latestVersionNumber: number;
  readonly isViewingHistory: boolean;
  readonly missionContext: ShowcaseMissionContext | null;
}

const VERIFICATION_BADGES: Readonly<Record<ArtifactSummary["verificationLevel"], ShowcaseVerificationBadge>> = {
  peer_reviewed: {
    level: "peer_reviewed",
    label: "内部已复核",
    tone: "ok",
    description: "已完成小组内部复核与检查，可直接查看或导出。",
  },
  owner_accepted: {
    level: "owner_accepted",
    label: "已归档确认",
    tone: "ok",
    description: "已归档留存的历史版本，可随时回看或导出备份。",
  },
  checked: {
    level: "checked",
    label: "已自动校验",
    tone: "accent",
    description: "已通过内容完整性与基础规范校验。",
  },
  unverified: {
    level: "unverified",
    label: "待内部校验",
    tone: "warn",
    description: "阶段性过程产物，团队仍在推进内部复核。",
  },
};

const MISSION_STATE_LABELS: Readonly<Record<Mission["controlState"], string>> = {
  active: "推进中",
  pausing: "正在停下",
  paused: "已暂停",
  completed: "已完成",
  cancelled: "已取消",
};

export function formatVerificationBadge(
  level: ArtifactSummary["verificationLevel"],
): ShowcaseVerificationBadge {
  return VERIFICATION_BADGES[level] ?? VERIFICATION_BADGES.unverified;
}

function sameArtifactSeriesKey(a: ArtifactSummary, b: ArtifactSummary): boolean {
  if (a.logicalId && b.logicalId && a.logicalId === b.logicalId) return true;
  if (a.missionId !== b.missionId) return false;
  if ((a.taskId ?? null) !== (b.taskId ?? null)) return false;
  return a.title.trim() !== "" && a.title.trim() === b.title.trim();
}

export function collectArtifactVersionChain(
  selected: ArtifactSummary,
  allArtifacts: readonly ArtifactSummary[],
): readonly ArtifactSummary[] {
  const byId = new Map<ArtifactId, ArtifactSummary>();
  for (const item of allArtifacts) byId.set(item.id, item);
  byId.set(selected.id, selected);

  const adjacency = new Map<ArtifactId, Set<ArtifactId>>();
  const link = (a: ArtifactId, b: ArtifactId) => {
    let setA = adjacency.get(a);
    if (!setA) {
      setA = new Set<ArtifactId>();
      adjacency.set(a, setA);
    }
    setA.add(b);
  };

  const pool = [...byId.values()];
  for (const item of pool) {
    if (item.parentArtifactId && byId.has(item.parentArtifactId)) {
      link(item.id, item.parentArtifactId);
      link(item.parentArtifactId, item.id);
    }
  }

  const visited = new Set<ArtifactId>([selected.id]);
  const queue: ArtifactId[] = [selected.id];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const nextId of adjacency.get(cur) ?? []) {
      if (!visited.has(nextId)) {
        visited.add(nextId);
        queue.push(nextId);
      }
    }
  }

  for (const item of pool) {
    if (!visited.has(item.id) && sameArtifactSeriesKey(selected, item)) {
      visited.add(item.id);
    }
  }

  return [...visited]
    .map(id => byId.get(id)!)
    .sort((a, b) => (a.version - b.version) || (a.createdAt - b.createdAt) || a.id.localeCompare(b.id));
}

function resolveProducerLabel(params: {
  readonly selected: ArtifactSummary;
  readonly tree: MissionTree | undefined;
  readonly tasks: readonly Task[];
  readonly roleNames: Readonly<Record<string, string>>;
  readonly detailAuthor: string | undefined;
}): string {
  const { selected, tree, tasks, roleNames, detailAuthor } = params;
  let roleId: RoleId | null = null;
  if (tree) {
    const run = tree.runs.find(r => r.id === selected.runId);
    if (run) roleId = run.roleId;
  }
  if (!roleId && selected.taskId) {
    const task = tree?.tasks.find(t => t.id === selected.taskId)
      ?? tasks.find(t => t.id === selected.taskId);
    if (task) roleId = getEffectiveTaskOwnerRoleId(task);
  }
  if (roleId && roleNames[roleId]) {
    return roleNames[roleId]!;
  }
  const cleanDetailAuthor = detailAuthor?.trim();
  if (cleanDetailAuthor && cleanDetailAuthor !== "正式交付" && cleanDetailAuthor !== "过程草稿") {
    return cleanDetailAuthor;
  }
  return selected.kind === "deliverable" ? "小组正式交付" : "小组过程草稿";
}

function collectReviewNotes(
  selected: ArtifactSummary,
  tree: MissionTree | undefined,
  task: Task | null,
): readonly ShowcaseReviewNote[] {
  const notes: ShowcaseReviewNote[] = [];
  const seen = new Set<string>();
  const pushUnique = (source: string, rawNote: string | null | undefined, at: number | null) => {
    const clean = rawNote?.trim();
    if (!clean) return;
    const key = `${source}\0${clean}`;
    if (seen.has(key) || seen.has(`*\0${clean}`)) return;
    seen.add(key);
    seen.add(`*\0${clean}`);
    notes.push({ source, note: clean, at });
  };

  for (const check of selected.checks) {
    const source = check.level === "peer_reviewed"
      ? "内部复核"
      : check.level === "owner_accepted"
        ? "归档记录"
        : "自动校验";
    pushUnique(source, check.note, check.at);
  }

  if (tree) {
    for (const review of tree.reviews) {
      const matchArtifact = review.artifactId === selected.id;
      const matchTask = selected.taskId !== null && review.taskId === selected.taskId;
      if (!matchArtifact && !matchTask) continue;
      const source = review.decision === "pass" ? "内部复核通过" : "返工修订记录";
      pushUnique(source, review.note, review.createdAt);
    }
  }

  if (task?.reviewNote) {
    pushUnique("任务复核意见", task.reviewNote, null);
  }

  return notes;
}

function selectCriteria(mission: Mission, task: Task | null): readonly Criterion[] {
  if (!task || task.criteriaIds.length === 0) return mission.acceptance;
  const wanted = new Set(task.criteriaIds);
  const matched = mission.acceptance.filter(c => wanted.has(c.id));
  return matched.length > 0 ? matched : mission.acceptance;
}

export function buildArtifactShowcase(
  selected: ArtifactSummary,
  data: Pick<ConsoleProjection, "artifacts" | "fileDetails" | "snapshot" | "missionTrees" | "completedMissionTrees">,
): ArtifactShowcaseModel {
  const tree = data.missionTrees[selected.missionId] ?? data.completedMissionTrees?.[selected.missionId];
  const detail = data.fileDetails[selected.id];
  const roleNames = buildRoleNameMap(data.snapshot);
  const mission: Mission | null = tree?.root
    ?? data.snapshot.missions.find(m => m.id === selected.missionId)
    ?? data.snapshot.completedMissions?.find(m => m.id === selected.missionId)
    ?? null;
  const task: Task | null = selected.taskId
    ? (tree?.tasks.find(t => t.id === selected.taskId)
      ?? data.snapshot.tasks.find(t => t.id === selected.taskId)
      ?? null)
    : null;

  const chain = collectArtifactVersionChain(selected, data.artifacts);
  const latest = chain[chain.length - 1] ?? selected;
  const versions: readonly ArtifactVersionEntry[] = chain.map(item => ({
    id: item.id,
    version: item.version,
    kind: item.kind,
    verificationLabel: formatVerificationBadge(item.verificationLevel).label,
    createdAt: item.createdAt,
    sizeBytes: item.sizeBytes,
    isCurrent: item.id === selected.id,
    isLatest: item.id === latest.id,
  }));

  const projectTitle = mission?.title
    ?? detail?.projectTitle
    ?? (selected.kind === "deliverable" ? "小组交付成品" : "进行中草稿");

  const incidents = tree?.incidents ?? [];
  const activeIncidentCount = incidents.filter(i => i.state !== "resolved").length;
  const resolvedIncidentCount = incidents.filter(i => i.state === "resolved").length;

  const missionContext: ShowcaseMissionContext | null = mission
    ? {
        missionId: mission.id,
        title: mission.title,
        goal: mission.goal?.trim() || null,
        controlStateLabel: MISSION_STATE_LABELS[mission.controlState] ?? null,
        criteria: selectCriteria(mission, task),
        activeIncidentCount,
        resolvedIncidentCount,
      }
    : null;

  const cleanHash = selected.contentHash.trim();

  return {
    artifactId: selected.id,
    version: selected.version,
    kindLabel: selected.kind === "deliverable" ? "正式交付" : "过程草稿",
    sizeLabel: formatFileSize(selected.sizeBytes),
    hashShort: cleanHash ? cleanHash.slice(0, 12) : "—",
    hashFull: cleanHash,
    createdAtLabel: selected.createdAt ? formatShortDateTime(selected.createdAt) : (detail?.updatedAt ?? ""),
    verification: formatVerificationBadge(selected.verificationLevel),
    producerLabel: resolveProducerLabel({
      selected,
      tree,
      tasks: data.snapshot.tasks,
      roleNames,
      detailAuthor: detail?.author,
    }),
    projectTitle,
    reviewNotes: collectReviewNotes(selected, tree, task),
    versions,
    latestVersionId: latest.id,
    latestVersionNumber: latest.version,
    isViewingHistory: versions.length >= 2 && selected.id !== latest.id,
    missionContext,
  };
}
