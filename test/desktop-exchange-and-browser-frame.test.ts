import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request, createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { BUSINESS_PATH, PRODUCT_MANIFEST as product, validPort } from "@pios/contracts";
import { commandClient, type DesktopCli, type DesktopLifecycleFixture } from "@pios/platform";
import { createCdpBrowserEngine, type BrowserEngine, type BrowserFrame } from "@pios/tools";
import { startHost } from "../apps/desktop/host.ts";
import { DesktopError, desktopImage } from "../packages/platform/src/desktop-cli.ts";
import release from "../packages/platform/src/desktop-releases.json" with { type: "json" };
import { profile } from "./company-support.ts";
import { api, callTool, chatReply, ok, selection, server } from "./runtime-support.ts";
import { artifact } from "./scenario.ts";
import { fixture, repo } from "./support.ts";
import { connected, poll } from "./tools-support.ts";

const pin = desktopImage();
const imageId = "sha256:" + "d".repeat(64);
const parentOrigin = "http://127.0.0.1:19008";
const PNG_1X1_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const JPEG_FRAME_1 = Buffer.from("fake-jpeg-frame-one-payload-unique-marker-1").toString("base64");
const JPEG_FRAME_2 = Buffer.from("fake-jpeg-frame-two-payload-unique-marker-2").toString("base64");

function makeLeafCert() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const der = (tag: number, ...items: Buffer[]) => {
    const data = Buffer.concat(items), n = data.length;
    const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
    return Buffer.concat([Buffer.from([tag, ...len]), data]);
  };
  const seq = (...items: Buffer[]) => der(0x30, ...items);
  const alg = seq(der(6, Buffer.from("2a8648ce3d040302", "hex")));
  const dn = seq(der(0x31, seq(der(6, Buffer.from("550403", "hex")), der(12, Buffer.from("exchange.invalid")))));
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
  let sessionId = "guest-" + randomBytes(8).toString("hex");
  const sockets = new Set<Socket>();
  const srv = createHttpServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/mcp" || req.headers.authorization !== "Bearer " + expectedToken()) {
      res.writeHead(401).end(); return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: string; method: string };
      if (msg.method === "initialize") {
        sessionId = "guest-" + randomBytes(8).toString("hex");
        res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": sessionId });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } }));
        return;
      }
      res.writeHead(202).end();
    });
  });
  srv.on("connection", s => { sockets.add(s); s.once("close", () => sockets.delete(s)); });
  let port = 0;
  do {
    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject).listen(0, product.host, () => { srv.off("error", reject); resolve(); });
    });
    const addr = srv.address();
    if (addr && typeof addr !== "string" && addr.port >= 1024 && validPort(addr.port)) port = addr.port;
    else await new Promise<void>(r => srv.close(() => r()));
  } while (!port);
  return {
    port,
    async close() { for (const s of sockets) s.destroy(); await new Promise<void>(r => srv.close(() => r())); },
  };
}

