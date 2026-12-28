import { isUtf8 } from "node:buffer";
import { closeSync, constants, fstatSync, ftruncateSync, linkSync, lstatSync, mkdirSync, openSync,
  readSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { assertCleanSyntax, below, isForeignProductName, verifyChain } from "../../platform/src/index.ts";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { isObj, RuntimeError, type Obj } from "../../runtime/src/guard.ts";
import { guardFullPath, guardWorkspacePath, type WorkspaceOptions } from "./pi-tools-guard.ts";
import type { PiWorkspaceToolSpec } from "./pi-tools.ts";

const READ_LIMIT = 2 * 1024 * 1024;
const WRITE_LIMIT = 1024 * 1024;
const BATCH_LIMIT = 4 * WRITE_LIMIT;
const MAX_OPERATIONS = 20, MAX_EDITS = 40;
const actions = ["edit", "create", "delete", "rename"] as const;
const string = { type: "string" };
const schema = (properties: Obj, required: readonly string[]) => ({ type: "object", additionalProperties: false, required, properties });
const inputSchema = schema({ operations: { type: "array", minItems: 1, maxItems: MAX_OPERATIONS,
  items: schema({ action: { ...string, enum: actions }, path: string, toPath: string, content: string,
    edits: { type: "array", minItems: 1, maxItems: MAX_EDITS, items: schema({ oldText: string, newText: string }, ["oldText", "newText"]) },
  }, ["action", "path"]) } }, ["operations"]);

type Applied = { action: typeof actions[number]; path: string; toPath?: string; editsApplied?: number; linesDelta?: number };
type Planned = { info: Applied; file: string; before?: Stats; parent?: string; target?: string; content?: string };
type Match = { start: number; end: number; replacement: string };
class PatchError extends Error {}
function requirePatch(value: unknown, code: string): asserts value { if (!value) throw new PatchError(code); }
const fields = (value: Obj, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key));
const foldPath = (path: string) => process.platform === "linux" ? path : path.normalize("NFC").toLowerCase();
const noFollow = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function guardedPath(root: string, candidate: string, allowRoot: boolean, options?: WorkspaceOptions) {
  try {
    requirePatch(!/[\p{Cc}\p{Cf}]/u.test(candidate) && (process.platform === "win32" || !candidate.includes("\\")) &&
      !candidate.split(/[\\/]/).some(part => part.normalize("NFKC") === ".."), "protected_path");
    const abs = resolve(root, /^~[\\/]/.test(candidate) && options?.fullAccess ? join(homedir(), candidate.slice(1)) : candidate);
    assertCleanSyntax(abs);
    // Only macOS system aliases may precede a full-access target; never follow a workspace link.
    const canonical = process.platform === "darwin" ? abs.replace(/^\/(tmp|var)\//, "/private/$1/") : abs;
    for (let part = canonical; part !== dirname(part); part = dirname(part)) {
      requirePatch(!lstatSync(part, { throwIfNoEntry: false })?.isSymbolicLink(), "protected_path");
    }
    if (abs.split(sep).some(part => {
      const s = part.normalize("NFKC").toLowerCase();
      return isForeignProductName(part) || s === ".git" || s === product.lockFile || s === "runtime-v1.json" ||
        s === product.dbFileName || s.startsWith(product.dbFileName + "-");
    })) throw new PatchError("protected_path");
    const safe = guardWorkspacePath(root, abs, allowRoot, true, options);
    if (!options?.fullAccess) guardFullPath(root, safe, allowRoot, true, options?.writerRoot);
    verifyChain(safe);
    return safe;
  } catch (error) {
    throw new PatchError(error instanceof RuntimeError ? error.reason : "protected_path");
  }
}

function checkedFile(file: string): Stats {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  requirePatch(stat, "file_not_found");
  requirePatch(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, "protected_path");
  return stat;
}
function unchanged(stat: Stats, prior: Stats): boolean {
  return stat.isFile() && stat.nlink === 1 && stat.dev === prior.dev && stat.ino === prior.ino &&
    stat.size === prior.size && stat.mtimeMs === prior.mtimeMs && stat.ctimeMs === prior.ctimeMs;
}
function readText(file: string, stat: Stats): string {
  requirePatch(stat.size <= READ_LIMIT, "file_too_large");
  const fd = openSync(file, constants.O_RDONLY | noFollow);
  try {
    requirePatch(unchanged(fstatSync(fd), stat), "file_changed");
    const data = Buffer.alloc(stat.size + 1);
    let n = 0, chunk: number;
    while (n < data.length && (chunk = readSync(fd, data, n, data.length - n, n)) > 0) n += chunk;
    requirePatch(n === stat.size && unchanged(fstatSync(fd), stat), "file_changed");
    const bytes = data.subarray(0, n);
    requirePatch(isUtf8(bytes) && !bytes.includes(0), "invalid_text_file");
    return bytes.toString("utf8");
  } finally { closeSync(fd); }
}

const lines = (text: string) => text.split(/\r?\n/);
const lineCount = (text: string) => text ? lines(text).length - (text.endsWith("\n") ? 1 : 0) : 0;
const trimLine = (line: string) => line.trimEnd();
function fuzzyMatch(source: string, old: string): { start: number; end: number } {
  const needsBreak = old.endsWith("\n");
  const needle = lines(old).map(trimLine);
  if (needsBreak) needle.pop();
  const haystack = lines(source), offsets = [0], prefix = [0];
  // Prefix table keeps repeated lines linear in the file and needle sizes.
  for (let i = 1, n = 0; i < needle.length; i++) {
    while (n && needle[n] !== needle[i]) n = prefix[n - 1]!;
    if (needle[n] === needle[i]) n++;
    prefix.push(n);
  }
  let hit: { start: number; end: number } | undefined;
  for (let i = 0, n = 0; i < haystack.length; i++) {
    const line = haystack[i]!, key = trimLine(line), end = offsets[i]! + line.length;
    offsets.push(end + (source[end] === "\r" ? 2 : 1));
    while (n && needle[n] !== key) n = prefix[n - 1]!;
    if (needle[n] === key) n++;
    if (n !== needle.length) continue;
    if (!needsBreak || i < haystack.length - 1) {
      requirePatch(!hit, "ambiguous_match");
      hit = { start: offsets[i - n + 1]!, end: needsBreak ? offsets[i + 1]! : end };
    }
    n = prefix[n - 1]!;
  }
  requirePatch(hit, "match_not_found");
  return hit;
}
function edited(source: string, raw: unknown) {
  requirePatch(Array.isArray(raw) && raw.length >= 1 && raw.length <= MAX_EDITS, "invalid_edits");
  const eol = source.match(/\r?\n/)?.[0] ?? "\n";
  const edits: Match[] = raw.map((edit: unknown) => {
    requirePatch(isObj(edit) && fields(edit, ["oldText", "newText"]) && typeof edit.oldText === "string" &&
      typeof edit.newText === "string" && edit.oldText.length > 0 && !edit.oldText.includes("\0") && !edit.newText.includes("\0"), "invalid_edit");
    requirePatch(Buffer.byteLength(edit.oldText) <= READ_LIMIT && Buffer.byteLength(edit.newText) <= WRITE_LIMIT, "file_too_large");
    const old = edit.oldText.replace(/\r?\n/g, eol), replacement = edit.newText.replace(/\r?\n/g, eol);
    requirePatch(old !== replacement, "invalid_edit");
    const start = source.indexOf(old);
    if (start < 0) return { ...fuzzyMatch(source, old), replacement };
    requirePatch(source.indexOf(old, start + 1) < 0, "ambiguous_match");
    return { start, end: start + old.length, replacement };
  }).sort((a, b) => a.start - b.start);
  const chunks: string[] = [];
  let end = 0, size = 0;
  for (const match of edits) {
    requirePatch(match.start >= end, "overlapping_edits");
    const context = source.slice(end, match.start);
    size += Buffer.byteLength(context) + Buffer.byteLength(match.replacement);
    requirePatch(size <= WRITE_LIMIT, "file_too_large");
    chunks.push(context, match.replacement);
    end = match.end;
  }
  const tail = source.slice(end);
  requirePatch(size + Buffer.byteLength(tail) <= WRITE_LIMIT, "file_too_large");
  return { content: chunks.join("") + tail, editsApplied: edits.length };
}

function displayPath(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 4096) : "";
}
function validPath(value: unknown): value is string {
  return typeof value === "string" && value.length <= 4096 && !!value.trim();
}

