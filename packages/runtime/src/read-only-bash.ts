type Token = {
  value: string;
  quoted: boolean;
  assignable: boolean;
  meta?: "(" | ")" | "<";
};

const PURE_READ_ONLY_COMMANDS = new Set([
  "pwd", "ls", "ll", "cat", "head", "tail", "wc", "stat", "file", "uname", "whoami", "id",
  "hostname", "which", "type", "printenv", "echo", "printf", "true", "false", "test", "[", "[[",
  "diff", "cmp", "comm", "cut", "tr", "nl", "grep", "egrep", "fgrep", "rg", "ag", "tree",
  "du", "df", "realpath", "readlink", "dirname", "basename", "cd", "export", "unset",
]);

const VERSION_ONLY_COMMANDS = new Set(["python", "python3", "node", "npm", "cargo", "rustc"]);
const PREFIX_KEYWORDS = new Set(["if", "then", "elif", "else", "do", "!"]);
const STANDALONE_KEYWORDS = new Set(["fi", "done"]);
const SAFE_BIN_PREFIXES = ["/bin/", "/usr/bin/", "/usr/local/bin/", "/opt/homebrew/bin/"];

const FIND_FORBIDDEN = new Set([
  "-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls",
]);

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--super-prefix", "--config-env",
]);
const GIT_GLOBAL_VALUE_PREFIXES = [
  "--git-dir=", "--work-tree=", "--namespace=", "--exec-path=", "--super-prefix=", "--config-env=",
];
const GIT_GLOBAL_BOOL_FLAGS = new Set([
  "--no-pager", "-p", "--paginate", "-P", "--bare", "--no-replace-objects", "--literal-pathspecs",
  "--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs", "--no-optional-locks", "--no-lazy-fetch",
]);
const GIT_PURE_SUBCOMMANDS = new Set([
  "status", "log", "diff", "show", "rev-parse", "ls-files", "describe", "shortlog", "blame", "cat-file", "ls-tree",
]);
const GIT_LIST_VALUE_LONG = new Set([
  "--contains", "--no-contains", "--merged", "--no-merged", "--points-at", "--sort", "--format",
  "--abbrev", "--color", "--column",
]);
const GIT_BRANCH_MUTATING_LONG = new Set([
  "--delete", "--move", "--copy", "--force", "--set-upstream-to", "--unset-upstream",
  "--edit-description", "--create-reflog", "--track", "--no-track",
]);
const GIT_BRANCH_MUTATING_SHORT = new Set(["d", "D", "m", "M", "c", "C", "f", "u", "t"]);
const GIT_TAG_MUTATING_LONG = new Set([
  "--annotate", "--sign", "--local-user", "--force", "--delete", "--message", "--file", "--edit", "--cleanup",
]);
const GIT_TAG_MUTATING_SHORT = new Set(["a", "s", "u", "f", "d", "m", "F", "e"]);

function isBoundary(command: string, index: number): boolean {
  if (index >= command.length) return true;
  return /[\s;|&)\n}]/.test(command[index]!);
}

