import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { commandClient, type DesktopGuestClient, type DesktopLifecycleFixture } from "@pios/platform";
import { startHost } from "../apps/desktop/host.ts";
import { DesktopError, desktopImage, type DesktopCli } from "../packages/platform/src/desktop-cli.ts";
import { createDesktopLifecycle } from "../packages/platform/src/desktop-lifecycle.ts";
import release from "../packages/platform/src/desktop-releases.json" with { type: "json" };
import { acquireWriter } from "../packages/platform/src/writer.ts";
import { startKasmFixture } from "./desktop-kasm-fixture.ts";
import { ok } from "./runtime-support.ts";
import { fixture } from "./support.ts";

const instance = "com.pios.instance", generation = "com.pios.desktop.generation", launch = "com.pios.desktop.launch";
const pin = desktopImage(), image = "sha256:" + "a".repeat(64);
const other = "f".repeat(64);
function flag(args: string[], name: string) {
  const i = args.indexOf(name), value = args[i + 1];
  assert(i >= 0 && value);
  return value;
}
function labels(args: string[]) {
  const result: Record<string, string> = {};
  for (const [i, arg] of args.entries()) if (arg === "--label") {
    const [key, value] = (args[i + 1] ?? "").split("=");
    assert(key && value);
    result[key] = value;
  }
  return result;
}
function ports(args: string[]) {
  const bindings: Record<string, { HostIp: string; HostPort: string }[]> = {};
  for (const [i, arg] of args.entries()) if (arg === "-p") {
    const match = /^(127\.0\.0\.1):(\d+):(\d+)$/.exec(args[i + 1] ?? "");
    assert(match && match[1] && match[2] && match[3]);
    bindings[match[3] + "/tcp"] = [{ HostIp: match[1], HostPort: match[2] }];
  }
  assert(bindings[release.vnc + "/tcp"] && bindings[release.driver + "/tcp"]);
  assert.notEqual(bindings[release.vnc + "/tcp"]?.[0]?.HostPort, bindings[release.driver + "/tcp"]?.[0]?.HostPort);
  return bindings;
}
function boxFrom(args: string[], id: string) {
  const mount = flag(args, "--mount").match(/^type=volume,source=([^,]+),target=(.+)$/);
  assert(mount && mount[1] && mount[2]);
  assert(args.includes("--network=bridge") && args.includes("--restart=no") && args.includes("--pull=never"));
  return {
    Id: id, Name: "/" + flag(args, "--name"), Image: image, State: { Running: false },
    Config: { Image: args.at(-3), Labels: labels(args), User: "1000", Entrypoint: ["/bin/bash"], Cmd: args.slice(-2) },
    HostConfig: { Privileged: false, NetworkMode: "bridge", RestartPolicy: { Name: "no" }, NanoCpus: 2_000_000_000,
      Memory: 2_147_483_648, ShmSize: 536_870_912, PidsLimit: 512, PublishAllPorts: false,
      SecurityOpt: ["no-new-privileges"], Binds: null, PortBindings: ports(args), CapAdd: null, Devices: null, IpcMode: "private" },
    Mounts: [{ Name: mount[1], Type: "volume", Destination: mount[2], RW: true }],
  };
}

// Only the explicitly injected command vocabulary exists. Unknown operations, enumeration,
// prefix matches and force-removal are not implemented. Faults can occur on either side of an effect.
class OfflineDesktop {
  daemon = "test-daemon-0001";
  disk: { Name: string; Labels: Record<string, string>; Driver: string; Scope: string; CreatedAt: string } | undefined;
  box: ReturnType<typeof boxFrom> | undefined;
  calls: string[][] = [];
  effects: string[] = [];
  before: (op: string, key: string) => void | Promise<void> = () => {};
  lose = "";
  serial = 0;
  cli: DesktopCli = async args => {
    this.calls.push([...args]);
    const key = args.at(-1);
    assert(key);
    const op = args[0] === "info" ? "info" : args.slice(0, 2).join(" ");
    await this.before(op, key);
    const result = this.perform(op, key, args);
    if (this.lose === op) { this.lose = ""; throw new DesktopError("transport_failed"); }
    return result;
  };
  perform(op: string, key: string, args: string[]) {
    const box = this.box;
    switch (op) {
      case "info": return this.daemon;
      case "image inspect":
        assert.equal(key, pin.ref);
        return JSON.stringify({ Id: image, Os: "linux", Architecture: pin.platform, RepoDigests: [pin.ref] });
      case "volume inspect":
        if (!this.disk || key !== this.disk.Name) throw new DesktopError("not_found");
        return JSON.stringify(this.disk);
      case "container inspect":
        if (!box || (key !== box.Id && "/" + key !== box.Name)) throw new DesktopError("not_found");
        return JSON.stringify(box);
      case "volume create":
        assert(!this.disk);
        this.disk = { Name: key, Labels: labels(args), Driver: flag(args, "--driver"), Scope: "local", CreatedAt: "created-" + ++this.serial };
        break;
      case "container create":
        assert(!box && this.disk);
        this.box = boxFrom(args, (++this.serial).toString(16).padStart(64, "0"));
        assert.equal(this.box.Mounts[0]?.Name, this.disk.Name);
        break;
      case "container start": case "container stop":
        assert(box && key === box.Id && box.State.Running === (op === "container stop"));
        box.State.Running = op === "container start";
        break;
      case "container rm":
        assert(box && key === box.Id && !box.State.Running);
        assert.deepEqual(args, ["container", "rm", box.Id]);
        this.box = undefined;
        break;
      case "volume rm":
        assert(!box && this.disk && this.disk.Name === key);
        assert.deepEqual(args, ["volume", "rm", key]);
        this.disk = undefined;
        break;
      default: assert.fail("unexpected CLI operation: " + op);
    }
    this.effects.push(op);
    return op === "container create" ? this.box!.Id : key;
  }
}

