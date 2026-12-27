#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync,
} from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, resolve } from "node:path";

const usage = "pios-ctl [--data-dir <path>] <snapshot | routes | missions | send <text> [--segment <id>] [--lane front|brain] | history [--segment <id>] [--lane front|brain] | steer <runId> <text> | followup <runId> <text> | cancel <missionId> <epoch> | raw <json>>";
const METADATA_LIMIT = 4096;
const REQUEST_LIMIT = 2 * 1024 * 1024;
// Match the existing business IPC response budget, not the request budget.
const RESPONSE_LIMIT = 32 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const HEX = /^[0-9a-f]{64}$/;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const META_FILE = "ctl.json";
const SOCKET_FILE = "ctl.sock";
const stat = path => lstatSync(path, { bigint: true });
const isObject = value => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
const nonBlank = value => typeof value === "string" && value.trim().length > 0;

class CliError extends Error {}
const fail = message => { throw new CliError(message); };

function argumentsFor(argv) {
  let name;
  let literal = false;
  const args = [];
  const options = new Map();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!literal && arg === "--") {
      literal = true;
    } else if (!literal && ["--data-dir", "--segment", "--lane"].includes(arg)) {
      const value = argv[++i];
      if (!nonBlank(value) || value.startsWith("--") || options.has(arg) || (!name && arg !== "--data-dir"))
        fail("invalid_options");
      options.set(arg, value);
    } else if (!literal && (arg === "-h" || arg === "--help") && !name && i === argv.length - 1) {
      return { name: "help" };
    } else if (!literal && arg.startsWith("--")) {
      fail("invalid_options");
    } else if (!name) {
      name = arg;
    } else {
      args.push(arg);
    }
  }
  const counts = { snapshot: 0, routes: 0, missions: 0, send: 1, history: 0, steer: 2, followup: 2, cancel: 2, raw: 1 };
  if (!Object.hasOwn(counts, name)) fail("unknown_command");
  if (args.length !== counts[name] || !args.every(nonBlank)) fail("invalid_arguments");
  const lane = options.get("--lane");
  const segmentId = options.get("--segment");
  if ((lane !== undefined || segmentId !== undefined) && name !== "send" && name !== "history") fail("invalid_options");
  if (lane !== undefined && lane !== "front" && lane !== "brain") fail("invalid_lane");
  return { name, args, lane, segmentId, dataDir: options.get("--data-dir") };
}

function dataDirectory(override) {
  if (process.platform !== "darwin" && process.platform !== "linux") fail("unsupported_platform");
  const configured = override ?? process.env.PIOS_DATA_DIR;
  if (configured !== undefined) {
    if (!nonBlank(configured)) fail("invalid_data_directory");
    return resolve(configured);
  }
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "PiOS");
  const base = resolve(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"));
  const primary = join(base, "PiOS");
  // An existing (even unsafe or dangling) primary root must not trigger fallback.
  try { stat(primary); }
  catch (error) {
    if (error?.code === "ENOENT") return join(base, "pios");
    throw error;
  }
  return primary;
}

// macOS provides root-owned /tmp and /var aliases. Do not follow arbitrary directory links.
function systemAliases(path) {
  if (process.platform !== "darwin") return path;
  const alias = /^\/(tmp|var)(?:\/|$)/.exec(path);
  if (!alias) return path;
  const prefix = "/" + alias[1];
  const st = stat(prefix);
  if (st.isDirectory()) return path;
  if (!st.isSymbolicLink() || st.uid !== 0n || realpathSync.native(prefix) !== "/private" + prefix)
    fail("unsafe_control_directory");
  return "/private" + path;
}

function checkedDirectories(controlDir, uid) {
  let path = "/";
  for (const component of controlDir.split("/").filter(Boolean)) {
    path = join(path, component);
    const st = stat(path);
    // A writable, non-sticky ancestor would let another UID replace checked entries.
    if (!st.isDirectory() || (st.uid !== uid && st.uid !== 0n) ||
        ((st.mode & 0o022n) !== 0n && (st.mode & 0o1000n) === 0n)) fail("unsafe_control_directory");
    if (path === controlDir) {
      checkControlDirectory(st, uid);
      return st;
    }
  }
  fail("unsafe_control_directory");
}

function checkControlDirectory(st, uid) {
  if (!st.isDirectory() || st.uid !== uid || (st.mode & 0o7777n) !== 0o700n) fail("unsafe_control_directory");
}

