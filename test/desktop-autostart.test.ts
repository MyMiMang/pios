import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { Socket } from "node:net";
import { test, type TestContext } from "node:test";
import { PRODUCT_MANIFEST as product, validPort } from "@pios/contracts";
import { acquireWriter, commandClient, createDesktopLifecycle, type DesktopCli,
  type DesktopLifecycleFixture } from "@pios/platform";
import { createManagedDesktopEngine, ToolError } from "../packages/tools/src/index.ts";
import { briefing } from "../apps/desktop/brief.ts";
import { startHost } from "../apps/desktop/host.ts";
import { DesktopError, desktopImage } from "../packages/platform/src/desktop-cli.ts";
import release from "../packages/platform/src/desktop-releases.json" with { type: "json" };
import { binding, brief, profile } from "./company-support.ts";
import { callTool, environment, obj, ok, selection, until } from "./runtime-support.ts";
import { artifact, scenario, setup as companySetup } from "./scenario.ts";
import { fixture } from "./support.ts";
import { lab, poll } from "./tools-support.ts";

const pin = desktopImage();
const imageId = "sha256:" + "c".repeat(64);
const parentOrigin = "http://127.0.0.1:19002";

function makeLeafCert() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const der = (tag: number, ...items: Buffer[]) => {
    const data = Buffer.concat(items), n = data.length;
    const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
    return Buffer.concat([Buffer.from([tag, ...len]), data]);
  };
  const seq = (...items: Buffer[]) => der(0x30, ...items);
  const alg = seq(der(6, Buffer.from("2a8648ce3d040302", "hex")));
  const dn = seq(der(0x31, seq(der(6, Buffer.from("550403", "hex")), der(12, Buffer.from("test.invalid")))));
  const val = seq(der(23, Buffer.from("200101000000Z")), der(24, Buffer.from("21000101000000Z")));
  const body = seq(der(2, Buffer.from([1])), alg, dn, val, dn, publicKey.export({ format: "der", type: "spki" }));
  const leaf = new X509Certificate(seq(body, alg, der(3, Buffer.from([0]), sign("sha256", body, privateKey))));
  return { cert: leaf.toString(), fingerprint: leaf.fingerprint256, key: privateKey.export({ format: "pem", type: "pkcs8" }) };
}

async function startKasmOnPort(vncPort: number) {
  const { cert, fingerprint, key } = makeLeafCert();
  const sockets = new Set<Socket>();
  const server = createHttpsServer({ cert, key }, (_req, res) => { res.writeHead(404).end(); });
  server.on("connection", s => { sockets.add(s); s.once("close", () => sockets.delete(s)); });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(vncPort, product.host, () => { server.off("error", reject); resolve(); });
  });
  return {
    cert, fingerprint,
    async close() { for (const s of sockets) s.destroy(); await new Promise<void>(r => server.close(() => r())); },
  };
}

async function startGuestMcp(expectedToken: () => string) {
  let sessionId = "guest-" + randomBytes(8).toString("hex"), captures = 0;
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const sockets = new Set<Socket>();
  const server = createHttpServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/mcp" || req.headers.authorization !== "Bearer " + expectedToken()) {
      res.writeHead(401).end(); return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: string; method: string; params?: Record<string, unknown> };
      if (msg.method === "initialize") {
        sessionId = "guest-" + randomBytes(8).toString("hex");
        res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": sessionId });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } }));
        return;
      }
      if (msg.method === "notifications/initialized") { res.writeHead(202).end(); return; }
      const name = String(msg.params?.name ?? ""), args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      calls.push({ name, arguments: args });
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": sessionId });
      const structuredContent = name === "get_desktop_state"
        ? { capture_id: "capture_" + (++captures).toString().padStart(6, "0"), display: "primary", platform: "linux",
          screen_width: 1024, screen_height: 768, scale_factor: 1.0,
          windows: [{ pid: 202, window_id: 2, app_name: "Xfce4-terminal", title: "Terminal", is_on_screen: true, z_index: 1, active: true }] }
        : { delivery: { mode: "not_applicable" }, effect: "unverifiable", route: "global_input" };
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: name }], structuredContent } }));
    });
  });
  server.on("connection", s => { sockets.add(s); s.once("close", () => sockets.delete(s)); });
  let port = 0;
  do {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject).listen(0, product.host, () => { server.off("error", reject); resolve(); });
    });
    const addr = server.address();
    if (addr && typeof addr !== "string" && addr.port >= 1024 && validPort(addr.port)) port = addr.port;
    else await new Promise<void>(resolve => server.close(() => resolve()));
  } while (!port);
  return {
    port, calls,
    async close() { for (const s of sockets) s.destroy(); await new Promise<void>(r => server.close(() => r())); },
  };
}

