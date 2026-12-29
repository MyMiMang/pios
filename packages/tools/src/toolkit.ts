import { isMcpInvocation, workspaceSession, type BrowserLiveFrame, type BrowserTarget, type ModelRouteSnapshot,
  type RunId, type ToolCapabilities, type ToolPolicy } from "../../contracts/src/index.ts";
import { missingDesktop, type SelectedFile, type ToolFiles } from "../../platform/src/index.ts";
import { browsers, type BrowserEngine, type SaveBrowser } from "./browser.ts";
import { driverCall, fields, guard, safe, type Attempt, type ExecutionTool, type ToolContext } from "./core.ts";
import type { HostDriverManager } from "./cua-host.ts";
import { desktops, type DesktopEngine } from "./desktop.ts";
import { hostTools, parseDesktopInput, parseInput, type CuaDriver } from "./host-cua.ts";
import { mcpRegistry } from "./mcp-client.ts";
import { sandboxTool } from "./sandbox.ts";
import type { SandboxRunner } from "./sandbox-runner.ts";
import { skillRegistry } from "./skills.ts";
import { workspaceTools } from "./workspace.ts";

export type ToolEngines = Readonly<{
  browser?: BrowserEngine; desktop?: DesktopEngine; host?: CuaDriver; sandbox?: SandboxRunner;
}>;
export type ToolLedger = Readonly<{ toolsPolicy(): ToolPolicy; recordBrowser: SaveBrowser }>;
// A lookalike name (or a copy of an installed tool) is not a registry capability.
const registryTools = new WeakSet<object>();
export function isRegistryTool(tool: object) { return registryTools.has(tool); }
const projectOperator = (ctx: ToolContext) => (ctx.depth === 2 && ctx.role.kind === "specialist") ||
  (ctx.depth === 1 && ctx.role.kind === "head");
type Binding = {
  attempt: Attempt; jobs: Set<Promise<unknown>>; closing?: Promise<void>; sealed: boolean; abort(): void;
};

export function enabled(name: string, policy: ToolPolicy) {
  if (name.startsWith("host.")) return policy.hostControl;
  if (name.startsWith("desktop.")) return policy.assistantDesktop;
  if (name.startsWith("browser.")) return policy.builtinBrowser;
  return true;
}