const sameEntry = (a, b) => a.dev === b.dev && a.ino === b.ino;
const sameMetadata = (a, b) => sameEntry(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

function checkedMetadata(st, uid) {
  if (!st.isFile() || st.uid !== uid || st.nlink !== 1n || (st.mode & 0o7777n) !== 0o600n ||
      st.size < 1n || st.size > BigInt(METADATA_LIMIT)) fail("invalid_control_metadata");
  return st;
}

function checkedSocket(uid) {
  const st = stat(SOCKET_FILE);
  if (!st.isSocket() || st.uid !== uid || st.nlink !== 1n || (st.mode & 0o7777n) !== 0o600n)
    fail("unsafe_control_socket");
  return st;
}

function readMetadata(uid) {
  const initial = checkedMetadata(stat(META_FILE), uid);
  // O_NOFOLLOW rejects a swapped symlink and O_NONBLOCK prevents blocking on a swapped FIFO.
  const fd = openSync(META_FILE, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = checkedMetadata(fstatSync(fd, { bigint: true }), uid);
    if (!sameMetadata(initial, opened)) fail("control_metadata_changed");
    const bytes = Buffer.alloc(METADATA_LIMIT + 1);
    let size = 0;
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null);
      if (n === 0) break;
      size += n;
    }
    const final = checkedMetadata(fstatSync(fd, { bigint: true }), uid);
    if (!sameMetadata(opened, final) || BigInt(size) !== final.size) fail("control_metadata_changed");
    let metadata;
    try { metadata = JSON.parse(UTF8.decode(bytes.subarray(0, size))); }
    catch { fail("invalid_control_metadata"); }
    return { metadata, initial };
  } finally {
    closeSync(fd);
  }
}

function readControl(dataDir) {
  try {
    const uid = BigInt(process.getuid());
    const controlDir = systemAliases(join(dataDirectory(dataDir), "ctl"));
    const directory = checkedDirectories(controlDir, uid);
    // Use the verified directory as cwd, keeping the native sockaddr_un path short.
    process.chdir(controlDir);
    const here = stat(".");
    checkControlDirectory(here, uid);
    if (!sameEntry(directory, here)) fail("control_directory_changed");

    const { metadata, initial } = readMetadata(uid);
    if (!isObject(metadata) || metadata.version !== 1 ||
        ![metadata.token, metadata.instanceId, metadata.bootId].every(value => typeof value === "string" && HEX.test(value)) ||
        !Number.isSafeInteger(metadata.pid) || metadata.pid < 1 ||
        typeof metadata.socket !== "string" || !isAbsolute(metadata.socket) ||
        normalize(metadata.socket) !== metadata.socket ||
        systemAliases(metadata.socket) !== join(controlDir, SOCKET_FILE)) fail("invalid_control_metadata");

    const socket = checkedSocket(uid);
    const verify = () => {
      const now = stat(controlDir);
      checkControlDirectory(now, uid);
      if (!sameEntry(directory, now)) fail("control_directory_changed");
      if (!sameMetadata(initial, checkedMetadata(stat(META_FILE), uid))) fail("control_metadata_changed");
      if (!sameEntry(socket, checkedSocket(uid))) fail("control_socket_changed");
    };
    verify();
    return { token: metadata.token, verify };
  } catch (error) {
    if (error instanceof CliError) throw error;
    fail("control_unavailable");
  }
}

function request(control, command, deadline) {
  const body = JSON.stringify({ token: control.token, command });
  if (Buffer.byteLength(body) > REQUEST_LIMIT) fail("request_too_large");
  const remaining = Math.ceil(deadline - performance.now());
  if (remaining <= 0) fail("request_timeout");
  return new Promise((resolveReply, rejectReply) => {
    const socket = createConnection({ path: "./" + SOCKET_FILE });
    const chunks = [];
    let size = 0;
    let sawLf = false;
    let settled = false;
    const timer = setTimeout(() => finish("request_timeout"), remaining);

    function finish(error, reply) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) rejectReply(new CliError(error));
      else resolveReply(reply);
    }

    socket.once("connect", () => {
      try { control.verify(); }
      catch (error) {
        finish(error instanceof CliError ? error.message : "control_unavailable");
        return;
      }
      // The server waits for LF, not EOF. Keep the write side open until its reply arrives.
      socket.write(body + "\n");
    });
    socket.on("data", chunk => {
      const lf = chunk.indexOf(10);
      if (sawLf || (lf !== -1 && lf !== chunk.length - 1)) return finish("invalid_control_response");
      const body = lf === -1 ? chunk : chunk.subarray(0, lf);
      sawLf = lf !== -1;
      size += body.length;
      if (size > RESPONSE_LIMIT) return finish("response_too_large");
      if (body.length) chunks.push(body);
    });
    socket.once("end", () => {
      if (!sawLf || size === 0) return finish("invalid_control_response");
      let reply;
      try { reply = JSON.parse(UTF8.decode(Buffer.concat(chunks, size))); }
      catch { return finish("invalid_control_response"); }
      if (!isObject(reply) || typeof reply.ok !== "boolean") return finish("invalid_control_response");
      finish(null, reply);
    });
    socket.once("error", () => finish("control_connection_failed"));
    socket.once("close", () => finish("control_connection_closed"));
  });
}

