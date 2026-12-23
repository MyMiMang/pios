import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { CLI_KINDS, type CliChannelKind, type CliStatus } from "@pios/contracts";
import { commandClient, type ManagedRelease, type MirrorFixtures } from "@pios/platform";
import type { RuntimeOptions } from "@pios/runtime";
import { startHost } from "../apps/desktop/host.ts";
import { fixture, repo } from "./support.ts";
import { ok, server } from "./runtime-support.ts";

type Member = { name: string; content?: string; type?: string; link?: string };
export function archive(...members: Member[]) {
  const chunks: Buffer[] = [];
  for (const member of members) {
    const header = Buffer.alloc(512);
    const data = Buffer.from(member.content ?? "");
    header.write(member.name);
    header.write("0000755\0", 100);
    header.write(data.length.toString(8).padStart(11, "0") + "\0", 124);
    header.fill(32, 148, 156);
    header.write(member.type ?? "0", 156);
    if (member.link) header.write(member.link, 157);
    header.write("ustar\0", 257);
    const checksum = header.reduce((total, n) => total + n, 0);
    header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148);
    chunks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
}
export const entry = "package/bin/managed";

// Exercise the real spawn and cancellation paths in a disposable helper. Never start a terminal
// or change the test runner's stdin. A zero signal only checks the child's own group identity.
export function checkForegroundLogin(t: TestContext) {
  const { testBase: cwd } = fixture(t);
  const module = new URL("../packages/runtime/src/cli-process.ts", import.meta.url).href;
  const login = [
    "const fs = require('node:fs');",
    "process.on('SIGTERM', () => { fs.writeFileSync('term', 'received'); process.exit(0); });",
    "let group = 'detached';",
    "try { process.kill(-process.pid, 0); } catch (e) { if (e.code !== 'ESRCH') throw e; group = 'foreground'; }",
    "fs.writeFileSync('ready', group);",
    "setTimeout(() => process.exit(2), 3000);",
  ].join("\n");
  const helper = [
    "import { existsSync } from 'node:fs';",
    "const { runLogin } = await import(process.argv[1]);",
    "Object.defineProperty(process.stdin, 'isTTY', { value: true });",
    "const stop = new AbortController();",
    "const timer = setInterval(() => { if (existsSync('ready')) stop.abort(); }, 10);",
    "try { await runLogin({ file: process.execPath, args: ['-e', process.argv[2]], cwd: process.cwd(),",
    "  env: { HOME: process.cwd(), TMPDIR: process.cwd() } }, stop.signal, true); }",
    "catch (err) { if (err !== stop.signal.reason) throw err; } finally { clearInterval(timer); }",
    "if (!stop.signal.aborted) throw Error('Expected login to be cancelled');",
  ].join("\n");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", helper, module, login], {
    cwd, env: { HOME: cwd, TMPDIR: cwd }, timeout: 6000, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  assert.equal(readFileSync(join(cwd, "ready"), "utf8"), "foreground");
  assert.equal(readFileSync(join(cwd, "term"), "utf8"), "received");
}

export const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
export function program(kind: CliChannelKind) {
  const path = join(repo, "test", "fixtures", "managed-cli.mjs");
  return "#!/bin/sh\nexec " + [process.execPath, path, kind].map(quote).join(" ") + ' "$0" "$@"\n';
}
export function asset(data: Buffer, url: string, sha = "sha512"): ManagedRelease {
  const integrity = sha + "-" + createHash(sha).update(data).digest("base64");
  return { version: "1.2.3", url, integrity, archive: "tar.gz", entry };
}

export type Client = ReturnType<typeof commandClient>;
export async function finished(call: Client, kind: CliChannelKind, operation = ""): Promise<CliStatus> {
  const end = Date.now() + 7000;
  while (Date.now() < end) {
    const result = ok(await call({ kind: "cli.status" }));
    if (!result[kind].operation) return result;
    await delay(15);
  }
  assert.fail("No completion for " + kind + " " + operation);
}
export async function add(call: Client, channel: CliChannelKind, id = "one", proxyId: string | null = null) {
  let view = ok(await call({ kind: "runtime.view" }));
  if (!view.channels.some(c => c.id === channel)) view = ok(await call({ kind: "channel.put",
    channel: { id: channel, kind: channel, models: [] }, expectedRevision: view.revision }));
  const auth = channel === "antigravity" ? "google_official" as const : "managed" as const;
  const changes = ok(await call({ kind: "account.put", expectedRevision: view.revision, account: { channel, id, auth, proxyId } }));
  const profile = changes.accounts.find(a => a.channel === channel && a.id === id)!;
  return { profile, target: { channel, accountId: id } };
}
export async function installed(call: Client, kind: CliChannelKind) {
  const accepted = ok(await call({ kind: "cli.install", channelKind: kind, proxyId: null }));
  assert.equal(accepted[kind].operation, "install");
  const result = (await finished(call, kind))[kind];
  assert.equal(result.error, null, JSON.stringify(result));
  assert.equal(result.progress?.phase, "ready");
  assert.equal(result.version, "1.2.3");
  return result;
}

export async function samples(t: TestContext, options: Pick<RuntimeOptions, "probeTimeouts"> = {}) {
  const f = fixture(t);
  const terminals: string[] = [];
  const archives = new Map<string, Buffer>();
  const { url } = await server(t, (_body, res, req) => {
    assert.equal(req.method, "GET");
    const data = archives.get(req.url!);
    assert(data);
    res.setHeader("Content-Length", data.length);
    res.end(data);
  });
  const mirrors: MirrorFixtures = {};
  for (const kind of CLI_KINDS) {
    const path = "/" + kind + ".tgz";
    const payload = archive({ name: entry, content: program(kind) }, { name: "package/extra", content: "read-only metadata" });
    archives.set(path, payload);
    mirrors[kind] = asset(payload, url + path, kind === "antigravity" ? "sha256" : "sha512");
  }
  const host = await startHost(f, {}, undefined, { ...options, mirrors, terminal: async event => {
    terminals.push(event.kind);
    return event.run();
  } });
  const call = commandClient(host.bootstrap);
  return { f, mirrors, archives, terminals, call, close: host.close };
}
