import { createHash } from "node:crypto";
import type { CompanyStore } from "../../packages/company/src/index.ts";
import { isCliKind, type ErrorCode, type HindsightCommand, type HindsightConfig, type HindsightPatch,
  type HindsightStatus, type ModelPick } from "../../packages/contracts/src/index.ts";
import { departmentSemanticNamespace, learningPolicy, type SemanticAdapter } from "../../packages/learning/src/index.ts";
import { hindsightIndex } from "../../packages/learning/src/hindsight-adapter.ts";
import { daemon } from "../../packages/platform/src/hindsight-daemon.ts";
import { hindsightHttp, HindsightPrivacyError } from "../../packages/platform/src/hindsight-http.ts";
import { hindsightInstaller, type HindsightFixture } from "../../packages/platform/src/hindsight-install.ts";
import { HindsightCommandError } from "../../packages/platform/src/hindsight-process.ts";
import { recentRestarts, reserveRestart } from "./health-policy.ts";
import { hindsightStore } from "../../packages/platform/src/hindsight-store.ts";
import type { Writer } from "../../packages/platform/src/index.ts";
import { endpoint, resourceRequest, RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";

const defaults: HindsightConfig = {
  enabled: false, mode: "local", mirror: "auto", proxyId: null, embeddingModel: "intfloat/multilingual-e5-small",
  reranker: "ms-marco-MultiBERT-L-12", llmModel: null, remoteUrl: null, hasRemoteKey: false,
};
function check(condition: unknown, code: ErrorCode = "bad_request"): asserts condition {
  if (!condition) throw new RuntimeError(code, code);
}
function validate(config: HindsightConfig) {
  check(typeof config.enabled === "boolean" && typeof config.hasRemoteKey === "boolean" &&
    ["local","remote"].includes(config.mode) && ["auto","official","china"].includes(config.mirror) &&
    ["intfloat/multilingual-e5-small","BAAI/bge-m3"].includes(config.embeddingModel) &&
    ["ms-marco-MultiBERT-L-12","ms-marco-MiniLM-L-12-v2","off"].includes(config.reranker));
  const id = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(v);
  check(config.proxyId === null || id(config.proxyId));
  const model = config.llmModel;
  if (model !== null) check(model && Object.keys(model).length === 2 && id(model.provider) &&
    typeof model.model === "string" && model.model.length > 0 && model.model.length <= 240 &&
    !/[\s\\?#{}\p{Cc}]/u.test(model.model));
  if (config.remoteUrl !== null) endpoint(config.remoteUrl);
  check(!config.hasRemoteKey || config.remoteUrl);
  check(Object.keys(config).every(k => Object.hasOwn(defaults, k)));
  return Object.freeze(config);
}
const privacyNotice = "无法确认删除保障：语义服务须为 1.3.0，且必须关闭模型请求原文轨迹（LLM_TRACE_ENABLED=false）。已暂停发送。";
function reason(error: unknown): ErrorCode {
  if (error instanceof HindsightPrivacyError) return error.retryable ? "transport_failed" : "denied";
  if (error instanceof RuntimeError) return error.reason === "proxy_unavailable" ? "proxy_unavailable" : error.code;
  if (error instanceof Error) switch (error.message) {
    case "forbidden_port": case "identity_mismatch": case "transport_failed": case "proxy_unavailable":
    case "denied": case "cancelled": case "request_timeout": case "bad_request": case "provider_rejected":
    case "not_installed": case "integrity_error": case "unsafe_archive": case "integrity_mismatch":
    case "unsupported_platform": case "unauthorized": return error.message;
  }
  return error instanceof Error && error.name === "TimeoutError" ? "request_timeout" : "unavailable";
}

export function createManagedHindsight(writer: Writer, store: CompanyStore, runtime: Runtime, fixture?: HindsightFixture,
  onMemoryWithdrawal?: () => void) {
  const disk = hindsightStore(writer), installer = hindsightInstaller(disk, fixture);
  const ledger = store.learning(learningPolicy);
  const observers = new Set<() => void>();
  let closed = false, paused = false, cursor = 0, departmentStamp = "";
  let consolidating: Promise<number> | undefined;
  let config = defaults, state: HindsightStatus["state"] = "off", detail = "未启用";
  let operation: HindsightStatus["operation"] = null, progress: HindsightStatus["progress"] = null;
  let lastError: ErrorCode | null = null;
  let damaged = false;
  try {
    const raw = disk.load("config.json");
    if (raw !== null) config = validate(raw as HindsightConfig);
  } catch { damaged = true; state = "error"; detail = "配置校验失败"; lastError = "integrity_error"; }
  const notify = () => {
    if (!closed) for (const listener of observers) {
      try { listener(); } catch { /* Notification cannot invalidate a committed change. */ }
    }
  };
  function set(next: HindsightStatus["state"], message: string, error: ErrorCode | null = null) {
    state = next; detail = message; lastError = error; notify();
  }
  function queues() {
    const data = disk.load("sync-queue.json");
    const saved = data === null ? {} : data as Record<string,unknown>;
    check(saved && typeof saved === "object" && !Array.isArray(saved), "integrity_error");
    check(data === null || saved.instance === store.instanceId, "integrity_error");
    return { ...saved, instance: store.instanceId } as Record<string,unknown>;
  }
  let indexedVersions = new Map<string, string | number>();
  function liveEntries() {
    const entries = [...ledger.indexEntries(), ...ledger.indexDepartmentEntries()];
    if (onMemoryWithdrawal) {
      const next = new Map(entries.map(row => [row.id, "version" in row ? row.version : row.updatedAt]));
      // A hot provider dialogue can contain earlier baseline, recall and tool results. A withdrawal
      // must discard that prefix and any in-flight snapshot, not merely append a context update.
      if ([...indexedVersions].some(([id, version]) => next.get(id as typeof entries[number]["id"]) !== version)) onMemoryWithdrawal();
      indexedVersions = next;
    }
    // Check withdrawals against the local snapshot, even for records that never leave this host.
    return config.mode === "remote" ? entries.filter(row => learningPolicy.publishable(row.title, row.content, [])) : entries;
  }
  function makeIndex() {
    const target = config.mode === "local" ? "local" : createHash("sha256").update(config.remoteUrl ?? "").digest("hex");
    const saved = queues(), name = "queue-" + target;
    return hindsightIndex(store.instanceId, config.embeddingModel, {
      read: () => saved[name] ?? null,
      write(q) { disk.save("sync-queue.json", { ...saved, [name]: q }); },
    }, liveEntries, notify, () => new Set(store.getDepartmentViews()
      .filter(team => team.kind === "standing" && team.lifecycle === "active")
      .map(team => departmentSemanticNamespace(store.instanceId, team.companyId, team.id))));
  }
  let index: ReturnType<typeof makeIndex> | undefined;
  function refresh(force = false) {
    index ??= makeIndex();
    index.reconcile(force);
  }
  const readyIndex = () => !closed && config.enabled && state === "ready" ? index : undefined;
  const adapter: SemanticAdapter = {
    isLocal: () => config.mode === "local" && Boolean(readyIndex()),
    recall: input => readyIndex()?.adapter.recall(input) ?? Promise.resolve([]),
    recallObservations: input => readyIndex()?.adapter.recallObservations(input) ?? Promise.resolve([]),
    reflect: input => (hasMemoryModel() && readyIndex()?.adapter.reflect(input)) || Promise.resolve(null),
    consolidate,
  };
  function status(): HindsightStatus {
    let flags;
    try { flags = installer.ready(config); }
    catch {
      flags = { installed: false, uvInstalled: false, envInstalled: false, embeddingReady: false, rerankerReady: false };
      state = "error"; lastError = "integrity_error"; detail = "安装文件校验失败";
    }
    return { version: "1.3.0", state, ...flags, operation, detail, progress, pendingSync: index?.pending() ?? 0,
      syncedCount: index?.synced() ?? 0, lastError, lastErrorDetail: lastError ? detail : null, config };
  }
  function choose(): ModelPick | null {
    const channels = runtime.view().channels.filter(channel => !isCliKind(channel.kind));
    const usable = (pick: ModelPick) => {
      if (!channels.some(channel => channel.id === pick.provider)) return null;
      try { runtime.capabilities(pick); return pick; } catch { return null; }
    };
    if (config.llmModel) return usable({ ...config.llmModel, fast: false, thinking: null });
    try {
      const executive = store.getRole(store.getCompany().executiveRoleId);
      const pick = usable(store.getRoleVersion(executive.profileHead).modelRoute);
      if (pick) return pick;
    } catch { /* No company yet. */ }
    for (const channel of channels) for (const model of channel.models) {
      const pick = usable({ provider: channel.id, model: model.id, fast: false, thinking: null });
      if (pick) return pick;
    }
    return null;
  }
  function hasMemoryModel() { return config.mode === "remote" || !!choose(); }
  async function consolidate() {
    const connected = readyIndex();
    check(connected, "unavailable");
    check(!operation && !consolidating, "busy");
    check(hasMemoryModel(), "model_unavailable");
    consolidating = connected.consolidate(controller.signal, hasMemoryModel);
    try { return await consolidating; }
    finally { consolidating = undefined; }
  }
  function network() {
    const proxy = runtime.proxyUrl(config.proxyId);
    const http = hindsightHttp(resourceRequest, proxy, fixture?.origin);
    return { proxy, http };
  }
  let connection: ReturnType<typeof daemon> | undefined;
  let controller = new AbortController(), drain: Promise<void> | undefined, probing: Promise<void> | undefined;
  let batch: AbortController | undefined;
  let retry: NodeJS.Timeout | undefined, syncTimer: NodeJS.Timeout | undefined, health: NodeJS.Timeout | undefined;
  let attempts = 0, privacyRetries = 0;
  const privacyLimit = 3;
  function privacyFailure(error: HindsightPrivacyError) {
    clearTimeout(health); clearTimeout(syncTimer);
    controller.abort(); index?.connect();
    const retry = error.retryable && privacyRetries < privacyLimit;
    set("down", error.retryable ? "隐私核验暂时不可用，已停止发送，使用本地检索。" +
      (retry ? "将重新握手。" : "请检查服务后手动启动。") : privacyNotice, reason(error));
    if (retry) reconnect(true);
  }
  function sync() {
    if (closed || !index || !index.pending() || state !== "ready" || drain || controller.signal.aborted) return;
    clearTimeout(syncTimer);
    batch = new AbortController();
    const signal = AbortSignal.any([controller.signal, batch.signal]);
    drain = index.drain(signal, hasMemoryModel).then(() => {
      if (!signal.aborted && state === "ready") {
        const label = index?.pending() ? (config.mode === "local" && !choose() ? "等待可用的记忆模型" : "等待语义引擎完成同步") : "语义检索就绪";
        if (detail !== label) set("ready", label);
      }
    }).catch(error => {
      if (!signal.aborted && state === "ready") {
        set("ready", "同步未完成，保留本地队列", reason(error));
      }
    }).finally(() => {
      batch = undefined; drain = undefined;
      if (!signal.aborted && index?.pending()) syncTimer = setTimeout(sync, 3000).unref();
    });
  }
  const unsubscribe = store.onCommit(() => {
    if (closed || damaged) return;
    try {
      const result = ledger.indexChanged(cursor), stamp = ledger.departmentIndexStamp();
      // Temporary project teams are not indexed remotely, but their direct-chat prefixes still need fencing.
      if (departmentStamp && stamp !== departmentStamp) onMemoryWithdrawal?.();
      if (result.changed || stamp !== departmentStamp) { refresh(); sync(); }
      cursor = result.cursor;
      departmentStamp = stamp;
    } catch { set("error", "本地同步队列不可用", "integrity_error"); }
  });
  async function halt(automatic = false) {
    clearTimeout(retry); retry = undefined;
    clearTimeout(health); clearTimeout(syncTimer);
    controller.abort();
    index?.connect();
    await Promise.allSettled([drain, probing]);
    await connection?.close(automatic);
    connection = undefined;
  }
  function degradeLocal() {
    clearTimeout(retry); retry = undefined;
    clearTimeout(health); clearTimeout(syncTimer);
    controller.abort(); index?.connect();
    set("down", "自动重连次数已达上限，已切回本地检索。", lastError ?? "unavailable");
  }
  function reconnect(privacy = false) {
    if (closed || paused || !config.enabled || (privacy && privacyRetries >= privacyLimit)) return;
    clearTimeout(retry);
    const backoff = privacy ? privacyRetries++ : attempts++;
    retry = setTimeout(() => {
      retry = undefined;
      if (operation || closed || paused || !config.enabled) return;
      try {
        if (config.mode === "remote" || reserveRestart(store, Date.now())) void launch(true).catch(() => {});
        else degradeLocal();
      } catch { degradeLocal(); }
    }, fixture ? 300 : Math.min(120000, 2000 * 2 ** Math.min(backoff, 6))).unref();
  }
  async function connect(automatic: boolean) {
    await halt(automatic);
    if (closed || paused || !config.enabled) return;
    if (config.mode === "local" && !installer.ready(config).installed) {
      set("not_installed", "请先安装所选本地环境与模型", "not_installed"); return;
    }
    controller = new AbortController();
    const { signal } = controller;
    const { proxy, http } = network();
    set("starting", "正在核验语义引擎");
    refresh();
    connection = daemon(disk, installer, config, http, proxy, async (system, prompt, signal) => {
      const pick = choose();
      check(pick, "model_unavailable");
      return runtime.memoryModel(pick, system, prompt, signal);
    });
    const client = await connection.start(signal, automatic);
    signal.throwIfAborted();
    // Revoke the whole session here, before recall can swallow the error or a drain can retry it.
    index!.connect(async (path, method, body, requestSignal, beforePost) => {
      try {
        const result = await client.send(path, method, body, requestSignal, beforePost);
        if (method === "POST" && !signal.aborted) privacyRetries = 0;
        return result;
      } catch (error) {
        if (error instanceof HindsightPrivacyError && !signal.aborted && !closed) privacyFailure(error);
        throw error;
      }
    });
    attempts = 0;
    set("ready", "语义检索就绪");
    sync();
    let failures = 0;
    const scheduleInspect = () => {
      health = setTimeout(() => {
        const run = inspect().finally(() => { if (probing === run) probing = undefined; });
        probing = run;
      }, fixture?.healthMs ?? 20000).unref();
    };
    async function inspect() {
      if (signal.aborted || closed) return;
      try { await client.health(signal); failures = 0; sync(); }
      catch { failures++; }
      if (signal.aborted || closed) return;
      if (failures >= 3 && !operation) {
        controller.abort();
        set("down", "服务不可用，已切回本地检索", config.mode === "local" ? "unavailable" : "transport_failed");
        index?.connect();
        reconnect();
      } else scheduleInspect();
    }
    scheduleInspect();
  }
  let task: Promise<void> | undefined;
  function work(op: NonNullable<HindsightStatus["operation"]>, fn: () => Promise<void>, automatic = false) {
    check(!closed && !operation, "busy");
    operation = op;
    const run = Promise.resolve().then(fn).catch(async error => {
      const code = controller.signal.aborted && op === "install" ? "cancelled" : reason(error);
      if (op === "install" && progress) progress = { ...progress, phase: "error" };
      const diagnostic = error instanceof HindsightCommandError ? error.userDetail : null;
      if (op === "start" || state === "starting") {
        await halt(automatic).catch(() => {});
        if (error instanceof HindsightPrivacyError) { privacyFailure(error); return; }
        set("down", diagnostic || "语义服务启动或身份核验失败", code);
        if (["transport_failed","request_timeout","proxy_unavailable","unavailable","provider_rejected"].includes(code))
          reconnect(privacyRetries > 0);
      } else set(code === "cancelled" ? "off" : "error", code === "cancelled" ? "已取消" : diagnostic || "操作未完成", code);
    }).finally(() => { operation = null; task = undefined; notify(); });
    task = run;
    notify();
    return run;
  }
  const launch = (automatic = false) => work("start", () => connect(automatic), automatic);
  function healthSnapshot() {
    const enabled = config.enabled && !paused && !closed && !damaged;
    return { enabled, state, local: config.mode === "local", lastError, pendingCount: index?.pending() ?? 0,
      retryPending: !!(retry || operation || consolidating), recentRestarts: enabled ? recentRestarts(store, Date.now()) : 0 };
  }
  function restartOwned() {
    if (!closed && !paused && !operation && !consolidating && config.enabled && config.mode === "local") void launch(true);
  }
  async function configure(patch: HindsightPatch) {
    check(patch && typeof patch === "object" && !Array.isArray(patch) && Object.keys(patch).length &&
      Object.keys(patch).every(k => k === "remoteKey" || (k !== "hasRemoteKey" && Object.hasOwn(defaults, k))));
    const { remoteKey, ...fields } = structuredClone(patch);
    check(remoteKey === undefined || (typeof remoteKey === "string" && /^[\x21-\x7e]{0,8192}$/.test(remoteKey)));
    const next = validate({ ...config, ...fields, hasRemoteKey: remoteKey === undefined ? config.hasRemoteKey : !!remoteKey });
    if (next.remoteUrl !== config.remoteUrl && config.hasRemoteKey) check(remoteKey !== undefined, "conflict");
    if (next.proxyId) runtime.proxyUrl(next.proxyId);
    if (next.llmModel) runtime.checkModel(next.llmModel);
    const replace = config.embeddingModel !== next.embeddingModel;
    const restart = state === "ready" && next.enabled;
    await work("stop", async () => {
      await halt();
      if (remoteKey !== undefined) await disk.credentials(next.remoteUrl, remoteKey);
      if (replace) {
        // Invalidate the local signature before removing vectors, even while configuring a remote bank.
        const data = queues();
        delete data["queue-local"];
        disk.save("sync-queue.json", data);
        index = undefined;
        disk.resetVectors();
      }
      disk.save("config.json", next);
      config = next;
      privacyRetries = 0;
      paused = !config.enabled;
      progress = null;
      index = undefined;
      refresh(replace);
      set(config.enabled && config.mode === "local" && !installer.ready(config).installed ? "not_installed" : "off",
        config.enabled ? "已配置，尚未启动" : "未启用");
    });
    if (restart && !lastError && !closed) await launch();
  }
  async function execute(command: HindsightCommand) {
    if (command.kind === "memory.hindsight.status") return status();
    check(!damaged, "integrity_error");
    if (command.kind === "memory.hindsight.cancel") {
      check(operation === "install", "conflict");
      controller.abort(); await task; return status();
    }
    check(!closed && !operation && !consolidating, "busy");
    switch (command.kind) {
      case "memory.hindsight.configure": await configure(command.patch); break;
      case "memory.hindsight.install": {
        check(config.mode === "local" && !connection, "busy");
        const { proxy, http } = network();
        controller = new AbortController();
        const { signal } = controller;
        progress = { phase: "downloading", downloadedBytes: 0, totalBytes: null };
        set("installing", "准备安装隔离环境");
        void work("install", async () => {
          let last = 0;
          await installer.install(config, http, proxy, signal, (message, p) => {
            progress = p;
            if (message !== detail || p.phase !== "downloading" || performance.now() - last >= 150) {
              last = performance.now(); detail = message; notify();
            }
          });
          signal.throwIfAborted();
          set("off", "安装完成");
        }).then(() => {
          if (!closed && !paused && !signal.aborted && !lastError && config.enabled && !operation) void launch();
        });
        break;
      }
      case "memory.hindsight.start":
        check(config.enabled && (config.mode !== "remote" || config.remoteUrl), "conflict");
        paused = false;
        privacyRetries = 0;
        if (state !== "ready") await launch();
        break;
      case "memory.hindsight.stop":
        paused = true;
        await work("stop", async () => { await halt(); set("off", "已停止"); });
        break;
      case "memory.hindsight.rebuild":
        await work("rebuild", async () => {
          batch?.abort();
          await drain;
          refresh(true);
          sync();
        });
        break;
      case "memory.hindsight.consolidate": {
        const count = await consolidate();
        if (readyIndex()) set("ready", count ? `已触发 ${count} 个记忆库的深度整理` : "暂无可整理的记忆库，稍后可重试");
        break;
      }
    }
    return status();
  }
  function boot() {
    if (closed || damaged || operation) return;
    try {
      refresh();
      cursor = ledger.indexChanged(cursor).cursor;
      departmentStamp = ledger.departmentIndexStamp();
      if (config.enabled && !paused) {
        if (config.mode === "local" && !installer.ready(config).installed) set("not_installed", "请先安装本地环境");
        else void launch();
      }
    } catch { set("error", "本地索引状态异常", "integrity_error"); }
  }
  async function close() {
    closed = true;
    unsubscribe(); observers.clear(); controller.abort();
    await Promise.allSettled([task, consolidating]);
    await halt();
  }
  return { adapter, execute, boot, close, healthSnapshot, restartOwned, degradeLocal, onChange(fn: () => void) { observers.add(fn); return () => observers.delete(fn); } };
}
export type ManagedHindsight = ReturnType<typeof createManagedHindsight>;