export function createPiPatchTool(): PiWorkspaceToolSpec {
  return { name: "pi.patch", sideEffect: true, inputSchema,
    description: "先校验整批，再按顺序编辑、新建、删除或重命名多个工作区文件。",
    async execute(root, args, signal, _tmp, options) {
      const ops = args.operations;
      if (!fields(args, ["operations"]) || !Array.isArray(ops) || ops.length < 1 || ops.length > MAX_OPERATIONS)
        return { ok: false, code: "invalid_operations", index: null, path: "" };
      const plan: Planned[] = [], reserved: string[] = [];
      const guard = (path: string, allowRoot = false) => guardedPath(root, path, allowRoot, options);
      const reserve = (path: string) => {
        const key = foldPath(path);
        requirePatch(!reserved.some(other => other === key || below(other, key) || below(key, other)), "duplicate_patch_path");
        reserved.push(key);
      };
      let bytes = 0;
      for (const [index, op] of ops.entries()) {
        signal.throwIfAborted();
        let path = isObj(op) ? displayPath(op.path) : "";
        try {
          requirePatch(isObj(op) && validPath(op.path) && typeof op.action === "string" &&
            actions.some(action => action === op.action), "invalid_operation");
          const action = op.action as Applied["action"];
          const extra = action === "edit" ? ["edits"] : action === "create" ? ["content"] : action === "rename" ? ["toPath"] : [];
          requirePatch(fields(op, ["action", "path", ...extra]), "invalid_operation");
          const file = guard(op.path), info: Applied = { action, path: op.path };
          reserve(file);
          const step: Planned = { info, file };
          if (action === "create") {
            step.parent = guard(dirname(file), true);
            requirePatch(!lstatSync(file, { throwIfNoEntry: false }), "file_exists");
            requirePatch(typeof op.content === "string" && !op.content.includes("\0"), "invalid_content");
            step.content = op.content;
          } else {
            step.before = checkedFile(file);
            if (action === "edit") {
              const original = readText(file, step.before), change = edited(original, op.edits);
              step.content = change.content;
              info.editsApplied = change.editsApplied;
              info.linesDelta = lineCount(change.content) - lineCount(original);
            } else if (action === "rename") {
              path = displayPath(op.toPath);
              requirePatch(validPath(op.toPath), "invalid_operation");
              const target = guard(op.toPath);
              reserve(target);
              step.parent = guard(dirname(target), true);
              requirePatch(!lstatSync(target, { throwIfNoEntry: false }), "file_exists");
              step.target = target;
              info.toPath = op.toPath;
            }
          }
          if (step.content !== undefined) {
            const size = Buffer.byteLength(step.content);
            requirePatch(size <= WRITE_LIMIT, "file_too_large");
            bytes += size;
            requirePatch(bytes <= BATCH_LIMIT, "patch_too_large");
          }
          plan.push(step);
        } catch (error) {
          return { ok: false, index, path, code: error instanceof PatchError ? error.message : "file_unavailable" };
        }
      }

      let mutated = false;
      for (const [index, step] of plan.entries()) {
        const { info, file, target, before, parent, content } = step;
        signal.throwIfAborted();
        try {
          requirePatch(guard(file) === file && (!target || guard(target) === target) &&
            (!parent || guard(parent, true) === parent), "file_changed");
          if (before) requirePatch(unchanged(checkedFile(file), before), "file_changed");
          if (parent) {
            requirePatch(!lstatSync(target ?? file, { throwIfNoEntry: false }), "file_exists");
            if (!lstatSync(parent, { throwIfNoEntry: false })) {
              mutated = true;
              mkdirSync(parent, { recursive: true, mode: 0o700 });
            }
          }
          if (content !== undefined) {
            const fd = before ? openSync(file, constants.O_WRONLY | noFollow) : openSync(file, "wx", 0o600);
            try {
              if (before) requirePatch(unchanged(fstatSync(fd), before), "file_changed");
              mutated = true;
              if (before) ftruncateSync(fd, 0);
              writeFileSync(fd, content, "utf8");
            } finally { closeSync(fd); }
          } else {
            if (target) { linkSync(file, target); mutated = true; } // No-clobber rename of a regular file.
            unlinkSync(file);
            mutated = true;
          }
        } catch (error) {
          if (mutated) throw new RuntimeError("patch_commit_unconfirmed", "unavailable");
          return { ok: false, index, path: info.toPath ?? info.path, code: error instanceof PatchError ? error.message : "file_unavailable" };
        }
      }
      return { ok: true, applied: plan.length, files: plan.map(step => step.info) };
    },
  };
}
