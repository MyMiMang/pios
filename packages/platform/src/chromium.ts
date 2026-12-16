import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PRODUCT_MANIFEST as product, validPort } from "../../contracts/src/index.ts";
import { below, entry, verifyChain } from "./hard-guard/index.ts";
import { checkOwner } from "./ownership.ts";

/** No executable override from IPC, PATH, environment variables or a user's preferred browser. */
function candidates(): string[] {
  switch (process.platform) {
    case "darwin": return ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser"]
      .map(n => "/Applications/" + n + ".app/Contents/MacOS/" + n);
    case "linux": return ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
    case "win32": return ["C:\\Program Files", "C:\\Program Files (x86)"].flatMap(base =>
      [join(base, "Google/Chrome/Application/chrome.exe"), join(base, "Microsoft/Edge/Application/msedge.exe")]);
    default: return [];
  }
}
// A macOS application can be group-writable by admin. Never accept a world-writable POSIX binary.
export function trustedChromiumMode(platform: NodeJS.Platform, mode: number, uid: number, currentUid: number | undefined) {
  if (platform === "win32") return true;
  const forbidden = platform === "darwin" ? 0o002 : 0o022;
  return (uid === 0 || uid === currentUid) && (mode & forbidden) === 0;
}

function installed() {
  return candidates().find(path => {
    try {
      accessSync(path, constants.X_OK);
      const st = statSync(path);
      return st.isFile() && trustedChromiumMode(process.platform, st.mode, st.uid, process.getuid?.());
    } catch { return false; }
  });
}

export type ChromiumFixture = Readonly<{ testBase: string; script: string }>;
type Launch = Readonly<{ dataDir: string; fixedProxy: string | null; offline: boolean }>;

function program(fixture?: ChromiumFixture) {
  if (!fixture) {
    const file = installed();
    return file ? { file, args: [] } : undefined;
  }
  if (process.env[product.envPrefix + "OFFLINE"] !== "1") throw Error("Offline fixture required");
  const { testBase, script } = fixture;
  verifyChain(testBase);
  verifyChain(script);
  const dir = entry(testBase), file = entry(script);
  if (!dir?.isDirectory() || !file?.isFile() || !below(testBase, script) || !script.endsWith(".mjs"))
    throw Error("Invalid browser fixture");
  checkOwner(testBase, dir, true);
  checkOwner(script, file, true);
  return { file: process.execPath, args: [script] };
}

function options(input: Launch, visible: boolean) {
  const { dataDir, fixedProxy, offline } = input;
  const flags = [
    "--user-data-dir=" + dataDir, "--no-first-run", "--no-default-browser-check", "--disable-sync",
    "--disable-extensions", "--disable-background-networking", "--disable-component-update",
    "--password-store=basic", "--use-mock-keychain", "--remote-debugging-port=0",
    "--remote-debugging-address=" + product.host, "--window-size=1280,820", "--disable-background-mode",
    "--disable-session-crashed-bubble", "--disable-breakpad", "--disable-quic",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  ];
  if (!visible) flags.push("--headless=new");
  if (fixedProxy !== null) {
    const url = new URL(fixedProxy);
    if (url.protocol !== "http:" || url.pathname !== "/" || url.username || url.password ||
      (fixedProxy !== url.origin && fixedProxy !== url.origin + "/") ||
      /[\s\\@?#;,]/.test(fixedProxy) || !validPort(Number(url.port || 80)) ||
      (offline && url.hostname !== product.host)) throw Error("Unsafe fixed proxy");
    flags.push("--proxy-server=" + url.origin, "--proxy-bypass-list=<-loopback>");
  } else flags.push("--no-proxy-server");
  if (offline) flags.push("--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE " + product.host);
  return [...flags, "about:blank"];
}

const windows = process.platform === "win32";
function environment(dir: string, visible: boolean) {
  const env: Record<string, string> = {
    HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, TMPDIR: dir, TMP: dir, TEMP: dir,
    XDG_CONFIG_HOME: dir, XDG_DATA_HOME: dir, XDG_CACHE_HOME: dir, XDG_STATE_HOME: dir,
    LANG: "en_US.UTF-8", PATH: windows ? "C:\\Windows\\System32" : "/usr/bin:/bin",
  };
  if (windows) env.SystemRoot = env.WINDIR = "C:\\Windows";
  if (visible && process.platform === "linux" && /^:\d+(\.\d+)?$/.test(process.env.DISPLAY ?? ""))
    env.DISPLAY = process.env.DISPLAY!;
  return env;
}

/** A detached leader exiting does not mean its renderer, GPU and network children have exited. */
async function stopGroup(child: ChildProcess, grace: boolean) {
  const pid = child.pid;
  if (!pid || pid <= 1) return;
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  function alive() {
    if (windows) return !ended();
    try { return process.kill(-pid!, 0); }
    catch (e) { return (e as NodeJS.ErrnoException).code !== "ESRCH"; }
  }
  async function wait(ms: number) {
    const until = performance.now() + ms;
    while (alive() && performance.now() < until) await delay(12);
    return !alive();
  }
  if (grace && await wait(600)) return;
  if (!alive()) return;
  if (windows) {
    const result = spawnSync("C:\\Windows\\System32\\taskkill.exe", ["/pid", String(pid), "/T", "/F"], {
      shell: false, stdio: "ignore", windowsHide: true, env: { SystemRoot: "C:\\Windows" }, timeout: 1800,
    });
    if (result.status !== 0 && !ended()) throw Error("Browser tree stop unconfirmed");
  } else {
    const signal = (sig: NodeJS.Signals) => {
      try { process.kill(-pid, sig); }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // On Darwin the window can exit between the liveness check and the signal.
        // EPERM during reaping is not confirmation: wait() below must still observe ESRCH.
        if (code !== "ESRCH" && code !== "EPERM") throw error;
      }
    };
    signal("SIGTERM");
    if (await wait(500)) return;
    signal("SIGKILL");
  }
  if (!await wait(1000)) throw Error("Browser tree stop unconfirmed");
}

