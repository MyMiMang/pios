import { createHash } from "node:crypto";
import type { ToolReply } from "./protocol.ts";
import { isToolFailureResult } from "./spin-guard.ts";

type Fields = Record<string, unknown>;
export interface ToolConclusionLedger {
  startInFlight(callId: string, name: string, args: Fields): void;
  finishInFlight(callId: string): void;
  interruptedLines(maxItems?: number): readonly string[];
  record(name: string, args: Fields, reply: ToolReply): void;
  settledLines(maxItems?: number): readonly string[];
  lines(maxItems?: number): readonly string[];
  formatForCompaction(maxChars?: number): string;
  formatForCheckpoint(maxChars?: number): string;
}

const mask = "[REDACTED]";
// Redact before cutting either end: partial credentials must never become a preview.
export function redactToolText(text: string): string {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\p{Cf}]/gu, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, c => /\s/u.test(c) ? " " : "")
    .replace(/-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/gi, mask)
    .replace(/\b(?:Bearer|Basic)\s+[^\s"'`,;]+/gi, mask)
    .replace(/(?<![a-z0-9])(?:sk-|ghp_|github_pat_|AIza|xox[a-z]*-)[\w.+/=-]+/gi, mask)
    .replace(/eyJ[\w-]*\.[\w-]+\.[\w-]*/g, mask)
    .replace(/(?:api[_-]?key|token|secret(?:[_-]?key)?|password)["'`]?\s*(?:[:=]\s*|\s+)(?:"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|`[^`]*(?:`|$)|[^\s,;&]+)/gi, mask)
    .replace(/\s+/gu, " ").trim();
}

const fields = (v: unknown): Fields => v && typeof v === "object" && !Array.isArray(v) ? v as Fields : {};
function first(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}
function cut(value: string, limit: number, tail = false): string {
  if (limit <= 0) return "";
  if (value.length <= limit) return value;
  if (tail) return "…" + value.slice(value.length - limit + 1).replace(/^[\udc00-\udfff]/, "");
  return value.slice(0, limit - 1).replace(/[\ud800-\udbff]$/, "") + "…";
}
const short = (value: string, limit = 100) => cut(redactToolText(value), limit);
// Match even long targets without retaining raw argument data in ledger keys.
const key = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const writes = new Set(["pi.write", "pi.edit", "pi.patch", "workspace.write"]);
const reads = new Set(["pi.read", "artifact.read", "pi.attachment.read", "workspace.read", "task.git_diff", "mission.origin_read"]);
const operations = new Set(["artifact.submit", "artifact.revise", "artifact.review", "task.review", "task.git_merge",
  "task.git_rollback", "task.rollback", "pi.stage.present", "pi.memory_remember", "pi.memory_forget"]);

type Bucket = Map<string, string>;
function put(bucket: Bucket, id: string, line: string, limit = 256) {
  bucket.delete(id);
  bucket.set(id, short(line, 220));
  if (bucket.size > limit) bucket.delete(bucket.keys().next().value!);
}
function paths(args: Fields, value: Fields): string[] {
  const files = Array.isArray(value.files) ? value.files : Array.isArray(args.operations) ? args.operations : [];
  return files.flatMap(item => {
    const file = fields(item);
    return [first(file.path, item), first(file.toPath)].filter(Boolean);
  });
}
function targetOf(data: Fields) {
  return first(data.path, data.selection, data.artifactId, data.attachmentId, data.taskId, data.stageId,
    data.targetId, data.parentId, data.id, data.ref, data.name);
}
function failure(value: Fields) {
  return isToolFailureResult(value) || value.denied === true || value.success === false || value.isError === true ||
    value.rejected === true || value.approved === false || value.blocked === true || value.merged === false || value.mergeBlocked === true || /^(?:denied|rejected|failed|error|cancelled)$/i.test(first(value.status, value.state, value.code));
}

function sensitive(name: string, action: string) {
  return name.startsWith("pi.vault.") || name.startsWith("pi.memory_") || name === "pi.mail.read" ||
    name === "pi.host.screen" || (name === "pi.host.app" && action === "clipboard_read");
}
const sideEffect = /\b(?:git\s+(?:push\b|reset\s+--hard\b)|rm\s|npm\s+publish\b|docker\s+rm\b|deploy\b)/i;
function risky(text: string) {
  if (sideEffect.test(text)) return true;
  const curl = text.search(/\bcurl\b/i);
  return curl >= 0 && /-X\s*(?:POST|PUT|DELETE|PATCH)\b|--data|-d\b/i.test(text.slice(curl));
}

export function createToolConclusionLedger(): ToolConclusionLedger {
  const inFlight: Bucket = new Map();
  function startInFlight(callId: string, name: string, args: Fields) {
    const hidden = sensitive(name, first(args.action, args.op));
    const shell = ["pi.bash", "pi.terminal", "sandbox.exec"].includes(name);
    // Inspect terminal stdin and sandbox source for risk without retaining either as a preview.
    const cmd = shell ? first(args.command, args.cmd) : "";
    const risk = risky(cmd) || (name === "pi.terminal" && risky(first(args.input))) ||
      (name === "sandbox.exec" && risky(first(args.code)));
    const target = hidden ? "" : first(cmd, args.terminalId, name === "sandbox.exec" ? args.language : targetOf(args), name === "pi.patch" ? paths(args, {}).join(", ") : "");
    const caution = risk ? "「中断时未确认完成·含潜在副作用，续跑前请先核实切勿盲目重放」"
      : "「中断时尚未返回，续跑前请先核对现场状态」";
    put(inFlight, callId, `${caution} ${name} ${short(target, 120)}`, 32);
  }
  function interruptedLines(maxItems = 32) {
    return Object.freeze([...inFlight.values()].reverse().slice(0, Math.max(0, maxItems)));
  }
  function finishInFlight(callId: string) { inFlight.delete(callId); }
  const activeTerminals: Bucket = new Map(), failures: Bucket = new Map(), modified: Bucket = new Map();
  const commands: Bucket = new Map(), artifactsAndOps: Bucket = new Map(), inspected: Bucket = new Map();
  const priority = [activeTerminals, failures, modified, commands, artifactsAndOps, inspected];
  const running = new Map<string, { label: string; command: string }>();
  function commandLine(head: string, output: string) {
    const tail = cut(redactToolText(output), Math.min(140, 219 - head.length), true);
    return `${head} ${tail}`;
  }
  function updateTerminal(data: Fields, args: Fields, action: string, failed: boolean) {
    const id = first(data.terminalId, data.id, args.terminalId, args.id);
    if (!id) return;
    const terminalKey = key(id), status = first(data.status, data.state), prior = running.get(terminalKey);
    const label = prior?.label ?? `${short(id, 48)} ${short(first(data.name, args.name), 24)}`.trim();
    const command = short(first(prior?.command, data.commandSummary, data.command, args.command));
    const exit = first(data.exitCode);
    const ended = data.running === false || data.exited === true || data.stopped === true || !!exit ||
      /^(?:exited|stopped|finished|completed|closed|killed)$/i.test(status) || (action === "stop" && !failed);
    const output = first(data.error, data.stderr, data.output, data.tail, data.text, data.stdout);
    if (ended) {
      activeTerminals.delete(terminalKey);
      running.delete(terminalKey);
      const state = action === "stop" || data.stopped === true || status === "stopped" ? "stop stopped" : "exited";
      put(commands, terminalKey, commandLine(`pi.terminal ${state} ${exit ? `exitCode=${exit}` : ""} ${label} ${command}`, output));
    } else if (data.running === true || /^(?:running|started|active)$/i.test(status) || (!failed && ["start", "list"].includes(action))) {
      if (!prior && running.size >= 4) {
        const oldest = running.keys().next().value!;
        running.delete(oldest); activeTerminals.delete(oldest);
        put(commands, oldest, "pi.terminal 已离开运行队列");
      }
      running.set(terminalKey, { label, command });
      put(activeTerminals, terminalKey, `运行中 pi.terminal ${label} ${command}`);
      if (action === "start") put(commands, terminalKey, commandLine(`pi.terminal start running ${label} ${command}`, output));
    }
  }
  function reconcile(items: unknown[]) {
    const present = new Set<string>();
    for (const item of items) {
      const data = fields(item);
      present.add(key(first(data.terminalId, data.id)));
      updateTerminal(data, {}, "list", failure(data));
    }
    for (const [id, info] of running) if (!present.has(id)) {
      running.delete(id);
      activeTerminals.delete(id);
      put(commands, id, `pi.terminal 不在列表 ${info.label} ${info.command}`);
    }
  }
  function record(name: string, args: Fields, reply: ToolReply) {
    const value = fields(reply.value), terminal = name === "pi.terminal";
    const action = first(args.action, args.op, value.action);
    const hidden = sensitive(name, action);
    const data = terminal ? { ...value, ...fields(value.terminal) } : value;
    const command = name === "pi.bash" || name === "sandbox.exec" || (terminal && (action === "start" || action === "stop"));
    const cmd = first(args.command, args.cmd, data.command, name === "sandbox.exec" ? args.language : "");
    const bashExit = name === "pi.bash" ? /(?:^|\n)Command exited with code (\d+)\s*$/i.exec(first(data.text, data.error, reply.value))?.[1] : "";
    const exit = first(data.exitCode, fields(data.details).exitCode, bashExit);
    const failed = failure(value) || (terminal && failure(data)) || (!!exit && Number(exit) !== 0);
    const requestTarget = hidden ? "" : terminal && action !== "start" ? first(args.terminalId, args.id, data.terminalId, data.id)
      : command ? cmd : first(targetOf(args), name === "pi.patch" ? paths(args, {}).join(", ") : "");
    const target = hidden ? "" : requestTarget || targetOf(data);
    const signature = key(name, action, requestTarget,
      name === "sandbox.exec" ? first(args.code) : "", first(args.cwd));
    const label = terminal ? `${name} ${short(action, 16)}` : name;
    const status = exit ? `exitCode=${exit}` : failed ? "失败" : name === "pi.bash" ? "成功 exitCode=0" : "成功";
    const reason = hidden ? "" : first(data.reason, fields(data.error).message, data.error, data.message, data.code,
      data.stderr, data.text, command ? first(data.stdout, data.output, reply.value) : "");
    if (failed) {
      const denied = value.denied === true || /^(denied|rejected)$/i.test(first(value.status, value.code));
      put(failures, signature, `${denied ? "拒绝" : "失败"} ${label} ${short(target)} ${exit ? status : ""} ${short(reason, 140)}`);
    } else failures.delete(signature);
    if (hidden) {
      if (!failed && operations.has(name)) put(artifactsAndOps, signature, `${name} 成功`);
      return;
    }
    if (terminal) {
      const list = Array.isArray(reply.value) ? reply.value : data.terminals ?? data.items;
      if (action === "list" && !failed && Array.isArray(list)) reconcile(list);
      else updateTerminal(data, args, action, failed);
      if (first(data.terminalId, data.id, args.terminalId, args.id) || !command) return;
    }
    if (command) {
      const head = `${label} ${status} ${short(cmd)}`.trim();
      const output = first(failed ? reason : "", data.stdout, data.text, data.output, data.stderr, reply.value);
      put(commands, signature, commandLine(head, output));
    } else if (!failed && writes.has(name)) {
      const files = name === "pi.patch" ? paths(args, value) : [];
      for (const path of files.length ? files : [target]) {
        if (path) put(modified, key(path), `已修改 ${short(path, 155)} ${name} 成功 ${short(first(value.hash, value.applied), 24)}`);
      }
    } else if (!failed && reads.has(name)) {
      const originRef = name === "mission.origin_read"
        ? (args.target === "supplement"
          ? `supplement#${first(args.supplementCursor)}@${first(args.offsetChars) || "0"}`
          : `source@${first(args.offsetChars) || "0"}`)
        : "";
      const ref = target || originRef || (name === "task.git_diff" ? "当前差异" : "");
      if (ref) put(inspected, key(ref), `已查看 ${name} ${short(ref, 180)}`, 12);
    } else if (!failed && operations.has(name)) {
      const result = first(args.decision, value.commit, value.mergeCommit, value.rollbackRef, value.artifactId, value.id,
        value.revision, value.version, value.status, value.state);
      put(artifactsAndOps, key(signature, result), `${name} 成功 ${short(target)} ${result === target ? "" : short(result, 80)}`);
    }
  }
  function settledLines(maxItems = 16) {
    return Object.freeze(priority.flatMap(bucket => [...bucket.values()].reverse()).slice(0, Math.max(0, maxItems)));
  }
  function lines(maxItems = 16): readonly string[] {
    const ordered = [...interruptedLines(), ...settledLines(maxItems)];
    return Object.freeze(ordered.slice(0, Math.max(0, maxItems)));
  }
  function format(maxChars: number) {
    let result = "";
    for (const line of lines(Infinity)) {
      if (!(maxChars > result.length)) break;
      if (result.length + line.length + 1 > maxChars && result) break;
      result += (result ? "\n" : "") + cut(line, Math.floor(maxChars));
    }
    return result;
  }
  return Object.freeze({ startInFlight, finishInFlight, interruptedLines, record, settledLines, lines, formatForCompaction: (maxChars = 2400) => format(maxChars),
    formatForCheckpoint: (maxChars = 1800) => format(maxChars) });
}