function tokenizeSegments(command: string): Token[][] | null {
  const segments: Token[][] = [];
  let curTokens: Token[] = [];
  let buf = "";
  let inToken = false;
  let tokenQuoted = false;
  let quotedBeforeEq = false;
  let seenEq = false;
  let quote: null | "'" | '"' | "$'" = null;
  let lastWasConnector = false;

  function flushToken() {
    if (!inToken) return;
    const eqIdx = buf.indexOf("=");
    const assignable = !quotedBeforeEq && eqIdx > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(buf.slice(0, eqIdx));
    curTokens.push({ value: buf, quoted: tokenQuoted, assignable });
    buf = "";
    inToken = false;
    tokenQuoted = false;
    quotedBeforeEq = false;
    seenEq = false;
  }

  function flushSegment(isConnector: boolean): boolean {
    flushToken();
    if (curTokens.length === 0) {
      return !isConnector && !lastWasConnector;
    }
    segments.push(curTokens);
    curTokens = [];
    lastWasConnector = isConnector;
    return true;
  }

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const next = command[i + 1];

    if (quote === "'") {
      if (ch === "'") quote = null;
      else buf += ch;
      continue;
    }
    if (quote === "$'") {
      if (ch === "\\") {
        if (i + 1 >= command.length) return null;
        buf += command[++i]!;
      } else if (ch === "'") {
        quote = null;
      } else {
        buf += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") {
        if (i + 1 >= command.length) return null;
        const esc = command[++i]!;
        if (esc !== "\n") buf += esc;
      } else if (ch === '"') {
        quote = null;
      } else if (ch === "`" || (ch === "$" && next === "(")) {
        return null;
      } else {
        buf += ch;
      }
      continue;
    }

    if (ch === "\\") {
      if (next === "\n") {
        i++;
        continue;
      }
      if (i + 1 >= command.length) return null;
      inToken = true;
      tokenQuoted = true;
      if (!seenEq) quotedBeforeEq = true;
      buf += command[++i]!;
      continue;
    }
    if (ch === "#" && !inToken) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      flushToken();
      continue;
    }
    if (ch === "\n") {
      flushToken();
      if (curTokens.length > 0) {
        segments.push(curTokens);
        curTokens = [];
        lastWasConnector = false;
      }
      continue;
    }
    if (ch === ";") {
      if (next === ";" || !flushSegment(false)) return null;
      continue;
    }
    if (ch === "|") {
      if (next === "|" || next === "&") i++;
      if (!flushSegment(true)) return null;
      continue;
    }
    if (ch === "&") {
      if (next === "&") {
        i++;
        if (!flushSegment(true)) return null;
        continue;
      }
      return null;
    }
    if (ch === "`" || (ch === "$" && next === "(")) return null;
    if (ch === "$" && next === "'") {
      inToken = true;
      tokenQuoted = true;
      if (!seenEq) quotedBeforeEq = true;
      quote = "$'";
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      inToken = true;
      tokenQuoted = true;
      if (!seenEq) quotedBeforeEq = true;
      quote = ch;
      continue;
    }
    if (ch === "(") {
      if (next === "(") return null;
      flushToken();
      curTokens.push({ value: "(", quoted: false, assignable: false, meta: "(" });
      continue;
    }
    if (ch === ")") {
      flushToken();
      curTokens.push({ value: ")", quoted: false, assignable: false, meta: ")" });
      continue;
    }
    if (ch === ">") {
      if (inToken && !tokenQuoted && buf === "2") {
        if (command.startsWith(">&1", i) && isBoundary(command, i + 3)) {
          buf = "";
          inToken = false;
          i += 2;
          continue;
        }
        if (next !== ">" && next !== "|" && next !== "&" && next !== "(") {
          let j = i + 1;
          while (j < command.length && (command[j] === " " || command[j] === "\t")) j++;
          if (command.startsWith("/dev/null", j) && isBoundary(command, j + 9)) {
            buf = "";
            inToken = false;
            i = j + 8;
            continue;
          }
        }
      }
      return null;
    }
    if (ch === "<") {
      if (next === "<" || next === "(" || next === ">" || next === "&") return null;
      flushToken();
      curTokens.push({ value: "<", quoted: false, assignable: false, meta: "<" });
      continue;
    }

    inToken = true;
    if (ch === "=") seenEq = true;
    buf += ch;
  }

  if (quote !== null) return null;
  flushToken();
  if (curTokens.length > 0) {
    segments.push(curTokens);
    lastWasConnector = false;
  }
  if (lastWasConnector || segments.length === 0) return null;
  return segments;
}

function normalizeCommandName(raw: string): string {
  for (const prefix of SAFE_BIN_PREFIXES) {
    if (raw.startsWith(prefix)) {
      const rest = raw.slice(prefix.length);
      if (rest && !rest.includes("/")) return rest;
    }
  }
  return raw;
}

function isReadOnlySet(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!/^[-+][a-zA-Z]+$/.test(arg)) return false;
    const flags = arg.slice(1);
    if (!/^[abefhkmnptuvxBCEHPTuo]+$/.test(flags)) return false;
    if (flags.includes("o")) {
      const opt = args[++i];
      if (!opt || !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(opt)) return false;
    }
  }
  return true;
}