const safeCodes = new Set((
  "unauthorized origin_denied bad_request not_found replay denied cursor_expired stale_version unavailable " +
  "identity_mismatch forbidden_port conflict paused circuit_open busy integrity_error proxy_unavailable " +
  "provider_rejected transport_failed request_timeout model_unavailable route_unavailable integrity_mismatch " +
  "unsafe_archive not_installed unsupported_platform login_required quota_exhausted rate_limited " +
  "confirmation_required login_failed probe_failed cancelled"
).split(" "));

async function successfulRequest(control, command, deadline) {
  const reply = await request(control, command, deadline);
  if (!reply.ok) fail(safeCodes.has(reply.code) ? `command_failed: ${reply.code}` : "command_failed");
  return reply;
}

function parseRaw(source) {
  let command;
  try { command = JSON.parse(source); }
  catch { fail("invalid_raw_json"); }
  if (!isObject(command) || !Object.hasOwn(command, "kind") || typeof command.kind !== "string" ||
      !/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/.test(command.kind) || command.kind.startsWith("internal."))
    fail("invalid_business_command");
  return command;
}

function epochFrom(value) {
  const epoch = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(epoch) || epoch < 1) fail("invalid_epoch");
  return epoch;
}

function commandFor({ name, args, lane, segmentId }) {
  const [first, second] = args;
  switch (name) {
    case "snapshot":
    case "missions": return { kind: "company.snapshot" };
    case "routes": return { kind: "chat.routes.get" };
    case "send": return {
      kind: "message.submit",
      input: {
        clientId: randomUUID(), content: first,
        ...(segmentId === undefined ? {} : { segmentId }),
        ...(lane === undefined ? {} : { chatLane: lane }),
      },
    };
    case "history": return { kind: "chat.history", target: { kind: lane ?? "front" }, segmentId };
    case "steer": return { kind: "run.steer", runId: first, content: second };
    case "followup": return { kind: "run.follow_up", runId: first, content: second };
    case "cancel": return { kind: "mission.cancel", missionId: first, expectedEpoch: epochFrom(second) };
    case "raw": return parseRaw(first);
  }
}

function missionSummary(snapshot) {
  if (!isObject(snapshot) || !Array.isArray(snapshot.missions) ||
      (snapshot.completedMissions !== undefined && !Array.isArray(snapshot.completedMissions)) ||
      !Array.isArray(snapshot.tasks)) fail("invalid_snapshot");
  const tasksByMission = new Map();
  for (const task of snapshot.tasks) {
    if (!isObject(task) || !nonBlank(task.missionId) || !nonBlank(task.id) || !nonBlank(task.state))
      fail("invalid_snapshot");
    const items = tasksByMission.get(task.missionId) ?? [];
    items.push({ id: task.id, title: task.spec?.title, state: task.state, rev: task.rev });
    tasksByMission.set(task.missionId, items);
  }
  function summarize(mission) {
    if (!isObject(mission) || !nonBlank(mission.id) || typeof mission.title !== "string" ||
        !nonBlank(mission.controlState) || !Number.isSafeInteger(mission.epoch) || !Number.isSafeInteger(mission.rev))
      fail("invalid_snapshot");
    const { id, title, controlState, epoch, rev } = mission;
    return { id, title, controlState, epoch, rev, tasks: tasksByMission.get(id) ?? [] };
  }
  return { active: snapshot.missions.map(summarize), recent: (snapshot.completedMissions ?? []).map(summarize) };
}

function printJson(value, token) {
  // Re-serialization first also catches the token in JSON strings using Unicode escapes,
  // and replacement over the entire JSON catches both values and property names.
  let json = JSON.stringify(value);
  if (token) json = json.replace(new RegExp(token, "gi"), "[redacted]");
  process.stdout.write(json + "\n");
}

async function main() {
  const parsed = argumentsFor(process.argv.slice(2));
  if (parsed.name === "help") return printJson({ usage });
  const command = commandFor(parsed);
  const deadline = performance.now() + TIMEOUT_MS;
  const control = readControl(parsed.dataDir);
  if (parsed.name === "history" && command.segmentId === undefined) {
    const { value } = await successfulRequest(control, { kind: "company.snapshot" }, deadline);
    const segmentId = value?.company?.activeSegmentId ?? value?.activeSegmentId ?? value?.company?.segmentId;
    if (!nonBlank(segmentId)) fail("no_active_segment");
    command.segmentId = segmentId;
  }
  const reply = await successfulRequest(control, command, deadline);
  printJson(parsed.name === "missions" ? { ok: true, value: missionSummary(reply.value) } : reply, control.token);
}

for (const stream of [process.stdout, process.stderr]) stream.on("error", () => { process.exitCode = 1; });
try { await main(); }
catch (error) {
  process.exitCode = 1;
  process.stderr.write(`pios-ctl: ${error instanceof CliError ? error.message : "control_failed"}\n`);
}
