import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { Socket } from "node:net";
import { test, type TestContext } from "node:test";
import { PRODUCT_MANIFEST as product, validPort } from "@pios/contracts";
import { commandClient, type DesktopCli, type DesktopLifecycleFixture } from "@pios/platform";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { BlockerReportedError, createGateway } from "../apps/desktop/gateway.ts";
import { createSupervisor } from "../apps/desktop/supervisor.ts";
import { definitions, installedTools } from "../apps/desktop/tool-definitions.ts";
import { allowedTools } from "../packages/runtime/src/policy.ts";
import { startHost } from "../apps/desktop/host.ts";
import { DesktopError, desktopImage } from "../packages/platform/src/desktop-cli.ts";
import release from "../packages/platform/src/desktop-releases.json" with { type: "json" };
import { api, array, callTool, chatReply, model, obj, ok, selection, server } from "./runtime-support.ts";
import { instruction, profile } from "./company-support.ts";
import { setup as companySetup } from "./scenario.ts";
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
async function listen(server: ReturnType<typeof createHttpServer> | ReturnType<typeof createHttpsServer>, port: number) {
  const sockets = new Set<Socket>();
  server.on("connection", s => { sockets.add(s); s.once("close", () => sockets.delete(s)); });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(port, product.host, () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  return { port: address.port, async close() {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  } };
}
async function startGuestMcp(token: () => string) {
  const mock = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => {
    if (req.method !== "POST" || req.url !== "/mcp" || req.headers.authorization !== "Bearer " + token()) {
      res.writeHead(401).end(); return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as
        { id?: string; method: string; params?: { name?: string } };
      if (method === "notifications/initialized") { res.writeHead(202).end(); return; }
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "phase4-guest-test" });
      const result = method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} } } : {
        content: [{ type: "text", text: params?.name ?? "" }],
        structuredContent: { capture_id: "capture_000001", display: "primary", platform: "linux",
          screen_width: 1024, screen_height: 768, scale_factor: 1,
          windows: [{ pid: 202, window_id: 2, app_name: "Xfce4-terminal", title: "Terminal", is_on_screen: true, z_index: 1, active: true }] },
      };
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  };
  for (;;) {
    const transport = await listen(createHttpServer(mock), 0);
    if (validPort(transport.port)) return transport;
    await transport.close();
  }
}
async function makeEnv(t: TestContext) {
  let disk: { Name: string; Labels: Record<string, string>; Driver: string; Scope: string; CreatedAt: string } | undefined;
  let box: { Id: string; Name: string; State: { Running: boolean }; vncPort: number } & Record<string, unknown> | undefined;
  let starts = 0;
  const cli: DesktopCli = async args => {
    const key = args.at(-1)!, op = args[0] === "info" ? "info" : args.slice(0, 2).join(" ");
    const flag = (name: string) => { const i = args.indexOf(name); assert(i >= 0 && args[i + 1]); return args[i + 1]!; };
    const labels = () => Object.fromEntries(args.flatMap((a, i) => a === "--label" ? [args[i + 1]!.split("=")] : []));
    switch (op) {
      case "info": return "autostart-daemon-0001";
      case "image inspect": return JSON.stringify({ Id: imageId, Os: "linux", Architecture: pin.platform, RepoDigests: [pin.ref] });
      case "volume inspect":
        if (!disk || key !== disk.Name) throw new DesktopError("not_found");
        return JSON.stringify(disk);
      case "container inspect":
        if (!box || (key !== box.Id && "/" + key !== box.Name)) throw new DesktopError("not_found");
        return JSON.stringify(box);
      case "volume create":
        disk = { Name: key, Labels: labels(), Driver: flag("--driver"), Scope: "local", CreatedAt: "phase4-volume" };
        return key;
      case "container create": {
        const mount = /^type=volume,source=([^,]+),target=(.+)$/.exec(flag("--mount"));
        assert(mount);
        const ports = Object.fromEntries(args.flatMap((a, i) => {
          if (a !== "-p") return [];
          const [HostIp, HostPort, guest] = args[i + 1]!.split(":");
          return [[guest + "/tcp", [{ HostIp, HostPort }]]] as const;
        }));
        box = {
          Id: "1".repeat(64), Name: "/" + flag("--name"), Image: imageId, State: { Running: false },
          Config: { Image: args.at(-3), Labels: labels(), User: "1000", Entrypoint: ["/bin/bash"], Cmd: args.slice(-2) },
          HostConfig: { Privileged: false, NetworkMode: "bridge", RestartPolicy: { Name: "no" }, NanoCpus: 2_000_000_000,
            Memory: 2_147_483_648, ShmSize: 536_870_912, PidsLimit: 512, PublishAllPorts: false,
            SecurityOpt: ["no-new-privileges"], Binds: null, PortBindings: ports, CapAdd: null, Devices: null, IpcMode: "private" },
          Mounts: [{ Name: mount[1], Type: "volume", Destination: mount[2], RW: true }],
          vncPort: Number(ports[release.vnc + "/tcp"]?.[0]?.HostPort),
        };
        return box.Id;
      }
      case "container start": assert(box && key === box.Id); box.State.Running = true; starts++; return key;
      case "container stop": assert(box && key === box.Id); box.State.Running = false; return key;
      case "container rm": assert(box && key === box.Id && !box.State.Running); box = undefined; return key;
      default: assert.fail("unexpected CLI op: " + op);
    }
  };
  let token = randomBytes(32).toString("hex"), viewer: Awaited<ReturnType<typeof listen>> | undefined;
  const mcp = await startGuestMcp(() => token);
  t.after(async () => { await viewer?.close(); await mcp.close(); });
  const desktopFixture: DesktopLifecycleFixture = {
    cli, async boot(_cli, _id, signal) {
      signal.throwIfAborted(); assert(box);
      token = randomBytes(32).toString("hex");
      const { cert, fingerprint, key } = makeLeafCert();
      await viewer?.close();
      viewer = await listen(createHttpsServer({ cert, key }, (_req, res) => res.writeHead(404).end()), box.vncPort);
      return { vncPw: randomBytes(32).toString("hex"), cuaToken: token, cert, fingerprint };
    },
    viewer: { parentOrigin, sha256: createHash("sha256").update("export default class OfflineRFB {}\n").digest("hex") },
    guest: () => ({ driverPort: mcp.port }),
  };
  return { get starts() { return starts; }, desktopFixture };
}
test("全权限下 unchecked 不误报，聊天截屏按需开机且无需人工确认", async t => {
  const f = fixture(t), env = await makeEnv(t);
  let capture: unknown, names: string[] = [];
  const provider = await server(t, (body, res) => {
    names = array(body.tools).map(tool => String(obj(obj(tool).function).name));
    const reply = array(body.messages).map(obj).find(m => m.role === "tool");
    if (!reply) return callTool(res, "pi.desktop.screen", {}, "capture");
    capture = JSON.parse(String(reply.content));
    return chatReply(res, "截屏完成");
  });
  const host = await startHost(f, {}, undefined, undefined, undefined, undefined, env.desktopFixture);
  try {
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "channel.put", channel: api(provider.url, "openai", ["chat", "lead", "design", "write"].map(m => model(m))), expectedRevision: 0 }));
    ok(await call({ kind: "account.put", expectedRevision: 1,
      account: { channel: "loop", id: "test", auth: "api_key", proxyId: null }, secret: "offline-only" }));
    ok(await call({ kind: "company.initialize", setup: companySetup }));
    assert.equal(ok(await call({ kind: "desktop.status" })).state, "unchecked");
    const full = ok(await call({ kind: "permissions.full.set", expectedRev: 1, enabled: true }));
    assert(full.enabled && !full.unavailable.includes("assistantDesktop"));
    ok(await call({ kind: "message.submit", message: { clientId: "phase4-auto", content: "请截屏" } }));
    await poll(async () => capture);
    assert(names.includes("pi__desktop__screen") && !names.includes("pi__attachment__read"));
    assert.equal(obj(capture).display, "primary");
    assert.equal(ok(await call({ kind: "desktop.status" })).state, "running");
    assert.equal(env.starts, 1);
    assert.equal(ok(await call({ kind: "console.snapshot" })).waiting.length, 0);
  } finally { await host.close(); }
});
test("扩权必须由员工直接上级审批；路径冲突、越权或坏路径时不修改记录", async t => {
  const { s, kit, runtime, open } = await lab(t), worker = open("scope-phase4", []), { root, head, child } = worker;
  const { fail } = createSupervisor(s, () => {}, () => {});
  async function report(call: (name: string, args: Record<string, unknown>) => Promise<unknown>, run: typeof worker.run, path: string) {
    await assert.rejects(() => call("task.report_blocker", { blockerKind: "scope_request", reason: "需要补充范围", requestedPath: path }),
      (error: unknown) => { assert(error instanceof BlockerReportedError); fail(run, { error }); return true; });
  }
  const [sibling] = s.staffAndAssign(head.id, [{ task: { ...instruction("并行核对"), instructions: "允许写入：src/busy\n禁改 src/busy/legacy/" },
    hire: profile("并行员工", selection({ model: "write" })) }]);
  assert(sibling);
  const other = s.startRun({ kind: "task", taskId: sibling.id, expectedRev: 1, expectedEpoch: 1 });
  const installed = installedTools(kit.catalog());
  function sessionFor(run: typeof worker.run) {
    const role = s.getRoleVersion(run.roleVersionId), names = allowedTools(role, run.target, [...installed.keys()]);
    const controller = new AbortController();
    const session = runtime.createRunSession({ run, role, companyId: s.getCompany().id, tools: names, oneShot: false,
      ephemeral: false, abortSignal: controller.signal, assertLive() { assert.equal(s.getRun(run.id).state, "running"); } });
    const gateway = createGateway(s, runtime, { run, controller, pending: new Set(), ended: Promise.resolve() }, new Map(),
      definitions(names, installed), installed);
    return { names, abort: () => session.abort(), call: async (name: string, args: Record<string, unknown>) => obj((await gateway.invoke(session.context, name, args)).value) };
  }
  const name = "task.approve_scope", approval = sessionFor(head), peer = sessionFor(other);
  try {
    assert(approval.names.includes(name) && !peer.names.includes(name));
    assert(!allowedTools(s.getRoleVersion(worker.chat.roleVersionId), worker.chat.target, []).includes(name));
    await assert.rejects(() => peer.call(name, {}));
    // Reserve the sibling's path in the blocker ledger used by manual approval.
    await report(peer.call, other, "src/busy");
    await report(worker.call, worker.run, "src");
    const before = s.getMissionTree(root.id), incident = before.incidents.find(i => i.taskId === child.id);
    assert(incident);
    const approve = (grantedPath: string) => approval.call(name, { incidentId: incident.id, taskId: child.id, grantedPath, note: "已核对" });
    for (const path of ["/absolute", "src/../out", "src/.git/config", "src/.AGENTS/info", "src/.env.local"])
      await assert.rejects(() => approve(path), /Invalid granted path/);
    const conflict = await approve("src/busy/item");
    assert.equal(conflict.approved, false); assert.equal(conflict.reason, "scope_conflict");
    const afterConflict = s.getMissionTree(root.id);
    assert(array(conflict.conflicts).length > 0);
    assert.deepEqual([afterConflict.tasks, afterConflict.incidents], [before.tasks, before.incidents]);
    const success = await approve(" ./src\\free/ ");
    const after = s.getMissionTree(root.id), retried = after.tasks.find(task => task.id === child.id);
    assert.equal(success.approved, true); assert.equal(success.grantedPath, "src/free");
    assert.equal(after.incidents.find(i => i.id === incident.id)?.state, "resolved");
    assert.equal(retried?.state, "queued");
    assert.match(retried?.reviewNote ?? "", /补充范围「src\/free」/);
  } finally { approval.abort(); peer.abort(); }
});
test("全权限只报告真正不可用的助理电脑；聊天工具按附件与驱动可用性轻载", async t => {
  const { s, runtime, kit } = await lab(t), app = createCompanyOrchestrator(s, runtime, [], kit);
  assert(s.setFullAccess(1, true).state.enabled);
  for (const [reason, unavailable] of [["desktop_ready", false], ["desktop_unchecked", false],
    ["desktop_runtime_missing", true], ["desktop_image_not_configured", true], ["desktop_daemon_unavailable", true]] as const) {
    const status = app.getFullAccess(() => ({ available: false, detail: "离线探针", reason }));
    assert.equal(status.unavailable.includes("assistantDesktop"), unavailable, reason);
  }
  let ready = false;
  function never(): never { return assert.fail("列出工具时不应操作驱动"); }
  const cwd = process.cwd(), tools = createChatTools(cwd, s, createPiWorkspaceConfig({ root: cwd }),
    createChatApprovals(s, () => {}), createLearning(s), {
      host: { version: "0.76.3", available: () => ready, inspect: never, screen: never, input: never },
      desktop: { available: () => ready, create: never },
    }, kit.imports);
  const names = (hasAttachments: boolean) => tools.chatDefinitionsFor(s.toolsPolicy(), { hasAttachments }).map(d => d.name);
  assert(!names(false).some(n => /^(?:pi\.attachment\.read$|pi\.(?:host|desktop)\.)/.test(n)));
  assert(names(true).includes("pi.attachment.read"));
  ready = true;
  assert(names(false).some(n => n.startsWith("pi.host.")) && names(true).includes("pi.desktop.screen"));
});
