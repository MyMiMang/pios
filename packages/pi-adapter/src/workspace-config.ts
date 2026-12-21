import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, opendirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, parse, relative, resolve } from "node:path";
import type { ProjectFolderSummary, WorkspaceDirView } from "../../contracts/src/index.ts";
import {
  assertCleanSyntax, below, entry, isForeignProductName, verifyChain, writerFixtureBase, type Writer,
} from "../../platform/src/index.ts";
import { RuntimeError } from "../../runtime/src/index.ts";

const MAX_AGENTS_BYTES = 65_536;
const MAX_SCAN_ENTRIES = 256;
const MAX_PROJECT_LIST = 64;
const AGENTS_FILENAMES = ["AGENTS.md", "CLAUDE.md"] as const;
const SKIP_PROJECT_NAMES = new Set(["node_modules", ".git", "dist", "build", "target"]);

export type AgentsContextFile = Readonly<{ path: string; content: string }>;

export interface PiWorkspaceConfig {
  readonly defaultPath: string;
  get(): WorkspaceDirView;
  set(rawPath: string | null): WorkspaceDirView;
  resolvedDir(): string;
  isGitDir(dir?: string): boolean;
  listProjects(dir?: string): readonly ProjectFolderSummary[];
  ensureProjectDir(missionId: string, title: string): string;
  validateProjectDir(rawPath: string, fullAccess: boolean): string;
  readAgentsFiles(dir?: string): AgentsContextFile[];
  readRoleAgentFiles(roleTitle: string, dir?: string): AgentsContextFile[];
}

function fold(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function isProtectedSystemDir(absPath: string): boolean {
  const lowered = fold(absPath);
  if (process.platform === "win32") {
    return /^[a-z]:[\\/](windows|program files(?: \(x86\))?|programdata)([\\/]|$)/i.test(lowered);
  }
  return /^\/(system|applications|etc|usr|bin|sbin|boot|dev|proc|sys|private\/etc|private\/var\/db|library\/keychains)(\/|$)/i.test(lowered);
}

function isBlockedCredentialSegment(absPath: string): boolean {
  for (const part of absPath.split(/[\\/]/)) {
    const f = fold(part);
    if (f === ".agents" || f === ".pi" || f === ".ssh" || f === ".aws" || f === ".gnupg" || f === "keychains") {
      return true;
    }
  }
  return false;
}

function hasForeignProductSegment(targetPath: string): boolean {
  return targetPath.split(/[\\/]/).some(part => Boolean(part) && isForeignProductName(part));
}

function canonicalOrResolve(path: string): string {
  try { return realpathSync.native(path); } catch { return resolve(path); }
}

function sanitizeProjectSlug(missionId: string, title: string): string {
  const cleaned = title
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "");
  const prefix = Array.from(cleaned).slice(0, 32).join("") || "project";
  const safePrefix = isForeignProductName(prefix) || isBlockedCredentialSegment(prefix) ? "project" : prefix;
  const suffix = missionId.replace(/[^a-zA-Z0-9]/g, "").slice(-6).toLowerCase() || randomBytes(3).toString("hex");
  return `${safePrefix}-${suffix}`;
}

