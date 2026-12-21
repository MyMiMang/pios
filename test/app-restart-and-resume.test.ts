import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { openCompanyWithWriter } from "@pios/company";
import { PRODUCT_MANIFEST as product, type CompanyId, type MessageId, type Run } from "@pios/contracts";
import { acquireWriter, commandClient, runtimeFiles, toolFiles } from "@pios/platform";
import { createRuntime, type RunContext } from "@pios/runtime";
import { createPiSessionStore, createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { createToolKit } from "../packages/tools/src/index.ts";
import {
  APP_RESTART_TICKET_FILE, APP_RESTART_TOOL_NAME, createAppRestartService, RELAUNCH_MACOS_SCRIPT,
  resolveTargetMacApp, validateMacAppBundle, type AppRestartPlan,
} from "../apps/desktop/app-restart.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import type { ChatSettledEvent } from "../apps/desktop/orchestrator.ts";
import { first, profile } from "./company-support.ts";
import { api, chatReply, ok, selection, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

function createFakeMacApp(dir: string, versionTag: string, options?: { bundleId?: string; omitSidecar?: boolean }): string {
  const appDir = join(dir, "PiOS.app");
  mkdirSync(join(appDir, "Contents", "MacOS"), { recursive: true });
  mkdirSync(join(appDir, "Contents", "Resources", "runtime", "apps", "desktop"), { recursive: true });
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>${product.desktopBin}</string>
  <key>CFBundleIdentifier</key><string>${options?.bundleId ?? product.bundleId}</string>
</dict></plist>\n`;
  writeFileSync(join(appDir, "Contents", "Info.plist"), plist);
  const binPath = join(appDir, "Contents", "MacOS", product.desktopBin);
  writeFileSync(binPath, `#!/bin/sh\necho ${versionTag}\n`);
  chmodSync(binPath, 0o755);
  writeFileSync(join(appDir, "Contents", "Resources", "runtime", "node"), "#!/bin/sh\n");
  chmodSync(join(appDir, "Contents", "Resources", "runtime", "node"), 0o755);
  if (!options?.omitSidecar) {
    writeFileSync(join(appDir, "Contents", "Resources", "runtime", "apps", "desktop", "sidecar.ts"), `// ${versionTag}\n`);
  }
  writeFileSync(join(appDir, "Contents", "Resources", "version.txt"), versionTag);
  return appDir;
}

function makeChatCtx(companyId: CompanyId, run: Run, role: ReturnType<ReturnType<typeof openCompanyWithWriter>["getRoleVersion"]>,
  signal: AbortSignal): RunContext {
  return {
    runId: run.id,
    execSessionId: run.execSessionId,
    instanceId: "inst_test",
    companyId,
    roleId: run.roleId,
    roleVersionId: run.roleVersionId,
    role,
    target: run.target,
    targetRev: run.targetRev,
    missionId: run.missionId,
    missionEpoch: run.missionEpoch,
    attempt: run.attempt,
    depth: 0,
    oneShot: false,
    modelRoute: {
      selected: run.modelSnapshot,
      sent: run.modelSnapshot,
      transport: "direct_api",
      providerReportedModel: run.modelSnapshot.model,
      fast: { requested: run.modelSnapshot.fast, dispatched: false, observed: "standard" },
      accountScope: "loop:main" as RunContext["modelRoute"]["accountScope"],
      accountGeneration: 1,
      endpointRef: "ep_test" as RunContext["modelRoute"]["endpointRef"],
    },
    accountGeneration: 1,
    toolWhitelist: [APP_RESTART_TOOL_NAME],
    workspaceRoot: "/tmp",
    abortSignal: signal,
  };
}

test("PiOS.app 包体安全校验与目标应用定位：放行合法无软链包，拒绝软链/错包ID/缺侧车/运行目录内路径", async t => {
  const f = fixture(t);
  const root = join(f.testBase, "bundle-check");
  const writerRoot = f.env.PIOS_DATA_DIR!;
  mkdirSync(join(root, "good"), { recursive: true });
  mkdirSync(join(root, "symlinked"), { recursive: true });
  mkdirSync(join(root, "foreign"), { recursive: true });
  mkdirSync(join(root, "incomplete"), { recursive: true });
  mkdirSync(writerRoot, { recursive: true });

  const goodApp = createFakeMacApp(join(root, "good"), "v2");
  const validated = validateMacAppBundle(goodApp, writerRoot);
  assert.equal(validated, realpathSync.native(goodApp));

  const execInside = join(goodApp, "Contents", "Resources", "runtime", "node");
  assert.equal(resolveTargetMacApp(execInside, ""), realpathSync.native(goodApp));
  assert.equal(resolveTargetMacApp("/usr/local/bin/node", goodApp), realpathSync.native(goodApp));
  assert.equal(resolveTargetMacApp("/usr/local/bin/node", ""), null);

  const symApp = createFakeMacApp(join(root, "symlinked"), "v-sym");
  symlinkSync("/etc/hosts", join(symApp, "Contents", "Resources", "escape-link"));
  assert.throws(() => validateMacAppBundle(symApp, writerRoot), /bundle_contains_symlink/);

  const foreignApp = createFakeMacApp(join(root, "foreign"), "v-foreign", { bundleId: "com.evil.other" });
  assert.throws(() => validateMacAppBundle(foreignApp, writerRoot), /invalid_pios_bundle/);

  const incompleteApp = createFakeMacApp(join(root, "incomplete"), "v-half", { omitSidecar: true });
  assert.throws(() => validateMacAppBundle(incompleteApp, writerRoot), /invalid_pios_bundle/);

  const insideWriter = createFakeMacApp(writerRoot, "v-runtime");
  assert.throws(() => validateMacAppBundle(insideWriter, writerRoot), /bundle_protected_path/);
});

test("pi.app.restart 权限门禁、进行中任务防护、失败清理与本轮落盘后触发无缝重启", async t => {
  const f = fixture(t);
  const writer = acquireWriter(f);
  const store = openCompanyWithWriter(writer);
  t.after(() => store.close());

  const runtime = createRuntime(store.instanceId, runtimeFiles(writer));
  t.after(() => runtime.close());
  const kit = createToolKit(toolFiles(writer), store, {});
  const sessions = createPiSessionStore(writer);
  const workspace = createPiWorkspaceConfig(writer);
  const learning = createLearning(store);
  const approvals = createChatApprovals(store, () => {});

  const ch = await runtime.change({ kind: "channel.put", channel: api("http://127.0.0.1:9"), expectedRevision: 0 });
  await runtime.change({
    kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "k",
  });
  store.initializeCompany({ executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }] });

  const appRoot = join(f.testBase, "apps");
  const buildRoot = join(f.testBase, "build");
  mkdirSync(appRoot, { recursive: true });
  mkdirSync(buildRoot, { recursive: true });
  const installedApp = createFakeMacApp(appRoot, "v1");
  const freshBuildApp = createFakeMacApp(buildRoot, "v2");
  const execInside = join(installedApp, "Contents", "Resources", "runtime", "node");

  const settledListeners = new Map<MessageId, (ev: ChatSettledEvent) => void>();
  const launchedPlans: AppRestartPlan[] = [];
  let clock = 1_766_000_000_000;

  const service = createAppRestartService(writer, store, {
    sessions,
    submitMessage: input => store.acceptMessage(input).message,
    onChatSettled: (id, fn) => {
      settledListeners.set(id, fn);
      return () => { settledListeners.delete(id); };
    },
    platform: "darwin",
    execPath: execInside,
    appPid: 41001,
    sidecarPid: 41002,
    graceMs: 15,
    now: () => clock,
    stager: async (src, dst) => { cpSync(src, dst, { recursive: true }); },
    launcher: plan => { launchedPlans.push(plan); },
  });
  t.after(() => service.close());

  const chatTools = createChatTools(writer.root, store, workspace, approvals, learning, {}, kit.imports,
    undefined, undefined, undefined, service);
  assert.ok(chatTools.chatDefinitionsFor(store.toolsPolicy()).some(d => d.name === APP_RESTART_TOOL_NAME));

  const companyId = store.getCompany().id;
  // 1) Ephemeral message MUST be denied
  const eph = store.acceptMessage({ clientId: "eph-1", content: "临时问一句", ephemeral: true });
  assert.ok(eph.queued);
  const ephRun = store.dispatchRun(eph.queued.id);
  const execRole = store.getRoleVersion(ephRun.roleVersionId);
  const ephRes = await chatTools.invokeChatTool(
    makeChatCtx(companyId, ephRun, execRole, new AbortController().signal),
    ephRun, APP_RESTART_TOOL_NAME, { reason: "测试临时对话拒绝" }, null,
  );
  assert.deepEqual(ephRes.value, { ok: false, denied: true, reason: "ephemeral_not_supported" });
  store.finishRun(ephRun.id);

  // 2) Standard mode (fullAccess=false) requires approval; denying leaves no ticket or stage dir
  const mStd = store.acceptMessage({ clientId: "std-1", content: "升级并重启" });
  assert.ok(mStd.queued);
  const runStd = store.dispatchRun(mStd.queued.id);
  const pendingPromise = chatTools.invokeChatTool(
    makeChatCtx(companyId, runStd, execRole, new AbortController().signal),
    runStd, APP_RESTART_TOOL_NAME, { reason: "切换新版", bundlePath: freshBuildApp, resumePrompt: "继续核验" }, null,
  );
  const card = await poll(async () => approvals.list().find(c => c.state === "pending" && c.tool === APP_RESTART_TOOL_NAME));
  assert.ok(card);
  approvals.respond(card.id, "denied");
  const deniedRes = await pendingPromise;
  assert.deepEqual(deniedRes.value, { ok: false, denied: true, reason: "owner_denied" });
  assert.equal(existsSync(join(writer.root, APP_RESTART_TICKET_FILE)), false);
  store.finishRun(runStd.id);

  // 3) FullAccess=true auto-approves, stages bundle, writes 0600 ticket, and cleans up if turn settles as error
  store.setFullAccess(store.fullAccessState().rev, true);
  const mAbort = store.acceptMessage({ clientId: "abort-1", content: "升级但中断" });
  assert.ok(mAbort.queued);
  const runAbort = store.dispatchRun(mAbort.queued.id);
  const abortRes = await chatTools.invokeChatTool(
    makeChatCtx(companyId, runAbort, execRole, new AbortController().signal),
    runAbort, APP_RESTART_TOOL_NAME, { reason: "测试中断清理", bundlePath: freshBuildApp, resumePrompt: "不应保留" }, null,
  );
  assert.equal((abortRes.value as Record<string, unknown>).ok, true);
  const ticketPath = join(writer.root, APP_RESTART_TICKET_FILE);
  assert.equal(existsSync(ticketPath), true);
  assert.equal(lstatSync(ticketPath).mode & 0o777, 0o600);

  // Duplicate call while scheduled must be rejected
  const dupRes = await chatTools.invokeChatTool(
    makeChatCtx(companyId, runAbort, execRole, new AbortController().signal),
    runAbort, APP_RESTART_TOOL_NAME, { reason: "重复排期" }, null,
  );
  assert.deepEqual(dupRes.value, { ok: false, denied: true, reason: "restart_already_scheduled" });

  // Turn fails -> staged bundle & ticket cleaned up, launcher never fired
  settledListeners.get(mAbort.message.id)?.({ messageId: mAbort.message.id, status: "error", text: null, error: "aborted" });
  assert.equal(existsSync(ticketPath), false);
  assert.equal(launchedPlans.length, 0);
  store.finishRun(runAbort.id);

  // 4) FullAccess=true happy path: turn settles "ok" -> detached relauncher fired with staged path + PIDs, ticket preserved
  const mOk = store.acceptMessage({ clientId: "ok-1", content: "换新版并自动续跑" });
  assert.ok(mOk.queued);
  const runOk = store.dispatchRun(mOk.queued.id);
  const okRes = await chatTools.invokeChatTool(
    makeChatCtx(companyId, runOk, execRole, new AbortController().signal),
    runOk, APP_RESTART_TOOL_NAME, { reason: "替换为刚编好的新版 PiOS", bundlePath: freshBuildApp, resumePrompt: "确认新版并汇报" }, null,
  );
  assert.equal((okRes.value as Record<string, unknown>).scheduled, true);
  assert.equal((okRes.value as Record<string, unknown>).mode, "swap_and_relaunch");
  assert.equal(launchedPlans.length, 0, "Must wait until chat turn settles cleanly before quitting");

  store.finishRun(runOk.id);
  settledListeners.get(mOk.message.id)?.({ messageId: mOk.message.id, status: "ok", text: "正在无缝重启并续跑", error: null });

  const plan = await poll(async () => launchedPlans[0]);
  assert.ok(plan);
  assert.equal(plan.appPid, 41001);
  assert.equal(plan.sidecarPid, 41002);
  assert.equal(plan.targetApp, realpathSync.native(installedApp));
  assert.ok(plan.stagePath && existsSync(plan.stagePath));
  assert.equal(plan.autoResume, true);

  // Closing host AFTER relauncher spawned MUST preserve ticket & staged bundle for the next boot!
  service.close();
  assert.equal(existsSync(ticketPath), true);
  assert.equal(existsSync(plan.stagePath!), true);

  // 5) Active in-flight mission blocks restart
  const head = profile("研发组长", selection());
  const openRun = store.dispatchRun(store.acceptMessage({ clientId: "m-open", content: "开个项目" }).queued!.id);
  const opened = store.openMission(openRun.id, {
    title: "并行项目", goal: "测试进行中任务", hardConstraints: ["无"],
    acceptance: [{ id: "a1", requirement: "完成", check: "检查" }],
    assignments: [{
      department: { name: "研发组", charter: "交付", kind: "project", head },
      task: { title: "实现", instructions: "开发", criteriaIds: ["a1"] },
    }],
  });
  const deptTask = first(store.getMissionTree(opened.id).tasks);
  store.queueRun({ kind: "task", taskId: deptTask.id, expectedRev: deptTask.rev, expectedEpoch: 1 });

  const guardService = createAppRestartService(writer, store, {
    sessions,
    submitMessage: input => store.acceptMessage(input).message,
    onChatSettled: () => () => {},
    platform: "darwin",
    execPath: execInside,
    launcher: () => {},
  });
  t.after(() => guardService.close());
  const mBlocked = store.acceptMessage({ clientId: "blk-1", content: "现在重启" });
  const runBlocked = store.dispatchRun(mBlocked.queued!.id);
  const blockedRes = await guardService.invokeTool(
    makeChatCtx(companyId, runBlocked, execRole, new AbortController().signal),
    runBlocked, { reason: "测试进行中拦截" }, async () => true,
  );
  assert.deepEqual(blockedRes.value, { ok: false, denied: true, reason: "active_missions_running" });
  clock += 1000;
});