async function makeEnv(t: TestContext, opts: { hasImage?: boolean; holdBoot?: { entered: () => void; release: Promise<void> } } = {}) {
  const hasImage = opts.hasImage ?? true;
  const daemon = "autostart-daemon-0001";
  let disk: { Name: string; Labels: Record<string, string>; Driver: string; Scope: string; CreatedAt: string } | undefined;
  let box: {
    Id: string; Name: string; Image: string; State: { Running: boolean };
    Config: { Image: string; Labels: Record<string, string>; User: string; Entrypoint: string[]; Cmd: string[] };
    HostConfig: Record<string, unknown>;
    Mounts: { Name: string; Type: string; Destination: string; RW: boolean }[];
    vncPort: number; driverPort: number;
  } | undefined;
  let serial = 0;
  const calls: string[][] = [], effects: string[] = [];
  const flag = (args: string[], name: string) => { const i = args.indexOf(name); assert(i >= 0 && args[i + 1]); return args[i + 1]!; };
  const parseLabels = (args: string[]) => Object.fromEntries(
    args.flatMap((a, i) => a === "--label" ? [(args[i + 1] ?? "").split("=") as [string, string]] : []),
  );
  const cli: DesktopCli = async args => {
    calls.push([...args]);
    const key = args.at(-1) ?? "", op = args[0] === "info" ? "info" : args.slice(0, 2).join(" ");
    switch (op) {
      case "info": return daemon;
      case "image inspect":
        if (!hasImage) throw new DesktopError("not_found");
        return JSON.stringify({ Id: imageId, Os: "linux", Architecture: pin.platform, RepoDigests: [pin.ref] });
      case "volume inspect":
        if (!disk || key !== disk.Name) throw new DesktopError("not_found");
        return JSON.stringify(disk);
      case "container inspect":
        if (!box || (key !== box.Id && "/" + key !== box.Name)) throw new DesktopError("not_found");
        return JSON.stringify(box);
      case "volume create":
        disk = { Name: key, Labels: parseLabels(args), Driver: flag(args, "--driver"), Scope: "local", CreatedAt: "c-" + ++serial };
        effects.push(op); return key;
      case "container create": {
        const mount = /^type=volume,source=([^,]+),target=(.+)$/.exec(flag(args, "--mount"));
        assert(mount && mount[1] && mount[2]);
        const bindings: Record<string, { HostIp: string; HostPort: string }[]> = {};
        let vncPort = 0, driverPort = 0;
        for (const [i, a] of args.entries()) if (a === "-p") {
          const m = /^(127\.0\.0\.1):(\d+):(\d+)$/.exec(args[i + 1] ?? "");
          assert(m && m[1] && m[2] && m[3]);
          bindings[m[3] + "/tcp"] = [{ HostIp: m[1], HostPort: m[2] }];
          if (Number(m[3]) === release.vnc) vncPort = Number(m[2]);
          if (Number(m[3]) === release.driver) driverPort = Number(m[2]);
        }
        box = {
          Id: (++serial).toString(16).padStart(64, "0"), Name: "/" + flag(args, "--name"), Image: imageId, State: { Running: false },
          Config: { Image: args.at(-3)!, Labels: parseLabels(args), User: "1000", Entrypoint: ["/bin/bash"], Cmd: args.slice(-2) },
          HostConfig: { Privileged: false, NetworkMode: "bridge", RestartPolicy: { Name: "no" }, NanoCpus: 2_000_000_000,
            Memory: 2_147_483_648, ShmSize: 536_870_912, PidsLimit: 512, PublishAllPorts: false,
            SecurityOpt: ["no-new-privileges"], Binds: null, PortBindings: bindings, CapAdd: null, Devices: null, IpcMode: "private" },
          Mounts: [{ Name: mount[1], Type: "volume", Destination: mount[2], RW: true }],
          vncPort, driverPort,
        };
        effects.push(op); return box.Id;
      }
      case "container start": assert(box && key === box.Id); box.State.Running = true; effects.push(op); return key;
      case "container stop": assert(box && key === box.Id); box.State.Running = false; effects.push(op); return key;
      case "container rm": assert(box && key === box.Id && !box.State.Running); box = undefined; effects.push(op); return key;
      default: assert.fail("unexpected CLI op: " + op);
    }
  };
  let token = randomBytes(32).toString("hex");
  const mcp = await startGuestMcp(() => token);
  let kasm: Awaited<ReturnType<typeof startKasmOnPort>> | undefined;
  const sha256 = createHash("sha256").update(Buffer.from("export default class OfflineRFB {}\n")).digest("hex");
  t.after(async () => { await kasm?.close(); await mcp.close(); });
  const desktopFixture: DesktopLifecycleFixture = {
    cli,
    async boot(_cli, _id, signal) {
      if (opts.holdBoot) { opts.holdBoot.entered(); await opts.holdBoot.release; }
      signal.throwIfAborted();
      const vncPw = randomBytes(32).toString("hex");
      token = randomBytes(32).toString("hex");
      await kasm?.close();
      assert(box);
      kasm = await startKasmOnPort(box.vncPort);
      return { vncPw, cuaToken: token, cert: kasm.cert, fingerprint: kasm.fingerprint };
    },
    viewer: { parentOrigin, sha256 },
    guest: () => ({ driverPort: mcp.port }),
  };
  return { calls, effects, mcp, desktopFixture };
}

