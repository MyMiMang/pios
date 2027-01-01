import { existsSync, lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { assertCleanSyntax, below, isForeignProductName, verifyChain } from "../../platform/src/index.ts";
import { RuntimeError } from "../../runtime/src/index.ts";

export type WorkspaceOptions = Readonly<{ fullAccess?: boolean; writerRoot?: string; readOnlyRoots?: readonly string[] }>;

const BLOCKED_WORKSPACE_DIRS = new Set([
  ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".pi", ".agents", ".codex", ".claude", ".gemini",
  "keychains", ".password-store", ".git-credentials",
]);
const BLOCKED_WORKSPACE_FILES = new Set([
  ".env", ".npmrc", ".netrc", ".git-credentials", ".vault-token", "known_hosts", "authorized_keys",
  "application_default_credentials.json",
]);
const FULL_PROTECTED_DIRS = new Set([
  ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".password-store", "keychains", ".secrets",
]);
const FULL_SECRET_FILES = new Set(["credentials.enc", "antigravity-oauth-token", "oauth_creds.json", "mcp-auth.json"]);
const APP_DATA_DIRS = new Set(["appdata", ".config", ".claude", ".codex", ".gemini", ".pi", ".agents"]);
const APP_SECRET_FILES = new Set([
  "auth.json", "credentials.json", ".credentials.json", "tokens.json", "models-store.json", "models.json", "login data", "cookies",
]);
const QUOTA_FILE = /^quota-cache-v1\.json(?:\.[a-f0-9]{32})?$/i;
const APP_DATABASE = /\.(?:db|sqlite|sqlite3)(?:-(?:wal|shm|journal))?$|^state\.vscdb(?:\.backup)?$/i;
const KEY_FILE = /\.(?:pem|pfx|p12|key)$/;
const SSH_KEY_NAME = /^id_(?:rsa|ed25519|ecdsa)$/;
const fold = (path: string) => path.normalize("NFKC").toLowerCase();
const pathParts = (path: string) => path.slice(parse(path).root.length).split(sep).filter(Boolean);

function isAppDataPath(path: string, writerRoots: readonly string[]): boolean {
  const target = fold(path);
  // The application-data ancestors of our public work areas are not part of a user's project.
  const workArea = writerRoots.find(base => isWriterPublicPath(base, target));
  return pathParts(workArea ? relative(workArea, target) : path).some((part, i, parts) => {
    const name = fold(part), parent = fold(parts[i - 1] ?? "");
    return APP_DATA_DIRS.has(name) || isForeignProductName(part) ||
      (parent === ".local" && name === "share") ||
      (parent === "library" && ["application support", "containers", "group containers"].includes(name));
  });
}

function isAppLiveDatabase(path: string, writerRoots: readonly string[]): boolean {
  return APP_DATABASE.test(fold(basename(path))) && isAppDataPath(dirname(path), writerRoots);
}

function isProtectedSecretPath(path: string, writerRoots: readonly string[]): boolean {
  if (pathParts(path).some(part => QUOTA_FILE.test(part))) return true;
  const names = pathParts(path).map(fold);
  const leaf = names.at(-1) ?? "";
  return names.some((name, i) => FULL_PROTECTED_DIRS.has(name) || BLOCKED_WORKSPACE_FILES.has(name) ||
    FULL_SECRET_FILES.has(name) || name.startsWith(".env.") || name.endsWith("-secrets.enc") || SSH_KEY_NAME.test(name) ||
    (names[i - 1] === "etc" && /^(?:shadow|master\.passwd|sudoers)$/.test(name)) ||
    (APP_SECRET_FILES.has(name) && isAppDataPath(path, writerRoots))) || KEY_FILE.test(leaf);
}

function protectedWriterRoots(writerRoot: string): string[] {
  const abs = resolve(writerRoot);
  return [abs, ...(existsSync(abs) ? [realpathSync.native(abs)] : [])].map(fold);
}
const WRITER_PUBLIC_DIRS = new Set(["workspace", "pi-tmp"]);
function isWriterPublicPath(base: string, target: string): boolean {
  return below(base, target) && WRITER_PUBLIC_DIRS.has(relative(base, target).split(sep)[0] ?? "");
}
function isProtectedWriterPath(path: string, roots: readonly string[]): boolean {
  const target = fold(resolve(path));
  return roots.some(base => target === base || (below(base, target) && !isWriterPublicPath(base, target)));
}

export function guardFullPath(root: string, candidate: string, allowRoot: boolean, writable: boolean, writerRoot?: string, readOnlyRoots?: readonly string[]): string {
  if (writable) checkReadonly(resolve(root, /^~(?:[\\/]|$)/.test(candidate) ? join(homedir(), candidate.slice(1)) : candidate), readOnlyRoots);
  try {
    const expanded = /^~(?:[\\/]|$)/.test(candidate) ? join(homedir(), candidate.slice(1)) : candidate;
    const abs = resolve(root, expanded), volume = parse(abs).root;
    if (abs === volume && !allowRoot) throw new Error("Expected a file");
    assertCleanSyntax(abs, process.platform === "win32");
    const parts = pathParts(abs), roots = writerRoot ? protectedWriterRoots(writerRoot) : [];
    function assertAllowed(path: string) {
      if (isProtectedWriterPath(path, roots) || isProtectedSecretPath(path, roots) || (writable && isAppLiveDatabase(path, roots)))
        throw new Error("Protected name");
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
      if (entry.isSymbolicLink()) assertAllowed(join(real, ...parts.slice(i + 1)));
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

function cleanRel(root: string, absTarget: string, allowRoot: boolean): string {
  const rel = relative(root, absTarget);
  if (!rel) {
    if (allowRoot) return "";
    throw new RuntimeError("protected_path", "denied");
  }
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\")) {
    throw new RuntimeError("outside_workspace", "denied");
  }
  const posixRel = rel.split("\\").join("/");
  try {
    assertCleanSyntax(posixRel, process.platform === "win32");
  } catch {
    throw new RuntimeError("protected_path", "denied");
  }
  const parts = posixRel.split("/");
  for (const [i, part] of parts.entries()) {
    const name = fold(part);
    if (isForeignProductName(part) || BLOCKED_WORKSPACE_DIRS.has(name) ||
      name.startsWith(".env.") || BLOCKED_WORKSPACE_FILES.has(name) || SSH_KEY_NAME.test(name) ||
      (i === parts.length - 1 && KEY_FILE.test(name))) throw new RuntimeError("protected_path", "denied");
  }
  return posixRel;
}

export function guardWorkspacePath(root: string, candidate: string, allowRoot = false, writable = false, options?: WorkspaceOptions): string {
  if (options?.fullAccess) return guardFullPath(root, candidate, allowRoot, writable, options.writerRoot, options.readOnlyRoots);
  if (writable) checkReadonly(resolve(root, candidate), options?.readOnlyRoots);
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

const COMMON_CMD_PATTERNS = [
  /quota-cache-v1\.json/i,
  /\/etc\/(?:shadow|master\.passwd|sudoers)/i,
  /library\/keychains/i,
  /\bsecurity\s+(?:find-(?:generic|internet)-password|dump-keychain|export)\b/i,
  /\bprintenv\b|\benv\s*$/i,
  /(?:application[\s\\]+support|appdata|local)[/\\]+pios(?![/\\]+(?:workspace|pi-tmp)(?:$|[/\\\s"'`;|&]))(?:$|[/\\\s"'`;|&])/i,
];
const STANDARD_CMD_PATTERNS = [
  ...COMMON_CMD_PATTERNS,
  /(?:~|\/|\$HOME|\$\{HOME\})(?:\/|\\)?\.(?:ssh|aws|gnupg|pi|agents|kube|docker|netrc|npmrc|git-credentials|codex|claude|gemini)\b/i,
  /(?:^|[\s"'=/\\])(?:id_rsa|id_ed25519|id_ecdsa|authorized_keys|known_hosts|\.env(?:\.[a-z0-9_-]+)?)(?:$|[\s"'/:;])/i,
  /(?:runtime-v1\.json|pios-company\.sqlite|writer\.lock|agy-acp|-secrets\.enc|(?:^|[\s"'=/\\])\.secrets(?:$|[\s"'/\\:;]))/i,
];
const BLOCKED_CMD_PATTERNS = [
  ...COMMON_CMD_PATTERNS,
  /(?:~|\/|\$HOME|\$\{HOME\})(?:\/|\\)?\.(?:ssh|aws|gnupg|kube|docker|netrc|npmrc|git-credentials)\b/i,
  /(?:^|[\s"'=/\\])(?:id_rsa|id_ed25519|id_ecdsa|authorized_keys|known_hosts|\.env(?:\.[a-z0-9_-]+)?|master\.key|download-link\.key|credentials\.enc|antigravity-oauth-token|oauth_creds\.json|mcp-auth\.json)(?:$|[\s"'/\\:;|&?#])/i,
  /(?:runtime-v1\.json|pios-company\.sqlite|writer\.lock|-secrets\.enc|(?:^|[\s"'=/\\])\.secrets(?:$|[\s"'/\\:;]))/i,
];

function guardStandardBashPaths(command: string, roots: readonly string[]) {
  for (const match of command.matchAll(/(?:^|[\s=<>|;&()])(?:"([^"\r\n]+)"|'([^'\r\n]+)'|((?:\\[\s"'=<>|;&()]|[^\s"'=<>|;&()])+))/g)) {
    const raw = match[1] ?? match[2] ?? (match[3]?.replace(/\\([\s"'=<>|;&()])/g, "$1") ?? "");
    const path = /^(?:~|\$HOME|\$\{HOME\})(?:[\\/]|$)/.test(raw)
      ? join(homedir(), raw.replace(/^(?:~|\$HOME|\$\{HOME\})/, "")) : raw;
    if (!isAbsolute(path)) continue;
    const parts = pathParts(resolve(path)), leaf = fold(parts.at(-1) ?? "");
    if (isProtectedWriterPath(path, roots) || (parts.some(isForeignProductName) &&
      /^(?:(?:auth|credentials|tokens)\.json|data\.db(?:-(?:wal|shm))?)$/.test(leaf))) throw new Error("Protected runtime");
  }
}

type ShellAtom = Readonly<{ value: string; redirection?: true }>;

/** Extract literal arguments, keeping quotes, command boundaries and output sinks distinct. */
function shellSegments(input: string): ShellAtom[][] {
  const segments: ShellAtom[][] = [];
  let atoms: ShellAtom[] = [], word = "", active = false, plain = true, quote = "";
  function flush() {
    if (active) atoms.push({ value: word });
    word = ""; active = false; plain = true;
  }
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!, next = input[i + 1];
    if (quote === "'" || ch === quote) {
      if (ch === quote) quote = "";
      else word += ch;
    } else if (ch === "\\" && next !== undefined && (!quote || /["\\$`\n]/.test(next))) {
      i++;
      if (next !== "\n") { word += next; active = true; plain = false; }
    } else if (quote) {
      word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch; active = true; plain = false;
    } else if (ch === "#" && !active) {
      while (input[i + 1] !== undefined && input[i + 1] !== "\n") i++;
    } else if (ch === ">" || ch === "<" || (ch === "&" && next === ">")) {
      const fd = plain && /^\d+$/.test(word) ? word : "";
      if (fd) { word = ""; active = false; }
      flush();
      const op = /^(?:&>>?|>>?|<<|<>|<)[&|]?/.exec(input.slice(i))![0];
      atoms.push({ value: fd + op, redirection: true });
      i += op.length - 1;
    } else if (";|&()\n".includes(ch)) {
      flush();
      if (atoms.length) segments.push(atoms);
      atoms = [];
    } else if (/\s/.test(ch)) {
      flush();
    } else {
      word += ch; active = true;
    }
  }
  if (quote) throw new Error("Unclosed shell quotation");
  flush();
  if (atoms.length) segments.push(atoms);
  return segments;
}

function pathWord(raw: string, cwd: string, temp: string): string[] {
  const value = raw.replace(/^(?:--?[\w-]+|[a-z_][\w]*)=/i, "");
  if (!value || /^-/.test(value)) return [];
  const uri = /^file:/i.test(value);
  const withoutSuffix = value.split(/[?#]/, 1)[0]!;
  const names = uri ? [decodeURIComponent(withoutSuffix.slice(5).replace(/^\/\/(?:localhost(?=\/))?/i, ""))] :
    [value, ...(withoutSuffix && withoutSuffix !== value ? [withoutSuffix] : [])];
  return names.filter(Boolean).map(name => {
    const expanded = name.replace(/^(~|\$(?:\{(?:HOME|PWD|TMPDIR|TMP|TEMP)\}|(?:HOME|PWD|TMPDIR|TMP|TEMP)))(?=[\\/]|$)/,
      prefix => /PWD/.test(prefix) ? cwd : /TMP|TEMP/.test(prefix) ? temp : homedir());
    return resolve(cwd, expanded);
  });
}

/** Resolve symlinks also when the final file does not exist yet. */
function pathAliases(path: string): readonly string[] {
  const suffix: string[] = [];
  for (let prefix = path;; prefix = dirname(prefix)) {
    try {
      const real = join(realpathSync.native(prefix), ...suffix);
      return real === path ? [path] : [path, real];
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || !["ENOENT", "ENOTDIR"].includes(String(error.code))) return [path];
      if (prefix === dirname(prefix)) return [path];
      suffix.unshift(basename(prefix));
    }
  }
}

/** Check a literal file argument from an external tool without assuming the server's cwd. */
export function isProtectedLocalReference(raw: string, writerRoot?: string): boolean {
  const value = raw.trim();
  if (!value || /[\r\n\0]/.test(value) || (!/^file:/i.test(value) && /^[a-z][\w+.-]*:\/\//i.test(value))) return false;
  try {
    const roots = writerRoot ? protectedWriterRoots(writerRoot) : [];
    const cwd = parse(process.cwd()).root;
    const absolute = /^(?:file:|~[\\/]|\$\{?HOME\}?[\\/])/i.test(value) || isAbsolute(value);
    const paths = pathWord(value, cwd, cwd);
    return (absolute ? paths.flatMap(pathAliases) : paths).some(path =>
      isProtectedSecretPath(path, roots) || isProtectedWriterPath(path, roots));
  } catch { return true; }
}

const DB_READERS = new Set(["ls", "stat", "file", "cat", "head", "tail", "wc", "hexdump", "strings", "cmp", "du"]);
const DB_DIRECTORY_MUTATORS = new Set(["rm", "mv", "unlink", "truncate", "dd", "tee", "rsync", "chmod", "chown"]);
const SQLITE_FLAGS = /^(?:-readonly|-batch|-bail|-header|-noheader|-column|-list|-line|-json|-csv|-tabs|-table|-box|-quote|-markdown)$/;
const SQL_WRITE = /\b(?:insert\s+(?:or\s+\w+\s+)?into|update\b[^;]*\bset|delete\s+from|drop\s+(?:table|index|trigger|view)|alter\s+table|create\s+(?:temp(?:orary)?\s+)?(?:table|index|trigger|view)|replace\s+into|vacuum|reindex|truncate|attach|detach)\b|\bpragma\b[^;]*=|\b(?:readfile|writefile|load_extension|edit|eval|zipfile)\s*\(/i;

function sqliteReadOnly(args: readonly string[]): boolean {
  const first = args.findIndex(word => !word.startsWith("-"));
  if (first < 0 || first + 1 === args.length || !args.slice(0, first).every(arg => SQLITE_FLAGS.test(arg))) return false;
  const file = args[first]!;
  const query = file.startsWith("file:") ? file.split("#", 1)[0]?.split("?").slice(1).join("?") : undefined;
  const uri = new URLSearchParams(query);
  const modes = uri.getAll("mode");
  if (modes.length > 1 || modes.some(mode => mode !== "ro") || [...uri.keys()].some(key => key !== "mode" && key !== "immutable")) return false;
  if (!args.slice(0, first).includes("-readonly") && modes[0] !== "ro") return false;
  return args.slice(first + 1).every(raw => {
    const sql = raw.trim();
    return /^\.(?:tables|schema|indexes|databases|dbinfo)(?:[ \t]+[\w.*?%-]+)?$/.test(sql) ||
      /^\.(?:headers[ \t]+(?:on|off)|mode[ \t]+(?:list|column|line|csv|tabs|table|box|json|markdown|quote)|timeout[ \t]+\d+)$/.test(sql) ||
      /^pragma\s+(?:(?:main|temp)\.)?(?:table_xinfo|table_info|index_list|index_info|index_xinfo|integrity_check|quick_check|database_list|compile_options)(?:\([\w '".-]+\))?;?$/i.test(sql) ||
      (/^(?:select\b|with\b|explain(?:\s+query\s+plan)?\s+select\b)/i.test(sql) &&
        !SQL_WRITE.test(sql) && !/\/\*|^\s*\./m.test(sql));
  });
}

function fullBashPaths(command: string, cwd: string, temp: string, roots: readonly string[]) {
  let current = cwd;
  for (const segment of shellSegments(command)) {
    // Evaluate literal arguments against the command's current directory, not just the initial workspace.
    const words: string[] = [];
    let unsafeRedirect = false;
    const pathsFor = (word: string) => pathWord(word, current, temp).flatMap(pathAliases);
    const protectedPaths = (paths: readonly string[]) => paths.some(path => isProtectedWriterPath(path, roots) || isProtectedSecretPath(path, roots));
    const liveDatabase = (path: string) => isAppLiveDatabase(path, roots);
    let redirectDb = false;
    for (let i = 0; i < segment.length; i++) {
      const atom = segment[i]!;
      if (!atom.redirection) { words.push(atom.value); continue; }
      const target = segment[++i];
      if (!target || target.redirection) { unsafeRedirect = true; continue; }
      if ((/^[012]?>&$/.test(atom.value) && /^[012-]$/.test(target.value)) ||
        (atom.value === "2>" && target.value === "/dev/null")) continue;
      const paths = pathsFor(target.value);
      if (protectedPaths(paths)) throw new Error("Protected path");
      redirectDb ||= paths.some(liveDatabase);
      unsafeRedirect = true;
    }
    let first = 0;
    while (first < words.length && (/^[a-z_][\w]*=/i.test(words[first]!) || ["!", "command", "exec", "then", "do", "else"].includes(words[first]!))) first++;
    const cmd = fold(basename(words[first] ?? "")).replace(/\.exe$/, "");
    const args = words.slice(first + 1);
    const inspected = words.map(pathsFor);
    if (inspected.some(protectedPaths)) throw new Error("Protected path");
    const database = inspected.some(paths => paths.some(liveDatabase));

    if (cmd === "cp" && args.length >= 2) {
      if (args.some(arg => /^(?:--(?:recursive|archive)$|-[^-]*[aRr])/.test(arg)) &&
        inspected.some(paths => paths.some(path => isAppDataPath(path, roots)))) throw new Error("Copy app files individually");
      const to = args.at(-1)!;
      for (const dir of pathsFor(to)) {
        const copyingIntoDir = lstatSync(dir, { throwIfNoEntry: false })?.isDirectory();
        const destinations = copyingIntoDir ? args.slice(0, -1).filter(a => !a.startsWith("-")).map(src => join(dir, basename(src))) : [dir];
        for (const destination of destinations.flatMap(pathAliases)) {
          if (protectedPaths([destination]) || liveDatabase(destination)) throw new Error("Protected copy destination");
        }
      }
      if (database && (unsafeRedirect || args.slice(0, -1).some(a => a.startsWith("-") && !/^(?:--|-[finpv]+)$/.test(a))))
        throw new Error("Unsafe database copy");
    } else if (database && (unsafeRedirect || (cmd === "sqlite3" ? !sqliteReadOnly(args) :
      !DB_READERS.has(cmd) || (cmd === "file" && args.some(arg => /^-[^-]*C|^--compile(?:=|$)/.test(arg)))))) {
      throw new Error("Only read-only database access is allowed");
    }
    if (redirectDb || (DB_DIRECTORY_MUTATORS.has(cmd) && inspected.some(paths => paths.some(path =>
      isAppDataPath(path, roots) && lstatSync(path, { throwIfNoEntry: false })?.isDirectory())))) throw new Error("Protected database");

    if (cmd === "cd" && !args.includes("-")) {
      const dir = args.filter(arg => !arg.startsWith("-")).at(-1) ?? homedir();
      const next = pathsFor(dir).at(-1);
      if (next && lstatSync(next, { throwIfNoEntry: false })?.isDirectory()) current = next;
    }
  }
}

/** Stdin can itself be a shell. Apply both policies, even for full-access runs. */
export function guardTerminalInput(input: string, cwd: string, temp: string, options?: WorkspaceOptions): void {
  try {
    const roots = options?.writerRoot ? protectedWriterRoots(options.writerRoot) : [];
    const patterns = [...STANDARD_CMD_PATTERNS, ...BLOCKED_CMD_PATTERNS];
    const text = input.normalize("NFKC").replace(/\r\n/g, "\n");
    if (/[\x00-\x02\x04-\x08\x0b-\x1f\x7f]/.test(text)) throw new Error("Control sequence");
    const commands: string[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim() || line === "\x03") continue;
      // Reject computed words, continuations and glob expansion rather than guessing what a shell will resolve.
      const literal = line.replace(/\$(?:HOME|PWD|TMPDIR|TMP|TEMP)(?=\/)/g, "~");
      if (/[\x03`$*?{}\[\]^%]|\\$/.test(literal)) throw new Error("Computed input");
      const plain = line.replace(/["'\\]/g, "");
      for (const value of [line, plain]) {
        if (patterns.some(pattern => pattern.test(value)) ||
          /\.(?:ssh|env|aws|gnupg|kube|docker|secrets|netrc|npmrc|git-credentials)\b|\.(?:pem|pfx|p12|key)\b/i.test(value) ||
          /\b(?:auth|credentials|tokens)\.json\b|\b(?:id_rsa|id_ed25519|id_ecdsa|authorized_keys|known_hosts)\b/i.test(value))
          throw new Error("Protected terminal input");
        guardStandardBashPaths(value, roots);
      }
      // A contraction in a plain-text reply is not an unterminated shell string.
      const command = line.replace(/(?<=\p{L})'(?=\p{L})/gu, "’");
      commands.push(command);
      if (plain !== line) fullBashPaths(plain, cwd, temp, roots);
    }
    fullBashPaths(commands.join("\n"), cwd, temp, roots);
  } catch {
    throw new RuntimeError("protected_path", "denied");
  }
}

export function guardBashCommand(command: string, cwd: string, temp: string, options?: WorkspaceOptions) {
  if (typeof command !== "string" || !command.trim() || command.length > 8192 || command.includes("\0")) {
    throw new RuntimeError("invalid_command", "bad_request");
  }
  try {
    const roots = options?.writerRoot ? protectedWriterRoots(options.writerRoot) : [];
    if ((options?.fullAccess ? BLOCKED_CMD_PATTERNS : STANDARD_CMD_PATTERNS).some(pattern => pattern.test(command)))
      throw new Error("Protected shell command");
    if (options?.fullAccess) fullBashPaths(command, cwd, temp, roots);
    else guardStandardBashPaths(command, roots);
  } catch {
    throw new RuntimeError("protected_path", "denied");
  }
}

export const supportsNativeReadOnlySandbox = () => process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");
function aliases(path: string) {
  const absolute = resolve(path);
  let base = absolute;
  while (!existsSync(base) && dirname(base) !== base) base = dirname(base);
  return [absolute, resolve(realpathSync.native(base), relative(base, absolute))];
}
function checkReadonly(path: string, roots?: readonly string[], error = "readonly_workspace") {
  if (!roots?.length) return;
  const paths = aliases(path);
  if (roots.flatMap(aliases).some(root => paths.some(p => p === root || below(root, p)))) throw new RuntimeError(error, "denied");
}
export function wrapReadOnlyShell(shell: string, argv: readonly string[], readOnlyRoots: readonly string[], isolatedTmp: string):
Readonly<{ file: string; args: readonly string[] }> {
  if (!readOnlyRoots.length) return { file: shell, args: argv };
  if (!supportsNativeReadOnlySandbox()) throw new RuntimeError("qa_readonly_sandbox_unavailable", "denied");
  const validate = (root: string) => {
    if (!isAbsolute(root) || /[\u0000-\u001f"\\*?]/.test(root)) throw new RuntimeError("protected_path", "denied");
  };
  readOnlyRoots.forEach(validate);
  const roots = [...new Set(readOnlyRoots.flatMap(aliases))];
  roots.forEach(validate);
  checkReadonly(isolatedTmp, roots, "qa_tmp_inside_readonly_root");
  const profile = `(version 1)\n(allow default)\n(deny file-write* ${roots.map(r => `(subpath "${r}")`).join(" ")})`;
  return { file: "/usr/bin/sandbox-exec", args: ["-p", profile, shell, ...argv] };
}