test("跨启动端到端真实自动续跑：新实例启动自动切回原话题续跑一次，再次重启绝不死循环", async t => {
  const f = fixture(t);
  const receivedPrompts: string[] = [];
  const mock = await server(t, (body, res) => {
    const raw = JSON.stringify(body);
    receivedPrompts.push(raw);
    if (raw.includes("系统自动续跑")) {
      chatReply(res, "重启后已自动回到原话题并完成续跑汇报！");
      return;
    }
    chatReply(res, "第一轮正常回复");
  });

  // Boot 1: initialize company, chat on segment A, then switch away to segment B and persist resume ticket for segment A
  const host1 = await startHost(f);
  let closed1 = false;
  t.after(async () => { if (!closed1) await host1.close(); });
  const call1 = commandClient(host1.bootstrap);

  const ch = ok(await call1({ kind: "channel.put", channel: api(mock.url), expectedRevision: 0 }));
  ok(await call1({
    kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key",
  }));
  ok(await call1({
    kind: "company.initialize",
    setup: { executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }] },
  }));

  const m1 = ok(await call1({ kind: "message.submit", message: { clientId: "boot1-msg", content: "先聊第一句" } }));
  const r1 = await poll(async () => ok(await call1({ kind: "message.result", messageId: m1.id })).outputs[0]);
  assert.equal(r1.text, "第一轮正常回复");
  const snap1 = ok(await call1({ kind: "console.snapshot" }));
  const segA = snap1.company.segmentId;

  // Turn page to segment B to prove restart resume restores exact original segment A
  const segB = ok(await call1({ kind: "segment.turn" }));
  assert.notEqual(segB, segA);

  await host1.close();
  closed1 = true;

  // Write valid one-shot resume ticket referencing boot1's bootId and segment A
  const dataDir = f.env.PIOS_DATA_DIR!;
  const ticketPath = join(dataDir, APP_RESTART_TICKET_FILE);
  writeFileSync(ticketPath, JSON.stringify({
    version: 1,
    id: "a1b2c3d4e5f60718293a4b5c",
    segmentId: segA,
    reason: "替换为刚编好的新版 PiOS",
    resumePrompt: "核验新版生效并把结果同步给我",
    previousBootId: host1.bootstrap.identity.bootId,
    swappedBundle: true,
    createdAt: Date.now(),
    expiresAt: Date.now() + 10 * 60_000,
  }, null, 2), { mode: 0o600 });

  // Boot 2: starts up, auto-consumes ticket once, switches back to segA, and runs assistant reply automatically!
  const host2 = await startHost(f);
  let closed2 = false;
  t.after(async () => { if (!closed2) await host2.close(); });
  const call2 = commandClient(host2.bootstrap);

  const resumedReply = await poll(async () => {
    const snap = ok(await call2({ kind: "console.snapshot" }));
    return snap.replies.find(o => o.text.includes("重启后已自动回到原话题并完成续跑汇报"));
  }, 5000);
  assert.ok(resumedReply);

  const snap2 = ok(await call2({ kind: "console.snapshot" }));
  assert.equal(snap2.company.segmentId, segA, "Must automatically restore original conversation topic");
  assert.equal(existsSync(ticketPath), false, "Resume ticket must be deleted one-shot to prevent restart loops");
  assert.ok(snap2.messages.some(m => m.content.includes("[系统自动续跑]") && m.content.includes("核验新版生效")));

  const msgCountAfterBoot2 = snap2.messages.length;
  await host2.close();
  closed2 = true;

  // Boot 3: expired ticket must be discarded without submitting any message
  writeFileSync(ticketPath, JSON.stringify({
    version: 1,
    id: "ffffffffffffffff11111111",
    segmentId: segA,
    reason: "过期票据",
    resumePrompt: "绝不应触发",
    previousBootId: host2.bootstrap.identity.bootId,
    swappedBundle: false,
    createdAt: Date.now() - 3600_000,
    expiresAt: Date.now() - 1000,
  }), { mode: 0o600 });

  const host3 = await startHost(f);
  t.after(async () => { await host3.close(); });
  const call3 = commandClient(host3.bootstrap);
  await poll(async () => (!existsSync(ticketPath) ? true : undefined), 3000);
  const snap3 = ok(await call3({ kind: "console.snapshot" }));
  assert.equal(snap3.messages.length, msgCountAfterBoot2, "Expired ticket must never submit a duplicate turn");
});