test("ready 停机态经审批按需自动开机、广播 desktop.changed 并完成读写，detach 只释租不关机", async t => {
  const f = fixture(t), env = await makeEnv(t);
  const provider = await scenario(t, {
    capabilities: ["desktop.attach", "desktop.screen", "desktop.input", "desktop.detach"],
    worker(goal, model, res, replies) {
      if (replies.length === 0) callTool(res, "desktop.attach", {}, "a1");
      else if (replies.length === 1) { assert.equal(obj(replies[0]).ready, true); callTool(res, "desktop.screen", {}, "s1"); }
      else if (replies.length === 2) { assert.equal(obj(replies[1]).display, "primary"); callTool(res, "desktop.input", { kind: "type", text: "auto-ready" }, "i1"); }
      else if (replies.length === 3) { assert.equal(obj(replies[2]).confirmed, true); callTool(res, "desktop.detach", {}, "d1"); }
      else { assert.equal(obj(replies[3]).closed, true); callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "done"); }
      return true;
    },
  });
  const host = await startHost(f, {}, undefined, undefined, undefined, undefined, env.desktopFixture);
  try {
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "channel.put", channel: provider.definition, expectedRevision: 0 }));
    ok(await call({ kind: "account.put", expectedRevision: 1,
      account: { channel: "loop", id: "test", auth: "api_key", proxyId: null }, secret: "offline-only" }));
    ok(await call({ kind: "company.initialize", setup: companySetup }));
    ok(await call({ kind: "tools.policy.set", expectedRev: 1, patch: { assistantDesktop: true } }));

    assert.equal(ok(await call({ kind: "desktop.status", check: true })).state, "ready");
    assert.deepEqual(ok(await call({ kind: "tools.capabilities" })).assistantDesktop.reason, "desktop_ready");
    const cursor0 = ok(await call({ kind: "stream.after", cursor: 0, waitMs: 0 })).nextCursor;

    ok(await call({ kind: "message.submit", message: { clientId: "auto-ready-1", content: "自动开机演练" } }));
    const nextCard = () => poll(async () => ok(await call({ kind: "console.snapshot" })).waiting[0]);
    for (let i = 0; i < 3; i++) {
      ok(await call({ kind: "decision.respond", response: { ...binding(await nextCard()), decision: "approve" } }));
    }
    await poll(async () => { const s = ok(await call({ kind: "console.snapshot" })); return s.recent.length === 1 ? s : undefined; });
    assert.equal(ok(await call({ kind: "desktop.status" })).state, "running");
    assert.equal(env.effects.filter(e => e === "container start").length, 1);
    assert.equal(env.effects.filter(e => e === "container stop").length, 0);
    assert.deepEqual(env.mcp.calls.filter(c => c.name === "type_text").map(c => c.arguments), [{ scope: "desktop", text: "auto-ready" }]);
    assert(ok(await call({ kind: "stream.after", cursor: cursor0, waitMs: 200 })).frames.some(x => x.kind === "desktop.changed"));
  } finally { await host.close(); }
});

