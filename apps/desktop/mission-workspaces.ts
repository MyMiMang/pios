import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DepartmentId, DepartmentWorkspaceEntry, MissionId } from "../../packages/contracts/src/index.ts";
import type { PiWorkspaceConfig } from "../../packages/pi-adapter/src/index.ts";
import { entry, verifyChain } from "../../packages/platform/src/index.ts";

export type MissionWorkspaceEntry = Readonly<{
  missionId: MissionId;
  projectDir: string;
  autoCreated: boolean;
  title: string;
  createdAt: number;
}>;

export interface MissionWorkspacesService {
  validateRequested(rawPath: string, fullAccess: boolean): string;
  bindForMission(missionId: MissionId, title: string, requestedDir: string | null, fullAccess: boolean): MissionWorkspaceEntry;
  getForMission(missionId: MissionId): MissionWorkspaceEntry | null;
  dirForMission(missionId: MissionId | null | undefined): string | null;
  list(): readonly MissionWorkspaceEntry[];
  bindForDepartment(departmentId: DepartmentId, name: string, requestedDir: string | null, fullAccess: boolean): DepartmentWorkspaceEntry;
  dirForDepartment(departmentId: DepartmentId | null | undefined, includeUnavailable?: boolean): string | null;
  listDepartments(): Readonly<Record<string, string>>;
}

function isValidEntry(value: unknown): value is MissionWorkspaceEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.missionId === "string" && typeof r.projectDir === "string" &&
    typeof r.autoCreated === "boolean" && typeof r.title === "string" && typeof r.createdAt === "number";
}

function isValidDeptEntry(value: unknown): value is DepartmentWorkspaceEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.departmentId === "string" && typeof r.projectDir === "string" &&
    typeof r.autoCreated === "boolean" && typeof r.updatedAt === "number";
}

