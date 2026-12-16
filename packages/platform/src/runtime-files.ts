import { closeSync, fsyncSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { PRODUCT_MANIFEST as product, isHex32, validPort, type ChannelKind } from "../../contracts/src/index.ts";
import { entry, verifyChain } from "./hard-guard/index.ts";
import { checkOwner } from "./ownership.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, type Writer } from "./writer.ts";

const binary = new Map<ChannelKind, string>([
  ["antigravity", "agy"], ["codex", "codex"], ["claude-code", "claude"], ["opencode", "opencode"],
]);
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

/** Host-only wrapper. Never downgrade a failed network restriction to environment hints. */
export function localPortsOnly(ports: readonly number[]) {
  if (process.platform !== "darwin" || !ports.length || ports.length > 2 || !ports.every(validPort))
    throw new Error("Unsupported CLI network policy");
  const rules = ports.map(p => '(allow network-outbound (remote tcp "localhost:' + p + '"))');
  return { file: "/usr/bin/sandbox-exec",
    args: ["-p", ["(version 1)", "(allow default)", "(deny network-outbound)", ...rules].join("\n")] };
}

/** Narrow capabilities, never an arbitrary file interface. All names below are host-chosen. */
export function runtimeFiles(writer: Writer) {
  const location = () => {
    assertWriter(writer);
    return join(writer.root, "runtime-v1.json");
  };
  return Object.freeze({
    load(): unknown {
      const path = location();
      const st = checkFile(path);
      if (!st) return null;
      if (st.size > 2_097_152) throw new Error("Invalid runtime settings");
      return JSON.parse(readFileSync(path, "utf8"));
    },
    save(contents: string) {
      const path = location();
      if (Buffer.byteLength(contents) > 2_097_152) throw new Error("Runtime settings too large");
      checkFile(path);
      const part = path + "." + randomBytes(16).toString("hex");
      const stamp = create(part, contents);
      try { checkFile(path); renameSync(part, path); }
      finally {
        const left = entry(part);
        if (left?.ino === stamp.ino && left.dev === stamp.dev) unlinkSync(part);
      }
    },
    /** Only a separately provisioned, private program. Never search PATH, user apps or terminal profiles. */
    program(kind: ChannelKind) {
      assertWriter(writer);
      if (process.env[product.envPrefix + "OFFLINE"] === "1") throw new Error("Offline: managed program disabled");
      const exe = binary.get(kind);
      if (!exe) throw new Error("Not a local channel");
      const path = join(writer.root, "managed", exe + (process.platform === "win32" ? ".exe" : ""));
      verifyChain(path);
      const st = entry(path);
      if (!st?.isFile()) throw new Error("Managed program unavailable");
      checkOwner(path, st, false);
      return { file: path, args: [] as readonly string[], ...(process.platform === "darwin" ? { localPortsOnly } : {}) };
    },
    profile(kind: ChannelKind, scope: string) {
      assertWriter(writer);
      if (!isHex32(scope) || !binary.has(kind)) throw new Error("Invalid profile");
      const folder = join(writer.root, kind === "antigravity" ? "agy-acp" : "profiles", scope);
      const dir = (...parts: string[]) => {
        const path = join(folder, ...parts);
        privateDirectory(path);
        return path;
      };
      const home = dir("home");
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