function isReadOnlySed(args: readonly string[]): boolean {
  let hasSilent = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (arg === "-e" || arg === "-f" || arg === "--expression" || arg === "--file") {
      i++;
      continue;
    }
    if (arg.startsWith("--")) {
      if (arg === "--in-place" || arg.startsWith("--in-place=")) return false;
      if (arg === "--quiet" || arg === "--silent") hasSilent = true;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const flags = arg.slice(1);
      for (let j = 0; j < flags.length; j++) {
        const ch = flags[j]!;
        if (ch === "i") return false;
        if (ch === "n") hasSilent = true;
        if (ch === "e" || ch === "f") {
          if (j === flags.length - 1) i++;
          break;
        }
      }
    }
  }
  return hasSilent;
}

function isReadOnlySort(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "-o" || arg === "--output" || arg.startsWith("--output=")) return false;
    if (arg.startsWith("-") && !arg.startsWith("--") && arg.slice(1).includes("o")) return false;
  }
  return true;
}

function isReadOnlyFd(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "-x" || arg === "-X" || arg === "--exec" || arg === "--exec-batch") return false;
  }
  return true;
}

function isReadOnlyUniq(args: readonly string[]): boolean {
  let positional = 0;
  let afterEnd = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!afterEnd && arg === "--") {
      afterEnd = true;
      continue;
    }
    if (!afterEnd && (arg === "-f" || arg === "-s" || arg === "-w" || arg === "--skip-fields" ||
      arg === "--skip-chars" || arg === "--check-chars")) {
      i++;
      continue;
    }
    if (!afterEnd && arg.startsWith("-") && arg.length > 1) continue;
    positional++;
  }
  return positional <= 1;
}

function isReadOnlyDate(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "-s" || arg === "--set" || arg.startsWith("--set=")) return false;
  }
  return true;
}

function isReadOnlyGitBranch(args: readonly string[]): boolean {
  let listMode = false;
  let positional = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      positional += args.length - i - 1;
      break;
    }
    if (arg.startsWith("--")) {
      const base = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
      if (GIT_BRANCH_MUTATING_LONG.has(base)) return false;
      if (base === "--list" || base === "--show-current" || base === "--contains" ||
        base === "--no-contains" || base === "--merged" || base === "--no-merged" || base === "--points-at") {
        listMode = true;
      }
      if (!arg.includes("=") && GIT_LIST_VALUE_LONG.has(base)) i++;
    } else if (arg.startsWith("-") && arg.length > 1) {
      for (const ch of arg.slice(1)) {
        if (GIT_BRANCH_MUTATING_SHORT.has(ch)) return false;
        if (ch === "l") listMode = true;
      }
    } else {
      positional++;
    }
  }
  return positional === 0 || listMode;
}

function isReadOnlyGitTag(args: readonly string[]): boolean {
  let listOrVerify = false;
  let positional = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      positional += args.length - i - 1;
      break;
    }
    if (arg.startsWith("--")) {
      const base = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
      if (GIT_TAG_MUTATING_LONG.has(base)) return false;
      if (base === "--list" || base === "--verify") listOrVerify = true;
      if (!arg.includes("=") && GIT_LIST_VALUE_LONG.has(base)) i++;
    } else if (arg.startsWith("-") && arg.length > 1) {
      for (const ch of arg.slice(1)) {
        if (GIT_TAG_MUTATING_SHORT.has(ch)) return false;
        if (ch === "l" || ch === "v") listOrVerify = true;
      }
    } else {
      positional++;
    }
  }
  return positional === 0 || listOrVerify;
}

function isReadOnlyGitRemote(args: readonly string[]): boolean {
  let i = 0;
  while (i < args.length && (args[i] === "-v" || args[i] === "--verbose")) i++;
  if (i === args.length) return true;
  return args[i] === "show" || args[i] === "get-url";
}

function isReadOnlyGit(args: readonly string[]): boolean {
  if (args.length === 1 && (args[0] === "--version" || args[0] === "-v")) return true;
  let i = 0;
  while (i < args.length) {
    const arg = args[i]!;
    if (GIT_GLOBAL_VALUE_FLAGS.has(arg)) {
      if (i + 1 >= args.length) return false;
      i += 2;
      continue;
    }
    if ((arg.startsWith("-C") && arg.length > 2) ||
      GIT_GLOBAL_VALUE_PREFIXES.some(prefix => arg.startsWith(prefix)) ||
      GIT_GLOBAL_BOOL_FLAGS.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith("-")) return false;
    break;
  }
  if (i >= args.length) return false;
  const sub = args[i]!;
  const subArgs = args.slice(i + 1);
  if (GIT_PURE_SUBCOMMANDS.has(sub)) {
    return !subArgs.some(arg => arg === "--output" || arg.startsWith("--output="));
  }
  if (sub === "branch") return isReadOnlyGitBranch(subArgs);
  if (sub === "tag") return isReadOnlyGitTag(subArgs);
  if (sub === "remote") return isReadOnlyGitRemote(subArgs);
  return false;
}

