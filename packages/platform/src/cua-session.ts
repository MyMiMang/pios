import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, rmSync, unlinkSync, type Stats } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { effects, observed, openChannel, type CuaMethod, type CuaRecord } from "./cua-channel.ts";
import { foreground, localForeground, type Foreground } from "./cua-focus.ts";
import { cuaInstaller, type CuaAsset } from "./cua-install.ts";
import { entry, verifyChain } from "./hard-guard/index.ts";
import { owned, syncPointer } from "./managed-install.ts";
import { checkOwner } from "./ownership.ts";
import { stopGroup } from "./process-group.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";

export type CuaFixture = Readonly<{
  release: CuaAsset; focus(signal: AbortSignal): Foreground | Promise<Foreground>;
}>;
const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const offline = () => process.env[product.envPrefix + "OFFLINE"] === "1";
function requireState(condition: unknown): asserts condition {
  if (!condition) throw Error("driver_unavailable");
}
function environment(home: string) {
  const env: NodeJS.ProcessEnv = {
    HOME: home, USERPROFILE: home, TMPDIR: home, TMP: home, TEMP: home, APPDATA: home, LOCALAPPDATA: home,
    XDG_CONFIG_HOME: home, XDG_STATE_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home,
    PATH: windows ? "C:\\Windows\\System32" : "/usr/bin:/bin", LANG: "en_US.UTF-8",
    CUA_DRIVER_RS_HOME: home, CUA_DRIVER_RS_UPDATE_CHECK: "0", CUA_DRIVER_DISABLE_RUN_SCRIPT: "1",
    CUA_DRIVER_TELEMETRY: "0", CUA_TELEMETRY_ENABLED: "0", CUA_DRIVER_RS_TELEMETRY_ENABLED: "0",
  };
  if (windows) env.SystemRoot = env.WINDIR = "C:\\Windows";
  if (!offline() && process.platform === "linux" && /^:\d+(\.\d+)?$/.test(process.env.DISPLAY ?? "")) {
    env.DISPLAY = process.env.DISPLAY;
    const runtime = "/run/user/" + process.getuid?.();
    const dir = entry(runtime);
    if (dir?.isDirectory() && dir.uid === process.getuid?.() && !(dir.mode & 0o077)) {
      env.XDG_RUNTIME_DIR = runtime;
      env.DBUS_SESSION_BUS_ADDRESS = "unix:path=" + runtime + "/bus";
    }
  }
  return env;
}

function area(writer: Writer) {
  const run = join(writer.root, "run");
  const root = privateDirectory(run);
  const id = createHash("sha256").update(writer.info.instanceId + writer.info.bootNonce)
    .update(randomBytes(24)).digest("hex").slice(0, 24);
  const home = join(run, "cua-" + id);
  const file = home + ".sock";
  // Unix sockaddr_un is short. A relative name is resolved by every child in the same private cwd.
  const socket = windows ? "\\\\.\\pipe\\" + product.productId + "-cua-" + id :
    Buffer.byteLength(file) < 103 ? file : "./cua-" + id + ".sock";
  const locks = [file + ".lock", home + ".lock"];
  if (!windows) requireState(!entry(file) && locks.every(name => !entry(name)));
  mkdirSync(home, { mode: 0o700 });
  const stamp = privateDirectory(home);
  const env = environment(home);
  let registered: Stats | undefined;
  function check() {
    const current = owned(writer, run, true), child = owned(writer, home, true);
    requireState(current?.ino === root.ino && current.dev === root.dev && child?.ino === stamp.ino && child.dev === stamp.dev);
  }
  function socketExists() {
    check();
    if (windows) return true;
    const st = entry(file);
    if (!st) return false;
    requireState(st.isSocket() && (!registered || registered.ino === st.ino && registered.dev === st.dev));
    checkOwner(file, st, false);
    registered = st;
    return true;
  }
  function dispose() {
    check();
    if (!windows) {
      if (socketExists()) unlinkSync(file);
      for (const name of locks) {
        const lock = owned(writer, name);
        if (lock?.isFile()) unlinkSync(name);
      }
    }
    rmSync(home, { recursive: true });
  }
  return { id, home, run, socket, file, env, check, socketExists, dispose,
    manifest: join(home, "capabilities.json"), pidFile: join(home, "daemon.pid") };
}
type Area = ReturnType<typeof area>;

function attested(text: string, a: Area, leader: number) {
  const lines = text.split(/\r?\n/).map(l => l.trim());
  function field(key: string) {
    const prefix = key + ": ";
    const found = lines.filter(l => l.startsWith(prefix));
    return found.length === 1 ? found[0]!.slice(prefix.length) : "";
  }
  const pid = Number(field("pid"));
  if (!lines.includes("Cua Driver daemon is running") || field("tool calls") !== "open") return false;
  requireState(Number.isSafeInteger(pid) && pid > 1 && (field("socket") === a.socket || !windows && field("socket") === a.file) &&
    field("permission mode").split(" ")[0] === "bounded" &&
    field("capability manifest") === "configured=true, approved_at_startup=true, valid=true");
  if (pid === leader) return true;
  requireState(mac);
  // Signed macOS app bundles can respawn as their own responsible process, in our same group.
  const check = spawnSync("/bin/ps", ["-p", String(pid), "-o", "pgid="], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1000, env: a.env, cwd: a.run,
  });
  requireState(check.status === 0 && Number(check.stdout.trim()) === leader);
  return true;
}

