import { closeSync, fsyncSync, mkdirSync, rmSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { isCliKind, isHex32, validPort, type ChannelKind, type CliChannelKind } from "../../contracts/src/index.ts";
import { entry, verifyChain } from "./hard-guard/index.ts";
import { checkOwner } from "./ownership.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, type Writer } from "./writer.ts";
import { managedPrograms, type MirrorFixtures } from "./managed-install.ts";


function checkFile(path: string) {
  verifyChain(path);
  const st = entry(path);
  if (st) {
    if (!st.isFile()) throw new Error("Expected an ordinary file");
    checkOwner(path, st, true);
  }
  return st;
}

/** Check only metadata in the application's private leaf. Never follow a pointer to an external store. */
function checkPrivateLeaf(root: string) {
  let remaining = 256;
  function visit(path: string, level: number) {
    if (level > 8) throw new Error("Invalid private profile");
    verifyChain(path);
    for (const name of readdirSync(path)) {
      if (--remaining < 0) throw new Error("Unexpected private profile");
      const child = join(path, name);
      const st = entry(child);
      if (!st || !(st.isDirectory() || st.isFile())) throw new Error("Unexpected profile entry");
      checkOwner(child, st, true);
      if (st.isDirectory()) visit(child, level + 1);
    }
  }
  visit(root, 0);
}

function create(path: string, content: string) {
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
  return checkFile(path)!;
}

// Skip a TOML string as one token. Only basic strings interpret backslashes; a multiline
// closing delimiter may include one or two final literal quotes.
function endOfString(source: string, start: number, multiline: boolean) {
  const quote = source[start]!;
  let i = start + (multiline ? 3 : 1);
  while (i < source.length) {
    if (quote === '"' && source[i] === "\\") {
      if (!multiline && source[i + 1] === "\n") return -1;
      i += 2;
      continue;
    }
    if (!multiline && source[i] === "\n") return -1;
    if (source[i] !== quote) { i++; continue; }
    if (!multiline) return i + 1;
    const before = i;
    while (source[i] === quote) i++;
    if (i - before >= 3) return i - before <= 5 ? i : -1;
  }
  return -1;
}

// Decode only escapes that can spell the protected ASCII key. A quoted alias must not
// hide a second assignment, even in a dotted key, inline table, or later profile.
function credentialKey(token: string) {
  let key = token;
  if (key.startsWith("'")) key = key.slice(1, -1);
  else if (key.startsWith('"')) {
    key = key.slice(1, -1).replace(/\\(?:u[\da-fA-F]{4}|U[\da-fA-F]{8}|x[\da-fA-F]{2}|.)/g, escape => {
      const n = Number.parseInt(escape.slice(2), 16);
      return n < 128 ? String.fromCharCode(n) : "\0";
    });
  }
  return key === "cli_auth_credentials_store";
}

/** Scan only storage assignments, not arbitrary TOML values. Never rewrite a vendor configuration. */
function localCredentialStore(input: string) {
  const source = input.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(source)) return false;
  const closing: string[] = [];
  let first = true, section = false, found = false;
  for (let i = 0; i < source.length;) {
    const ch = source[i]!;
    if (ch === " " || ch === "\t") { i++; continue; }
    if (ch === "\n") { first = true; i++; continue; }
    if (ch === "#") {
      i = source.indexOf("\n", i);
      if (i < 0) break;
      continue;
    }
    const root = first && !section && !closing.length;
    first = false;
    const start = i;
    if (ch === "[" || ch === "{") {
      if (ch === "[" && root) section = true;
      closing.push(ch === "[" ? "]" : "}");
      i++;
      continue;
    }
    if (ch === "]" || ch === "}") {
      if (closing.pop() !== ch) return false;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const multiline = source.startsWith(ch.repeat(3), i);
      i = endOfString(source, i, multiline);
      if (i < 0) return false;
      if (multiline) continue;
    } else if (/[\w-]/.test(ch)) {
      do { i++; } while (i < source.length && /[\w-]/.test(source[i]!));
    } else { i++; continue; }
    const end = i;
    while (source[i] === " " || source[i] === "\t") i++;
    if (source[i] !== "=" || !credentialKey(source.slice(start, end))) continue;
    if (!root || found || !/^[ \t]*"file"[ \t]*(?:#[^\n]*)?(?:\n|$)/.test(source.slice(i + 1))) return false;
    found = true;
  }
  return found && !closing.length;
}

/** Host-only wrapper. Never downgrade a failed network restriction to environment hints. */
export function localPortsOnly(ports: readonly number[]) {
  if (process.platform !== "darwin" || !ports.length || ports.length > 2 || !ports.every(validPort))
    throw new Error("Unsupported CLI network policy");
  const rules = ports.map(p => '(allow network-outbound (remote tcp "localhost:' + p + '"))');
  return { file: "/usr/bin/sandbox-exec",
    args: ["-p", ["(version 1)", "(allow default)", "(deny network-outbound)", ...rules].join("\n")] };
}

/** Narrow capabilities, never an arbitrary file interface. All names below are host-chosen. */
export function runtimeFiles(writer: Writer, mirrors?: MirrorFixtures) {
  const programs = managedPrograms(writer, mirrors);
  function profileRoot(kind: ChannelKind, scope: string) {
    assertWriter(writer);
    if (!isHex32(scope) || !isCliKind(kind)) throw Error("Invalid profile");
    const namespace = join(writer.root, kind === "antigravity" ? "agy-acp" : "profiles");
    const root = join(namespace, scope);
    verifyChain(root);
    for (const dir of [namespace, root]) {
      const info = entry(dir);
      if (info) {
        if (!info.isDirectory()) throw Error("Invalid profile");
        checkOwner(dir, info, true);
      }
    }
    return root;
  }
  const managed = Object.freeze({
    install: programs.install, describe: programs.describe,
    credentials(scope: string, kind: CliChannelKind = "codex") {
      // Check only known private leaves, never read the file or infer login from an empty profile directory.
      // Antigravity's managed login is attested by its probe/catalog, not generic Gemini configuration.
      if (kind === "antigravity" || kind === "muse") return false;
      const leaf = { codex: "vendor/auth.json", "claude-code": "vendor/.credentials.json", opencode: "data/opencode/auth.json" }[kind];
      const path = join(profileRoot(kind, scope), leaf);
      verifyChain(path);
      const st = entry(path);
      if (!st) return false;
      checkOwner(path, st, false);
      return st.isFile() && st.size > 0;
    },
    area(kind: CliChannelKind, scope: string) {
      const dir = profileRoot(kind, scope);
      privateDirectory(dir);
      if (kind === "codex") {
        const vendor = join(dir, "vendor");
        privateDirectory(vendor);
        const config = join(vendor, "config.toml");
        const previous = checkFile(config);
        if (!previous) create(config, 'cli_auth_credentials_store = "file"\n');
        else if (previous.size > 1_048_576 || !localCredentialStore(readFileSync(config, "utf8")))
          throw Error("integrity_error");
      }
      const tmp = join(dir, ".auth-" + randomBytes(16).toString("hex"));
      mkdirSync(tmp, { mode: 0o700 });
      const stamp = privateDirectory(tmp);
      const cwd = join(tmp, "work");
      privateDirectory(cwd);
      return { cwd, tmp, dispose() {
        assertWriter(writer);
        verifyChain(tmp);
        const st = entry(tmp);
        if (st?.dev === stamp.dev && st.ino === stamp.ino) rmSync(tmp, { recursive: true, force: true });
      } };
    },
    clear(kind: CliChannelKind, scope: string) {
      const dir = profileRoot(kind, scope);
      const root = entry(dir);
      if (!root) return;
      if (!root.isDirectory()) throw Error("Invalid profile");
      checkOwner(dir, root, true);
      // The only deletable tree is the profile derived from the sealed account, never a supplied path.
      const inspect = (path: string, depth: number) => {
        if (depth > 64) throw Error("Invalid private profile");
        for (const name of readdirSync(path)) {
          const child = join(path, name), st = entry(child);
          if (!st || st.dev !== root.dev) throw Error("Invalid private entry");
          if (st.isDirectory()) inspect(child, depth + 1);
        }
      };
      inspect(dir, 0);
      const now = entry(profileRoot(kind, scope));
      if (now?.ino !== root.ino || now.dev !== root.dev) throw Error("Replaced profile");
      rmSync(dir, { recursive: true });
    },
  });
  function jsonFile(name: "runtime-v1.json" | "quota-cache-v1.json") {
    const location = () => { assertWriter(writer); return join(writer.root, name); };
    return {
      load(): unknown {
        const path = location(), st = checkFile(path);
        if (!st) return null;
        if (st.size > 2_097_152) throw new Error("Invalid runtime file");
        return JSON.parse(readFileSync(path, "utf8"));
      },
      save(contents: string) {
        const path = location();
        if (Buffer.byteLength(contents) > 2_097_152) throw new Error("Runtime file too large");
        checkFile(path);
        const part = path + "." + randomBytes(16).toString("hex");
        const stamp = create(part, contents);
        try { checkFile(path); renameSync(part, path); }
        finally {
          const left = entry(part);
          if (left?.ino === stamp.ino && left.dev === stamp.dev) unlinkSync(part);
        }
      },
    };
  }
  return Object.freeze({
    managed,
    ...jsonFile("runtime-v1.json"),
    quotaCache: Object.freeze(jsonFile("quota-cache-v1.json")),
    /** Only a separately provisioned, private program. Never search PATH, user apps or terminal profiles. */
    program(kind: ChannelKind) {
      if (!isCliKind(kind)) throw Error("Not a local channel");
      const path = programs.program(kind);
      return { file: path, args: [] as readonly string[], ...(process.platform === "darwin" ? { localPortsOnly } : {}) };
    },
    profile(kind: ChannelKind, scope: string) {
      const folder = profileRoot(kind, scope);
      const dir = (...parts: string[]) => {
        const path = join(folder, ...parts);
        privateDirectory(path);
        return path;
      };
      const home = dir("home");
      // Validate known account/config leaves without opening their contents. A pre-existing link
      // must never become an input to either a probe, a login, or a new production attempt.
      const leaves = {
        codex: ["vendor/auth.json", "vendor/config.toml"],
        "claude-code": ["vendor/.credentials.json", "vendor/.claude.json", "vendor/settings.json"],
        antigravity: ["home/.gemini", "home/.config/agy", "home/.config/antigravity"],
        muse: ["home/.config/muse", "data/muse", "cache/muse", "state/muse"],
        opencode: ["data/opencode/auth.json", "home/.config/opencode/opencode.json", "home/.config/opencode/opencode.jsonc"],
      };
      if (isCliKind(kind)) for (const leaf of leaves[kind]) {
        const path = join(folder, leaf);
        verifyChain(path);
        const st = entry(path);
        if (st) checkOwner(path, st, false);
      }
      // Both Library and its leaf must be real directories, even on a different test OS.
      checkPrivateLeaf(dir("home", "Library", "Keychains"));
      const paths = {
        HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: dir("home", ".config"),
        XDG_CACHE_HOME: dir("cache"), XDG_DATA_HOME: dir("data"), XDG_STATE_HOME: dir("state"),
        LOCALAPPDATA: dir("local"), APPDATA: dir("roaming"), vendor: dir("vendor"),
      };
      return Object.freeze(paths);
    },
    attempt(session: string) {
      assertWriter(writer);
      if (!isHex32(session)) throw new Error("Invalid session");
      const root = join(writer.root, "attempts", session);
      verifyChain(root);
      if (entry(root)) throw new Error("Session already issued");
      const cwd = join(root, "work"), tmp = join(root, "tmp");
      privateDirectory(cwd);
      privateDirectory(tmp);
      const cleanup = new Set<() => void>();
      return {
        cwd, tmp,
        config(name: string, content: string) {
          assertWriter(writer);
          if (!["mcp.json", "system.txt", "opencode.json", "settings.json"].includes(name)) throw new Error("Unknown file");
          const path = join(root, name);
          verifyChain(path);
          const orig = create(path, content);
          cleanup.add(() => {
            const st = checkFile(path);
            if (st?.ino !== orig.ino || st.dev !== orig.dev) throw new Error("Replaced private file");
            unlinkSync(path);
          });
          return path;
        },
        dispose() {
          assertWriter(writer);
          const results = [...cleanup].map(remove => {
            try { remove(); return true; } catch { return false; }
          });
          cleanup.clear();
          if (results.includes(false)) throw new Error("Unsafe cleanup");
        },
      };
    },
  });
}