test("独立助理电脑隔离文件互传：停机暂存、开机自动同步、运行中推拉列表删除、安全拦截且零宿主机挂载", async t => {
  const daemon = "exchange-daemon-0001";
  let disk: { Name: string; Labels: Record<string, string>; Driver: string; Scope: string; CreatedAt: string } | undefined;
  let box: {
    Id: string; Name: string; Image: string; State: { Running: boolean };
    Config: { Image: string; Labels: Record<string, string>; User: string; Entrypoint: string[]; Cmd: string[] };
    HostConfig: Record<string, unknown>;
    Mounts: { Name: string; Type: string; Destination: string; RW: boolean }[];
    vncPort: number; driverPort: number;
  } | undefined;
  let serial = 0;
  const calls: string[][] = [];
  const execCalls: { args: string[]; stdinBytes: number }[] = [];
  const containerFiles = new Map<string, { bytes: Buffer; mtimeSec: number }>();

  const flag = (args: string[], name: string) => {
    const i = args.indexOf(name);
    assert(i >= 0 && args[i + 1], "missing flag " + name);
    return args[i + 1]!;
  };
  const parseLabels = (args: string[]) => Object.fromEntries(
    args.flatMap((a, i) => a === "--label" ? [(args[i + 1] ?? "").split("=") as [string, string]] : []),
  );

  const cli: DesktopCli = async (args, opts) => {
    calls.push([...args]);
    if (args[0] === "exec") {
      assert(box && box.State.Running, "docker exec only when container running");
      const stdinBuf = opts?.stdin === undefined ? Buffer.alloc(0) : Buffer.isBuffer(opts.stdin) ? opts.stdin : Buffer.from(opts.stdin);
      execCalls.push({ args: [...args], stdinBytes: stdinBuf.byteLength });
      const uIdx = args.indexOf("-u");
      assert.equal(args[uIdx + 1], "1000", "docker exec must run as UID 1000");
      assert.equal(args[uIdx + 2], box.Id);
      const cIdx = args.indexOf("-c");
      const script = args[cIdx + 1] ?? "";
      const dirArg = args[cIdx + 3] ?? "";
      const nameArg = args[cIdx + 4] ?? "";
      assert.equal(dirArg, "/home/kasm-user/Desktop/PiOS-Exchange");
      if (script.includes("mv -f")) {
        assert(args.includes("-i"), "push must stream over stdin (-i)");
        containerFiles.set(nameArg, { bytes: Buffer.from(stdinBuf), mtimeSec: Math.floor(Date.now() / 1000) });
        return "";
      }
      if (script.includes("base64")) {
        const item = containerFiles.get(nameArg);
        if (!item) return "__PIOS_NOT_FOUND__\n";
        return item.bytes.toString("base64");
      }
      if (script.includes("__PIOS_REMOVED__")) {
        if (!containerFiles.has(nameArg)) return "__PIOS_NOT_FOUND__\n";
        containerFiles.delete(nameArg);
        return "__PIOS_REMOVED__\n";
      }
      return [...containerFiles.entries()]
        .map(([n, v]) => `${v.bytes.byteLength}\t${v.mtimeSec}\t${n}`)
        .join("\n") + (containerFiles.size ? "\n" : "");
    }
    const key = args.at(-1) ?? "", op = args[0] === "info" ? "info" : args.slice(0, 2).join(" ");
    switch (op) {
      case "info": return daemon;
      case "image inspect":
        return JSON.stringify({ Id: imageId, Os: "linux", Architecture: pin.platform, RepoDigests: [pin.ref] });
      case "volume inspect":
        if (!disk || key !== disk.Name) throw new DesktopError("not_found");
        return JSON.stringify(disk);
      case "container inspect":
        if (!box || (key !== box.Id && "/" + key !== box.Name)) throw new DesktopError("not_found");
        return JSON.stringify(box);
      case "volume create":
        disk = { Name: key, Labels: parseLabels(args), Driver: flag(args, "--driver"), Scope: "local", CreatedAt: "c-" + ++serial };
        return key;
      case "container create": {
        // Assert ZERO host bind mounts: exactly one --mount type=volume and no -v / --volume / type=bind.
        const mountFlags = args.flatMap((a, i) => a === "--mount" ? [args[i + 1] ?? ""] : []);
        assert.equal(mountFlags.length, 1, "must keep exactly one volume mount");
        assert(!args.includes("-v") && !args.includes("--volume"), "must never use -v/--volume");
        assert(!mountFlags[0]!.includes("type=bind"), "must never use bind mount");
        const mount = /^type=volume,source=([^,]+),target=(.+)$/.exec(mountFlags[0]!);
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
        return box.Id;
      }
      case "container start": assert(box && key === box.Id); box.State.Running = true; return key;
      case "container stop": assert(box && key === box.Id); box.State.Running = false; return key;
      case "container rm": assert(box && key === box.Id && !box.State.Running); box = undefined; return key;
      default: throw new DesktopError("unavailable");
    }
  };

  let currentToken = "";
  const guestMcp = await startGuestMcp(() => currentToken);
  t.after(async () => { await guestMcp.close(); });
  let kasm: Awaited<ReturnType<typeof startKasmOnPort>> | undefined;
  t.after(async () => { await kasm?.close(); });

  const desktopFixture: DesktopLifecycleFixture = {
    cli,
    boot: async (_c, id) => {
      assert(box && id === box.Id);
      await kasm?.close();
      kasm = await startKasmOnPort(box.vncPort);
      currentToken = randomBytes(32).toString("hex");
      return { vncPw: randomBytes(32).toString("hex"), cuaToken: currentToken, cert: kasm.cert, fingerprint: kasm.fingerprint };
    },
    viewer: { parentOrigin, sha256: createHash("sha256").update("export default class {}").digest("hex") },
    guest: () => ({ driverPort: guestMcp.port }),
  };

  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);
  const host = await startHost(f, {}, undefined, undefined, undefined, undefined, desktopFixture);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);

  // 1) Stopped/unchecked state: list does not contact Docker; rejects unsafe names and bad payloads.
  const emptyList = ok(await call({ kind: "desktop.files.list" }));
  assert.equal(emptyList.running, false);
  assert.equal(emptyList.exchangeDir, "/home/kasm-user/Desktop/PiOS-Exchange");
  assert.deepEqual(emptyList.files, []);
  assert.equal(calls.length, 0, "listing stopped staged exchange must never contact Docker");

  for (const badName of ["../escape.txt", "sub/file.txt", "a\\b.txt", ".env", ".hidden", "", "a".repeat(129)]) {
    assert.equal((await call({ kind: "desktop.files.push", name: badName, dataBase64: Buffer.from("x").toString("base64") })).ok, false,
      "should reject filename: " + badName);
  }
  assert.equal((await call({ kind: "desktop.files.push", name: "bad.txt", dataBase64: "!!!not-base64!!!" })).ok, false);
  assert.equal((await call({ kind: "desktop.files.push", name: "huge.bin",
    dataBase64: Buffer.alloc(12 * 1024 * 1024 + 1, 0x41).toString("base64") })).ok, false);

  // 2) Push while stopped -> staged locally and readable via list/pull.
  const stagedText = "停机暂存内容\n第二行";
  const stagedPush = ok(await call({
    kind: "desktop.files.push", name: "staged.txt", dataBase64: Buffer.from(stagedText, "utf8").toString("base64"),
  }));
  assert.equal(stagedPush.location, "staged");
  assert.equal(stagedPush.name, "staged.txt");
  assert.equal(ok(await call({ kind: "desktop.files.list" })).files.map(x => x.name).join(","), "staged.txt");
  const stagedPull = ok(await call({ kind: "desktop.files.pull", name: "staged.txt" }));
  assert.equal(stagedPull.isText, true);
  assert.equal(stagedPull.content, stagedText);
  assert.equal(calls.length, 0);

  // 3) Start desktop -> auto-syncs staged.txt into container via docker exec -i -u 1000.
  const started = ok(await call({ kind: "desktop.start" }));
  assert.equal(started.state, "running");
  assert.equal(containerFiles.get("staged.txt")?.bytes.toString("utf8"), stagedText);

  // 4) Running container push (PNG image + >2 MiB large payload over X-Pios-Import-Proof) + pull + list + remove.
  const pushedPng = ok(await call({ kind: "desktop.files.push", name: "chart.png", dataBase64: PNG_1X1_B64 }));
  assert.equal(pushedPng.location, "desktop");
  assert(execCalls.some(c => c.args.includes("-i") && c.args.includes("chart.png")));

  const largeBuf = Buffer.alloc(2_200_000, 0x5a);
  const pushedLarge = ok(await call({ kind: "desktop.files.push", name: "large.bin", dataBase64: largeBuf.toString("base64") }));
  assert.equal(pushedLarge.location, "desktop");
  assert.equal(pushedLarge.sizeBytes, largeBuf.byteLength);
  assert.equal(containerFiles.get("large.bin")?.bytes.byteLength, largeBuf.byteLength);
  ok(await call({ kind: "desktop.files.remove", name: "large.bin" }));

  const pulledPng = ok(await call({ kind: "desktop.files.pull", name: "chart.png" }));
  assert.equal(pulledPng.mediaType, "image/png");
  assert.equal(pulledPng.isText, false);
  assert.equal(pulledPng.dataBase64, PNG_1X1_B64);
  assert.equal(pulledPng.imageDataUrl, `data:image/png;base64,${PNG_1X1_B64}`);

  const desktopMd = "# 来自助理电脑的产出\n完成整理。";
  containerFiles.set("from-desktop.md", { bytes: Buffer.from(desktopMd, "utf8"), mtimeSec: 1_765_000_000 });
  const runningList = ok(await call({ kind: "desktop.files.list" }));
  assert.equal(runningList.running, true);
  assert.deepEqual(runningList.files.map(x => [x.name, x.location]), [
    ["chart.png", "desktop"], ["from-desktop.md", "desktop"], ["staged.txt", "desktop"],
  ]);

  const pulledMd = ok(await call({ kind: "desktop.files.pull", name: "from-desktop.md" }));
  assert.equal(pulledMd.mediaType, "text/markdown");
  assert.equal(pulledMd.isText, true);
  assert.equal(pulledMd.content, desktopMd);

  // Remove removes from both container and staged dir; removing again yields not_found.
  assert.deepEqual(ok(await call({ kind: "desktop.files.remove", name: "staged.txt" })), { name: "staged.txt", removed: true });
  assert(!containerFiles.has("staged.txt"));
  assert.deepEqual(await call({ kind: "desktop.files.remove", name: "staged.txt" }), { ok: false, code: "not_found" });

  // Stop desktop -> staged list is empty because live-pushed and synced files are not kept staged to resurrect later.
  ok(await call({ kind: "desktop.stop" }));
  const afterStop = ok(await call({ kind: "desktop.files.list" }));
  assert.equal(afterStop.running, false);
  assert.deepEqual(afterStop.files.map(x => x.name), []);
});