test("macOS 独立脱离重启脚本实测：杀旧进程、等待侧车退出、原子替换 .app 并调用重开", async t => {
  if (process.platform === "win32") return;
  const f = fixture(t);
  const sandbox = join(f.testBase, "relaunch-sandbox");
  mkdirSync(sandbox, { recursive: true });

  const targetDir = join(sandbox, "Applications");
  mkdirSync(targetDir, { recursive: true });
  const targetApp = createFakeMacApp(targetDir, "v1-old");
  const stageDir = join(sandbox, "src-stage");
  mkdirSync(stageDir, { recursive: true });
  const builtV2 = createFakeMacApp(stageDir, "v2-new");
  const stageApp = join(targetDir, ".PiOS.app.pios-stage-test");
  cpSync(builtV2, stageApp, { recursive: true });

  const openLog = join(sandbox, "open-invocations.txt");
  const fakeOpen = join(sandbox, "fake-open.sh");
  writeFileSync(fakeOpen, `#!/bin/sh\necho "$@" >> "${openLog}"\n`);
  chmodSync(fakeOpen, 0o755);

  // Spawn two real dummy child processes simulating pios-desktop + node sidecar
  const fakeAppProc = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
  const fakeSidecarProc = spawn("/bin/sleep", ["1"], { stdio: "ignore" });
  t.after(() => {
    try { fakeAppProc.kill("SIGKILL"); } catch { /* already exited */ }
    try { fakeSidecarProc.kill("SIGKILL"); } catch { /* already exited */ }
  });
  assert.ok(fakeAppProc.pid && fakeSidecarProc.pid);

  const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolvePromise, rejectPromise) => {
    const runner = spawn("/bin/sh", [
      "-c", RELAUNCH_MACOS_SCRIPT, "pios-relauncher",
      String(fakeAppProc.pid), String(fakeSidecarProc.pid), targetApp, stageApp, fakeOpen,
    ], { stdio: ["ignore", "pipe", "pipe"] });
    let errText = "";
    runner.stderr?.on("data", chunk => { errText += String(chunk); });
    const timer = setTimeout(() => { runner.kill("SIGKILL"); rejectPromise(new Error("relaunch script timeout")); }, 15_000);
    runner.once("error", err => { clearTimeout(timer); rejectPromise(err); });
    runner.once("close", exitCode => { clearTimeout(timer); resolvePromise({ code: exitCode, stderr: errText }); });
  });
  assert.equal(code, 0, stderr);

  // Verify old process exited, bundle was atomically replaced with v2, stage dir gone, and open was invoked!
  assert.equal(existsSync(stageApp), false);
  assert.equal(readFileSync(join(targetApp, "Contents", "Resources", "version.txt"), "utf8"), "v2-new");
  const openInvoked = readFileSync(openLog, "utf8").trim();
  assert.equal(openInvoked, `-a ${targetApp}`);
});

