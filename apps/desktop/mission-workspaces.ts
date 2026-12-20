import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MissionId } from "../../packages/contracts/src/index.ts";
import type { PiWorkspaceConfig } from "../../packages/pi-adapter/src/index.ts";
import { verifyChain } from "../../packages/platform/src/index.ts";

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
}

function isValidEntry(value: unknown): value is MissionWorkspaceEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.missionId === "string" && typeof r.projectDir === "string" &&
    typeof r.autoCreated === "boolean" && typeof r.title === "string" && typeof r.createdAt === "number";
}

/**
 * Tracks each mission's concrete project directory so multiple projects under the default
 * PiOS hub folder stay neatly separated, while explicit repo directories work on demand.
 */
export function createMissionWorkspaces(writerRoot: string, workspaceConfig: PiWorkspaceConfig): MissionWorkspacesService {
  const indexPath = join(writerRoot, "run", "mission-workspaces.json");
  const entries = new Map<MissionId, MissionWorkspaceEntry>();
  let loaded = false;

  function ensureLoaded(): void {
    if (loaded) return;
    loaded = true;
    if (!existsSync(indexPath)) return;
    try {
      verifyChain(indexPath);
      const st = lstatSync(indexPath);
      if (st.isSymbolicLink() || !st.isFile() || st.size > 1_048_576) return;
      const parsed: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (isValidEntry(item)) entries.set(item.missionId, Object.freeze({ ...item }));
      }
    } catch {
      /* ignore corrupt or absent mission workspace registry */
    }
  }

  function save(): void {
    const dir = join(writerRoot, "run");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    verifyChain(dir);
    const tmp = join(dir, `.mission-workspaces-${randomBytes(6).toString("hex")}.tmp`);
    verifyChain(tmp);
    writeFileSync(tmp, JSON.stringify([...entries.values()], null, 2), { mode: 0o600 });
    try {
      renameSync(tmp, indexPath);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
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
    entries.set(missionId, entry);
    save();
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

  return Object.freeze({ validateRequested, bindForMission, getForMission, dirForMission, list });
}
