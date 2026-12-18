import { spawn } from "node:child_process";
import { constants as fsConstants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { access as fsAccess, mkdir as fsMkdir, readFile as fsReadFile, writeFile as fsWriteFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isUtf8 } from "node:buffer";
import {
  createBashToolDefinition, createEditToolDefinition, createFindToolDefinition, createGrepToolDefinition,
  createLsToolDefinition, createReadToolDefinition, createWriteToolDefinition,
  type BashOperations, type EditOperations, type FindOperations, type LsOperations, type ReadOperations,
  type ToolDefinition, type WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { assertCleanSyntax, below, isForeignProductName, verifyChain } from "../../platform/src/index.ts";
import { RuntimeError, type Obj } from "../../runtime/src/index.ts";

const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_WRITE_BYTES = 1 * 1024 * 1024;
const MAX_BASH_OUTPUT_BYTES = 262_144;
const DEFAULT_BASH_TIMEOUT_SEC = 30;
const MAX_BASH_TIMEOUT_SEC = 120;

const BLOCKED_CMD_PATTERNS: readonly RegExp[] = [
  /(?:~|\/|\$HOME|\$\{HOME\})(?:\/|\\)?\.(?:ssh|aws|gnupg|pi|agents|kube|docker|netrc|npmrc|git-credentials|codex|claude|gemini)\b/i,
  /(?:^|[\s"'=/\\])(?:id_rsa|id_ed25519|id_ecdsa|authorized_keys|known_hosts|\.env(?:\.[a-z0-9_-]+)?)(?:$|[\s"'/:;])/i,
  /\/etc\/(?:shadow|master\.passwd|sudoers)/i,
  /library\/keychains/i,
  /\bsecurity\s+(?:find-(?:generic|internet)-password|dump-keychain|export)\b/i,
  /\bprintenv\b|\benv\s*$/i,
];

export type PiWorkspaceToolName = "pi.read" | "pi.write" | "pi.edit" | "pi.grep" | "pi.find" | "pi.ls" | "pi.bash";

export type PiWorkspaceToolSpec = Readonly<{
  name: PiWorkspaceToolName;
  sideEffect: boolean;
  description: string;
  inputSchema: Obj;
  execute(boundRoot: string, args: Readonly<Record<string, unknown>>, signal: AbortSignal, isolatedTmp: string): Promise<unknown>;
}>;

const BLOCKED_WORKSPACE_DIRS = new Set([
  ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".pi", ".agents", ".codex", ".claude", ".gemini",
  "keychains", ".password-store", ".git-credentials",
]);
const BLOCKED_WORKSPACE_FILES = new Set([
  ".env", ".npmrc", ".netrc", ".git-credentials", ".vault-token", "known_hosts", "authorized_keys",
  "application_default_credentials.json",
]);

function cleanRel(root: string, absTarget: string, allowRoot: boolean): string {
  const rel = relative(root, absTarget);
  if (!rel) {
    if (allowRoot) return "";
    throw new RuntimeError("protected_path", "denied");
  }
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + "/") || rel.startsWith(".." + "\\")) {
    throw new RuntimeError("outside_workspace", "denied");
  }
  const posixRel = rel.split("\\").join("/");
  try {
    assertCleanSyntax(posixRel, process.platform === "win32");
  } catch {
    throw new RuntimeError("protected_path", "denied");
  }
  const parts = posixRel.split("/");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const f = part.normalize("NFKC").toLowerCase();
    const isLeaf = i === parts.length - 1;
    if (isForeignProductName(part) || BLOCKED_WORKSPACE_DIRS.has(f)) {
      throw new RuntimeError("protected_path", "denied");
    }
    if (f === ".env" || f.startsWith(".env.") || BLOCKED_WORKSPACE_FILES.has(f) ||
      /^id_(?:rsa|ed25519|ecdsa)$/.test(f) || (isLeaf && /\.(?:pem|pfx|p12|key)$/.test(f))) {
      throw new RuntimeError("protected_path", "denied");
    }
  }
  return posixRel;
}

function guardWorkspacePath(root: string, candidate: string, allowRoot = false, writable = false): string {
  verifyChain(root);
  const abs = isAbsolute(candidate) ? resolve(candidate) : resolve(root, candidate);
  if (!allowRoot && abs === root) throw new RuntimeError("outside_workspace", "denied");
  if (abs !== root && !below(root, abs)) throw new RuntimeError("outside_workspace", "denied");
  const posixRel = cleanRel(root, abs, allowRoot);
  try {
    if (posixRel) {
      let current = root;
      for (const part of posixRel.split("/")) {
        current = resolve(current, part);
        const st = lstatSync(current, { throwIfNoEntry: false });
        if (!st) break;
        if (st.isSymbolicLink()) throw new Error("Symlink denied");
        if (current !== abs && !st.isDirectory()) throw new Error("Not a directory");
        if (current === abs && st.isFile() && writable && st.nlink !== 1) throw new Error("Hardlink write denied");
      }
      if (existsSync(abs)) {
        const realRoot = realpathSync.native(root);
        const realAbs = realpathSync.native(abs);
        if (realAbs !== realRoot && !below(realRoot, realAbs)) throw new Error("Outside workspace");
      }
    }
  } catch {
    throw new RuntimeError("protected_path", "denied");
  }
  return abs;
}

function globToRegex(pattern: string): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "*" && pattern[i + 1] === "*") {
      if (pattern[i + 2] === "/") { out += "(?:.*/)?"; i += 2; }
      else { out += ".*"; i++; }
    } else if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else if (/[.+^${}()|[\]\\]/.test(ch)) out += "\\" + ch;
    else out += ch;
  }
  return new RegExp(out + "$");
}

