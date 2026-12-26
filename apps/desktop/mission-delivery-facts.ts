import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import type { CompanyStore } from "../../packages/company/src/index.ts";
import type { ArtifactId, Mission, MissionId } from "../../packages/contracts/src/index.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";

type GitFacts = Readonly<{
  branch: string; head: string; shortHead: string; subject: string; dirtyFilesCount: number | null;
  originMain: string | null; ahead: number | null; behind: number | null; latestCodeAt: number | null;
}>;
type BundleFacts = Readonly<{ status: "fresh" | "stale"; path: string; builtAt: number } |
  { status: "missing" | "not_applicable" }>;
type DeliveryFacts = Readonly<{
  git: GitFacts | null; gitUnavailable: boolean; pushedToOriginMain: boolean; bundle: BundleFacts;
  missingItems: readonly string[]; requiredMissingItems: readonly string[];
}>;

// Never resolve through a symlink, even in an ancestor of a reported package.
function safeStat(path: string) {
  if (!isAbsolute(path)) return null;
  const full = resolve(path), root = parse(full).root;
  let current = root;
  try {
    let info = lstatSync(root);
    for (const part of full.slice(root.length).split(sep).filter(Boolean)) {
      if (!info.isDirectory() || info.isSymbolicLink()) return null;
      current = join(current, part);
      info = lstatSync(current);
    }
    return info.isSymbolicLink() ? null : info;
  } catch { return null; }
}

function repository(dir: string) {
  for (let path = dir;; path = dirname(path)) {
    try {
      const marker = lstatSync(join(path, ".git"));
      return { root: path, safe: !marker.isSymbolicLink() && (marker.isDirectory() || marker.isFile()) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return { root: path, safe: false };
    }
    if (dirname(path) === path) return null;
  }
}

function gitFacts(root: string): GitFacts | null {
  const deadline = performance.now() + 2_000;
  const sink = process.platform === "win32" ? "NUL" : "/dev/null";
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: sink, GIT_NO_REPLACE_OBJECTS: "1", LC_ALL: "C",
  };
  function git(args: string[], configs: string[] = []) {
    const left = Math.ceil(deadline - performance.now());
    if (left <= 0) return null;
    const result = spawnSync("git", ["--no-pager", `--work-tree=${root}`, "-c", "core.fsmonitor=false",
      "-c", "core.untrackedCache=false", ...configs.flatMap(config => ["-c", config]), ...args],
    { cwd: root, env, encoding: "utf8", timeout: left, killSignal: "SIGKILL", maxBuffer: 512 * 1024, windowsHide: true });
    return result.error ? null : { ok: result.status === 0, status: result.status, text: result.stdout ?? "" };
  }
  const log = git(["log", "-1", "--no-show-signature", "--format=%H%x00%ct%x00%s", "HEAD", "--"]);
  if (!log?.ok) return null;
  const [head, at, subject = ""] = log.text.trimEnd().split("\0");
  const validHash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  if (!head || !validHash.test(head)) return null;
  const symbolic = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = symbolic?.ok ? symbolic.text.trim() : "未切到分支";
  const shortHead = head.slice(0, 7);
  const ref = git(["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main^{commit}"]);
  const hash = ref?.ok ? ref.text.trim() : "";
  const originMain = validHash.test(hash) ? hash : null;
  const count = originMain && git(["rev-list", "--left-right", "--count", `${originMain}...${head}`, "--"]);
  const counts = count && count.ok ? /^(\d+)\s+(\d+)$/.exec(count.text.trim()) : null;
  // Status can invoke configured clean filters. Disable all effective filter drivers.
  const filters = git(["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process|required)$"]);
  const filterKeys = filters?.ok ? [...new Set(filters.text.split("\0").filter(Boolean))] : [];
  const status = filters && (filters.ok || filters.status === 1) && filterKeys.length <= 128
    ? git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=all"],
      filterKeys.map(key => `${key}=${key.endsWith(".required") ? "false" : ""}`)) : null;
  const changed = git(["log", "-1", "--no-show-signature", "--format=%ct", "HEAD", "--", ".", ":!docs"]);
  const codeAt = changed?.ok && changed.text.trim() ? Number(changed.text.trim()) : Number(at);
  return { branch, head, shortHead, subject, originMain,
    ahead: counts ? Number(counts[2]) : null, behind: counts ? Number(counts[1]) : null,
    dirtyFilesCount: status?.ok ? status.text.split("\0").filter(Boolean).length : null,
    latestCodeAt: codeAt > 0 && Number.isFinite(codeAt) ? codeAt * 1000 : null };
}