function noopGuest(launch: string): DesktopGuestClient {
  let closed = false;
  return Object.freeze({
    launch, get closed() { return closed; },
    async ready(signal: AbortSignal) { signal.throwIfAborted(); },
    async call() { return {}; },
    async close() { closed = true; },
  });
}

async function setup(t: TestContext) {
  const f = fixture(t), fake = new OfflineDesktop();
  const kasm = await startKasmFixture();
  t.after(() => kasm.close());
  const desktopFixture: DesktopLifecycleFixture = {
    cli: fake.cli,
    async boot(_cli, _id, signal) {
      signal.throwIfAborted();
      return { vncPw: kasm.vncPw, cuaToken: randomBytes(32).toString("hex"), cert: kasm.cert, fingerprint: kasm.fingerprint };
    },
    viewer: { parentOrigin: kasm.parentOrigin, sha256: kasm.sha256 },
    guest: ({ launch }) => noopGuest(launch),
  };
  const file = join(f.root, "desktop", "owner.json");
  const raw = () => readFileSync(file, "utf8");
  const journal = () => JSON.parse(raw());
  const open = () => startHost(f, {}, undefined, undefined, undefined, undefined, desktopFixture);
  async function crash(at = "") {
    const writer = acquireWriter(f);
    let desktop: ReturnType<typeof createDesktopLifecycle> | undefined;
    try {
      desktop = createDesktopLifecycle(writer, desktopFixture);
      fake.lose = at;
      const seen: string[] = [];
      fake.before = (op, key) => {
        if (op !== "volume create" && op !== "container create") return;
        const saved = journal();
        assert.equal(saved.daemon, fake.daemon);
        assert.equal(saved.intent, op === "volume create" ? "create-volume" : "create-container");
        if (op === "volume create") assert.equal(saved.name, key);
        else assert.match(saved.launch, /^[a-f0-9]{64}$/);
        assert(!/password|VNC_|--mount|entrypoint/i.test(raw()));
        if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
        seen.push(op);
      };
      const status = await desktop.execute({ kind: "desktop.start" });
      assert.deepEqual(seen, at === "volume create" ? [at] : ["volume create", "container create"]);
      assert.equal(status.error, at ? "transport_failed" : null);
      if (!at) assert.equal(status.state, "running");
    } finally {
      // Process loss: release the OS writer lock first so closing in-process listeners cannot touch Docker or owner.json.
      writer.close();
      await desktop?.close().catch(() => {});
      fake.before = () => {};
      fake.calls.length = 0;
      fake.effects.length = 0;
    }
  }
  return { f, fake, raw, journal, open, crash, desktopFixture };
}

test("桌面恢复：卷创建已生效但回执丢失，仅回收原代次；拒绝异实例，删除丢回执不重放", async t => {
  const { fake, crash, open, raw, journal } = await setup(t);
  await crash("volume create");
  const disk = fake.disk, pending = raw();
  assert(disk && journal().name === disk.Name && disk.Labels[generation] === journal().generation);
  const host = await open(), call = commandClient(host.bootstrap);
  assert.equal(fake.calls.length, 0);
  const original = disk.Labels[instance];
  assert(original);
  disk.Labels[instance] = other;
  assert.equal(ok(await call({ kind: "desktop.remove", confirm: true })).error, "identity_mismatch");
  assert.equal(raw(), pending);
  assert.deepEqual(fake.effects, []);
  disk.Labels[instance] = original;
  fake.lose = "volume rm";
  await assert.rejects(host.close(), { code: "transport_failed" });
  assert.equal(journal().intent, "remove-volume");
  assert.equal(journal().created, disk.CreatedAt);
  await host.close();
  assert.equal(journal(), null);
  assert.deepEqual(fake.effects, ["volume rm"]);
  assert(fake.calls.filter(a => a[0] === "volume").every(a => a.at(-1) === disk.Name));
});