function walkWorkspaceFiles(root: string, startDir: string, limit: number): string[] {
  const results: string[] = [];
  function visit(dir: string, depth: number) {
    if (depth > 20 || results.length >= limit) return;
    let items;
    try { items = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (results.length >= limit) return;
      if (item.name === "node_modules" || item.name === ".git") continue;
      const full = join(dir, item.name);
      try {
        guardWorkspacePath(root, full, false);
        const st = lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) visit(full, depth + 1);
        else if (st.isFile()) results.push(full);
      } catch { /* skip protected or symlinked entries */ }
    }
  }
  visit(startDir, 0);
  return results;
}

function extractTextResult(result: { content: readonly { type: string; text?: string }[]; details?: unknown }) {
  const text = result.content.map(c => c.type === "text" && typeof c.text === "string" ? c.text : "").join("\n");
  return { text, ...(result.details !== undefined ? { details: result.details } : {}) };
}

function safeBashEnv(boundRoot: string, isolatedTmp: string): NodeJS.ProcessEnv {
  mkdirSync(isolatedTmp, { recursive: true, mode: 0o700 });
  const sep = process.platform === "win32" ? ";" : ":";
  const defaults = process.platform === "win32"
    ? [dirname(process.execPath)]
    : [
      dirname(process.execPath),
      "/opt/homebrew/opt/node@24/bin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ];
  const basePath = [...new Set([...defaults, ...(process.env.PATH ?? "").split(sep)].filter(Boolean))].join(sep);
  return {
    PATH: basePath,
    HOME: isolatedTmp,
    TMPDIR: isolatedTmp,
    TMP: isolatedTmp,
    TEMP: isolatedTmp,
    PWD: boundRoot,
    LANG: process.env.LANG ?? "en_US.UTF-8",
    TERM: "dumb",
  };
}

function createGuardedBashOperations(boundRoot: string, isolatedTmp: string): BashOperations {
  return {
    async exec(command, cwd, { onData, signal, timeout }) {
      if (typeof command !== "string" || !command.trim() || command.length > 8192 || command.includes("\0")) {
        throw new RuntimeError("invalid_command", "bad_request");
      }
      for (const blocked of BLOCKED_CMD_PATTERNS) {
        if (blocked.test(command)) throw new RuntimeError("protected_path", "denied");
      }
      const checkedCwd = guardWorkspacePath(boundRoot, cwd, true);
      if (signal?.aborted) throw new Error("aborted");

      const sec = timeout !== undefined && Number.isFinite(timeout) && timeout > 0
        ? Math.min(timeout, MAX_BASH_TIMEOUT_SEC) : DEFAULT_BASH_TIMEOUT_SEC;
      const shell = process.platform === "win32" ? (process.env.COMSPEC ?? "cmd.exe") : "/bin/sh";
      const argv = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command];

      return new Promise<{ exitCode: number | null }>((resolvePromise, rejectPromise) => {
        const child = spawn(shell, argv, {
          cwd: checkedCwd,
          env: safeBashEnv(checkedCwd, isolatedTmp),
          detached: process.platform !== "win32",
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        let totalOut = 0;
        let finished = false;
        const killTree = () => {
          if (!child.pid) return;
          try {
            if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
            else child.kill("SIGKILL");
          } catch {
            try { child.kill("SIGKILL"); } catch { /* already exited */ }
          }
        };
        const handleChunk = (chunk: Buffer) => {
          if (totalOut >= MAX_BASH_OUTPUT_BYTES) return;
          const remaining = MAX_BASH_OUTPUT_BYTES - totalOut;
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          totalOut += slice.length;
          onData(slice);
        };
        child.stdout?.on("data", handleChunk);
        child.stderr?.on("data", handleChunk);
        const timer = setTimeout(() => {
          if (finished) return;
          finished = true;
          killTree();
          rejectPromise(new Error(`timeout:${sec}`));
        }, sec * 1000);
        const onAbort = () => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          killTree();
          rejectPromise(new Error("aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        child.once("error", err => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          rejectPromise(err);
        });
        child.once("close", (code, sig) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolvePromise({ exitCode: code ?? (sig ? 128 : 1) });
        });
      });
    },
  };
}

function schemaOf(def: Readonly<{ parameters: unknown }>): Obj {
  const raw = def.parameters as unknown as Record<string, unknown>;
  const props = raw && typeof raw === "object" && raw.properties && typeof raw.properties === "object"
    ? raw.properties as Record<string, unknown> : {};
  const required = Array.isArray(raw?.required) ? raw.required.filter((r): r is string => typeof r === "string") : [];
  return { type: "object", properties: props, required, additionalProperties: false };
}

const dummyExtCtx = {} as Parameters<ToolDefinition["execute"]>[4];

/**
 * Wraps official Pi SDK built-in tool definitions with PiOS workspace isolation,
 * protected-name hard guards, and safe offline execution.
 */
export function createPiWorkspaceTools(): readonly PiWorkspaceToolSpec[] {
  const sampleRoot = "/";
  const readSample = createReadToolDefinition(sampleRoot);
  const writeSample = createWriteToolDefinition(sampleRoot);
  const editSample = createEditToolDefinition(sampleRoot);
  const grepSample = createGrepToolDefinition(sampleRoot);
  const findSample = createFindToolDefinition(sampleRoot);
  const lsSample = createLsToolDefinition(sampleRoot);
  const bashSample = createBashToolDefinition(sampleRoot, { exposeSessionEnvironment: false });

  return Object.freeze([
    {
      name: "pi.read",
      sideEffect: false,
      description: "在已绑定工作区内只读查看文件内容（支持行号 offset/limit）。",
      inputSchema: schemaOf(readSample),
      async execute(boundRoot, args, signal) {
        const ops: ReadOperations = {
          async access(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, false);
            await fsAccess(safe, fsConstants.R_OK);
          },
          async readFile(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, false);
            const st = lstatSync(safe);
            if (st.size > MAX_READ_BYTES) throw new RuntimeError("file_too_large", "bad_request");
            return fsReadFile(safe);
          },
          async detectImageMimeType() { return null; },
        };
        const def = createReadToolDefinition(boundRoot, { operations: ops, autoResizeImages: false });
        const res = await def.execute("pi-read", args as Parameters<typeof def.execute>[1], signal, undefined, dummyExtCtx);
        return extractTextResult(res);
      },
    },
    {
      name: "pi.write",
      sideEffect: true,
      description: "在已绑定工作区内创建或覆盖写入文本文件（需确认或完全权限）。",
      inputSchema: schemaOf(writeSample),
      async execute(boundRoot, args, signal) {
        const ops: WriteOperations = {
          async mkdir(dir) {
            const safe = guardWorkspacePath(boundRoot, dir, true);
            await fsMkdir(safe, { recursive: true, mode: 0o700 });
          },
          async writeFile(absPath, content) {
            const safe = guardWorkspacePath(boundRoot, absPath, false, true);
            if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) throw new RuntimeError("file_too_large", "bad_request");
            const parent = guardWorkspacePath(boundRoot, dirname(safe), true, true);
            mkdirSync(parent, { recursive: true, mode: 0o700 });
            await fsWriteFile(safe, content, "utf8");
          },
        };
        const def = createWriteToolDefinition(boundRoot, { operations: ops });
        const res = await def.execute("pi-write", args as Parameters<typeof def.execute>[1], signal, undefined, dummyExtCtx);
        return extractTextResult(res);
      },
    },
    {
      name: "pi.edit",
      sideEffect: true,
      description: "在已绑定工作区内按精确片段替换编辑文件（需确认或完全权限）。",
      inputSchema: schemaOf(editSample),
      async execute(boundRoot, args, signal) {
        const ops: EditOperations = {
          async access(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, false, true);
            await fsAccess(safe, fsConstants.R_OK | fsConstants.W_OK);
          },
          async readFile(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, false, true);
            const st = lstatSync(safe);
            if (st.size > MAX_READ_BYTES) throw new RuntimeError("file_too_large", "bad_request");
            return fsReadFile(safe);
          },
          async writeFile(absPath, content) {
            const safe = guardWorkspacePath(boundRoot, absPath, false, true);
            if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) throw new RuntimeError("file_too_large", "bad_request");
            await fsWriteFile(safe, content, "utf8");
          },
        };
        const def = createEditToolDefinition(boundRoot, { operations: ops });
        const prepared = def.prepareArguments ? def.prepareArguments(args) : args;
        const res = await def.execute("pi-edit", prepared as Parameters<typeof def.execute>[1], signal, undefined, dummyExtCtx);
        return extractTextResult(res);
      },
    },
    {
      name: "pi.ls",
      sideEffect: false,
      description: "只读列出已绑定工作区内目录内容。",
      inputSchema: schemaOf(lsSample),
      async execute(boundRoot, args, signal) {
        const ops: LsOperations = {
          exists(absPath) {
            try { return existsSync(guardWorkspacePath(boundRoot, absPath, true)); } catch { return false; }
          },
          stat(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, true);
            const st = lstatSync(safe);
            return { isDirectory: () => st.isDirectory() };
          },
          readdir(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, true);
            return readdirSync(safe).filter(name => {
              try { guardWorkspacePath(boundRoot, join(safe, name), false); return true; } catch { return false; }
            });
          },
        };
        const def = createLsToolDefinition(boundRoot, { operations: ops });
        const res = await def.execute("pi-ls", args as Parameters<typeof def.execute>[1], signal, undefined, dummyExtCtx);
        return extractTextResult(res);
      },
    },
    {
      name: "pi.find",
      sideEffect: false,
      description: "按通配模式在已绑定工作区内只读查找文件。",
      inputSchema: schemaOf(findSample),
      async execute(boundRoot, args, signal) {
        const ops: FindOperations = {
          exists(absPath) {
            try { return existsSync(guardWorkspacePath(boundRoot, absPath, true)); } catch { return false; }
          },
          glob(pattern, cwd, options) {
            const safeDir = guardWorkspacePath(boundRoot, cwd, true);
            const rx = globToRegex(pattern);
            const candidates = walkWorkspaceFiles(boundRoot, safeDir, 4096);
            const matched: string[] = [];
            for (const file of candidates) {
              const rel = relative(safeDir, file).split("\\").join("/");
              if (rx.test(rel) || (!pattern.includes("/") && rx.test(rel.split("/").pop() ?? ""))) {
                matched.push(rel);
                if (matched.length >= options.limit) break;
              }
            }
            return matched;
          },
        };
        const def = createFindToolDefinition(boundRoot, { operations: ops });
        const res = await def.execute("pi-find", args as Parameters<typeof def.execute>[1], signal, undefined, dummyExtCtx);
        return extractTextResult(res);
      },
    },
    {
      name: "pi.grep",
      sideEffect: false,
      description: "在已绑定工作区内按关键词或正则只读搜索文件内容。",
      inputSchema: schemaOf(grepSample),
      async execute(boundRoot, args, signal) {
        const pattern = typeof args.pattern === "string" ? args.pattern : "";
        if (!pattern) throw new RuntimeError("invalid_argument", "bad_request");
        const target = typeof args.path === "string" && args.path.trim()
          ? guardWorkspacePath(boundRoot, args.path, true) : guardWorkspacePath(boundRoot, boundRoot, true);
        const limit = typeof args.limit === "number" && Number.isFinite(args.limit) && args.limit > 0
          ? Math.min(Math.floor(args.limit), 200) : 100;
        const context = typeof args.context === "number" && Number.isFinite(args.context) && args.context > 0
          ? Math.min(Math.floor(args.context), 20) : 0;
        const globRx = typeof args.glob === "string" && args.glob.trim() ? globToRegex(args.glob.trim()) : null;
        const flags = args.ignoreCase === true ? "i" : "";
        const literal = args.literal === true;
        const regex = literal ? null : new RegExp(pattern, flags);
        const needle = args.ignoreCase === true ? pattern.toLowerCase() : pattern;

        const st = lstatSync(target);
        const files = st.isDirectory() ? walkWorkspaceFiles(boundRoot, target, 1024) : [target];
        const output: string[] = [];
        let matchCount = 0;
        for (const file of files) {
          signal.throwIfAborted();
          const rel = relative(boundRoot, file).split("\\").join("/");
          if (globRx && !globRx.test(rel) && !globRx.test(rel.split("/").pop() ?? "")) continue;
          const fst = lstatSync(file);
          if (!fst.isFile() || fst.size > 512_000) continue;
          const raw = readFileSync(file);
          if (!isUtf8(raw)) continue;
          const lines = raw.toString("utf8").split(/\r?\n/);
          const hitIndices: number[] = [];
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i]!;
            const hit = regex ? regex.test(line) : (args.ignoreCase === true ? line.toLowerCase().includes(needle) : line.includes(needle));
            if (hit) {
              hitIndices.push(i);
              matchCount++;
              if (matchCount >= limit) break;
            }
          }
          if (!hitIndices.length) continue;
          if (context === 0) {
            for (const idx of hitIndices) output.push(`${rel}:${idx + 1}: ${lines[idx]!.slice(0, 500)}`);
          } else {
            const hitSet = new Set(hitIndices);
            let lastEmitted = -2;
            for (const idx of hitIndices) {
              const from = Math.max(0, idx - context);
              const to = Math.min(lines.length - 1, idx + context);
              if (lastEmitted >= 0 && from > lastEmitted + 1) output.push("--");
              for (let j = Math.max(from, lastEmitted + 1); j <= to; j++) {
                const sep = hitSet.has(j) ? ":" : "-";
                output.push(`${rel}${sep}${j + 1}${sep} ${lines[j]!.slice(0, 500)}`);
                lastEmitted = j;
              }
            }
          }
          if (matchCount >= limit) break;
        }
        return { text: output.length ? output.join("\n") : "No matches found.", matchCount };
      },
    },
    {
      name: "pi.bash",
      sideEffect: true,
      description: "在已绑定工作区内执行受控 Shell 命令（隔离环境、禁读凭据、需确认或完全权限）。",
      inputSchema: schemaOf(bashSample),
      async execute(boundRoot, args, signal, isolatedTmp) {
        const def = createBashToolDefinition(boundRoot, {
          operations: createGuardedBashOperations(boundRoot, isolatedTmp),
          exposeSessionEnvironment: false,
        });
        const res = await def.execute("pi-bash", args as Parameters<typeof def.execute>[1], signal, undefined, dummyExtCtx);
        return extractTextResult(res);
      },
    },
  ]);
}