function start(file: string, args: string[], dir: string, visible: boolean) {
  const child = spawn(file, args, { cwd: dir, env: environment(dir, visible), detached: !windows, shell: false,
    windowsHide: !visible, stdio: ["ignore", "ignore", "pipe"] });
  const ready = Promise.withResolvers<number>();
  const exited = new AbortController();
  let line = "", resolved = false;
  let stopping: Promise<void> | undefined;
  function stop(grace = false) {
    return stopping ??= stopGroup(child, grace).finally(() => { child.stderr.destroy(); });
  }
  const fail = () => {
    clearTimeout(timer);
    ready.reject(Error("Browser unavailable"));
    exited.abort();
    void stop().catch(() => {});
  };
  const timer = setTimeout(fail, 9000);
  child.once("error", fail);
  child.once("exit", fail);
  child.stderr.on("error", fail);
  child.stderr.setEncoding("utf8");
  // Consume stderr for the lifetime of the process. Do not log, persist or parse page output.
  child.stderr.on("data", (text: string) => {
    if (resolved || stopping) return;
    const lines = (line + text).split(/\r?\n/);
    line = lines.pop()!.slice(-2048);
    for (const raw of lines) {
      const match = /^DevTools listening on ws:\/\/127\.0\.0\.1:(\d{1,5})\/devtools\/browser\/[a-zA-Z0-9-]+$/.exec(raw.trim());
      if (!match) continue;
      const port = Number(match[1]);
      if (!validPort(port)) { fail(); return; }
      resolved = true;
      clearTimeout(timer);
      ready.resolve(port);
      return;
    }
  });
  return Object.freeze({ ready: ready.promise, exited: exited.signal, stop });
}
export type ChromiumChild = ReturnType<typeof start>;

/** Keep an inode fence while switching modes; only the original, initially empty profile can be reused. */
export function chromiumLauncher(fixture?: ChromiumFixture) {
  if (fixture) program(fixture);
  return {
    available() { return !!program(fixture); },
    bind(optionsForAttempt: Launch) {
      const { dataDir } = optionsForAttempt;
      const offline = optionsForAttempt.offline || process.env[product.envPrefix + "OFFLINE"] === "1";
      const config = { ...optionsForAttempt, offline };
      verifyChain(dataDir);
      const owned = entry(dataDir);
      if (!owned?.isDirectory() || readdirSync(dataDir).length || basename(dataDir) !== "browser" ||
        (fixture ? !below(fixture.testBase, dataDir) : (basename(dirname(dirname(dataDir))) !== "attempts" ||
          !/^[0-9a-f]{64}$/.test(basename(dirname(dataDir)))))) throw Error("Not a fresh browser profile");
      checkOwner(dataDir, owned, true);
      options(config, false); // Check proxy policy before any process can start.
      return (visible: boolean) => {
        const exec = program(fixture);
        if (!exec) throw Error("Missing browser");
        verifyChain(dataDir);
        const current = entry(dataDir);
        if (!current?.isDirectory() || current.dev !== owned.dev || current.ino !== owned.ino ||
          current.birthtimeMs !== owned.birthtimeMs) throw Error("Replaced profile");
        checkOwner(dataDir, current, true);
        return start(exec.file, [...exec.args, ...options(config, visible)], dataDir, visible);
      };
    },
  };
}