test("unchecked 态在完全权限自动放行下按需自动开机、广播事件并完成点击操作", async t => {
  const f = fixture(t), env = await makeEnv(t);
  const provider = await scenario(t, {
    capabilities: ["desktop.attach", "desktop.screen", "desktop.input", "desktop.detach"],
    worker(goal, model, res, replies) {
      if (replies.length === 0) callTool(res, "desktop.attach", {}, "a1");
      else if (replies.length === 1) { assert.equal(obj(replies[0]).ready, true); callTool(res, "desktop.screen", {}, "s1"); }
      else if (replies.length === 2) { callTool(res, "desktop.input", { kind: "click", display: "primary", x: 60, y: 80 }, "c1"); }
      else if (replies.length === 3) { assert.equal(obj(replies[2]).confirmed, true); callTool(res, "desktop.detach", {}, "d1"); }
      else { assert.equal(obj(replies[3]).closed, true); callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "done"); }
      return true;
    },
  });
  const host = await startHost(f, {}, undefined, undefined, undefined, undefined, env.desktopFixture);
  try {
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "channel.put", channel: provider.definition, expectedRevision: 0 }));
    ok(await call({ kind: "account.put", expectedRevision: 1,
      account: { channel: "loop", id: "test", auth: "api_key", proxyId: null }, secret: "offline-only" }));
    ok(await call({ kind: "company.initialize", setup: companySetup }));
    assert.equal(env.calls.length, 0);
    assert.equal(ok(await call({ kind: "desktop.status" })).state, "unchecked");
    ok(await call({ kind: "permissions.full.set", expectedRev: 1, enabled: true }));

    const cursor0 = ok(await call({ kind: "stream.after", cursor: 0, waitMs: 0 })).nextCursor;
    ok(await call({ kind: "message.submit", message: { clientId: "auto-full-1", content: "完全权限自动开机" } }));
    await poll(async () => { const s = ok(await call({ kind: "console.snapshot" })); return s.recent.length === 1 ? s : undefined; });

    assert.equal(ok(await call({ kind: "desktop.status" })).state, "running");
    assert.equal(env.effects.filter(e => e === "container start").length, 1);
    assert.equal(env.effects.filter(e => e === "container stop").length, 0);
    assert.equal(env.mcp.calls.filter(c => c.name === "click").length, 1);
    assert(ok(await call({ kind: "stream.after", cursor: cursor0, waitMs: 200 })).frames.some(x => x.kind === "desktop.changed"));
  } finally { await host.close(); }
});

