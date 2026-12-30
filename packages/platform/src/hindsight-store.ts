import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PRODUCT_MANIFEST } from "../../contracts/src/index.ts";
import { owned, syncPointer } from "./managed-install.ts";
import { windowsSystemEnv } from "./ownership.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";

export function valid(value: unknown, code = "integrity_error"): asserts value {
  if (!value) throw Error(code);
}

export function windowsSystemRoot(root = process.env.SystemRoot) {
  return root && /^[a-z]:\\[^:*?"<>|/;\x00-\x1f]+$/i.test(root) && !root.includes("..") ? root : "C:\\Windows";
}

export function hindsightStore(writer: Writer) {
  const instance = writer.info.instanceId;
  const root = join(writer.root, "hindsight");
  const test = !!writerFixtureBase(writer);
  function directory(...parts: string[]) {
    assertWriter(writer);
    const path = join(root, ...parts);
    privateDirectory(path);
    return path;
  }
  function load(file: string): unknown {
    const path = join(root, file);
    const st = owned(writer, path, true);
    if (!st) return null;
    valid(st.isFile() && st.size <= 32 * 1024 * 1024);
    return JSON.parse(readFileSync(path, "utf8"));
  }
  function save(file: string, data: object) {
    const path = join(directory(), file);
    const tmp = join(root, ".write-" + randomBytes(16).toString("hex"));
    const old = owned(writer, path, true);
    valid(!old || old.isFile());
    syncPointer(tmp, data);
    try { renameSync(tmp, path); } finally { rmSync(tmp, { force: true }); }
  }
  // The wrapping key is OS-bound, not derived from a public installation ID. No shell or secrets in argv.
  async function wrappingKey(create: boolean, signal?: AbortSignal) {
    const label = PRODUCT_MANIFEST.productId + ".hindsight." + instance;
    valid(/^[a-zA-Z0-9.-]+$/.test(label));
    // The keychain may prompt or be locked. Never block IPC bootstrap or hold the SQL writer in a transaction.
    const run = (program: string, args: string[], input = "", env?: NodeJS.ProcessEnv) => new Promise<string>((resolve, reject) => {
      const child = execFile(program, args, { encoding: "utf8", windowsHide: true, timeout: process.platform === "win32" ? 15000 : 8000, signal,
        env, maxBuffer: 8192, killSignal: "SIGKILL", shell: false }, (err, out) => {
        if (err) reject(Error("unavailable"));
        else resolve(out.trim());
      });
      child.stdin?.on("error", () => reject(Error("unavailable")));
      if (env) child.stdin?.end();
      else child.stdin?.end(input);
    });
    const value = randomBytes(32).toString("hex");
    const localWrap = (file: string) => {
      const path = join(directory(), file);
      if (create && !owned(writer, path)) writeFileSync(path, value, { flag: "wx", mode: 0o600 });
      valid(owned(writer, path, true)?.isFile());
      return readFileSync(path, "utf8").trim();
    };
    let key = "";
    if (test) {
      // A disposable writer must never access the user's credential manager.
      key = localWrap(".test-wrap");
    } else if (existsSync(join(root, ".wrap")) && owned(writer, join(root, ".wrap"), true)?.isFile()) {
      key = localWrap(".wrap");
    } else if (process.platform === "darwin") {
      if (existsSync(join(homedir(), "Library", "Keychains", "login.keychain-db"))) {
        const program = "/usr/bin/security";
        try {
          if (create) await run(program, ["-i"], "add-generic-password -a local -s " + label + " -w " + value + "\n");
          key = await run(program, ["find-generic-password", "-a", "local", "-s", label, "-w"]);
        } catch { /* Fall back to private 0o600 wrap key in headless/unsigned sessions. */ }
      }
      if (!/^[a-f0-9]{64}$/.test(key)) key = localWrap(".wrap");
    } else if (process.platform === "win32") {
      const sysRoot = windowsSystemRoot();
      const ps = join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const apply = (protect: boolean, data: string) => {
        const script = "$ErrorActionPreference='Stop'; [void][Reflection.Assembly]::LoadWithPartialName('System.Security');" +
          "$b=[Convert]::FromBase64String($env:PIOS_DPAPI_PAYLOAD);" +
          "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::" + (protect ? "Protect" : "Unprotect") +
          "($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))";
        return run(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None", "-EncodedCommand",
          Buffer.from(script, "utf16le").toString("base64")], "", windowsSystemEnv(sysRoot, { PIOS_DPAPI_PAYLOAD: data }));
      };
      if (create && !load("wrap.json")) save("wrap.json", { box: await apply(true, Buffer.from(value, "hex").toString("base64")) });
      const data = load("wrap.json");
      valid(data && typeof data === "object" && "box" in data && typeof data.box === "string");
      key = Buffer.from(await apply(false, data.box), "base64").toString("hex");
    } else {
      const program = "/usr/bin/secret-tool";
      try {
        if (create) await run(program, ["store", "--label=" + label, "instance", label], value);
        key = await run(program, ["lookup", "instance", label]);
      } catch { /* Fall back to private 0o600 wrap key when secret-tool is unavailable. */ }
      if (!/^[a-f0-9]{64}$/.test(key)) key = localWrap(".wrap");
    }
    valid(/^[a-f0-9]{64}$/.test(key));
    return Buffer.from(key, "hex");
  }
  type Material = { tenantKey: string; remoteKey: string; destination: string | null };
  function seal(material: Material, key: Buffer) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(instance));
    const bytes = Buffer.concat([cipher.update(JSON.stringify(material)), cipher.final()]);
    save("secrets.enc", { data: Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64") });
  }
  async function credentials(destination: string | null, replacement?: string, signal?: AbortSignal) {
    const raw = load("secrets.enc");
    const key = await wrappingKey(raw === null, signal);
    try {
      signal?.throwIfAborted();
      let material: Material;
      if (raw === null) material = { tenantKey: randomBytes(32).toString("hex"), remoteKey: "", destination: null };
      else {
        valid(typeof raw === "object" && "data" in raw && typeof raw.data === "string" && raw.data.length <= 32768);
        const bytes = Buffer.from(raw.data, "base64");
        const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        cipher.setAuthTag(bytes.subarray(12, 28));
        cipher.setAAD(Buffer.from(instance));
        material = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
        valid(/^[a-f0-9]{64}$/.test(material.tenantKey) && typeof material.remoteKey === "string");
      }
      if (replacement !== undefined) {
        material.remoteKey = replacement;
        material.destination = replacement ? destination : null;
      }
      if (raw === null || replacement !== undefined) seal(material, key);
      if (material.destination !== destination) material.remoteKey = "";
      return material;
    } finally { key.fill(0); }
  }
  function resetVectors() {
    const dir = join(root, "home", ".pg0");
    const stamp = owned(writer, dir, true);
    if (!stamp) return;
    valid(stamp.isDirectory());
    const retired = join(root, ".retired-" + randomBytes(16).toString("hex"));
    renameSync(dir, retired);
    const check = owned(writer, retired, true);
    valid(check?.isDirectory() && check.dev === stamp.dev && check.ino === stamp.ino);
    rmSync(retired, { recursive: true });
  }
  return { instance, writer, root, test, directory, load, save, credentials, resetVectors };
}
export type HindsightStore = ReturnType<typeof hindsightStore>;
