import { spawn } from "node:child_process";
import { constants as fsConstants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { access as fsAccess, mkdir as fsMkdir, readFile as fsReadFile, writeFile as fsWriteFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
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
const DEFAULT_BASH_TIMEOUT_SEC = 60;
const MAX_BASH_TIMEOUT_SEC = 600;

const BLOCKED_CMD_PATTERNS: readonly RegExp[] = [
  /(?:~|\/|\$HOME|\$\{HOME\})(?:\/|\\)?\.(?:ssh|aws|gnupg|pi|agents|kube|docker|netrc|npmrc|git-credentials|codex|claude|gemini)\b/i,
  /(?:^|[\s"'=/\\])(?:id_rsa|id_ed25519|id_ecdsa|authorized_keys|known_hosts|\.env(?:\.[a-z0-9_-]+)?)(?:$|[\s"'/:;])/i,
  /\/etc\/(?:shadow|master\.passwd|sudoers)/i,
  /library\/keychains/i,
  /\bsecurity\s+(?:find-(?:generic|internet)-password|dump-keychain|export)\b/i,
  /\bprintenv\b|\benv\s*$/i,
  /(?:runtime-v1\.json|pios-company\.sqlite|writer\.lock|agy-acp|-secrets\.enc|(?:^|[\s"'=/\\])\.secrets(?:$|[\s"'/\\:;]))/i,
  /(?:application[\s\\]+support|appdata|local)[/\\]+pios(?![/\\]+(?:workspace|pi-tmp)(?:$|[/\\\s"'`;|&]))(?:$|[/\\\s"'`;|&])/i,
];

export type PiWorkspaceToolName = "pi.read" | "pi.write" | "pi.edit" | "pi.grep" | "pi.find" | "pi.ls" | "pi.bash";
type WorkspaceOptions = Readonly<{ fullAccess?: boolean; writerRoot?: string }>;

export type PiWorkspaceToolSpec = Readonly<{
  name: PiWorkspaceToolName;
  sideEffect: boolean;
  description: string;
  inputSchema: Obj;
  execute(boundRoot: string, args: Readonly<Record<string, unknown>>, signal: AbortSignal, isolatedTmp: string,
    options?: WorkspaceOptions): Promise<unknown>;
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

const FULL_PROTECTED_DIRS = new Set([
  ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".password-store", ".pi", ".agents", "keychains",
]);
const foldPath = (path: string) => path.normalize("NFKC").toLowerCase();

function protectedWriterRoots(writerRoot: string): string[] {
  const abs = resolve(writerRoot);
  return [abs, ...(existsSync(abs) ? [realpathSync.native(abs)] : [])].map(foldPath);
}
const WRITER_PUBLIC_DIRS = new Set(["workspace", "pi-tmp"]);
function isProtectedWriterPath(path: string, roots: readonly string[]): boolean {
  const target = foldPath(resolve(path));
  return roots.some(base => target === base || (below(base, target) && !WRITER_PUBLIC_DIRS.has(relative(base, target).split(sep)[0] ?? "")));
}
function isProtectedForeignPath(path: string): boolean {
  const abs = resolve(path), segs = abs.slice(parse(abs).root.length).split(sep).filter(Boolean);
  const leaf = foldPath(segs.at(-1) ?? "");
  return segs.some(isForeignProductName) && /^(?:(?:auth|credentials|tokens)\.json|data\.db(?:-(?:wal|shm))?)$/.test(leaf);
}
function guardFullPath(root: string, candidate: string, allowRoot: boolean, writable: boolean, writerRoot?: string): string {
  try {
    const expanded = /^~(?:[\\/]|$)/.test(candidate) ? join(homedir(), candidate.slice(1)) : candidate;
    const abs = resolve(root, expanded);
    const volume = parse(abs).root;
    if (abs === volume && !allowRoot) throw new Error("Expected a file");
    assertCleanSyntax(abs, process.platform === "win32");
    const parts = abs.slice(volume.length).split(sep).filter(Boolean);
    const protectedRoots = writerRoot ? protectedWriterRoots(writerRoot) : [];
    function assertAllowed(path: string) {
      const segments = path.slice(parse(path).root.length).split(sep).filter(Boolean);
      const names = segments.map(foldPath);
      const leaf = names.at(-1) ?? "";
      const foreign = segments.some(isForeignProductName);
      if (names.some((name, i) => FULL_PROTECTED_DIRS.has(name) || BLOCKED_WORKSPACE_FILES.has(name) ||
        name.startsWith(".env.") || /^id_(?:rsa|ed25519|ecdsa)$/.test(name) ||
        (names[i - 1] === "etc" && /^(?:shadow|master\.passwd|sudoers)$/.test(name))) ||
        /\.(?:pem|pfx|p12|key)$/.test(leaf) || (foreign && /^(?:auth|credentials|tokens)\.json$/.test(leaf))) {
        throw new Error("Protected name");
      }
      if (foreign && /^data\.db(?:-(?:wal|shm))?$/.test(leaf)) throw new Error("Protected database");
      if (isProtectedWriterPath(path, protectedRoots)) throw new Error("Protected runtime");
    }
    assertAllowed(abs);
    let real = volume;
    for (const [i, part] of parts.entries()) {
      const next = join(real, part);
      const entry = lstatSync(next, { throwIfNoEntry: false });
      if (!entry) {
        real = join(real, ...parts.slice(i));
        break;
      }
      real = entry.isSymbolicLink() ? realpathSync.native(next) : next;
      if (entry.isSymbolicLink()) {
        assertAllowed(join(real, ...parts.slice(i + 1)));
      }
      const st = entry.isSymbolicLink() ? lstatSync(real) : entry;
      if (!st.isDirectory() && (i !== parts.length - 1 || !st.isFile() || (writable && st.nlink !== 1))) {
        throw new Error("Link or special file denied");
      }
    }
    assertAllowed(real);
    return real;
  } catch {
    throw new RuntimeError("protected_path", "denied");
  }
}

function guardWorkspacePath(root: string, candidate: string, allowRoot = false, writable = false, options?: WorkspaceOptions): string {
  if (options?.fullAccess) return guardFullPath(root, candidate, allowRoot, writable, options.writerRoot);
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

function walkWorkspaceFiles(root: string, startDir: string, limit: number, options?: WorkspaceOptions): string[] {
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
        guardWorkspacePath(root, full, false, false, options);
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

function safeBashEnv(boundRoot: string, isolatedTmp: string, fullAccess = false): NodeJS.ProcessEnv {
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
  const developmentEnv: NodeJS.ProcessEnv = {};
  if (fullAccess) {
    for (const key of ["USER", "LOGNAME", "SSH_AUTH_SOCK", "GH_HOST", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "CARGO_HOME", "GOPATH", "NVM_DIR", "PYENV_ROOT"]) {
      if (process.env[key]) developmentEnv[key] = process.env[key];
    }
  }
  return {
    ...developmentEnv,
    PATH: basePath,
    HOME: fullAccess ? homedir() : isolatedTmp,
    TMPDIR: isolatedTmp,
    TMP: isolatedTmp,
    TEMP: isolatedTmp,
    PWD: boundRoot,
    LANG: process.env.LANG ?? "en_US.UTF-8",
    TERM: "dumb",
  };
}

function createGuardedBashOperations(boundRoot: string, isolatedTmp: string, options?: WorkspaceOptions): BashOperations {
  return {
    async exec(command, cwd, { onData, signal, timeout }) {
      if (typeof command !== "string" || !command.trim() || command.length > 8192 || command.includes("\0")) {
        throw new RuntimeError("invalid_command", "bad_request");
      }
      for (const blocked of BLOCKED_CMD_PATTERNS) {
        if (blocked.test(command)) throw new RuntimeError("protected_path", "denied");
      }
      try {
        const roots = options?.writerRoot ? protectedWriterRoots(options.writerRoot) : [];
        for (const match of command.matchAll(/(?:^|[\s=<>|;&()])(?:"([^"\r\n]+)"|'([^'\r\n]+)'|((?:\\[\s"'=<>|;&()]|[^\s"'=<>|;&()])+))/g)) {
          const raw = match[1] ?? match[2] ?? (match[3]?.replace(/\\([\s"'=<>|;&()])/g, "$1") ?? "");
          const path = /^(?:~|\$HOME|\$\{HOME\})(?:[\\/]|$)/.test(raw)
            ? join(homedir(), raw.replace(/^(?:~|\$HOME|\$\{HOME\})/, "")) : raw;
          if (isAbsolute(path) && ((roots.length && isProtectedWriterPath(path, roots)) || isProtectedForeignPath(path)))
            throw new Error("Protected runtime");
        }
      } catch {
        throw new RuntimeError("protected_path", "denied");
      }
      const checkedCwd = guardWorkspacePath(boundRoot, cwd, true, false, options);
      if (signal?.aborted) throw new Error("aborted");

      const sec = timeout !== undefined && Number.isFinite(timeout) && timeout > 0
        ? Math.min(timeout, MAX_BASH_TIMEOUT_SEC) : DEFAULT_BASH_TIMEOUT_SEC;
      const shell = process.platform === "win32" ? (process.env.COMSPEC ?? "cmd.exe") : "/bin/sh";
      const argv = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command];

      return new Promise<{ exitCode: number | null }>((resolvePromise, rejectPromise) => {
        const child = spawn(shell, argv, {
          cwd: checkedCwd,
          env: safeBashEnv(checkedCwd, isolatedTmp, options?.fullAccess === true),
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

  const tools: PiWorkspaceToolSpec[] = [
    {
      name: "pi.read",
      sideEffect: false,
      description: "在工作区内（完全权限下也可访问本机目录）读取非敏感文件，支持行号 offset/limit。",
      inputSchema: schemaOf(readSample),
      async execute(boundRoot, args, signal, _tmp, options) {
        const ops: ReadOperations = {
          async access(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, false, false, options);
            await fsAccess(safe, fsConstants.R_OK);
          },
          async readFile(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, false, false, options);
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
      description: "在工作区内创建或覆盖文本文件；完全权限下可写本机非受保护目录。",
      inputSchema: schemaOf(writeSample),
      async execute(boundRoot, args, signal, _tmp, options) {
        const ops: WriteOperations = {
          async mkdir(dir) {
            const safe = guardWorkspacePath(boundRoot, dir, true, true, options);
            await fsMkdir(safe, { recursive: true, mode: 0o700 });
          },
          async writeFile(absPath, content) {
            const safe = guardWorkspacePath(boundRoot, absPath, false, true, options);
            if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) throw new RuntimeError("file_too_large", "bad_request");
            const parent = guardWorkspacePath(boundRoot, dirname(safe), true, true, options);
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
      description: "在工作区内按精确片段替换文本；完全权限下可编辑本机非受保护文件。",
      inputSchema: schemaOf(editSample),
      async execute(boundRoot, args, signal, _tmp, options) {
        const ops: EditOperations = {
          async access(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, false, true, options);
            await fsAccess(safe, fsConstants.R_OK | fsConstants.W_OK);
          },
          async readFile(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, false, true, options);
            const st = lstatSync(safe);
            if (st.size > MAX_READ_BYTES) throw new RuntimeError("file_too_large", "bad_request");
            return fsReadFile(safe);
          },
          async writeFile(absPath, content) {
            const safe = guardWorkspacePath(boundRoot, absPath, false, true, options);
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
      description: "列出工作区目录；完全权限下也可列出本机非受保护目录。",
      inputSchema: schemaOf(lsSample),
      async execute(boundRoot, args, signal, _tmp, options) {
        const ops: LsOperations = {
          exists(absPath) {
            try { return existsSync(guardWorkspacePath(boundRoot, absPath, true, false, options)); } catch { return false; }
          },
          stat(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, true, false, options);
            const st = lstatSync(safe);
            return { isDirectory: () => st.isDirectory() };
          },
          readdir(absPath) {
            const safe = guardWorkspacePath(boundRoot, absPath, true, false, options);
            return readdirSync(safe).filter(name => {
              try { guardWorkspacePath(boundRoot, join(safe, name), false, false, options); return true; } catch { return false; }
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
      description: "按通配模式在工作区内查找文件；完全权限下也可查找本机非受保护目录。",
      inputSchema: schemaOf(findSample),
      async execute(boundRoot, args, signal, _tmp, options) {
        const ops: FindOperations = {
          exists(absPath) {
            try { return existsSync(guardWorkspacePath(boundRoot, absPath, true, false, options)); } catch { return false; }
          },
          glob(pattern, cwd, settings) {
            const safeDir = guardWorkspacePath(boundRoot, cwd, true, false, options);
            const rx = globToRegex(pattern);
            const candidates = walkWorkspaceFiles(boundRoot, safeDir, 4096, options);
            const matched: string[] = [];
            for (const file of candidates) {
              const rel = relative(safeDir, file).split("\\").join("/");
              if (rx.test(rel) || (!pattern.includes("/") && rx.test(rel.split("/").pop() ?? ""))) {
                matched.push(rel);
                if (matched.length >= settings.limit) break;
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
      description: "按关键词或正则搜索工作区内文件；完全权限下也可搜索本机非受保护目录。",
      inputSchema: schemaOf(grepSample),
      async execute(boundRoot, args, signal, _tmp, options) {
        const pattern = typeof args.pattern === "string" ? args.pattern : "";
        if (!pattern) throw new RuntimeError("invalid_argument", "bad_request");
        const path = typeof args.path === "string" && args.path.trim() ? args.path : boundRoot;
        const target = guardWorkspacePath(boundRoot, path, true, false, options);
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
        const files = st.isDirectory() ? walkWorkspaceFiles(boundRoot, target, 1024, options) : [target];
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
      description: "运行 Shell 命令（标准模式限定在已绑定工作区并隔离环境；完全权限下默认从工作区启动，可访问本机非受保护目录并复用本机 Git/SSH 登录配置，仍禁止读取明文密钥与凭据）。",
      inputSchema: schemaOf(bashSample),
      async execute(boundRoot, args, signal, isolatedTmp, options) {
        const def = createBashToolDefinition(boundRoot, {
          operations: createGuardedBashOperations(boundRoot, isolatedTmp, options),
          exposeSessionEnvironment: false,
        });
        const res = await def.execute("pi-bash", args as Parameters<typeof def.execute>[1], signal, undefined, dummyExtCtx);
        return extractTextResult(res);
      },
    },
  ];
  return Object.freeze(tools.map(tool => ({
    ...tool,
    execute(root, args, signal, tmp, options) {
      if (options?.fullAccess && tool.name !== "pi.bash" && typeof args.path === "string" && args.path.trim()) {
        const directoryAllowed = tool.name === "pi.ls" || tool.name === "pi.find" || tool.name === "pi.grep";
        const path = guardFullPath(root, args.path, directoryAllowed, tool.sideEffect, options.writerRoot);
        return tool.execute(root, { ...args, path }, signal, tmp, options);
      }
      return tool.execute(root, args, signal, tmp, options);
    },
  } satisfies PiWorkspaceToolSpec)));
}
