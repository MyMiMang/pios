import { join } from "node:path";
import { PRODUCT_MANIFEST as product, type AnyDesktopCommand, type AnyDesktopReplies, type DesktopState,
  type DesktopStatus, type EngineCapability, type ErrorCode } from "../../contracts/src/index.ts";
import { desktopBinary } from "./containers.ts";
import { readDesktopBoot } from "./desktop-boot.ts";
import { createDesktopCli, DesktopError, desktopImage, requireDesktop, type DesktopCli } from "./desktop-cli.ts";
import { createDesktopExchange, type RunningDesktopTarget } from "./desktop-exchange.ts";
import { createDesktopGuestClient, type DesktopGuestClient, type DesktopGuestFixture } from "./desktop-guest.ts";
import { imageReference, inspectDesktopImage, pullDesktopImage } from "./desktop-image.ts";
import { desktopOwner } from "./desktop-owner.ts";
import release from "./desktop-releases.json" with { type: "json" };
import { createDesktopViewer } from "./desktop-viewer.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, type Writer } from "./writer.ts";

const readyDetail = "独立助理电脑已开机并就绪";
const takenOverDetail = "独立助理电脑已由老板接管，员工输入已暂停";
const coldRunningDetail = "隔离容器已运行，画面与输入通道需重启桌面后恢复";
const details: Record<DesktopState, string> = {
  runtime_missing: "未找到标准位置的 Docker 客户端", unchecked: "尚未检查本机容器服务",
  daemon_unavailable: "本机容器服务不可用", image_missing: "尚未准备固定版本的桌面镜像",
  ready: "桌面镜像已核验，可以开机", running: coldRunningDetail,
};
const reasons: Record<DesktopState, string> = {
  runtime_missing: "desktop_runtime_missing", unchecked: "desktop_unchecked", daemon_unavailable: "desktop_daemon_unavailable",
  image_missing: "desktop_image_not_configured", ready: "desktop_ready", running: "desktop_running",
};
type Operation = NonNullable<DesktopStatus["operation"]>;
type Prepare = Extract<AnyDesktopCommand, { kind: "desktop.prepare" }>;
type DesktopViewer = Awaited<ReturnType<typeof createDesktopViewer>>;
export type DesktopBootCredentials = Awaited<ReturnType<typeof readDesktopBoot>>;
export type DesktopViewerFixture = Parameters<typeof createDesktopViewer>[1];
export type DesktopLifecycleFixture = Readonly<{
  cli?: DesktopCli | null;
  probeBinary?: () => string | undefined;
  boot?: (cli: DesktopCli, id: string, signal: AbortSignal) => Promise<DesktopBootCredentials>;
  viewer?: DesktopViewerFixture;
  guest?: DesktopGuestFixture;
  drainTimeoutMs?: number;
}>;
export type DesktopGuestBridge = Readonly<{
  current(): Readonly<{ launch: string; client: DesktopGuestClient }> | null;
  isTakenOver(): boolean;
  isAvailable(): boolean;
  canAutoStart(): boolean;
  ensureRunning(signal: AbortSignal): Promise<Readonly<{ launch: string; client: DesktopGuestClient }>>;
  beginInput(launch: string): (() => void) | null;
}>;

