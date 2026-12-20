// An offline protocol peer. The only transport is the per-test socket; it cannot access an actual desktop.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";

const [verb, ...args] = process.argv.slice(2);
const arg = flag => {
  const i = args.indexOf(flag);
  assert(i >= 0 && args[i + 1], flag);
  return args[i + 1];
};
const run = process.cwd(), home = process.env.HOME;
assert(run.endsWith(join("store", "run")));
assert(home.startsWith(join(run, "cua-")));
assert.equal(process.env.USERPROFILE, home);
assert.equal(process.env.CUA_DRIVER_RS_HOME, home);
assert.equal(process.env.CUA_DRIVER_RS_UPDATE_CHECK, "0");
assert.equal(process.env.CUA_DRIVER_DISABLE_RUN_SCRIPT, "1");
assert(!process.env.HTTPS_PROXY && !process.env.NODE_OPTIONS && !process.env.XDG_RUNTIME_DIR);
const events = join(run, "trace");
const record = data => appendFileSync(events, JSON.stringify({ ...data, pid: process.pid }) + "\n");
const state = () => existsSync(join(run, "state")) ? JSON.parse(readFileSync(join(run, "state"), "utf8")) : {};

if (verb === "--version") {
  assert.equal(args.length, 0);
  record({ verb });
  console.log("cua-driver " + (state().version ?? "0.76.3"));
  process.exit(0);
}

const socket = arg("--socket");
if (process.platform === "win32") assert.match(socket, /^\\\\\.\\pipe\\pios-cua-[a-f0-9]{24}$/);
else assert.equal(resolve(socket), home + ".sock");
record({ verb, socket, home });

if (verb === "status") {
  const pid = readFileSync(arg("--pid-file"), "utf8");
  console.log(["Cua Driver daemon is running", "socket: " + socket, "pid: " + pid, "tool calls: open",
    "permission mode: " + (state().mode ?? "bounded"),
    "capability manifest: configured=true, approved_at_startup=true, valid=true"].join("\n"));
} else if (verb === "mcp") {
  assert.equal(process.env.CUA_DRIVER_EMBEDDED, "1");
  const peer = createConnection(socket);
  process.stdin.pipe(peer).pipe(process.stdout);
  peer.on("close", () => process.exit(0));
} else {
  assert.equal(verb, "serve");
  assert.equal(arg("--permission-mode"), "bounded");
  assert(args.includes("--approve-capability-manifest") && args.includes("--no-automation-prompts"));
  assert(!args.some(x => x.includes("bypass") || x.includes("unrestricted")));
  const path = arg("--capability-manifest");
  assert.equal(path, join(home, "capabilities.json"));
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o077, 0);
  const policy = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(policy.version, 3);
  assert.deepEqual(policy.resources.desktop, {
    applications: [123], windows: [{ pid: 123, window_id: 47 }], display: true,
  });
  assert.deepEqual(policy.resources.clipboard, { system_clipboard: { content_kind: ["text"] } });
  assert.deepEqual(policy.allow.tools.slice().sort(), ["check_permissions", "list_apps", "list_windows",
    "get_screen_size", "get_window_state", "click", "scroll", "type_text", "hotkey", "press_key", "clipboard_write"].sort());
  writeFileSync(arg("--pid-file"), String(process.pid), { mode: 0o600 });
  if (state().descendant) {
    const helper = spawn(process.execPath, ["-e",
      "process.on('SIGTERM', () => {}); process.stdout.write('r'); setTimeout(() => process.exit(), 16000)"],
    { stdio: ["ignore", "pipe", "ignore"] });
    helper.stdout.once("data", () => record({ verb: "child", child: helper.pid }));
  }
  const server = createServer(peer => {
    peer.on("error", () => {});
    const lines = createInterface({ input: peer, crlfDelay: Infinity });
    let ready = false;
    lines.on("line", line => {
      const { jsonrpc, id, method, params } = JSON.parse(line);
      assert.equal(jsonrpc, "2.0");
      const send = result => peer.write(JSON.stringify({ id, jsonrpc, result }) + "\n");
      const reply = value => send({ structuredContent: value, content: [] });
      if (method === "initialize") {
        assert.equal(params.protocolVersion, "2025-06-18");
        assert.deepEqual(params.capabilities, {});
        return send({ protocolVersion: params.protocolVersion, capabilities: { tools: {} } });
      }
      if (method === "notifications/initialized") { ready = true; return; }
      assert(ready && method === "tools/call");
      const { name, arguments: input } = params;
      assert(policy.allow.tools.includes(name));
      const s = state();
      const bounds = { x: 100, y: 50, width: 700, height: 600 };
      const app = s.app ?? "Editor";
      const window = { pid: 123, app_name: app, window_id: 47, title: s.title ?? "Notes", bounds };
      record({ verb: name, input });
      switch (name) {
        case "check_permissions":
          assert.deepEqual(input, { prompt: false, probe_direct_capture: false });
          return reply({ accessibility: !s.denied, screen_recording: !s.noScreen,
            screen_recording_capturable: !s.noCapture, source: { attribution: s.attribution ?? "driver-daemon" } });
        case "list_apps": return reply({ apps: [{ pid: s.pid ?? 123, name: app, active: true, running: true }] });
        case "list_windows":
          assert.deepEqual(input, { pid: 123, on_screen_only: true });
          return reply({ windows: [{ ...window, is_on_screen: true, z_index: 3 },
            { ...window, window_id: 48, is_on_screen: true, z_index: s.covered ? 4 : 1 }] });
        case "get_screen_size": return reply({ width: s.width ?? 1440, height: 900, scale_factor: 2 });
        case "get_window_state":
          assert.equal(input.window_id, window.window_id);
          assert.equal(input.pid, window.pid);
          assert.equal(input.include_screenshot, false);
          assert(input.include_accessibility_tree);
          assert.equal(input.tree_format, "elements");
          if (s.hang) return;
          return reply({ ...window, window_title: window.title, window_bounds: bounds, secure_input: !!s.secure,
            truncated: !!s.truncated, elements: [{ role: "button", label: s.label ?? "New", is_password: !!s.password,
              value: "do-not-return", url: "internal", element_token: "private" }] });
        case "clipboard_write": return reply({ supported: true, written_type: "text", types: ["text/plain"] });
        case "scroll":
        default:
          assert.deepEqual(input.target, { kind: "window", pid: 123, window_id: 47 });
          if (s.dropReply) { peer.destroy(); return; }
          if (s.waitForStop) return;
          return reply({ effect: s.effect ?? "confirmed", committed: s.committed ?? "committed", route: "native" });
      }
    });
  });
  server.listen(socket);
  setTimeout(() => process.exit(3), 45_000).unref();
}