test("前端 SSR：ChatApprovalInline 清晰展示 pi.app.restart 重启续跑确认卡中文标题", async t => {
  const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
  const virtualId = "/@app-restart-ui-harness.tsx";
  const harnessSource = `
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { ChatApprovalInline } from "/src/components/ChatApprovalInline.tsx";
    export const renderApproval = (props) => renderToStaticMarkup(createElement(ChatApprovalInline, props));
  `;
  const vite = await createServer({
    root: consoleRoot,
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "app-restart-ui-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  t.after(async () => { await vite.close(); });

  const mod = (await vite.ssrLoadModule(virtualId)) as { renderApproval: (props: Record<string, unknown>) => string };
  const html = mod.renderApproval({
    approvals: [{
      id: "chat_apr_restart_1",
      runId: "run_1",
      tool: APP_RESTART_TOOL_NAME,
      summary: "原子替换为新版 PiOS 并重启：更新主程序",
      parameters: { mode: "swap_and_relaunch", targetApp: "/Applications/PiOS.app", autoResume: "true" },
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      state: "pending",
    }],
    busyId: null,
    onRespond: async () => true,
  });
  assert.match(html, /重启并续跑 PiOS 应用/);
  assert.match(html, /原子替换为新版 PiOS 并重启/);
});

test("sidecar 收到 SIGTERM 时优雅走完 session.close 并释放独占写锁", async t => {
  if (process.platform === "win32") return;
  const f = fixture(t);
  const isoHome = join(realpathSync.native(f.testBase), "iso-home");
  mkdirSync(isoHome, { mode: 0o700 });
  const sidecarEntry = fileURLToPath(new URL("../apps/desktop/sidecar.ts", import.meta.url));
  const nonce = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
  const child = spawn(process.execPath, [sidecarEntry], {
    env: {
      HOME: isoHome, TMPDIR: isoHome, TMP: isoHome, TEMP: isoHome,
      XDG_DATA_HOME: isoHome, XDG_CONFIG_HOME: isoHome, XDG_CACHE_HOME: isoHome, XDG_STATE_HOME: isoHome,
      PIOS_OFFLINE: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => {
    try { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); } catch { /* ignore */ }
  });

  let stdout = "";
  const ready = new Promise<void>((resolveReady, rejectReady) => {
    const timer = setTimeout(() => rejectReady(new Error("sidecar handshake timeout")), 15_000);
    child.stdout?.on("data", chunk => {
      stdout += String(chunk);
      if (stdout.includes("\n")) { clearTimeout(timer); resolveReady(); }
    });
    child.once("exit", code => { clearTimeout(timer); rejectReady(new Error(`sidecar exited early: ${code}`)); });
  });
  child.stdin?.write(`${product.productId}:${product.protocolVersion}:${nonce}\n`);
  await ready;

  const dataDir = process.platform === "darwin"
    ? join(isoHome, "Library", "Application Support", product.productName)
    : join(isoHome, product.productId);
  const lockFixture = { testBase: isoHome, env: { [product.envPrefix + "DATA_DIR"]: dataDir } };
  assert.throws(() => acquireWriter(lockFixture));

  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveClosed, rejectClosed) => {
    const timer = setTimeout(() => rejectClosed(new Error("sidecar SIGTERM shutdown timeout")), 15_000);
    child.once("exit", (code, signal) => { clearTimeout(timer); resolveClosed({ code, signal }); });
  });
  child.kill("SIGTERM");
  const outcome = await closed;
  assert.equal(outcome.code, 0);
  assert.equal(outcome.signal, null);

  const reacquired = acquireWriter(lockFixture);
  reacquired.close();
});