const bundleWords = /离线包|离线(?:构建|安装|打包)|安装包|打包|\boffline\s+(?:bundle|package)|\.(?:app|dmg|exe|appimage)\b/i;
function deliveryRequirements(mission: Mission) {
  const rules = [...mission.hardConstraints, ...mission.acceptance.flatMap(c => [c.requirement, c.check])]
    .flatMap(line => line.split(/[，,。；;\n]/u))
    .filter(line => !/(?:无需|不必|不要求|不涉及|不需要|不应|不得|不要|禁止|不推|不打包|未要求|可选|如需|如果|(?:do not|not required))/iu.test(line));
  return {
    push: rules.some(line => /\bmain\b/i.test(line) && /推|\bpush(?:ed)?\b|一致|已同步/i.test(line)),
    bundle: rules.some(line => bundleWords.test(line) && /打|构建|生成|交付|提供|输出|路径|build|deliver|package/i.test(line)),
  };
}

const piosBundle = "apps/desktop/src-tauri/target/release/bundle/macos/PiOS.app";
const tauriConfig = "apps/desktop/src-tauri/tauri.conf.json";
const pathExtension = /\.(?:app|dmg|exe|appimage)$/i;
function reportedPaths(text: string) {
  const paths = new Set<string>();
  // Markdown code, quoted paths, absolute paths with spaces, and bare relative paths.
  for (const match of text.matchAll(/`([^`\r\n]+)`|"([^"\r\n]+)"|'([^'\r\n]+)'|((?:[A-Za-z]:[\\/]|\/)[^\r\n`"'<>|，。；、：！？]*?\.(?:app|dmg|exe|appimage)(?![\w.-]))|((?:\.{1,2}[\\/])?[\w.@-]+(?:[\\/][\w.@-]+)+)/giu)) {
    const path = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? "").trim();
    if (pathExtension.test(path)) paths.add(path);
    if (paths.size >= 40) break;
  }
  return paths;
}

function probeBundle(path: string, canonical: boolean) {
  if (/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(path)) return null;
  const info = safeStat(path);
  if (!info) return null;
  if (/\.app$/i.test(path)) {
    if (!info.isDirectory()) return null;
    const linked = join(path, canonical ? "Contents/MacOS/pios-desktop" : "Contents/Info.plist");
    const built = safeStat(linked);
    if (!built?.isFile() || built.size === 0) return null;
    return built.mtimeMs;
  }
  return info.isFile() && info.size > 0 ? info.mtimeMs : null;
}

function bundleFacts(root: string | null, expected: boolean, report: string, threshold: number): BundleFacts {
  if (!root || !expected) return { status: expected ? "missing" : "not_applicable" };
  let stale: BundleFacts | null = null;
  for (const raw of new Set([piosBundle, ...reportedPaths(report)])) {
    const path = resolve(root, raw), within = relative(root, path);
    if (!within || within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) continue;
    const builtAt = probeBundle(path, within === piosBundle || /(?:^|[\\/])PiOS\.app$/i.test(path));
    if (builtAt === null) continue;
    if (builtAt >= threshold) return { status: "fresh", path, builtAt };
    if (stale?.status !== "stale" || builtAt > stale.builtAt) stale = { status: "stale", path, builtAt };
  }
  return stale ?? { status: "missing" };
}

export function collectMissionDeliveryFacts(store: CompanyStore, missionId: MissionId, artifactId: ArtifactId,
  workspaces?: MissionWorkspacesService): DeliveryFacts {
  const { root, tasks } = store.getMissionTree(missionId);
  const { openedAt, conclusion } = store.missionCompletionReceiptContext(missionId);
  const artifact = store.getArtifact(artifactId);
  let report = conclusion.slice(0, 24_000);
  if (artifact.sizeBytes <= 256 * 1024 && /^(?:text\/|application\/(?:json|markdown)\b)/i.test(artifact.mediaType)) {
    try { report += `\n${new TextDecoder().decode(store.exportArtifact(artifact.id))}`; }
    catch { /* Unverified text is not evidence. */ }
  }
  const required = deliveryRequirements(root);
  let dir: string | null = null, workspaceUnavailable = false;
  try {
    dir = workspaces?.dirForMission(missionId) ?? tasks.filter(task => task.depth === 1 && task.state !== "cancelled")
      .map(task => workspaces?.dirForDepartment(task.departmentId)).find(Boolean) ?? null;
  } catch { workspaceUnavailable = true; }
  const safeDir = dir && safeStat(dir)?.isDirectory() ? resolve(dir) : null;
  const repo = safeDir ? repository(safeDir) : null;
  const git = repo?.safe ? gitFacts(repo.root) : null;
  const gitUnavailable = workspaceUnavailable || (!!dir && !safeDir) || (!!repo && !git);
  const pushedToOriginMain = !!git?.originMain && git.ahead === 0 && git.dirtyFilesCount === 0;
  const bundleRoot = repo?.root ?? safeDir;
  const expected = required.bundle || (!!bundleRoot && !!safeStat(join(bundleRoot, tauriConfig))?.isFile()) ||
    bundleWords.test([root.goal, ...root.hardConstraints, ...root.acceptance.flatMap(c => [c.requirement, c.check]), artifact.title, report].join("\n"));
  const bundle = bundleFacts(bundleRoot, expected, report, Math.max(openedAt, git?.latestCodeAt ?? 0));
  const pushGap = !pushedToOriginMain && (repo || gitUnavailable || required.push)
    ? gitUnavailable || (git?.originMain && git.ahead === null) || (git && git.dirtyFilesCount === null)
      ? "核对代码和推送状态（这次未能确认是否已到 origin/main）。"
      : "把本次代码提交并推送到 origin/main。" : null;
  const bundleGap = bundle.status === "stale" ? "重新打本次离线包（现有包太旧）。"
    : bundle.status === "missing" ? "打出本次离线包并给出路径。" : null;
  return { git, gitUnavailable, pushedToOriginMain, bundle,
    missingItems: [...(pushGap ? [pushGap] : []), ...(bundleGap ? [bundleGap] : [])],
    requiredMissingItems: [...(required.push && pushGap ? [pushGap] : []), ...(required.bundle && bundleGap ? [bundleGap] : [])],
  };
}