export function createPiWorkspaceConfig(writer: Pick<Writer, "root">): PiWorkspaceConfig {
  const fixtureBase = "info" in writer ? writerFixtureBase(writer as Writer) : undefined;
  const home = homedir();
  const defaultPath = fixtureBase || !home ? join(writer.root, "workspace") : join(home, "PiOS");
  const configPath = join(writer.root, "pi-workspace.json");

  function ensureDefaultDir(): string {
    mkdirSync(defaultPath, { recursive: true, mode: fixtureBase ? 0o700 : 0o755 });
    verifyChain(defaultPath);
    const st = entry(defaultPath);
    if (!st?.isDirectory()) throw new RuntimeError("workspace_unavailable", "integrity_error");
    return defaultPath;
  }

  function validateCustomDir(rawPath: string): string {
    if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.length > 1024) {
      throw new RuntimeError("invalid_workspace_dir", "bad_request");
    }
    const trimmed = rawPath.trim();
    if (!isAbsolute(trimmed)) throw new RuntimeError("invalid_workspace_dir", "bad_request");
    try {
      assertCleanSyntax(trimmed, process.platform === "win32");
    } catch {
      throw new RuntimeError("invalid_workspace_dir", "bad_request");
    }
    const abs = resolve(trimmed);
    if (abs === parse(abs).root) throw new RuntimeError("protected_workspace_dir", "denied");

    const home = homedir();
    const homeResolved = home ? canonicalOrResolve(home) : "";
    if (isProtectedSystemDir(abs) || isBlockedCredentialSegment(abs)) {
      throw new RuntimeError("protected_workspace_dir", "denied");
    }
    if (!existsSync(abs)) throw new RuntimeError("workspace_not_found", "not_found");

    const leafStat = lstatSync(abs);
    if (leafStat.isSymbolicLink()) throw new RuntimeError("protected_workspace_dir", "denied");
    if (!leafStat.isDirectory()) throw new RuntimeError("invalid_workspace_dir", "bad_request");

    let real: string;
    try {
      real = realpathSync.native(abs);
    } catch {
      throw new RuntimeError("protected_workspace_dir", "denied");
    }
    if (real === parse(real).root) throw new RuntimeError("protected_workspace_dir", "denied");
    if (homeResolved && fold(real) === fold(homeResolved)) {
      throw new RuntimeError("protected_workspace_dir", "denied");
    }
    if (isProtectedSystemDir(real) || isBlockedCredentialSegment(real)) {
      throw new RuntimeError("protected_workspace_dir", "denied");
    }

    const rootResolved = canonicalOrResolve(writer.root);
    const defaultResolved = canonicalOrResolve(defaultPath);
    const fixtureResolved = fixtureBase ? canonicalOrResolve(fixtureBase) : undefined;
    const realFold = fold(real);
    const rootFold = fold(rootResolved);
    if (realFold === rootFold || below(realFold, rootFold)) {
      throw new RuntimeError("protected_workspace_dir", "denied");
    }
    const isUnderDefault = realFold === fold(defaultResolved) || below(fold(defaultResolved), realFold);
    if (below(rootFold, realFold) && !isUnderDefault) {
      throw new RuntimeError("protected_workspace_dir", "denied");
    }

    const checkTarget = isUnderDefault
      ? relative(defaultResolved, real)
      : (fixtureResolved && below(fixtureResolved, real) ? relative(fixtureResolved, real) : real);
    if (checkTarget && hasForeignProductSegment(checkTarget)) {
      throw new RuntimeError("protected_workspace_dir", "denied");
    }

    try {
      verifyChain(real);
      const st = entry(real);
      if (!st?.isDirectory()) throw new RuntimeError("invalid_workspace_dir", "bad_request");
    } catch (error) {
      if (error instanceof RuntimeError) throw error;
      throw new RuntimeError("protected_workspace_dir", "denied");
    }
    return real;
  }

  function loadCustom(): string | null {
    if (!existsSync(configPath)) return null;
    try {
      verifyChain(configPath);
      const st = lstatSync(configPath);
      if (st.isSymbolicLink() || !st.isFile() || st.size > 8192) return null;
      const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
      if (!parsed || typeof parsed !== "object" || !("path" in parsed) || typeof parsed.path !== "string") return null;
      return validateCustomDir(parsed.path);
    } catch {
      return null;
    }
  }

  function saveCustom(path: string | null) {
    if (path === null) {
      if (existsSync(configPath)) {
        verifyChain(configPath);
        unlinkSync(configPath);
      }
      return;
    }
    const tmp = join(writer.root, `.pi-workspace-${randomBytes(6).toString("hex")}.tmp`);
    verifyChain(tmp);
    writeFileSync(tmp, JSON.stringify({ path }, null, 2), { mode: 0o600 });
    try {
      renameSync(tmp, configPath);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  function readAgentsFiles(dir?: string): AgentsContextFile[] {
    const targetDir = dir ?? resolvedDir();
    if (!existsSync(targetDir)) return [];
    const results: AgentsContextFile[] = [];
    for (const filename of AGENTS_FILENAMES) {
      const candidate = join(targetDir, filename);
      if (!below(targetDir, candidate) || !existsSync(candidate)) continue;
      try {
        verifyChain(candidate);
        const st = lstatSync(candidate);
        if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > MAX_AGENTS_BYTES) continue;
        const content = readFileSync(candidate, "utf8").trim();
        if (content) results.push(Object.freeze({ path: filename, content }));
      } catch {
        /* ignore unreadable or symlinked context files */
      }
    }
    return results;
  }

  function readRoleAgentFiles(roleTitle: string, dir?: string): AgentsContextFile[] {
    const targetDir = dir ?? resolvedDir();
    const agentsDir = join(targetDir, ".pios", "agents");
    if (!existsSync(agentsDir)) return [];
    const slug = roleTitle.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/-+/g, "-").replace(/^[-_.]+|[-_.]+$/g, "");
    const names = [...new Set(["default.md", ...(slug ? [`${slug}.md`] : [])])];
    const results: AgentsContextFile[] = [];
    for (const filename of names) {
      const candidate = join(agentsDir, filename);
      if (!below(agentsDir, candidate) || !existsSync(candidate)) continue;
      try {
        verifyChain(candidate);
        const st = lstatSync(candidate);
        if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > 32_768) continue;
        const content = readFileSync(candidate, "utf8").trim();
        if (content) results.push(Object.freeze({ path: `.pios/agents/${filename}`, content }));
      } catch {
        /* ignore unreadable or symlinked role files */
      }
    }
    return results;
  }

  function resolvedDir(): string {
    return loadCustom() ?? ensureDefaultDir();
  }

  function isGitDir(dir?: string): boolean {
    const targetDir = dir ?? resolvedDir();
    if (!existsSync(targetDir)) return false;
    try {
      const st = lstatSync(join(targetDir, ".git"));
      return st.isDirectory() || st.isFile();
    } catch {
      return false;
    }
  }

  function listProjects(dir?: string): readonly ProjectFolderSummary[] {
    const targetDir = dir ?? resolvedDir();
    if (!existsSync(targetDir) || isGitDir(targetDir)) return Object.freeze([]);
    const items: ProjectFolderSummary[] = [];
    let scanned = 0;
    let handle;
    try {
      handle = opendirSync(targetDir);
      for (;;) {
        const dirent = handle.readSync();
        if (!dirent || scanned >= MAX_SCAN_ENTRIES) break;
        scanned += 1;
        const name = dirent.name;
        if (!name || name.startsWith(".") || SKIP_PROJECT_NAMES.has(name.toLowerCase())) continue;
        if (hasForeignProductSegment(name) || isBlockedCredentialSegment(name)) continue;
        const childPath = join(targetDir, name);
        if (!below(targetDir, childPath)) continue;
        try {
          const st = lstatSync(childPath);
          if (st.isSymbolicLink() || !st.isDirectory()) continue;
          const agentsFiles = readAgentsFiles(childPath).map(f => f.path);
          items.push(Object.freeze({
            name,
            path: childPath,
            isGitRepo: isGitDir(childPath),
            agentsFiles: Object.freeze(agentsFiles),
            updatedAt: Math.round(st.mtimeMs),
          }));
        } catch {
          /* skip unreadable child */
        }
      }
    } catch {
      return Object.freeze([]);
    } finally {
      try { handle?.closeSync(); } catch { /* ignore */ }
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
    return Object.freeze(items.slice(0, MAX_PROJECT_LIST));
  }

  function ensureProjectDir(missionId: string, title: string): string {
    const base = resolvedDir();
    const baseReal = canonicalOrResolve(base);
    if (isGitDir(baseReal)) return baseReal;
    const slug = sanitizeProjectSlug(missionId, title);
    const candidate = join(baseReal, slug);
    if (!below(baseReal, candidate) || hasForeignProductSegment(slug) || isBlockedCredentialSegment(slug)) {
      throw new RuntimeError("protected_workspace_dir", "denied");
    }
    mkdirSync(candidate, { recursive: true, mode: fixtureBase ? 0o700 : 0o755 });
    verifyChain(candidate);
    const st = entry(candidate);
    if (!st?.isDirectory()) throw new RuntimeError("workspace_unavailable", "integrity_error");
    return canonicalOrResolve(candidate);
  }

  function validateProjectDir(rawPath: string, fullAccess: boolean): string {
    const real = validateCustomDir(rawPath);
    if (fullAccess) return real;
    const baseReal = canonicalOrResolve(resolvedDir());
    if (fold(real) === fold(baseReal) || below(fold(baseReal), fold(real))) return real;
    throw new RuntimeError("outside_workspace", "denied");
  }

  function get(): WorkspaceDirView {
    const custom = loadCustom();
    const path = custom ?? ensureDefaultDir();
    const agentsFiles = readAgentsFiles(path).map(f => f.path);
    const git = isGitDir(path);
    const projects = git ? Object.freeze([]) : listProjects(path);
    return Object.freeze({
      path,
      defaultPath,
      isCustom: custom !== null,
      agentsFiles: Object.freeze(agentsFiles),
      isGitRepo: git,
      projects,
    });
  }

  function set(rawPath: string | null): WorkspaceDirView {
    if (rawPath === null) {
      saveCustom(null);
      return get();
    }
    const validated = validateCustomDir(rawPath);
    saveCustom(validated);
    return get();
  }

  return Object.freeze({
    defaultPath, get, set, resolvedDir, isGitDir, listProjects, ensureProjectDir, validateProjectDir,
    readAgentsFiles, readRoleAgentFiles,
  });
}