test("内置浏览器实时 CDP 截图：CDP 仅对非验证页抓图；browser.frame 仅在 agent_active 返回且绝不落库或进事件流", async t => {
  // Part A: Real CDP protocol Page.captureScreenshot + challenge suppression.
  const fCdp = fixture(t);
  const peerSrc = readFileSync(join(repo, "test/fixtures/cdp-peer.mjs"), "utf8");
  const patchedPeer = peerSrc.replace(
    '    case "Browser.close":',
    `    case "Page.captureScreenshot":
      audit("Page.captureScreenshot", { format: params.format, quality: params.quality });
      return reply({ data: ${JSON.stringify(JPEG_FRAME_1)} });
    case "Browser.close":`,
  );
  const script = join(fCdp.testBase, "cdp-shot.mjs");
  writeFileSync(script, patchedPeer, { mode: 0o600 });
  const dataDir = join(fCdp.testBase, "browser");
  mkdirSync(dataDir, { mode: 0o700 });
  const abort = new AbortController();
  const cdpPort = createCdpBrowserEngine({ testBase: fCdp.testBase, script }).launch({
    dataDir, fixedProxy: null, signal: abort.signal, offline: true,
  });
  t.after(async () => { await cdpPort.close(); });

  const normalFrame = await cdpPort.perform({ kind: "open", url: "http://127.0.0.1:32209/plain" }, null, abort.signal);
  assert.equal(normalFrame.screenshotBase64, JPEG_FRAME_1);
  const loginFrame = await cdpPort.perform({ kind: "open", url: "http://127.0.0.1:32209/login" }, null, abort.signal);
  assert.equal(loginFrame.screenshotBase64, undefined, "must never capture screenshot on login/password page");
  const cdpLog = readFileSync(join(dataDir, "fixture.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l) as { kind: string; format?: string; quality?: number });
  const shotCalls = cdpLog.filter(e => e.kind === "Page.captureScreenshot");
  assert.equal(shotCalls.length, 1);
  assert.equal(shotCalls[0]?.format, "jpeg");
  assert.equal(shotCalls[0]?.quality, 68);
  await cdpPort.close();

  // Part B: Full host IPC browser.frame lifecycle (agent_active -> takeover -> release -> challenge -> closed).
  let mode: "normal" | "captcha" = "normal";
  let shotSeq = 0;
  let resumeStep: (() => void) | undefined;
  const stepGate = new Promise<void>(resolve => { resumeStep = resolve; });
  const engine: BrowserEngine = {
    available: () => true,
    launch: () => ({
      async perform(action) {
        if (action.kind === "open" && mode === "captcha") {
          return {
            url: "http://127.0.0.1:18080/verify", title: "人机验证", revision: "rev-captcha",
            challenge: "captcha", screenshotIndex: ++shotSeq, screenshotBase64: JPEG_FRAME_2,
            elements: [],
          } satisfies BrowserFrame;
        }
        return {
          url: "http://127.0.0.1:18080/board", title: "普通页面", revision: "rev-" + (++shotSeq),
          screenshotIndex: shotSeq, screenshotBase64: shotSeq === 1 ? JPEG_FRAME_1 : JPEG_FRAME_2,
          elements: [{ ref: "btn-1", role: "button", label: "继续" }],
        } satisfies BrowserFrame;
      },
      async handToOwner() {},
      async returnToAgent() {
        return {
          url: "http://127.0.0.1:18080/board", title: "交回页面", revision: "rev-" + (++shotSeq),
          screenshotIndex: shotSeq, screenshotBase64: JPEG_FRAME_2,
          elements: [{ ref: "btn-1", role: "button", label: "继续" }],
        } satisfies BrowserFrame;
      },
      async close() {},
    }),
  };

  let resumed = false;
  const h = await connected(t, {
    capabilities: ["browser.open"],
    worker(goal, _model, res, results) {
      if (results.length === 0) {
        callTool(res, "browser.open", { url: "http://127.0.0.1:18080/board" }, "open-1");
        return true;
      }
      if (results.length === 1) {
        assert(!resumed);
        resumed = true;
        void stepGate.then(() => {
          callTool(res, "browser.open", { url: "http://127.0.0.1:18080/verify" }, "open-2");
        });
        return true;
      }
      callTool(res, "artifact.submit", { artifact: artifact(goal + "-done") }, "commit");
      return true;
    },
  }, { browser: engine });

  const pol = ok(await h.call({ kind: "tools.policy.get" }));
  ok(await h.call({ kind: "tools.policy.set", expectedRev: pol.rev, patch: { builtinBrowser: true } }));

  await h.post("浏览器实时画面");
  const openCard = await h.card("浏览器实时画面");
  await h.approve(openCard);

  const activeScene = await poll(async () =>
    ok(await h.call({ kind: "scene.list" })).scenes.find(s => s.browser?.state === "agent_active" && s.screenshotIndex === 1));
  const target = { runId: activeScene.runId, missionId: activeScene.missionId, expectedEpoch: activeScene.missionEpoch };

  // 1) agent_active -> returns live JPEG frame in memory.
  const live1 = ok(await h.call({ kind: "browser.frame", ...target }));
  assert.deepEqual(live1, { screenshotIndex: 1, mediaType: "image/jpeg", dataBase64: JPEG_FRAME_1 });

  // Wrong mission / epoch rejected with conflict.
  assert.deepEqual(await h.call({ kind: "browser.frame", ...target, expectedEpoch: target.expectedEpoch + 1 }),
    { ok: false, code: "conflict" });

  // Screenshot bytes must NEVER leak into events.after, stream.after, or scene.list.
  const eventsDump = JSON.stringify(ok(await h.call({ kind: "events.after", cursor: 0, limit: 200 })));
  const streamDump = JSON.stringify(ok(await h.call({ kind: "stream.after", cursor: 0, limit: 200 })));
  const scenesDump = JSON.stringify(ok(await h.call({ kind: "scene.list" })));
  assert(!eventsDump.includes(JPEG_FRAME_1), "screenshot must not appear in events.after");
  assert(!streamDump.includes(JPEG_FRAME_1), "screenshot must not appear in stream.after");
  assert(!scenesDump.includes(JPEG_FRAME_1), "screenshot must not appear in scene.list");

  // 2) browser.takeover -> frame immediately cleared to null.
  ok(await h.call({ kind: "browser.takeover", ...target }));
  assert.equal(ok(await h.call({ kind: "browser.frame", ...target })), null);

  // 3) browser.release -> returns fresh frame in agent_active.
  ok(await h.call({ kind: "browser.release", ...target }));
  const live2 = ok(await h.call({ kind: "browser.frame", ...target }));
  assert.deepEqual(live2, { screenshotIndex: 2, mediaType: "image/jpeg", dataBase64: JPEG_FRAME_2 });

  // 4) Hitting captcha challenge -> immediately cleared to null.
  mode = "captcha";
  resumeStep!();
  const secondCard = await h.card("浏览器实时画面");
  await h.approve(secondCard);
  await poll(async () =>
    ok(await h.call({ kind: "scene.list" })).scenes.find(s => s.runId === target.runId && s.browser?.state === "takeover_requested"));
  assert.equal(ok(await h.call({ kind: "browser.frame", ...target })), null);

  // 5) Closing via takeover -> release -> finish clears frame permanently.
  ok(await h.call({ kind: "browser.takeover", ...target }));
  ok(await h.call({ kind: "browser.release", ...target }));
  await h.done("浏览器实时画面");
  assert.equal(ok(await h.call({ kind: "browser.frame", ...target })), null);
});

test("聊天审批结算实时广播：chat.approval.respond 批准与拒绝均向 stream.after 推送结算帧", async t => {
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);
  const workDir = join(f.testBase, "approval-ws");
  mkdirSync(workDir, { recursive: true });
  writeFileSync(join(workDir, "note.txt"), "初始内容\n");

  let mode: "approve" | "deny" = "approve";
  let turn = 0;
  const mock = await server(t, (_body, res) => {
    turn++;
    if (mode === "approve") {
      if (turn === 1) { callTool(res, "pi.write", { path: "a.txt", content: "ok\n" }, "apr1"); return; }
      chatReply(res, "批准完成");
      return;
    }
    if (turn === 1) {
      callTool(res, "pi.edit", { path: "note.txt", edits: [{ oldText: "初始内容", newText: "改动" }] }, "apr2");
      return;
    }
    chatReply(res, "拒绝完成");
  });

  const host = await startHost(f);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "workspace.dir.set", path: workDir }));
  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key" }));
  ok(await call({ kind: "company.initialize", setup: {
    executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }],
  } }));

  // Case 1: approved -> emits chat.approval frame with text === "approved".
  mode = "approve"; turn = 0;
  const m1 = ok(await call({ kind: "message.submit", message: { clientId: "m-apr-1", chatLane: "brain", content: "写文件" } }));
  const card1 = await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(c => c.state === "pending"));
  const beforeApprove = ok(await call({ kind: "stream.after", cursor: 0, limit: 500 }));
  assert(beforeApprove.frames.some(fr => fr.kind === "chat.approval" && fr.approvalId === card1.id && fr.text === "pending"));

  ok(await call({ kind: "chat.approval.respond", id: card1.id, decision: "approved" }));
  const afterApprove = ok(await call({ kind: "stream.after", cursor: beforeApprove.nextCursor, limit: 200 }));
  assert(afterApprove.frames.some(fr => fr.kind === "chat.approval" && fr.approvalId === card1.id && fr.text === "approved"),
    "respond(approved) must immediately broadcast settled chat.approval frame");
  await poll(async () => ok(await call({ kind: "message.result", messageId: m1.id })).outputs[0]);

  // Case 2: denied -> emits chat.approval frame with text === "denied".
  mode = "deny"; turn = 0;
  const m2 = ok(await call({ kind: "message.submit", message: { clientId: "m-apr-2", chatLane: "brain", content: "改文件" } }));
  const card2 = await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(c => c.state === "pending"));
  const beforeDeny = ok(await call({ kind: "stream.after", cursor: 0, limit: 500 }));
  assert(beforeDeny.frames.some(fr => fr.kind === "chat.approval" && fr.approvalId === card2.id && fr.text === "pending"));

  ok(await call({ kind: "chat.approval.respond", id: card2.id, decision: "denied" }));
  const afterDeny = ok(await call({ kind: "stream.after", cursor: beforeDeny.nextCursor, limit: 200 }));
  assert(afterDeny.frames.some(fr => fr.kind === "chat.approval" && fr.approvalId === card2.id && fr.text === "denied"),
    "respond(denied) must immediately broadcast settled chat.approval frame");
  await poll(async () => ok(await call({ kind: "message.result", messageId: m2.id })).outputs[0]);
});