function isReadOnlySimpleCommand(words: readonly string[]): boolean {
  const cmd = normalizeCommandName(words[0]!);
  const args = words.slice(1);
  if (PURE_READ_ONLY_COMMANDS.has(cmd)) return true;
  if (cmd === "env") return args.every(arg => arg === "-0" || arg === "--null");
  if (cmd === "sort") return isReadOnlySort(args);
  if (cmd === "uniq") return isReadOnlyUniq(args);
  if (cmd === "fd") return isReadOnlyFd(args);
  if (cmd === "date") return isReadOnlyDate(args);
  if (cmd === "command") return args.length >= 2 && (args[0] === "-v" || args[0] === "-V");
  if (cmd === "set") return isReadOnlySet(args);
  if (cmd === "sed") return isReadOnlySed(args);
  if (cmd === "find") return !args.some(arg => FIND_FORBIDDEN.has(arg));
  if (cmd === "git") return isReadOnlyGit(args);
  if (VERSION_ONLY_COMMANDS.has(cmd)) {
    return args.length === 1 && (args[0] === "--version" || args[0] === "-V" || args[0] === "-v");
  }
  return false;
}

function validateSegment(raw: readonly Token[]): "empty" | "cmd" | null {
  let start = 0;
  let end = raw.length;
  while (start < end && !raw[start]!.quoted && (raw[start]!.meta === "(" || raw[start]!.value === "{")) start++;
  while (end > start && !raw[end - 1]!.quoted && (raw[end - 1]!.meta === ")" || raw[end - 1]!.value === "}")) end--;
  if (start === end) return "empty";

  while (start < end && !raw[start]!.quoted && !raw[start]!.meta && PREFIX_KEYWORDS.has(raw[start]!.value)) {
    start++;
    while (start < end && !raw[start]!.quoted && (raw[start]!.meta === "(" || raw[start]!.value === "{")) start++;
  }
  if (start === end) return "empty";

  if (end - start === 1 && !raw[start]!.quoted && !raw[start]!.meta && STANDALONE_KEYWORDS.has(raw[start]!.value)) {
    return "empty";
  }

  if (!raw[start]!.quoted && !raw[start]!.meta && raw[start]!.value === "for") {
    const slice = raw.slice(start, end);
    if (slice.length < 2 || slice.some(tok => tok.meta !== undefined)) return null;
    if (slice[1]!.quoted || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(slice[1]!.value)) return null;
    if (slice.length === 2 || (!slice[2]!.quoted && slice[2]!.value === "in")) return "empty";
    return null;
  }

  const cleaned: Token[] = [];
  for (let i = start; i < end; i++) {
    const tok = raw[i]!;
    if (tok.meta === "<") {
      const target = raw[i + 1];
      if (!target || target.meta !== undefined) return null;
      i++;
      continue;
    }
    if (tok.meta !== undefined) return null;
    cleaned.push(tok);
  }

  let idx = 0;
  while (idx < cleaned.length && cleaned[idx]!.assignable) idx++;
  if (idx === cleaned.length) return "empty";

  const words = cleaned.slice(idx).map(tok => tok.value);
  return isReadOnlySimpleCommand(words) ? "cmd" : null;
}

/**
 * Conservatively classifies whether a bash command is strictly read-only.
 * Returns false on any output redirection, heredoc, command substitution, or non-read-only command.
 */
export function isReadOnlyBashCommand(command: string): boolean {
  if (typeof command !== "string" || !command.trim()) return false;
  const segments = tokenizeSegments(command);
  if (!segments) return false;
  let commandCount = 0;
  for (const segment of segments) {
    const status = validateSegment(segment);
    if (status === null) return false;
    if (status === "cmd") commandCount++;
  }
  return commandCount > 0;
}
