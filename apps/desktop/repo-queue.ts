import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, matchesGlob, relative, sep, isAbsolute, join, resolve } from "node:path";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { Mission, MissionId, MissionQueueEntry, MissionTree, Run } from "../../packages/contracts/src/index.ts";
import { assertCleanSyntax, below, entry, verifyChain } from "../../packages/platform/src/index.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";

export interface RepoQueueService {
  onMissionOpened(id: MissionId, by?: string): void;
  onMissionReleased(id: MissionId): void;
  prepareResume(id: MissionId, expectedEpoch: number, by?: string): "resume" | "queued";
  assertQueuedCanResume(id: MissionId, expectedEpoch: number): boolean;
  removeFromQueue(id: MissionId): void;
  reconcile(): void;
  snapshot(): Readonly<Record<string, MissionQueueEntry>>;
}

type Waiter = Readonly<{ id: MissionId; repoRoot: string; queuedAt: number; pauseEpoch: number }>;
const maxBytes = 1_048_576;
const ended = (m: Mission) => m.controlState === "completed" || m.controlState === "cancelled";
const live = (r: Run) => r.state === "running" || r.state === "waiting_approval" || r.state === "draining";
const occupied = (r: Run) => r.state === "queued" || live(r);
const projectLive = (tree: MissionTree) => tree.runs.some(r => r.missionId === tree.root.id && live(r));
const inRepo = (repo: string, path: string) => path === repo || below(repo, path);
const ownerBlocked = (tree: MissionTree) => tree.approvals.some(a => a.state === "pending") || tree.incidents.some(i =>
  i.state !== "resolved" && (i.escalatedTo === "owner" || i.kind === "unknown_effects" || i.kind === "policy_violation" ||
    i.detail.requiresOwner === true || i.detail.requiresModelSwitch === true || i.detail.allAccountsExhausted === true));
const needsReview = (tree: MissionTree) => tree.unresolvedEffects.length > 0 || ownerBlocked(tree);
const unsafeToPause = (tree: MissionTree) => needsReview(tree) || projectLive(tree);
const unsafeToResume = (tree: MissionTree) => needsReview(tree) || tree.runs.some(occupied);
const waiting = (w: Waiter, m: Mission | null): m is Mission => !!m && !ended(m) &&
  (m.controlState === "active" ? m.epoch + 1 === w.pauseEpoch : m.epoch === w.pauseEpoch);

function conflict(userDetail: string): never {
  throw new CompanyError("conflict", "Repository queue conflict", { userDetail });
}

function metadata(path: string) {
  verifyChain(path);
  const st = entry(path);
  if (!st) return "";
  if (!st.isFile() || st.size > maxBytes) throw new Error("Invalid Git metadata");
  return readFileSync(path, "utf8");
}