function isExistingDir(dirPath: string): boolean {
  try {
    const st = lstatSync(dirPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Tracks each mission's and department's concrete project directory so projects under the default
 * PiOS hub folder stay neatly separated, while explicit repo directories work on demand.
 */
export function createMissionWorkspaces(writerRoot: string, workspaceConfig: PiWorkspaceConfig): MissionWorkspacesService & {
  clearDepartmentWorkspace(departmentId: DepartmentId): boolean;
} {
  const indexPath = join(writerRoot, "run", "mission-workspaces.json");
  const deptIndexPath = join(writerRoot, "run", "department-workspaces.json");
  const entries = new Map<MissionId, MissionWorkspaceEntry>();
  const deptEntries = new Map<DepartmentId, DepartmentWorkspaceEntry>();
  let loaded = false;
  let deptLoaded = false;

  function readIndex(filePath: string): unknown[] {
    verifyChain(filePath);
    const st = entry(filePath);
    if (!st) return [];
    if (!st.isFile() || st.size > 1_048_576) throw Error("Invalid workspace index");
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    if (!Array.isArray(parsed)) throw Error("Invalid workspace index");
    return parsed;
  }

  function ensureLoaded(): void {
    if (loaded) return;
    loaded = true;
    try {
      for (const item of readIndex(indexPath)) {
        if (isValidEntry(item)) entries.set(item.missionId, Object.freeze({ ...item }));
      }
    } catch { /* Preserve the existing best-effort mission index read. */ }
  }

  function ensureDeptLoaded(strict = false): void {
    if (deptLoaded) return;
    try {
      for (const item of readIndex(deptIndexPath)) {
        if (isValidDeptEntry(item)) deptEntries.set(item.departmentId, Object.freeze({ ...item }));
      }
      deptLoaded = true;
    } catch (error) {
      // An unreadable file is not an empty index. Let the purge observer retry.
      if (strict) throw error;
    }
  }

  function saveJsonAtomic(filePath: string, prefix: string, payload: unknown): void {
    const dir = join(writerRoot, "run");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    verifyChain(dir);
    const tmp = join(dir, `.${prefix}-${randomBytes(6).toString("hex")}.tmp`);
    verifyChain(tmp);
    try {
      writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
      renameSync(tmp, filePath);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  function save(): void {
    saveJsonAtomic(indexPath, "mission-workspaces", [...entries.values()]);
  }

  function saveDepartments(): void {
    saveJsonAtomic(deptIndexPath, "department-workspaces", [...deptEntries.values()]);
  }

  function validateRequested(rawPath: string, fullAccess: boolean): string {
    return workspaceConfig.validateProjectDir(rawPath, fullAccess);
  }

  function bindForMission(
    missionId: MissionId,
    title: string,
    requestedDir: string | null,
    fullAccess: boolean,
  ): MissionWorkspaceEntry {
    ensureLoaded();
    let projectDir: string;
    let autoCreated = false;
    if (requestedDir && requestedDir.trim()) {
      projectDir = workspaceConfig.validateProjectDir(requestedDir.trim(), fullAccess);
    } else if (workspaceConfig.isGitDir()) {
      projectDir = workspaceConfig.resolvedDir();
    } else {
      projectDir = workspaceConfig.ensureProjectDir(missionId, title);
      autoCreated = true;
    }
    const entry: MissionWorkspaceEntry = Object.freeze({
      missionId,
      projectDir,
      autoCreated,
      title: title.slice(0, 120),
      createdAt: Date.now(),
    });
    const previous = entries.get(missionId);
    entries.set(missionId, entry);
    try { save(); }
    catch (error) {
      if (previous) entries.set(missionId, previous); else entries.delete(missionId);
      throw error;
    }
    return entry;
  }

  function getForMission(missionId: MissionId): MissionWorkspaceEntry | null {
    ensureLoaded();
    const item = entries.get(missionId);
    if (!item || !existsSync(item.projectDir)) return null;
    return item;
  }

  function dirForMission(missionId: MissionId | null | undefined): string | null {
    if (!missionId) return null;
    return getForMission(missionId)?.projectDir ?? null;
  }

  function list(): readonly MissionWorkspaceEntry[] {
    ensureLoaded();
    return Object.freeze([...entries.values()]);
  }

  function bindForDepartment(
    departmentId: DepartmentId,
    name: string,
    requestedDir: string | null,
    fullAccess: boolean,
  ): DepartmentWorkspaceEntry {
    ensureDeptLoaded();
    let projectDir: string;
    let autoCreated = false;
    if (requestedDir && requestedDir.trim()) {
      projectDir = workspaceConfig.validateProjectDir(requestedDir.trim(), fullAccess);
    } else {
      const gitHub = workspaceConfig.isGitDir();
      projectDir = workspaceConfig.ensureProjectDir(departmentId, name);
      autoCreated = !gitHub;
    }
    const entry: DepartmentWorkspaceEntry = Object.freeze({
      departmentId,
      projectDir,
      autoCreated,
      updatedAt: Date.now(),
    });
    deptEntries.set(departmentId, entry);
    saveDepartments();
    return entry;
  }

  /** Remove only the index binding. Never delete the project directory or its contents. */
  function clearDepartmentWorkspace(departmentId: DepartmentId): boolean {
    ensureDeptLoaded(true);
    if (!deptEntries.has(departmentId)) return false;
    verifyChain(deptIndexPath);
    saveJsonAtomic(deptIndexPath, "department-workspaces", [...deptEntries.values()].filter(entry => entry.departmentId !== departmentId));
    deptEntries.delete(departmentId);
    return true;
  }

  function dirForDepartment(departmentId: DepartmentId | null | undefined, includeUnavailable = false): string | null {
    if (!departmentId) return null;
    ensureDeptLoaded();
    const item = deptEntries.get(departmentId);
    if (!item || (!includeUnavailable && !isExistingDir(item.projectDir))) return null;
    return item.projectDir;
  }

  function listDepartments(): Readonly<Record<string, string>> {
    ensureDeptLoaded();
    const out: Record<string, string> = {};
    for (const [id, item] of deptEntries) {
      if (isExistingDir(item.projectDir)) out[id] = item.projectDir;
    }
    return Object.freeze(out);
  }

  return Object.freeze({
    validateRequested, bindForMission, getForMission, dirForMission, list,
    bindForDepartment, clearDepartmentWorkspace, dirForDepartment, listDepartments,
  });
}