function localTime(at: number) {
  const d = new Date(at), pad = (n: number) => `${n}`.padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
const line = (text: string, max: number) => text.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\s]+/gu, " ").trim().slice(0, max);

export function formatMissionCompletionReceipt(details: { title: string; goal: string; conclusion: string;
  artifactTitle: string; completionPath: "head" | "executive" }, facts: DeliveryFacts) {
  const { git, bundle } = facts;
  const push = git ? (facts.pushedToOriginMain ? "已推送至 origin/main（按本地记录核对，未联网）"
    : (git.originMain && git.ahead === null) || git.dirtyFilesCount === null ? "未能确认是否已推送至 origin/main"
    : `尚未完整推送至 origin/main${git.originMain ? "" : "（本地没有 origin/main 的记录）"}`) : null;
  const code = git ? `提交 ${git.head}（短号 ${git.shortHead}，分支 ${git.branch}）。${push}。` +
    `${git.originMain ? ` 本地记录的 origin/main：${git.originMain}。` : ""}` +
    `${git.ahead ? ` 本地领先 ${git.ahead} 个提交。` : ""}${git.behind ? ` 本地落后 ${git.behind} 个提交。` : ""}` +
    `${git.dirtyFilesCount ? ` 还有 ${git.dirtyFilesCount} 个文件未提交。` : git.dirtyFilesCount === null ? " 未能核对是否有未提交文件。" : ""}`
    : facts.gitUnavailable ? "工作目录或 Git 状态未能核对，不能确认是否已推送至 origin/main。"
      : "非代码仓库项目（不涉及推送 origin/main 与离线打包）。";
  const bundleNote = bundle.status === "fresh" || bundle.status === "stale"
    ? `${bundle.status === "stale" ? "只找到旧包：" : "找到本次离线包："}${bundle.path}（构建时间：${localTime(bundle.builtAt)}，本机时间）。`
    : bundle.status === "missing" ? "没有找到可核对的离线包。" : "本单不涉及离线打包。";
  const needsOwnerAction = facts.requiredMissingItems.length > 0;
  const ownerAction = needsOwnerAction ? "不用你亲自补；如需按立项要求继续交付，请确认何时安排补齐上面的缺项。"
    : facts.missingItems.length ? "如需补推主分支或补打离线包请告知，暂不需要则无需你操作。"
    : bundle.status === "fresh" ? "无需你操作，新离线包已就绪，可按上述路径换装。" : "无需你操作。";
  const conclusion = line(details.conclusion.split(/\r?\n/u).find(value => /[\p{L}\p{N}]/u.test(value)) ?? "", 280);
  return { needsOwnerAction, content: [
    `【项目结项回执】${line(details.title, 240)}（${details.completionPath === "head" ? "小组直接交付" : "总控验收交付"}）`,
    `结论：${line(details.goal, 220)}；已验收并交付《${line(details.artifactTitle, 240)}》。${conclusion ? `验收说明：${conclusion}` : ""}`,
    `代码与推送：${code}`, `离线包：${bundleNote}`,
    `还差什么：${facts.missingItems.length ? `\n${facts.missingItems.map(item => `- ${item}`).join("\n")}` : "无缺失项"}`,
    `是否需要你操作：${ownerAction}`,
  ].join("\n") };
}