function programStamp(file: string) {
  verifyChain(file);
  const current = entry(file);
  if (!current || !current.isFile()) throw Error("not_installed");
  checkOwner(file, current, false);
  return current;
}

function launch(file: string, original: Stats, a: Area, fixture: boolean, args: string[], proxy = false) {
  a.check();
  const current = programStamp(file);
  requireState(current.ino === original.ino && current.dev === original.dev && current.size === original.size &&
    current.mtimeMs === original.mtimeMs && current.ctimeMs === original.ctimeMs);
  const child = spawn(fixture ? process.execPath : file, fixture ? [file, ...args] : args, {
    cwd: a.run, env: proxy ? { ...a.env, CUA_DRIVER_EMBEDDED: "1" } : a.env,
    detached: !windows, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.resume();
  return child;
}

async function query(child: ChildProcessWithoutNullStreams, signal: AbortSignal) {
  const done = Promise.withResolvers<string>();
  const active = AbortSignal.any([signal, AbortSignal.timeout(3200)]);
  const abort = () => done.reject(Error("driver_query_failed"));
  let text = "";
  child.on("error", abort);
  child.stdout.on("error", abort);
  child.stdout.setEncoding("utf8").on("data", (v: string) => {
    if (text.length + v.length > 16384) abort(); else text += v;
  });
  child.once("close", code => code === 0 ? done.resolve(text.trim()) : abort());
  active.addEventListener("abort", abort, { once: true });
  try {
    if (active.aborted) abort();
    return await done.promise;
  } finally {
    active.removeEventListener("abort", abort);
    await stopGroup(child, false);
  }
}

export function cuaSystem(writer: Writer, fixture?: CuaFixture) {
  const test = !!writerFixtureBase(writer);
  if (fixture) requireState(test && offline());
  const installer = cuaInstaller(writer, fixture?.release);

  async function start(parent: AbortSignal) {
    parent.throwIfAborted();
    requireState(fixture ? test && offline() : !test && !offline());
    const file = installer.program();
    const stamp = programStamp(file);
    const a = area(writer);
    const ended = new AbortController();
    const children: ChildProcessWithoutNullStreams[] = [];
    let closing: Promise<void> | undefined;
    function stop() {
      if (closing) return closing;
      closing = Promise.resolve().then(async () => {
        const result = await Promise.allSettled(children.map(c => stopGroup(c, false)));
        requireState(result.every(r => r.status === "fulfilled"));
        a.dispose();
      });
      ended.abort();
      return closing;
    }
    function fail() { void stop().catch(() => {}); }
    function keep(args: string[], proxy = false) {
      ended.signal.throwIfAborted();
      const child = launch(file, stamp, a, !!fixture, args, proxy);
      children.push(child);
      child.once("error", fail);
      child.once("exit", fail);
      return child;
    }
    async function witness(signal: AbortSignal) {
      signal.throwIfAborted();
      ended.signal.throwIfAborted();
      a.check();
      const state = fixture ? foreground(await fixture.focus(signal)) : await localForeground(a.env, a.home, signal);
      signal.throwIfAborted();
      ended.signal.throwIfAborted();
      return state;
    }
    const active = AbortSignal.any([parent, ended.signal, AbortSignal.timeout(15_000)]);
    try {
      if (await query(launch(file, stamp, a, !!fixture, ["--version"]), active) !== "cua-driver 0.76.3")
        throw Error("identity_mismatch");
      const first = await witness(active);
      if (first.locked || first.secureInput === true) throw Error("protected_screen");
      const needsPermissions = mac || !!fixture;
      const methods: CuaMethod[] = [...observed, ...effects];
      if (needsPermissions) methods.push("check_permissions");
      syncPointer(a.manifest, {
        version: 3, expires_after: "8h", idle_timeout: "30m", allow: { tools: methods },
        resources: { desktop: { applications: [first.pid], windows: [{ pid: first.pid, window_id: first.windowId }], display: false },
          clipboard: { system_clipboard: { content_kind: ["text"] } } },
      });
      const address = ["--socket", a.socket, "--pid-file", a.pidFile];
      // Suppress the automatic macOS onboarding UI, never the OS permission checks. We check
      // the daemon's own grants without prompts on every observation and before any effect.
      const daemon = keep(["serve", ...address, "--permission-mode", "bounded", "--capability-manifest",
        a.manifest, "--approve-capability-manifest", "--no-automation-prompts", ...(mac ? ["--no-permissions-gate"] : [])]);
      daemon.stdout.resume();
      for (;;) {
        active.throwIfAborted();
        if (a.socketExists()) {
          const result = await query(launch(file, stamp, a, !!fixture, ["status", ...address]), active).catch(() => "");
          if (daemon.pid && attested(result, a, daemon.pid)) break;
        }
        await delay(55, undefined, { signal: active });
      }
      active.throwIfAborted();
      requireState(a.socketExists());
      const proxy = keep(["mcp", "--socket", a.socket], true);
      const channel = openChannel(proxy, ended.signal, fail);
      await channel.initialize(active);
      active.throwIfAborted();
      function call(method: CuaMethod, args: CuaRecord, signal: AbortSignal) {
        assertWriter(writer);
        requireState(methods.includes(method) && a.socketExists());
        return channel.call(method, args, signal);
      }
      return Object.freeze({ id: a.id, first, witness, needsPermissions, call, stop, ended: ended.signal });
    } catch (err) {
      await stop();
      throw err;
    }
  }
  return Object.freeze({ installer, start });
}
export type CuaSession = Awaited<ReturnType<ReturnType<typeof cuaSystem>["start"]>>;