test("image_missing 与 runtime_missing 拒绝 attach 且零次 docker pull；接管与冷运行无通道禁用自动开机", async t => {
  // 1a) image_missing discovered during unchecked auto-start: rejects desktop_unavailable with 0 docker pull, transitions to image_missing.
  const f1 = fixture(t), env1 = await makeEnv(t, { hasImage: false });
  const w1 = acquireWriter(f1), lc1 = createDesktopLifecycle(w1, env1.desktopFixture);
  try {
    const h = await lab(t, { desktop: createManagedDesktopEngine(lc1) });
    h.policy({ assistantDesktop: true });
    const a = h.open("缺镜像首次", ["desktop.attach"]);
    const first = a.call("desktop.attach"); a.decide();
    await assert.rejects(first, (err: unknown) => err instanceof ToolError && err.code === "not_installed" && err.message === "desktop_unavailable");
    assert.equal(lc1.guest.canAutoStart(), false);
    assert.equal(env1.calls.filter(c => c.includes("pull")).length, 0);
    // 1b) Once in image_missing, a new attempt fails immediately in validate() before approval card with 0 docker pull.
    const b = h.open("缺镜像再试", ["desktop.attach"]);
    const second = await b.call("desktop.attach");
    assert(second.denied === true && second.reason === "desktop_unavailable");
    assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);
    assert.equal(env1.calls.filter(c => c.includes("pull")).length, 0);
  } finally { try { await lc1.close(); } finally { w1.close(); } }

  // 2) runtime_missing: canAutoStart false, attach rejected immediately.
  const f2 = fixture(t), w2 = acquireWriter(f2), lc2 = createDesktopLifecycle(w2, null);
  try {
    assert.equal(lc2.guest.canAutoStart(), false);
    const h = await lab(t, { desktop: createManagedDesktopEngine(lc2) });
    h.policy({ assistantDesktop: true });
    const a = h.open("缺运行工具", ["desktop.attach"]);
    const denied = await a.call("desktop.attach");
    assert(denied.denied === true && denied.reason === "desktop_unavailable");
  } finally { try { await lc2.close(); } finally { w2.close(); } }

  // 3) takenOver & cold running without channels: canAutoStart false and attach denied.
  const f3 = fixture(t), env3 = await makeEnv(t);
  const w3 = acquireWriter(f3), lc3 = createDesktopLifecycle(w3, env3.desktopFixture);
  try {
    assert.equal((await lc3.execute({ kind: "desktop.start" })).state, "running");
    await lc3.execute({ kind: "desktop.control", takenOver: true });
    assert.equal(lc3.guest.canAutoStart(), false);
    const h = await lab(t, { desktop: createManagedDesktopEngine(lc3) });
    h.policy({ assistantDesktop: true });
    const a = h.open("接管拒入", ["desktop.attach"]);
    assert.equal((await a.call("desktop.attach")).reason, "desktop_unavailable");
  } finally { w3.close(); await lc3.close().catch(() => {}); }

  // Reopen on same fixture where container is still cold-running without channels.
  const w4 = acquireWriter(f3), lc4 = createDesktopLifecycle(w4, env3.desktopFixture);
  try {
    assert.equal((await lc4.execute({ kind: "desktop.status", check: true })).state, "running");
    assert.equal(lc4.guest.canAutoStart(), false);
    assert.deepEqual(lc4.capability().reason, "desktop_running");
    const h = await lab(t, { desktop: createManagedDesktopEngine(lc4) });
    h.policy({ assistantDesktop: true });
    const b = h.open("冷运行拒入", ["desktop.attach"]);
    assert.equal((await b.call("desktop.attach")).reason, "desktop_unavailable");
  } finally { try { await lc4.close(); } finally { w4.close(); } }
});

