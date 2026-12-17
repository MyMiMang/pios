import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { acquireWriter, commandClient, type CuaAsset, type CuaFixture, type Foreground } from "@pios/platform";
import { createManagedHostControl } from "@pios/tools";
import { driverDownloader } from "../packages/runtime/src/transport.ts";
import { archive, type Client } from "./runtime-cli-fixtures.ts";
import { obj, ok, server, until } from "./runtime-support.ts";
import { fixture, repo } from "./support.ts";
import { poll } from "./tools-support.ts";
import { startHost } from "../apps/desktop/host.ts";

export const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
export const standard = { pid: 123, windowId: 47, locked: false, secureInput: false } as const;
export function release(url: string, b: Buffer, mode: CuaAsset["archive"] = "tar.gz", name?: string): CuaAsset {
  return { url, sha256: hash(b), archive: mode, entry: name ?? (mode === "zip" ? "cua-driver.exe" : "cua-driver") };
}

export type ZipItem = {
  name: string; contents?: string; mode?: number; localName?: string; method?: number;
  checksum?: number; bytes?: number; flag?: number; descriptor?: boolean;
};
// Emits both seekable and data-descriptor archives. Test cases can corrupt either independent header.
export function zip(...parts: ZipItem[]) {
  const files: Buffer[] = [], index: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const data = Buffer.from(part.contents ?? "zip-test");
    const name = Buffer.from(part.name), localName = Buffer.from(part.localName ?? part.name);
    const method = part.method ?? 8;
    const deflated = method === 8 ? deflateRawSync(data) : data;
    const header = Buffer.alloc(30), record = Buffer.alloc(46), footer = Buffer.alloc(16);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE((part.flag ?? 0x800) | (part.descriptor ? 8 : 0), 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(part.checksum ?? crc32(data), 14);
    header.writeUInt32LE(deflated.length, 18);
    header.writeUInt32LE(part.bytes ?? data.length, 22);
    header.writeUInt16LE(localName.length, 26);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(0x0314, 4);
    header.copy(record, 6, 4);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(((part.mode ?? 0o100755) << 16) >>> 0, 38);
    record.writeUInt32LE(offset, 42);
    if (part.descriptor) {
      footer.writeUInt32LE(0x08074b50);
      header.copy(footer, 4, 14, 26);
      header.fill(0, 14, 26);
    }
    files.push(header, localName, deflated);
    if (part.descriptor) files.push(footer);
    offset += header.length + localName.length + deflated.length + (part.descriptor ? 16 : 0);
    index.push(record, name);
  }
  const end = Buffer.alloc(22), directory = Buffer.concat(index);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, end]);
}

export function trace(root: string) {
  const log = join(root, "run", "trace");
  return existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n").map(v => obj(JSON.parse(v))) : [];
}
export function writeState(root: string, data: Record<string, unknown>) {
  mkdirSync(join(root, "run"), { mode: 0o700, recursive: true });
  writeFileSync(join(root, "run", "state"), JSON.stringify(data), { mode: 0o600 });
}
export const folder = (root: string) => join(root, "managed", "cua-driver");
export function noStages(root: string) {
  const dir = folder(root);
  if (existsSync(dir)) assert(!readdirSync(dir).some(name => name.startsWith(".staging-")));
}
export async function drained(root: string) {
  const processes = trace(root).flatMap(row => [row.pid, row.child]).filter((v): v is number =>
    typeof v === "number" && v > 1);
  assert(processes.length);
  await until(() => processes.every(pid => {
    try { process.kill(pid, 0); return false; } catch (err) { return (err as NodeJS.ErrnoException).code === "ESRCH"; }
  }));
  assert.deepEqual(readdirSync(join(root, "run")).filter(s => s.startsWith("cua-")), []);
}
export const signal = () => AbortSignal.timeout(10_000);

export async function peer(t: TestContext) {
  const content = readFileSync(join(repo, "test", "fixtures", "cua-peer.mjs"), "utf8");
  const bytes = archive({ name: "cua-driver", content });
  let requests = 0;
  const http = await server(t, (_body, res) => { requests++; res.end(bytes); });
  let view: Foreground = standard;
  const injected: CuaFixture = { release: release(http.url, bytes), focus: () => view };
  return { injected, requests: () => requests, set: (v: Foreground) => { view = v; } };
}

export async function setupDriver(t: TestContext) {
  let clean: (() => Promise<void>) | undefined;
  t.after(async () => clean?.());
  const stub = await peer(t);
  const f = fixture(t), writer = acquireWriter(f);
  let enabled = false;
  const { driver, driverManager: manager } = createManagedHostControl(writer, () => enabled, stub.injected);
  clean = async () => { try { await manager.close(); } finally { writer.close(); } };
  async function install() {
    const accepted = manager.install(driverDownloader(null));
    assert.equal(accepted.operation, "install");
    await until(() => !manager.status().operation);
    assert.equal(manager.status().error, null);
    assert.equal(manager.status().installed, true);
  }
  return { ...stub, driver, manager, install, root: f.root, enable(value = true) { enabled = value; },
    rows: () => trace(f.root), write: (data: Record<string, unknown>) => writeState(f.root, data) };
}

export async function signed(t: TestContext, release: CuaAsset) {
  let close: (() => Promise<void>) | undefined;
  t.after(async () => { await close?.(); });
  const f = fixture(t);
  const host = await startHost(f, {}, undefined, undefined, { release, focus: () => standard });
  close = host.close;
  return { call: commandClient(host.bootstrap), host, f };
}
export const latest = async (call: Client) => ok(await call({ kind: "host.driver.status" }));
export const settled = (call: Client) => poll(async () => {
  const state = await latest(call);
  if (!state.operation) return state;
});
