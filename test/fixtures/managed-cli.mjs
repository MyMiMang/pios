// Stand-in for provisioned executables. No fetch, shell, browser, terminal or real credential access.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";

const [, , kind, binary, ...args] = process.argv;
const env = process.env;
assert(env.HOME && env.HOME === env.USERPROFILE);
const base = dirname(env.HOME);
assert.match(base, /(?:agy-acp|profiles)[\\/][a-f0-9]{64}$/);
for (const k of ["HOME", "USERPROFILE", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR",
  "XDG_STATE_HOME", "APPDATA", "LOCALAPPDATA", "TMPDIR", "TMP", "TEMP"]) {
  assert(env[k]?.startsWith(base + sep), "not in account: " + k);
}
assert(process.cwd().startsWith(env.TMPDIR + sep));
assert.equal(env.PIOS_OFFLINE, undefined);
assert.equal(env.TEST_SHOULD_NOT_LEAK, undefined);
assert.equal(env.OPENAI_API_KEY, undefined);
assert.equal(env.NODE_OPTIONS, undefined);
assert.equal(env.ANTHROPIC_API_KEY, undefined);
assert(binary.startsWith(dirname(dirname(base)) + sep + "managed" + sep));
assert.equal(env.PATH, dirname(binary) + ":/usr/bin:/bin");
const vendor = join(base, "vendor");
if (kind === "antigravity") assert.equal(dirname(base).split(sep).at(-1), "agy-acp");
if (kind === "codex") {
  assert.equal(env.CODEX_HOME, vendor);
  assert.match(readFileSync(join(vendor, "config.toml"), "utf8"), /^cli_auth_credentials_store = "file"/m);
}
if (kind === "claude-code") {
  assert.equal(env.CLAUDE_CONFIG_DIR, vendor);
  assert.equal(env.DISABLE_AUTOUPDATER, "1");
}
if (kind === "opencode") assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, "1");
const fake = join(vendor, kind === "codex" ? "auth.json" : "test-signin");
const mode = file => existsSync(join(base, file));
const loggedIn = existsSync(fake);
const note = value => appendFileSync(join(base, "observed"), value + "\n", { mode: 0o600 });
note(args.join(" "));
const starts = {
  antigravity: "acp --login", codex: "login", "claude-code": "auth login", opencode: "auth login",
};
if (mode("proxy")) {
  const relay = new URL(env.HTTPS_PROXY);
  assert.equal(relay.hostname, "127.0.0.1");
  assert.equal(relay.username, "run");
  assert(relay.password.length === 64 && env.HTTPS_PROXY === env.HTTP_PROXY);
  note("private-relay");
} else {
  for (const key of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "ALL_PROXY"]) assert(!env[key]);
}
if (starts[kind] === args.join(" ")) {
  if (mode("stall")) {
    const child = spawn(process.execPath, ["-e",
      "process.on('SIGTERM',()=>{}); require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(()=>{},500)",
      join(base, "pid")], { stdio: "ignore", env: { HOME: env.HOME } });
    child.unref();
    setInterval(() => {}, 1000);
    await new Promise(() => {});
  }
  if (mode("reject")) process.exit(3);
  writeFileSync(fake, "simulated-credential-never-echo", { mode: 0o600 });
  process.exit(0);
}
if (kind === "antigravity" && args[0] === "models") {
  console.log("id\tlabel\nclassic\tClassic\nclassic-low\tClassic (Low)\nclassic-high\tClassic (High)\nreason-medium\tReason (Medium)");
  console.log("reason-xhigh\tReason (xhigh)\nreason-max\tReason (Max)\nsingle-high\tUnrelated");
  process.exit(0);
}
if (kind === "antigravity" && args.join(" ") === "login --status") {
  if (!loggedIn) process.exit(1);
  console.log(`Signed in as ${mode("bad-identity") ? "sk-leaked-secret" : "agy-user@example.invalid"} (Google OAuth).`);
  process.exit(0);
}
if (kind === "opencode" && args.join(" ") === "auth list") {
  console.error(loggedIn ? "└  \x1b[32m1 credential\x1b[0m" : "└  0 credentials");
  process.exit(0);
}
if (kind === "codex") {
  assert.equal(args[0], "app-server");
  assert(args.includes("features.shell_tool=false") && args.includes("mcp_servers={}"));
} else if (kind === "claude-code") {
  assert.deepEqual(args, ["-p", "--input-format", "stream-json", "--output-format", "stream-json",
    "--verbose", "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"]);
} else assert.deepEqual(args, ["acp"]);

const send = obj => console.log(JSON.stringify(obj));
let ready = false;
for await (const line of createInterface({ input: process.stdin })) {
  const req = JSON.parse(line);
  const { method, params, id } = req;
  note(method ?? req.type);
  const ok = result => send({ jsonrpc: "2.0", id, result });
  if (kind === "claude-code") {
    assert.equal(req.request?.subtype, "initialize");
    assert.equal(req.type, "control_request");
    assert.equal(req.request_id, "probe-1");
    const flat = mode("flat");
    const models = flat ? [
      { value: "sonnet[1m]", supportsEffort: true, supportedEffortLevels: ["medium", "high"] },
      { value: "opus[1m]" }, { value: "haiku", supportsEffort: false, supportedEffortLevels: ["high"],
        supportedReasoningEfforts: ["medium"], exactThinkingLevels: ["low"] },
      { value: "bad[../escape]" }, { value: "bad[1m]?q" }, { value: "bad[1m" }, { value: "bad 1m]" },
    ] : [{ value: "claude-a", supportedEffortLevels: ["low", "medium", "high"] }, { value: "claude-b" }];
    const info = { account: loggedIn ? { email: "private@example.invalid" } : null, models: mode("empty") ? [] : models };
    send({ type: "control_response", response: { request_id: "probe-1", subtype: "success",
      ...(mode("signed-out") ? { loggedIn: false } : {}), ...(flat ? info : { response: info }) } });
  } else if (method === "initialize") {
    ok({ protocolVersion: 1 });
  } else if (kind === "codex") {
    if (method === "initialized") { ready = true; continue; }
    assert(ready);
    if (method === "account/read") {
      assert.equal(params.refreshToken, false);
      ok({ account: loggedIn ? { type: "chatgpt", email: "private@example.invalid" } : null });
    } else {
      assert.equal(method, "model/list");
      if (mode("loop")) ok({ data: [], nextCursor: "cursor" });
      else if (params.cursor) {
        assert.equal(params.cursor, "next");
        ok({ data: [{ id: "fast", serviceTiers: [{ id: "priority" }] }], nextCursor: null });
      } else ok({ data: [{ id: "hidden", hidden: true }, { id: "core", inputModalities: ["image"],
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "ultra", "persistent"].map(reasoningEffort => ({ reasoningEffort })),
        serviceTiers: [], additionalSpeedTiers: ["fast"] }], nextCursor: "next" });
    }
  } else {
    assert.equal(method, "session/new");
    assert.deepEqual(params.mcpServers, []);
    assert.equal(params.cwd, process.cwd());
    if (kind === "antigravity") {
      if (loggedIn) ok({ sessionId: "test" });
      else send({ jsonrpc: "2.0", id, error: { code: -32000, message: "Authentication required" } });
    } else ok({ sessionId: "local", configOptions: [
      { category: "model", currentValue: "local/model-a", options: [
        { group: "local", options: [{ value: "local/model-a" }, { value: "local/model-b" }] },
      ] },
      { category: "thought_level", options: [{ value: "low" }, { value: "high" }] },
    ] });
  }
}
