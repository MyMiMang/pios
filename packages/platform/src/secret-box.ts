import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PRODUCT_MANIFEST } from "../../contracts/src/index.ts";
import { verifyChain } from "./hard-guard/index.ts";
import { owned, syncPointer } from "./managed-install.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";

function runExternal(program: string, args: string[], input = "", signal?: AbortSignal): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(program, args, {
      encoding: "utf8", windowsHide: true, timeout: 6000, signal,
      maxBuffer: 8192, killSignal: "SIGKILL", shell: false,
    }, (err, out) => {
      if (err) reject(Error("unavailable"));
      else resolve(out.trim());
    });
    child.stdin?.on("error", () => reject(Error("unavailable")));
    child.stdin?.end(input);
  });
}

/**
 * AES-256-GCM encrypted key-value secret store bound to the installation writer.
 * Plaintext secrets never appear in config JSON; disposable test writers never touch the OS keychain.
 */
export function createSecretBox(writer: Writer, namespace: "remote-peers" | "voice" | "ext-channels" | "assistant-vault") {
  const instance = writer.info.instanceId;
  const test = !!writerFixtureBase(writer);
  const aad = Buffer.from(`${instance}:${namespace}`);
  const encPath = () => {
    assertWriter(writer);
    return join(writer.root, `${namespace}-secrets.enc`);
  };
  const keyDir = () => {
    assertWriter(writer);
    const dir = join(writer.root, ".secrets");
    privateDirectory(dir);
    return dir;
  };

  function localWrapKey(create: boolean): Buffer {
    const file = join(keyDir(), `${namespace}.wrap`);
    verifyChain(file);
    const st = owned(writer, file, true);
    if (!st) {
      if (!create) throw Error("not_found");
      writeFileSync(file, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
    }
    const check = owned(writer, file, true);
    if (!check?.isFile()) throw Error("integrity_error");
    const hex = readFileSync(file, "utf8").trim();
    if (!/^[a-f0-9]{64}$/.test(hex)) throw Error("integrity_error");
    return Buffer.from(hex, "hex");
  }

  async function wrappingKey(create: boolean, signal?: AbortSignal): Promise<Buffer> {
    const existingLocal = join(writer.root, ".secrets", `${namespace}.wrap`);
    if (test || (existsSync(existingLocal) && owned(writer, existingLocal, true)?.isFile())) return localWrapKey(create);
    const label = `${PRODUCT_MANIFEST.productId}.${namespace}.${instance}`;
    const candidate = randomBytes(32).toString("hex");
    try {
      let hex = "";
      if (process.platform === "darwin") {
        if (!existsSync(join(homedir(), "Library", "Keychains", "login.keychain-db"))) return localWrapKey(create);
        if (create) {
          await runExternal("/usr/bin/security", ["-i"],
            `add-generic-password -a local -s ${label} -w ${candidate}\n`, signal).catch(() => {});
        }
        hex = await runExternal("/usr/bin/security", ["find-generic-password", "-a", "local", "-s", label, "-w"], "", signal);
      } else if (process.platform === "linux") {
        if (create) await runExternal("/usr/bin/secret-tool", ["store", `--label=${label}`, "instance", label], candidate, signal).catch(() => {});
        hex = await runExternal("/usr/bin/secret-tool", ["lookup", "instance", label], "", signal);
      } else {
        return localWrapKey(create);
      }
      if (/^[a-f0-9]{64}$/.test(hex)) return Buffer.from(hex, "hex");
    } catch {
      // Headless or locked OS keychain falls back to private 0o600 wrap key in writer root.
    }
    return localWrapKey(create);
  }

  function readCipher(): string | null {
    const path = encPath();
    if (!existsSync(path)) return null;
    verifyChain(path);
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 262_144) throw Error("integrity_error");
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || !("data" in parsed) || typeof parsed.data !== "string") {
      throw Error("integrity_error");
    }
    return parsed.data;
  }

  function writeCipher(encoded: string): void {
    const path = encPath();
    verifyChain(path);
    const old = owned(writer, path, true);
    if (old && !old.isFile()) throw Error("integrity_error");
    const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    syncPointer(tmp, { v: 1, data: encoded });
    try { renameSync(tmp, path); }
    finally { rmSync(tmp, { force: true }); }
  }

  async function readMap(signal?: AbortSignal): Promise<Record<string, string>> {
    const raw = readCipher();
    if (raw === null) return {};
    const key = await wrappingKey(false, signal);
    try {
      const bytes = Buffer.from(raw, "base64");
      if (bytes.byteLength < 28) throw Error("integrity_error");
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      decipher.setAAD(aad);
      const plain = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
      const obj: unknown = JSON.parse(plain);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw Error("integrity_error");
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj)) if (typeof v === "string") out[k] = v;
      return out;
    } finally {
      key.fill(0);
    }
  }

  async function writeMap(entries: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<void> {
    const key = await wrappingKey(true, signal);
    try {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(entries), "utf8"), cipher.final()]);
      const combined = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
      writeCipher(combined);
    } finally {
      key.fill(0);
    }
  }

  return Object.freeze({
    async get(k: string, signal?: AbortSignal): Promise<string | null> {
      const map = await readMap(signal);
      return Object.hasOwn(map, k) ? map[k]! : null;
    },
    async set(k: string, value: string, signal?: AbortSignal): Promise<void> {
      const map = await readMap(signal);
      map[k] = value;
      await writeMap(map, signal);
    },
    async remove(k: string, signal?: AbortSignal): Promise<void> {
      const map = await readMap(signal);
      if (!Object.hasOwn(map, k)) return;
      delete map[k];
      await writeMap(map, signal);
    },
    async keys(signal?: AbortSignal): Promise<ReadonlySet<string>> {
      return new Set(Object.keys(await readMap(signal)));
    },
  });
}
export type SecretBox = ReturnType<typeof createSecretBox>;