function ignored(repo: string, git: string, dir: string) {
  const common = resolve(git, metadata(join(git, "commondir")).trim() || ".");
  const rules: { base: string; pattern: string; exclude: boolean; anchored: boolean }[] = [];
  function add(base: string, path: string) {
    for (const line of metadata(path).split(/\r?\n/)) {
      if (!line || line.startsWith("#")) continue;
      const raw = line.trimEnd().replace(/^!/, "").replace(/\/$/, "");
      if (raw) rules.push({ base, pattern: raw.replace(/^\//, ""), anchored: raw.includes("/"), exclude: !line.startsWith("!") });
    }
  }
  add(repo, join(common, "info", "exclude"));
  let current = repo;
  for (const part of relative(repo, dir).split(sep)) {
    add(current, join(current, ".gitignore"));
    current = join(current, part);
    const match = rules.findLast(rule => {
      const name = rule.anchored ? relative(rule.base, current).split(sep).join("/") : basename(current);
      return name === rule.pattern || matchesGlob(name, rule.pattern);
    });
    if (match?.exclude) return true;
  }
  return false;
}

function canonicalRepo(dir: string): string | null | undefined {
  assertCleanSyntax(dir);
  verifyChain(dir);
  const st = entry(dir);
  if (!st) return undefined;
  if (!st.isDirectory()) return null;
  for (let repo = dir; ; repo = dirname(repo)) {
    const marker = join(repo, ".git"), stat = entry(marker);
    if (stat) {
      verifyChain(marker);
      const pointer = stat.isDirectory() ? marker : /^gitdir: (.+)$/.exec(metadata(marker).trimEnd())?.[1];
      if (!pointer) throw new Error("Invalid Git pointer");
      const git = resolve(repo, pointer);
      verifyChain(git);
      if (!entry(join(git, "HEAD"))?.isFile()) throw new Error("Invalid Git root");
      return repo !== dir && ignored(repo, git, dir) ? null : repo;
    }
    if (dirname(repo) === repo) return null;
  }
}

function loadQueue(file: string): Map<MissionId, Waiter> {
  verifyChain(file);
  const st = entry(file);
  if (!st) return new Map();
  if (!st.isFile() || st.size > maxBytes) throw new Error("Invalid repository queue file");
  const data: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(data)) throw new Error("Invalid repository queue format");
  const out = new Map<MissionId, Waiter>();
  for (const v of data as unknown[]) {
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid repository queue record");
    const { id, repoRoot, queuedAt, pauseEpoch } = v as Record<string, unknown>;
    if (typeof id !== "string" || !id || typeof repoRoot !== "string" || !isAbsolute(repoRoot) || resolve(repoRoot) !== repoRoot ||
        typeof queuedAt !== "number" || !Number.isSafeInteger(queuedAt) || queuedAt < 0 ||
        typeof pauseEpoch !== "number" || !Number.isSafeInteger(pauseEpoch) || pauseEpoch < 2 || out.has(id as MissionId))
      throw new Error("Invalid repository queue record");
    assertCleanSyntax(repoRoot);
    out.set(id as MissionId, { id: id as MissionId, repoRoot, queuedAt, pauseEpoch });
  }
  return out;
}

export function createRepoQueue(root: string, store: CompanyStore, workspaces: MissionWorkspacesService,
  scheduleRoot: (id: MissionId) => void, changed?: (id: MissionId) => void): RepoQueueService {
  const dir = join(root, "run"), file = join(dir, "repo-queue.json");
  let rows: Map<MissionId, Waiter> | undefined;
  const queue = () => rows ??= loadQueue(file);

  function save(next: Map<MissionId, Waiter>): void {
    const data = JSON.stringify([...next.values()]);
    if (Buffer.byteLength(data) > maxBytes) throw new Error("Repository queue capacity exceeded");
    verifyChain(file);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    verifyChain(dir);
    const tmp = join(dir, `.repo-queue-${randomBytes(12).toString("hex")}.tmp`);
    verifyChain(tmp);
    const fd = openSync(tmp, "wx", 0o600);
    try {
      try { writeFileSync(fd, data, { flush: true }); } finally { closeSync(fd); }
      verifyChain(tmp);
      verifyChain(file);
      renameSync(tmp, file);
      rows = next;
    } finally {
      try { unlinkSync(tmp); } catch { /* already renamed or best-effort cleanup */ }
    }
  }

  function mission(id: MissionId): Mission | null {
    try { return store.getMission(id); }
    catch (error) {
      if (error instanceof CompanyError && error.code === "not_found") return null;
      throw error;
    }
  }

  // Cache only display probes; never make a scheduling decision on stale metadata.
  const cache = new Map<string, { until: number; root: ReturnType<typeof canonicalRepo> }>();
  function view(display = false) {
    if (!display || cache.size > 512) cache.clear();
    const bindings = new Map(workspaces.list().map(w => [w.missionId, w]));
    const probes = new Map<string, ReturnType<typeof canonicalRepo>>();
    const repoFor = (id: MissionId) => {
      const binding = bindings.get(id);
      if (!binding || binding.autoCreated) return null;
      const path = binding.projectDir;
      if (!probes.has(path)) {
        const prior = cache.get(path);
        if (prior && prior.until > Date.now()) return prior.root;
        const root = canonicalRepo(path);
        probes.set(path, root);
        if (display) cache.set(path, { root, until: Date.now() + 1000 });
      }
      return probes.get(path);
    };
    function holder(repo: string, except: MissionId): Mission | null {
      for (const [id, { projectDir }] of bindings) {
        const row = queue().get(id);
        if (id === except || (row?.repoRoot !== repo && !inRepo(repo, projectDir))) continue;
        const m = mission(id);
        if (!m || ended(m)) continue;
        const actual = repoFor(id);
        // A vanished binding is not proof of release; independent directories and nested repositories are separate.
        if (actual !== undefined && actual !== repo) continue;
        if (m.controlState === "active" || m.controlState === "pausing") return m;
        const tree = store.getMissionTree(id);
        if (tree.unresolvedEffects.length || tree.runs.some(r => r.missionId === id && occupied(r)) ||
            (!(row && waiting(row, m)) && ownerBlocked(tree))) return m;
      }
      return null;
    }
    return { bindings, repoFor, holder };
  }

  const waiters = () => [...queue().values()].filter(w => waiting(w, mission(w.id)));

  function remove(id: MissionId): boolean {
    if (!queue().has(id)) return false;
    const next = new Map(queue());
    next.delete(id);
    save(next);
    return true;
  }

  function append(w: Waiter): void {
    const next = new Map(queue());
    next.delete(w.id);
    next.set(w.id, w);
    save(next);
  }

  const enqueuedAudit = (by: string, blocker?: Mission | null) =>
    ({ by, reason: "repo_queued", ...(blocker ? { waitingOnMissionId: blocker.id } : {}) });

  function recordEnqueued(w: Waiter, m: Mission, audit: ReturnType<typeof enqueuedAudit>): void {
    store.recordSelfHealEvent(w.id, "mission", w.id, m.rev, "mission.queue_enqueued", "同一 Git 仓有项目在前，已进入排队",
      { ...audit, epoch: m.epoch, queuedAt: w.queuedAt });
  }

  function pauseForQueue(w: Waiter, blocker?: Mission | null, by = "system"): void {
    // Only used for a newly active mission or an exact persisted admission intent, never a discovered occupant.
    const audit = enqueuedAudit(by, blocker);
    const { mission: paused } = store.pauseMission(w.id, w.pauseEpoch - 1, audit);
    recordEnqueued(w, paused, audit);
  }

  function onMissionOpened(id: MissionId, by?: string): void {
    const m = store.getMission(id);
    if (m.controlState !== "active") return;
    const repos = view(), repoRoot = repos.repoFor(id);
    const old = queue().get(id), intent = old && waiting(old, m) ? old : undefined;
    if (intent && intent.repoRoot !== repoRoot) conflict("项目的排队仓库已变更或不可用，请先核对项目工作区。");
    if (!repoRoot) return;
    const first = waiters().find(w => w.repoRoot === repoRoot && w.id !== id);
    const blocker = repos.holder(repoRoot, id) ?? (first ? mission(first.id) : null);
    if (!intent && !blocker) return;
    if (unsafeToPause(store.getMissionTree(id))) conflict("项目仍有在途运行、待核实结果或待处理工单，暂不能加入同仓队列。");
    const w = intent ?? { id, repoRoot, queuedAt: Date.now(), pauseEpoch: m.epoch + 1 };
    if (!intent) append(w); // Record FIFO position before changing the ledger; replay only this generation after a crash.
    pauseForQueue(w, blocker, by);
    changed?.(id);
  }

  function reconcile(released?: MissionId): void {
    if (!queue().size) return;
    const repos = view(), dirty = new Set<MissionId>(), scheduled: MissionId[] = [], pending: Waiter[] = [];
    const path = released === undefined ? undefined : repos.bindings.get(released)?.projectDir;
    const recorded = released === undefined ? undefined : queue().get(released)?.repoRoot;
    const next = new Map(queue());
    for (const w of queue().values()) {
      if (released !== undefined && recorded !== w.repoRoot && !(path && inRepo(w.repoRoot, path))) continue;
      if (waiting(w, mission(w.id))) pending.push(w);
      else { next.delete(w.id); dirty.add(w.id); }
    }
    if (dirty.size) save(next);
    for (const w of pending) {
      const m = mission(w.id);
      if (!waiting(w, m) || m.controlState !== "active" || unsafeToPause(store.getMissionTree(w.id))) continue;
      pauseForQueue(w, repos.holder(w.repoRoot, w.id));
      dirty.add(w.id);
    }
    const seen = new Set<string>();
    for (const w of pending) {
      if (seen.has(w.repoRoot)) continue;
      seen.add(w.repoRoot); // No later waiter can pass a pausing or otherwise blocked head.
      const m = mission(w.id);
      if (!waiting(w, m) || m.controlState !== "paused" || repos.repoFor(w.id) !== w.repoRoot ||
          repos.holder(w.repoRoot, w.id) || unsafeToResume(store.getMissionTree(w.id))) continue;
      const audit = { by: "system", reason: "repo_queue_promoted" };
      const resumed = store.resumeMission(w.id, w.pauseEpoch, audit);
      store.recordSelfHealEvent(w.id, "mission", w.id, resumed.rev, "mission.queue_promoted", "同仓前单已结束，排队项目自动接力",
        { ...audit, epoch: resumed.epoch, queuedAt: w.queuedAt });
      remove(w.id); // Resume first: a crash before removal leaves an active occupant, not a lost waiter.
      dirty.add(w.id);
      scheduled.push(w.id);
    }
    for (const id of scheduled) scheduleRoot(id);
    for (const id of dirty) changed?.(id);
  }

  function resumeLane(id: MissionId, expectedEpoch: number, onlyQueued = false) {
    const m = mission(id);
    if (!m || m.controlState !== "paused" || m.epoch !== expectedEpoch) return;
    const row = queue().get(id), own = row && waiting(row, m) ? row : undefined;
    if (onlyQueued && !own) return;
    const tree = store.getMissionTree(id);
    // Match the ledger's scope: a still-running source chat is not a project attempt.
    if (projectLive(tree) || tree.runs.some(r => r.missionId === id && r.pendingUnknownEffects.length)) return;
    const repos = view(), repoRoot = repos.repoFor(id);
    if (own && own.repoRoot !== repoRoot) conflict("项目的排队仓库当前不可用或已变更，请先核对工作区。");
    if (!repoRoot) return;
    const lane = waiters().filter(w => w.repoRoot === repoRoot);
    const holder = repos.holder(repoRoot, id), head = lane[0];
    if (own && holder) {
      const position = lane.findIndex(w => w.id === id) + 1;
      conflict(`同一代码仓正由「${holder.title}」执行中，当前项目排在第 ${position} 位，前单完成后会自动接力启动；如需插队请先暂停当前项目。`);
    }
    const ahead = head && head.id !== id ? store.getMission(head.id) : null;
    if (own && ahead) conflict(`「${ahead.title}」排在前面，请等待同仓队列依次放行。`);
    return { m, tree, repoRoot, own, blocker: holder ?? ahead };
  }

  function prepareResume(id: MissionId, expectedEpoch: number, by = "owner"): "resume" | "queued" {
    const lane = resumeLane(id, expectedEpoch);
    if (!lane || lane.own || !lane.blocker) return "resume";
    const { m, tree, repoRoot, blocker } = lane;
    if (ownerBlocked(tree) || m.epoch < 2 || tree.runs.some(r => r.missionId === id && r.state === "queued"))
      conflict("项目仍有待批、须老板处理的事项或未派发的运行，或暂停代次无效，暂不能加入同仓队列。");
    const w = { id, repoRoot, queuedAt: Date.now(), pauseEpoch: m.epoch };
    append(w);
    recordEnqueued(w, m, enqueuedAudit(by, blocker));
    changed?.(id);
    return "queued";
  }

  function snapshot(): Readonly<Record<string, MissionQueueEntry>> {
    const lane = waiters();
    if (!lane.length) return Object.freeze({});
    const repos = view(true), positions = new Map<string, number>(), blockers = new Map<string, Mission>();
    const result: [MissionId, MissionQueueEntry][] = [];
    for (const w of lane) {
      const m = mission(w.id);
      if (!m) continue;
      const position = (positions.get(w.repoRoot) ?? 0) + 1;
      const blocker = blockers.get(w.repoRoot) ?? repos.holder(w.repoRoot, w.id) ?? m;
      positions.set(w.repoRoot, position);
      blockers.set(w.repoRoot, blocker);
      result.push([w.id, Object.freeze({ position, waitingOnMissionId: blocker.id, waitingOnTitle: blocker.title,
        repoRoot: w.repoRoot, queuedAt: w.queuedAt })]);
    }
    return Object.freeze(Object.fromEntries(result));
  }

  return Object.freeze({ onMissionOpened, onMissionReleased: reconcile, prepareResume, reconcile: () => reconcile(), snapshot,
    assertQueuedCanResume: (id: MissionId, epoch: number) => !!resumeLane(id, epoch, true)?.own,
    removeFromQueue(id: MissionId) { if (remove(id) && mission(id)) changed?.(id); } });
}
