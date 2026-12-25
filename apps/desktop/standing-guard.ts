import { realpathSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import type { CompanyStore } from "../../packages/company/src/index.ts";
import type { DepartmentId } from "../../packages/contracts/src/index.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";

export type StandingTeamSummary = Readonly<{
  id: DepartmentId; name: string; charter: string; workspaceDir: string | null; headTitle: string; employeeCount: number;
}>;

type StandingStore = Pick<CompanyStore, "getDepartmentViews">;
type StandingWorkspaces = Pick<MissionWorkspacesService, "dirForDepartment"> | undefined;

export function standingTeamSummaries(store: StandingStore, workspaces: StandingWorkspaces): StandingTeamSummary[] {
  return store.getDepartmentViews().filter(d => d.kind === "standing" && d.lifecycle === "active")
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map(d => ({ id: d.id, name: d.name, charter: d.charter,
      workspaceDir: workspaces?.dirForDepartment?.(d.id, true) ?? null, headTitle: d.head.profile.title,
      employeeCount: d.specialists.filter(role => role.status === "active").length }));
}

export function normalizeDirPath(dir: string): string {
  let normalized: string;
  try { normalized = realpathSync(dir); } catch { normalized = resolve(dir); }
  return normalized.replace(/\/+$/, "") || sep;
}

export function findStandingByWorkspaceDir(store: StandingStore, workspaces: StandingWorkspaces, dir: string | null | undefined) {
  if (!dir || !workspaces) return undefined;
  const target = normalizeDirPath(dir);
  return standingTeamSummaries(store, workspaces).find(team => {
    if (!team.workspaceDir) return false;
    const root = normalizeDirPath(team.workspaceDir);
    return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);
  });
}

const pathBefore = /[\p{L}\p{M}\p{N}_~%+@.\/\\-]$/u;
const pathAfter = /^\.*[\p{L}\p{M}\p{N}_~%+@\/\\-]/u; // A sentence-final period or ellipsis is not a suffix.

export function findStandingMentionedInText(store: StandingStore, workspaces: StandingWorkspaces, text: string) {
  if (!workspaces) return undefined;
  return standingTeamSummaries(store, workspaces).find(({ workspaceDir }) => {
    if (!workspaceDir || !isAbsolute(workspaceDir)) return false;
    const root = workspaceDir.replace(/\/+$/, "") || sep;
    for (let start = text.indexOf(root); start !== -1; start = text.indexOf(root, start + 1)) {
      if (!pathBefore.test(text.slice(0, start)) && !pathAfter.test(text.slice(start + root.length))) return true;
    }
    return false;
  });
}