test("业务半包接收超时明确返回 408 并关闭连接", { timeout: 25_000 }, async t => {
  const host = await startHost(fixture(t));
  t.after(() => host.close());
  const { commandProof } = await import("../packages/platform/src/business.ts");
  const boot = host.bootstrap, nonce = randomBytes(32).toString("hex"), stamp = String(Date.now());
  const origin = product.desktopOrigin, body = Buffer.from("{}");
  await new Promise<void>((resolve, reject) => {
    const req = request({ host: product.host, port: boot.port, path: BUSINESS_PATH, method: "POST", agent: false,
      signal: AbortSignal.timeout(22000), headers: { Origin: origin, "Content-Type": "application/json", "Content-Length": 2,
        Authorization: "Pios-HMAC " + commandProof(boot, "command", origin, nonce, stamp, body),
        "X-Pios-Challenge": nonce, "X-Pios-Time": stamp } }, res => {
      let data = "";
      res.on("data", chunk => { data += chunk; });
      res.once("error", reject).once("end", () => {
        try {
          assert.equal(res.statusCode, 408);
          assert.equal(res.headers.connection, "close");
          assert.deepEqual(JSON.parse(data), { ok: false, code: "ipc_timeout" });
          resolve();
        } catch (error) { reject(error); }
      });
    });
    req.once("error", reject).write("{");
  });
});
