import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { ArtifactId, MissionId, QaCompletionRequirement, QaTargetIdentity, RoleVersion, Run } from "../../packages/contracts/src/index.ts";
import { wrapReadOnlyShell } from "../../packages/pi-adapter/src/index.ts";
import { computeBundleDigest } from "../../packages/platform/src/bundle-digest.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";

function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", ["--no-optional-locks", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
    "-c", "core.untrackedCache=false", ...args], { cwd, encoding: "utf8", timeout: 15000, windowsHide: true,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "" } });
  return r.status === 0 ? r.stdout.trimEnd() : undefined;
}
function repository(dir: string) {
  const path = git(dir, "rev-parse", "--show-toplevel");
  return path && isAbsolute(path) ? realpathSync.native(path) : undefined;
}
export function resolveQaRunPolicy(store: CompanyStore, run: Run, role: RoleVersion, ws?: MissionWorkspacesService, writerRoot?: string) {
  const task = role.kind === "specialist" && run.target.kind === "task" ? store.getTask(run.target.taskId) : undefined;
  const qaVerification = task?.spec.qaVerification === true;
  const roots = new Set<string>();
  if (qaVerification && task) {
    for (const dir of [ws?.dirForMission(run.missionId), ws?.dirForDepartment?.(task.departmentId)]) {
      if (!dir || !existsSync(dir)) continue;
      roots.add(resolve(dir)); roots.add(realpathSync.native(dir));
      const repo = repository(dir);
      if (repo) roots.add(repo);
    }
  }
  const readOnlyRoots = [...roots];
  let qaShellSandboxAvailable = false;
  if (writerRoot && roots.size) try {
    wrapReadOnlyShell("/bin/sh", [], readOnlyRoots, join(writerRoot, "pi-tmp", run.execSessionId));
    qaShellSandboxAvailable = true;
  } catch { /* no shell capability */ }
  return { qaVerification, qaShellSandboxAvailable, readOnlyRoots,
    readonlySandboxVerified: (names: readonly string[]) => qaVerification && !names.some(n =>
      ["pi.write", "pi.patch", "pi.edit", "workspace.write", "sandbox.exec"].includes(n) ||
      (!qaShellSandboxAvailable && ["pi.bash", "pi.terminal"].includes(n))) };
}
function safeDirectory(repo: string, path: string) {
  const rel = relative(repo, path);
  if (!rel || isAbsolute(rel) || rel.split(sep)[0] === "..") return false;
  let current = repo;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    if (!existsSync(current) || !lstatSync(current).isDirectory()) return false;
  }
  return realpathSync.native(path) === path;
}
export function resolveMissionQaTarget(store: CompanyStore, id: MissionId, ws?: MissionWorkspacesService,
  report?: ArtifactId, expectedQaRoleIds?: readonly string[]) {
  const { root, tasks } = store.getMissionTree(id);
  const rules = [...root.hardConstraints, ...root.acceptance.flatMap(c => [c.requirement, c.check])]
    .flatMap(line => line.split(/[，,。；;\n]/u))
    .filter(line => !/(?:无需|不必|不要求|不涉及|不需要|不应|不得|不要|禁止|不推|不打包|未要求|可选|如需|如果|do not|not required)/iu.test(line)).join("\n");
  const explicit = store.hasQaRequirement(id);
  if (!explicit && !/独立.{0,10}验收|QA\s*验收|buildHash|independent QA/i.test(rules)) return { enforced: false as const };
  const dir = ws?.dirForMission(id) ?? tasks.filter(t => t.depth === 1 && t.state !== "cancelled").map(t => ws?.dirForDepartment?.(t.departmentId)).find(Boolean);
  const repo = dir && repository(dir);
  if (!repo) {
    if (!explicit && (!dir || !existsSync(join(dir, ".git")))) return { enforced: false as const };
    throw new CompanyError("conflict", "QA requires a verifiable Git workspace");
  }
  const codeHead = git(repo, "rev-parse", "--verify", "HEAD^{commit}");
  if (!codeHead || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(codeHead)) throw new CompanyError("conflict", "QA cannot verify HEAD");
  const filters = git(repo, "config", "--local", "--list", "--includes");
  if (filters === undefined || /^filter\..*\.(clean|process)=/im.test(filters)) throw new CompanyError("conflict", "QA cannot safely inspect Git filters");
  const status = git(repo, "status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none");
  if (status === undefined) throw new CompanyError("conflict", "QA cannot verify worktree");
  const dirtyFilesCount = status ? status.split("\n").length : 0;
  const tauri = join(repo, "apps/desktop/src-tauri");
  const candidates = [join(tauri, "target/release/bundle/macos/PiOS.app")];
  if (report) try {
    const meta = store.getArtifact(report);
    if (meta.missionId === id && meta.sizeBytes <= 262144) {
      const text = new TextDecoder().decode(store.exportArtifact(report));
      for (const path of text.match(/[^\s`"'()]+\.app\b/g) ?? []) candidates.push(resolve(repo, path));
    }
  } catch { /* preflight handles invalid report ids */ }
  const bundle = candidates.find(path => safeDirectory(repo, path));
  if (!bundle && /离线包|安装包|离线打包|offline (bundle|package)|\.app\b/i.test(rules)) throw new CompanyError("conflict", "QA bundle missing");
  const runtime = join(tauri, "runtime");
  const target = bundle ?? (safeDirectory(repo, runtime) && existsSync(join(runtime, "release-manifest.json")) ? runtime : null);
  const digest = target && computeBundleDigest(target);
  const identity: QaTargetIdentity = target && digest ? { codeHead, buildHash: digest, bundleDigest: digest,
    buildSource: bundle ? "bundle" : "staged_runtime", bundleRelPath: relative(repo, target) } : { codeHead, buildHash: codeHead, buildSource: "git_head" };
  const requirement: QaCompletionRequirement = { expectedBuildHash: identity.buildHash, expectedCodeHead: codeHead,
    expectedBuildSource: identity.buildSource, ...(digest ? { expectedBundleDigest: digest } : {}), ...(expectedQaRoleIds ? { expectedQaRoleIds } : {}) };
  return { enforced: true as const, dirtyFilesCount, identity, requirement };
}