/** One owner per writer, one outstanding operation. Status and capabilities never contact Docker. */
export function createDesktopLifecycle(writer: Writer, fixture?: DesktopCli | DesktopLifecycleFixture | null) {
  const options = typeof fixture === "object" && fixture !== null ? fixture : undefined;
  if (options && (options.boot !== undefined || options.viewer !== undefined || options.guest !== undefined ||
    options.probeBinary !== undefined || options.drainTimeoutMs !== undefined)) {
    requireDesktop(process.env[product.envPrefix + "OFFLINE"] === "1", "denied");
  }
  const drainTimeoutMs = options?.drainTimeoutMs ?? 20_000;
  requireDesktop(Number.isFinite(drainTimeoutMs) && drainTimeoutMs > 0, "bad_request");
  const cliFixture = typeof fixture === "function" || fixture === null ? fixture : options?.cli;
  const owner = desktopOwner(writer);
  const exchange = createDesktopExchange(writer);
  const probe = options?.probeBinary ?? desktopBinary;
  let binary = cliFixture === undefined ? probe() : undefined;
  let present = !!binary || !!cliFixture;
  const state = present ? "unchecked" : "runtime_missing";
  let value: DesktopStatus = { state, detail: details[state], runtime: present ? "Docker" : null, version: release.version,
    hasData: false, takenOver: false, error: null, operation: null, progress: null };
  let notify = () => {};
  let active: Promise<void> | undefined, abort: AbortController | undefined;
  let bootCancel: (() => void) | undefined;
  let responsible: string | undefined, closed = false, controlActive = false;
  let releaseJob: Promise<void> | undefined;
  let selected: string | undefined;
  let viewer: DesktopViewer | undefined;
  let guestClient: DesktopGuestClient | undefined;
  let activeLaunch: string | undefined;
  let inputGateOpen = false;
  let inflightInputs = 0;
  const drainWaiters = new Set<() => void>();

  function update(patch: Partial<DesktopStatus>) {
    value = Object.freeze({ ...value, ...patch });
    if (!closed) notify();
  }
  function refreshBinary() {
    if (cliFixture !== undefined || closed) return;
    const next = probe();
    if (binary === next) return;
    binary = next;
    present = !!binary;
    const state = present ? "unchecked" : "runtime_missing";
    update({ runtime: present ? "Docker" : null, state, detail: details[state], error: null });
  }
  function notifyDrained() {
    if (inflightInputs !== 0) return;
    for (const resolve of drainWaiters) resolve();
    drainWaiters.clear();
  }
  function waitDrain(timeoutMs = drainTimeoutMs): Promise<boolean> {
    if (inflightInputs === 0) return Promise.resolve(true);
    return new Promise<boolean>(resolve => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        drainWaiters.delete(onDrain);
        resolve(ok);
      };
      const onDrain = () => done(true);
      const timer = setTimeout(() => done(false), timeoutMs);
      drainWaiters.add(onDrain);
    });
  }
  function channelsReady() {
    return !closed && value.state === "running" && !!viewer && !!guestClient && !guestClient.closed && !!activeLaunch;
  }
  function runningDetail() {
    if (!viewer || !guestClient || guestClient.closed || !activeLaunch) return coldRunningDetail;
    return value.takenOver ? takenOverDetail : readyDetail;
  }
  function project(next: DesktopState, hasData: boolean) {
    update({ state: next, detail: next === "running" ? runningDetail() : details[next], hasData });
  }
  async function teardownChannels() {
    inputGateOpen = false;
    const oldViewer = viewer;
    const oldGuest = guestClient;
    viewer = undefined;
    guestClient = undefined;
    activeLaunch = undefined;
    await Promise.allSettled([oldGuest?.close(), oldViewer?.close()]);
    await waitDrain(3000);
  }
  function capability(): EngineCapability {
    if (channelsReady() && !value.takenOver && inputGateOpen) {
      return { available: true, reason: null, detail: readyDetail };
    }
    if (value.state === "running") {
      return { available: false, reason: "desktop_running", detail: runningDetail() };
    }
    return { available: false, reason: reasons[value.state], detail: value.detail };
  }
  const guest: DesktopGuestBridge = Object.freeze({
    current() {
      if (!channelsReady() || !guestClient || !activeLaunch) return null;
      return { launch: activeLaunch, client: guestClient };
    },
    isTakenOver() { return value.takenOver || !inputGateOpen; },
    isAvailable() { return channelsReady() && !value.takenOver && inputGateOpen; },
    canAutoStart() {
      if (!active && !present) refreshBinary();
      return present && !closed && !value.takenOver && !active && !controlActive &&
        (value.state === "ready" || value.state === "unchecked");
    },
    async ensureRunning(signal: AbortSignal) {
      requireDesktop(!signal.aborted, "cancelled");
      if (channelsReady() && !value.takenOver && inputGateOpen && guestClient && activeLaunch) {
        return { launch: activeLaunch, client: guestClient };
      }
      if (!active && !present) refreshBinary();
      if (value.takenOver) throw new DesktopError("conflict");
      if (closed || !present || value.state === "runtime_missing" || value.state === "image_missing" ||
        value.state === "daemon_unavailable" || value.state === "running") {
        throw new DesktopError("unavailable");
      }
      if (active || controlActive) throw new DesktopError("busy");
      const onAbort = () => { bootCancel?.(); };
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        await run("start", undefined, signal);
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
      if (signal.aborted) throw new DesktopError("cancelled");
      if (channelsReady() && !value.takenOver && inputGateOpen && guestClient && activeLaunch) {
        return { launch: activeLaunch, client: guestClient };
      }
      throw new DesktopError(value.error ?? "unavailable");
    },
    beginInput(launch: string) {
      if (!channelsReady() || value.takenOver || !inputGateOpen || activeLaunch !== launch) return null;
      inflightInputs++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        inflightInputs = Math.max(0, inflightInputs - 1);
        notifyDrained();
      };
    },
  });

  async function connect(signal?: AbortSignal) {
    assertWriter(writer);
    requireDesktop(present, "unavailable");
    const directory = join(owner.directory, "cli");
    privateDirectory(directory);
    const cli = cliFixture ?? createDesktopCli(directory, binary);
    let daemon: string;
    try {
      daemon = await cli(["info", "--format", "{{.ID}}"], signal ? { signal } : {});
      requireDesktop(/^[a-zA-Z0-9:-]{8,128}$/.test(daemon), "unavailable");
    } catch (error) {
      if (!signal?.aborted) project("daemon_unavailable", value.hasData);
      throw error;
    }
    return { cli, daemon };
  }
  async function perform(op: Operation, preparation?: Prepare, signal?: AbortSignal) {
    refreshBinary();
    if (!present) { project("runtime_missing", false); return; }
    const { cli, daemon } = await connect(signal);
    let reg = await owner.recover(cli, daemon, responsible);
    responsible = reg?.container?.id;
    let running = reg ? await owner.verify(cli, daemon, reg) : false;
    if (op === "stop" || op === "remove" || op === "reset") {
      await teardownChannels();
      if (value.takenOver) update({ takenOver: false });
      if (reg?.container) {
        reg = await owner.stop(cli, daemon, reg);
        responsible = undefined;
        running = false;
      }
    }
    if (op === "remove" || op === "reset") {
      if (reg) await owner.remove(cli, daemon, reg);
      reg = null;
      running = false;
      exchange.clearStaged();
      update({ hasData: false, takenOver: false });
      if (op === "reset") reg = await owner.createVolume(cli, daemon);
    }
    if (running) {
      if (!reg?.container || activeLaunch !== reg.container.launch) {
        await teardownChannels();
        if (value.takenOver) update({ takenOver: false });
      }
      project("running", true);
      return;
    }
    await teardownChannels();
    if (value.takenOver) update({ takenOver: false });
    const ref = preparation ? imageReference(preparation.mirror) : selected ?? owner.reference() ?? imageReference();
    let image = await inspectDesktopImage(cli, ref, signal);
    if (!image) project("image_missing", !!reg);
    if (preparation && signal) {
      if (!image) image = await pullDesktopImage(cli, ref, signal, progress => update({ progress }));
      requireDesktop(!signal.aborted, "cancelled");
      owner.remember(image.ref);
      selected = image.ref;
      update({ progress: { phase: "ready", downloadedBytes: value.progress?.downloadedBytes ?? 0, totalBytes: null } });
    }
    if (!image) {
      if (op === "start") throw new DesktopError("not_installed");
      return;
    }
    project("ready", !!reg);
    if (op !== "start") return;
    requireDesktop(!closed, "cancelled");
    if (reg?.container) {
      reg = await owner.stop(cli, daemon, reg);
      responsible = undefined;
    }
    requireDesktop(!closed, "cancelled");
    reg ??= await owner.createVolume(cli, daemon);
    update({ hasData: true });
    requireDesktop(!closed, "cancelled");
    try {
      const next = await owner.start(cli, daemon, reg, image, () => !closed && !signal?.aborted);
      responsible = next.container?.id;
      const box = next.container;
      requireDesktop(box, "unavailable");
      const bootCtrl = new AbortController();
      const cancelBoot = () => bootCtrl.abort();
      bootCancel = cancelBoot;
      signal?.addEventListener("abort", cancelBoot, { once: true });
      if (closed || signal?.aborted) bootCtrl.abort();
      let nextViewer: DesktopViewer | undefined;
      let nextGuest: DesktopGuestClient | undefined;
      try {
        const boot = options?.boot ?? readDesktopBoot;
        const creds = await boot(cli, box.id, bootCtrl.signal);
        requireDesktop(!closed, "cancelled");
        nextViewer = await createDesktopViewer({
          launch: box.launch, vncPort: box.vncPort, vncPw: creds.vncPw,
          cert: creds.cert, fingerprint: creds.fingerprint, platform: desktopImage().platform,
        }, options?.viewer);
        nextGuest = createDesktopGuestClient({
          launch: box.launch, driverPort: box.driverPort, cuaToken: creds.cuaToken,
        }, options?.guest);
        await nextGuest.ready(AbortSignal.any([bootCtrl.signal, AbortSignal.timeout(20_000)]));
        requireDesktop(!closed, "cancelled");
        viewer = nextViewer;
        guestClient = nextGuest;
        activeLaunch = box.launch;
        inputGateOpen = true;
        update({ state: "running", detail: readyDetail, hasData: true, takenOver: false });
        try {
          await exchange.syncStagedToContainer(cli, box.id);
        } catch (syncError) {
          const code: ErrorCode = syncError instanceof DesktopError ? syncError.code : "unavailable";
          update({ error: code, detail: "独立助理电脑已开机，但待同步文件未能全部写入桌面，请稍后重试" });
        }
      } catch (error) {
        await Promise.allSettled([nextGuest?.close(), nextViewer?.close()]);
        throw error;
      } finally {
        signal?.removeEventListener("abort", cancelBoot);
        if (bootCancel === cancelBoot) bootCancel = undefined;
      }
    } catch (error) {
      await teardownChannels();
      // An interrupted create remains an intent, not an authority to stop a namesake.
      const saved = owner.registered();
      if (saved?.container && saved.generation === reg.generation) {
        responsible = saved.container.id;
        await owner.stop(cli, daemon, saved);
        responsible = undefined;
      }
      throw error;
    }
  }
  function run(op: Operation, preparation?: Prepare, externalSignal?: AbortSignal) {
    requireDesktop(!active && !controlActive, "busy");
    const controller = preparation ? new AbortController() : undefined;
    abort = controller;
    const opSignal = controller?.signal ?? externalSignal;
    const job = Promise.resolve().then(() => perform(op, preparation, opSignal)).catch(error => {
      const aborted = Boolean(controller?.signal.aborted || externalSignal?.aborted);
      const code: ErrorCode = aborted ? "cancelled" : error instanceof DesktopError ? error.code : "unavailable";
      if (code !== "cancelled" && value.state !== "daemon_unavailable" && code !== "not_installed" && !preparation)
        project("unchecked", value.hasData);
      update({ error: code, detail: code === "cancelled" ? (preparation ? "已取消准备" : details[value.state]) : code === "identity_mismatch" ?
        "桌面资源归属核验失败，已拒绝操作" : code === "integrity_mismatch" ? "镜像校验失败" :
          code === "not_installed" ? details.image_missing : "操作未完成，请检查本机容器服务和桌面状态",
        progress: value.progress ? { ...value.progress, phase: "error" } : null });
    }).finally(() => {
      abort = undefined;
      active = undefined;
      update({ operation: null });
    });
    active = job;
    update({ operation: op, error: null, progress: null });
    return job;
  }
  async function control(takenOver: boolean): Promise<DesktopStatus> {
    requireDesktop(!closed, "unavailable");
    requireDesktop(!active && !controlActive, "busy");
    requireDesktop(channelsReady() && !!viewer, "unavailable");
    controlActive = true;
    try {
      if (takenOver) {
        inputGateOpen = false;
        const drained = await waitDrain(drainTimeoutMs);
        if (!drained) {
          if (channelsReady() && !value.takenOver) inputGateOpen = true;
          throw new DesktopError("busy");
        }
        requireDesktop(channelsReady() && !!viewer, "unavailable");
        viewer.revoke(true);
        update({ takenOver: true, detail: takenOverDetail });
      } else {
        viewer.revoke(false);
        inputGateOpen = true;
        update({ takenOver: false, detail: readyDetail });
      }
      return value;
    } finally {
      controlActive = false;
    }
  }
  async function runningExchangeTarget(): Promise<RunningDesktopTarget | null> {
    if (value.state !== "running" || !present) return null;
    const containerId = responsible ?? owner.registered()?.container?.id;
    if (!containerId) return null;
    const { cli } = await connect();
    return { cli, containerId };
  }
  function execute<T extends AnyDesktopCommand>(c: T): Promise<AnyDesktopReplies[T["kind"]]>;
  async function execute(c: AnyDesktopCommand): Promise<AnyDesktopReplies[AnyDesktopCommand["kind"]]> {
    requireDesktop(!closed, "unavailable");
    switch (c.kind) {
      case "desktop.status": if (c.check && !active) await run("check"); break;
      case "desktop.prepare":
        // Pulling is done by the daemon. A CLI environment variable cannot constrain its egress.
        requireDesktop(c.proxyId == null, "proxy_unavailable");
        imageReference(c.mirror);
        void run("prepare", c);
        break;
      case "desktop.cancel":
        if (abort) { abort.abort(); await active; }
        break;
      case "desktop.start": await run("start"); break;
      case "desktop.stop": await run("stop"); break;
      case "desktop.reset": case "desktop.remove":
        requireDesktop(c.confirm === true, "bad_request");
        await run(c.kind === "desktop.reset" ? "reset" : "remove"); break;
      case "desktop.view": {
        requireDesktop(!controlActive, "busy");
        requireDesktop(!active && channelsReady() && !!viewer, "unavailable");
        try { return viewer.issue(); }
        catch { throw new DesktopError("unavailable"); }
      }
      case "desktop.control": return control(c.takenOver);
      case "desktop.files.list":
        requireDesktop(!active, "busy");
        return exchange.list(await runningExchangeTarget());
      case "desktop.files.push":
        requireDesktop(!active, "busy");
        return exchange.push(c.name, c.dataBase64, await runningExchangeTarget());
      case "desktop.files.pull":
        requireDesktop(!active, "busy");
        return exchange.pull(c.name, await runningExchangeTarget());
      case "desktop.files.remove":
        requireDesktop(!active, "busy");
        return exchange.remove(c.name, await runningExchangeTarget());
      default: throw new DesktopError("unavailable");
    }
    return value;
  }
  function seal() {
    closed = true;
    inputGateOpen = false;
    abort?.abort();
    bootCancel?.();
  }
  async function releaseResources() {
    await teardownChannels();
    await active;
    await teardownChannels();
    // The durable registration survives a host crash. A cold close with no container or
    // unfinished intent must not contact the daemon, even if a persistent home exists.
    if (!present || (!responsible && !owner.needsRelease())) return;
    const { cli, daemon } = await connect();
    const reg = await owner.recover(cli, daemon, responsible);
    responsible = reg?.container?.id;
    if (reg?.container) await owner.stop(cli, daemon, reg);
    responsible = undefined;
  }
  function close() {
    seal();
    return releaseJob ??= releaseResources().catch(error => { releaseJob = undefined; throw error; });
  }
  return { execute, capability, guest, onChange(fn: () => void) { notify = fn; }, seal, close };
}
export type DesktopLifecycle = ReturnType<typeof createDesktopLifecycle>;