test("桌面恢复：容器未登记，逐项拒绝错误代次、守护进程、实例、镜像、卷与配置，保留原证据", async t => {
  const { fake, crash, open, raw, journal } = await setup(t);
  await crash("container create");
  const box = fake.box, disk = fake.disk, pending = raw();
  assert(box && disk);
  assert.equal(journal().name, box.Name.slice(1));
  assert.equal(journal().launch, box.Config.Labels[launch]);
  const host = await open(), call = commandClient(host.bootstrap);
  const original = structuredClone(box), daemon = fake.daemon, creation = disk.CreatedAt;
  for (const change of [
    () => { fake.daemon = "another-daemon"; },
    () => { disk.CreatedAt = "replaced"; },
    () => { box.Config.Labels[instance] = other; },
    () => { box.Config.Labels[launch] = other; },
    () => { box.Config.Labels[generation] = other; },
    () => { box.Id = box.Id.slice(0, 12); },
    () => { box.Image = "sha256:" + other; },
    () => { box.Config.Image = "not-pinned"; },
    () => { box.HostConfig.Privileged = true; },
    () => { box.HostConfig.NetworkMode = "host"; },
    () => { box.HostConfig.PortBindings[release.vnc + "/tcp"]![0]!.HostIp = "0.0.0.0"; },
    () => { box.Mounts[0]!.Name = "another-home"; },
  ]) {
    change();
    assert.equal(ok(await call({ kind: "desktop.stop" })).error, "identity_mismatch");
    assert.equal(raw(), pending);
    assert.deepEqual(fake.effects, []);
    Object.assign(box, structuredClone(original));
    fake.daemon = daemon;
    disk.CreatedAt = creation;
  }
  fake.before = (op, key) => { if (op === "container inspect" && key === box.Id) throw new DesktopError("denied"); };
  await assert.rejects(host.close(), { code: "denied" });
  assert.equal(raw(), pending);
  fake.before = () => {};
  await host.close();
  assert.deepEqual(fake.effects, ["container rm"]);
  assert.equal(journal().container, null);
  assert.equal(fake.disk, disk);
  assert(fake.calls.filter(a => a[0] === "container").every(a => [box.Id, box.Name.slice(1)].includes(String(a.at(-1)))));
});

test("桌面恢复：重启后未查询也有关闭责任，拒绝时保留写锁，停止与删除丢回执均不重放", async t => {
  const { f, fake, crash, open, journal } = await setup(t);
  await crash();
  const box = fake.box, disk = fake.disk;
  assert(box?.State.Running && disk && journal().container.id === box.Id);
  const host = await open();
  assert.equal(fake.calls.length, 0);
  fake.before = op => { if (op === "container stop") throw new DesktopError("denied"); };
  const close = host.close();
  assert.equal(host.close(), close);
  await assert.rejects(close, { code: "denied" });
  assert.equal(journal().intent, "remove-container");
  assert.throws(() => acquireWriter(f), /Writer unavailable/);
  assert.deepEqual(fake.effects, []);
  fake.before = () => {};
  fake.lose = "container stop";
  await assert.rejects(host.close(), { code: "transport_failed" });
  fake.lose = "container rm";
  await assert.rejects(host.close(), { code: "transport_failed" });
  assert.equal(journal().container.id, box.Id);
  await host.close();
  assert.deepEqual(fake.effects, ["container stop", "container rm"]);
  assert.equal(fake.disk, disk);
  assert.equal(journal().container, null);
  fake.calls.length = 0;
  await (await open()).close();
  assert.equal(fake.calls.length, 0);
});

test("桌面恢复：已登记运行容器被显式复核后，重置与删除仅操作对应代次", async t => {
  const { fake, crash, open, journal } = await setup(t);
  await crash();
  const old = fake.disk;
  assert(old);
  const host = await open(), call = commandClient(host.bootstrap);
  try {
    assert.equal(ok(await call({ kind: "desktop.status", check: true })).state, "running");
    assert.deepEqual(fake.effects, []);
    const reset = ok(await call({ kind: "desktop.reset", confirm: true }));
    assert.equal(reset.error, null);
    assert(reset.hasData && fake.disk && fake.disk.Name !== old.Name);
    assert.equal(journal().generation, fake.disk.Labels[generation]);
    const removed = ok(await call({ kind: "desktop.remove", confirm: true }));
    assert.equal(removed.error, null);
    assert(!removed.hasData && !fake.disk);
    assert.equal(journal(), null);
    assert.deepEqual(fake.effects, ["container stop", "container rm", "volume rm", "volume create", "volume rm"]);
  } finally { await host.close(); }
});

test("桌面关停：创建在途先封输入，排空后定向收容器，不再启动，保留原卷", async t => {
  const { f, fake, journal, desktopFixture } = await setup(t);
  const writer = acquireWriter(f);
  try {
    const desktop = createDesktopLifecycle(writer, desktopFixture);
    let entered!: () => void, resume!: () => void;
    const pause = new Promise<void>(resolve => { resume = resolve; });
    const ready = new Promise<void>(resolve => { entered = resolve; });
    fake.before = op => { if (op === "container create") { entered(); return pause; } };
    const pending = desktop.execute({ kind: "desktop.start" });
    await ready;
    const close = desktop.close();
    await assert.rejects(desktop.execute({ kind: "desktop.start" }), { code: "unavailable" });
    resume();
    assert.equal((await pending).error, "cancelled");
    await close;
    assert.deepEqual(fake.effects, ["volume create", "container create", "container rm"]);
    assert(fake.disk && !fake.box && journal().container === null);
  } finally { writer.close(); }
});