/** No configuration on the model surface. Each host owns its registries; no ambient workspace discovery. */
export function createToolKit(files: ToolFiles, ledger: ToolLedger, drivers: ToolEngines = {}, driverManager?: HostDriverManager,
  options?: { legacyHostTools?: boolean; nativeHostAvailable?: () => boolean }) {
  const attempts = new Map<RunId, Binding>();
  const shots = new Map<RunId, number>();
  const capture = (id: RunId, index: number) => { if (attempts.get(id)?.sealed === false) shots.set(id, index); };
  const browser = browsers(drivers.browser, ledger.recordBrowser);
  const desktop = desktops(drivers.desktop, capture);
  const workspace = workspaceTools();
  const skills = skillRegistry(files);
  const mcp = mcpRegistry(files);
  const base = [...workspace.tools, sandboxTool(drivers.sandbox), ...browser.tools, ...desktop.tools,
    ...(options?.legacyHostTools === false ? [] : hostTools(drivers.host, capture))];

  function close(id: RunId, binding: Binding) {
    if (binding.closing) return binding.closing;
    binding.sealed = true;
    workspace.revoke(id);
    shots.delete(id);
    binding.closing = (async () => {
      // Seal before the first await. Drain real children even if the provider has already disconnected.
      const parts = await Promise.allSettled([
        (async () => browser.close(id))(), (async () => desktop.close(id))(), Promise.allSettled([...binding.jobs]),
      ]);
      guard(parts.every(x => x.status === "fulfilled"), "tool_cleanup_failed", "unavailable");
    })();
    return binding.closing;
  }
  function attach(context: ToolContext & { modelRoute: ModelRouteSnapshot }, fixedProxy: string | null) {
    const { runId, missionEpoch, missionId, abortSignal } = context;
    guard(projectOperator(context) && context.instanceId === files.instanceId &&
      missionId && missionEpoch !== null && !attempts.has(runId), "wrong_attempt");
    abortSignal.throwIfAborted();
    const session = workspaceSession(context.execSessionId, context.modelRoute.failoverFrom?.length);
    const paths = safe(() => files.bind(session, context.workspaceRoot));
    const target = Object.freeze({ runId, missionId, expectedEpoch: missionEpoch });
    function check() {
      abortSignal.throwIfAborted();
      guard(!binding.sealed && attempts.get(runId) === binding, "inactive_attempt", "conflict");
      safe(paths.check);
    }
    const attempt: Attempt = Object.freeze({ context, fixedProxy, target, paths, policy: ledger.toolsPolicy, check });
    const binding: Binding = { attempt, sealed: false, jobs: new Set(),
      abort() { void close(runId, binding).catch(() => {}); } };
    attempts.set(runId, binding);
    abortSignal.addEventListener("abort", binding.abort, { once: true });
  }
  async function finish(id: RunId) {
    const binding = attempts.get(id);
    if (!binding) return;
    try { await close(id, binding); }
    finally {
      binding.attempt.context.abortSignal.removeEventListener("abort", binding.abort);
      attempts.delete(id);
    }
  }
  function granted(ctx: ToolContext, name: string) {
    const binding = attempts.get(ctx.runId);
    guard(binding?.attempt.context === ctx && projectOperator(ctx) &&
      ctx.role.toolCaps.includes(name) && ctx.toolWhitelist.includes(name), "not_granted");
    binding.attempt.check();
    guard(enabled(name, ledger.toolsPolicy()), "tool_disabled");
    return binding;
  }
  function catalog(): ExecutionTool[] {
    const policy = ledger.toolsPolicy();
    const tools = [...base, ...mcp.tools(false)].filter(s => enabled(s.name, policy)).map<ExecutionTool>(s => ({
      name: s.name, description: s.description, inputSchema: s.inputSchema,
      ...(drivers.host?.refresh && (s.name === "host.screen" || s.name === "host.input") ? {
        preflight(ctx, values) {
          const binding = granted(ctx, s.name);
          if (s.name === "host.input") parseInput(values); else fields(values, []);
          const driver = drivers.host!;
          const release = driver.reserve?.() ?? (() => {});
          return { release, async refresh(recheck: boolean) {
            granted(ctx, s.name);
            const job = driverCall(ctx.abortSignal, signal => driver.refresh!(signal, recheck));
            binding.jobs.add(job);
            try { await job; granted(ctx, s.name); } finally { binding.jobs.delete(job); }
          } };
        },
      } : s.name === "desktop.screen" || s.name === "desktop.input" ? {
        preflight(ctx, values) {
          const binding = granted(ctx, s.name);
          const driver = desktop.driverFor(ctx.runId, ctx.execSessionId);
          if (!driver?.refresh) return undefined;
          if (s.name === "desktop.input") parseDesktopInput(values); else fields(values, []);
          const release = driver.reserve?.() ?? (() => {});
          return { release, async refresh(recheck: boolean) {
            granted(ctx, s.name);
            const job = driverCall(ctx.abortSignal, signal => driver.refresh!(signal, recheck));
            binding.jobs.add(job);
            try { await job; granted(ctx, s.name); } finally { binding.jobs.delete(job); }
          } };
        },
      } : {}),
      prepare(ctx, args) {
        const binding = granted(ctx, s.name);
        const a = binding.attempt;
        function check() {
          a.check();
          guard(enabled(s.name, ledger.toolsPolicy()), "tool_disabled");
        }
        check();
        const plan = s.plan(a, structuredClone(args));
        let used = false;
        const validate = () => {
          check();
          guard(!used, "operation_already_dispatched", "conflict");
          plan.validate?.();
        };
        return {
          authorization: plan.authorization, validate,
          dispatch() {
            validate();
            used = true;
            const job = Promise.resolve(plan.dispatch());
            binding.jobs.add(job);
            const remove = () => { binding.jobs.delete(job); };
            void job.then(remove, remove);
            return job;
          },
        };
      },
    }));
    for (const tool of tools) if (isMcpInvocation(tool.name)) registryTools.add(Object.freeze(tool));
    return tools;
  }
  function capabilities(desktopStatus?: () => ToolCapabilities["assistantDesktop"]): ToolCapabilities {
    const browser = !!drivers.browser && (drivers.browser.available?.() ?? true);
    const describe = (available: boolean, detail: string, reason: string, missing: string) =>
      ({ available, detail: available ? detail : missing, reason: available ? null : reason });
    const status = desktopStatus ? desktopStatus() : missingDesktop();
    const assistantDesktop = status.available ? status :
      drivers.desktop && !(desktopStatus && drivers.desktop.managed) && (drivers.desktop.available?.() ?? true)
        ? { available: true, detail: "已接入独立桌面", reason: null }
        : status;
    const nativeHost = options?.nativeHostAvailable?.() === true;
    return {
      builtinBrowser: describe(browser, "独立浏览器可用", "browser_not_found", "未找到支持的浏览器"),
      assistantDesktop,
      hostControl: nativeHost
        ? { available: true, detail: `${process.platform === "win32" ? "Windows" : "macOS"} 原生视觉操控引擎内置就绪`, reason: null }
        : describe(!!drivers.host && (drivers.host.available?.() ?? true),
          "已安装独立本机驱动 v0.76.3（默认关闭，每次动作前需单次确认）",
          "host_driver_not_installed", "尚未安装独立本机驱动，可按需一键安装"),
    };
  }
  function selectFile(runId: RunId, selection: SelectedFile) {
    const bound = attempts.get(runId);
    guard(bound, "wrong_attempt");
    return workspace.select(bound.attempt, selection);
  }
  function owner(target: BrowserTarget) {
    const binding = attempts.get(target.runId);
    guard(binding && target.missionId === binding.attempt.target.missionId &&
      target.expectedEpoch === binding.attempt.target.expectedEpoch && !binding.sealed, "wrong_browser", "conflict");
    binding.attempt.check();
    return binding;
  }
  function movement<T>(target: BrowserTarget, fn: (target: BrowserTarget) => Promise<T>) {
    const binding = owner(target);
    const job = fn(target);
    binding.jobs.add(job);
    const done = () => { binding.jobs.delete(job); };
    void job.then(done, done);
    return job;
  }
  function browserFrame(target: BrowserTarget): BrowserLiveFrame | null {
    const binding = attempts.get(target.runId);
    if (!binding) return null;
    guard(target.missionId === binding.attempt.target.missionId &&
      target.expectedEpoch === binding.attempt.target.expectedEpoch, "wrong_browser", "conflict");
    if (binding.sealed) return null;
    return browser.frame(target);
  }
  return Object.freeze({
    attach, finish, catalog, selectFile, skills, mcp, imports: files.imports, capabilities, driverManager,
    takeover: (target: BrowserTarget) => movement(target, browser.takeover),
    release: (target: BrowserTarget) => movement(target, browser.release),
    browserFrame,
    hasDesktop: desktop.has,
    screenshot: (id: RunId) => browser.screenshot(id) ?? shots.get(id) ?? null,
  });
}
export type ToolKit = ReturnType<typeof createToolKit>;