test("自动开机进行中第二个岗位并发 desktop.attach 干净报 desktop_busy，零重复启动与零 unknown", async t => {
  const f = fixture(t);
  const entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  const env = await makeEnv(t, { holdBoot: { entered: entered.resolve, release: gate.promise } });
  const writer = acquireWriter(f), lifecycle = createDesktopLifecycle(writer, env.desktopFixture);
  try {
    assert.equal((await lifecycle.execute({ kind: "desktop.status", check: true })).state, "ready");
    const h = await lab(t, { desktop: createManagedDesktopEngine(lifecycle) });
    h.policy({ assistantDesktop: true });
    const a = h.open("岗位A", ["desktop.attach", "desktop.detach"]);
    const b = h.open("岗位B", ["desktop.attach"]);

    // Both prepare before boot starts; A gets approved first and holds booting lease.
    const attachA = a.call("desktop.attach");
    const attachB = b.call("desktop.attach");
    a.decide();
    await entered.promise;

    // Approving B while A is still booting fails in validate() before ticket consumption.
    const cardB = b.decide();
    const resB = await attachB;
    assert(resB.denied === true && resB.code === "conflict" && resB.reason === "desktop_busy");
    assert.equal(h.s.getMissionTree(b.root.id).approvals.find(c => c.id === cardB.id)?.consumedAt, null);
    assert.deepEqual(h.s.getMissionTree(b.root.id).runs.find(r => r.id === b.run.id)?.pendingUnknownEffects, []);

    // A fresh attach attempt during boot is also rejected immediately before approval card.
    const immediate = await b.call("desktop.attach");
    assert(immediate.denied === true && immediate.code === "conflict" && immediate.reason === "desktop_busy");
    assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);

    // Release boot: A completes cleanly with exactly one container start.
    gate.resolve();
    assert.equal((await attachA).ready, true);
    assert.equal(env.effects.filter(e => e === "container start").length, 1);
    await h.kit.finish(a.run.id);
    await until(() => !lifecycle.guest.isTakenOver());
  } finally { try { await lifecycle.close(); } finally { writer.close(); } }
});

test("brief.ts 主助理定名派司与小组口径，保留安全与证据铁律", async t => {
  const { store, runtime } = environment(t);
  store.initializeCompany({ executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }] });
  const msg = store.submitMessage({ clientId: "brief-chat", content: "你好" });
  const execRun = store.startRun({ kind: "chat", messageId: msg.id });
  const execBrief = briefing(store, execRun, store.getRoleVersion(execRun.roleVersionId), ["mission.open"], runtime, []);
  assert(execBrief.system.includes("你是「派司」") && execBrief.system.includes("专长小组"));
  assert(execBrief.system.includes("不要自称「总经理」") && execBrief.system.includes("没有执行证据不可声称已完成"));

  const root = store.openMission(execRun.id, brief("小组演示", [{
    department: { name: "资料组", charter: "整理资料", kind: "project", head: profile("组长", selection()) },
    task: { title: "统筹", instructions: "安排工作", criteriaIds: ["facts"] },
  }]));
  const missionRun = store.startRun({ kind: "mission", missionId: root.id, expectedEpoch: root.epoch, expectedRev: root.rev });
  const reviewBrief = briefing(store, missionRun, store.getRoleVersion(missionRun.roleVersionId), ["mission.complete"], runtime, []);
  assert(reviewBrief.system.includes("核对小组交回的成果") && reviewBrief.system.includes("mission.complete"));

  const parent = store.getMissionTree(root.id).tasks[0]!;
  const headRun = store.startRun({ kind: "task", taskId: parent.id, expectedEpoch: root.epoch, expectedRev: parent.rev });
  const headBrief = briefing(store, headRun, store.getRoleVersion(headRun.roleVersionId), ["staffing.assign"], runtime, []);
  assert(headBrief.system.includes("统筹当前小组的分工与复核") && headBrief.system.includes("staffing.assign"));

  const child = store.staffAndAssign(headRun.id, [{ hire: profile("成员", selection()),
    task: { title: "核对", instructions: "整理", criteriaIds: ["facts"] } }])[0]!;
  const specRun = store.startRun({ kind: "task", taskId: child.id, expectedEpoch: root.epoch, expectedRev: child.rev });
  const specBrief = briefing(store, specRun, store.getRoleVersion(specRun.roleVersionId), ["artifact.submit"], runtime, []);
  assert(specBrief.system.includes("当前小组的执行成员") && specBrief.system.includes("artifact.revise"));
});
