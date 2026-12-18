import { openCompanyWithWriter } from "../../packages/company/src/index.ts";
import { acquireWriter, createDesktopLifecycle, runtimeFiles, toolFiles, startIpc, type CuaFixture,
  type DesktopCli, type DesktopLifecycle, type DesktopLifecycleFixture, type Fixture, type MirrorFixtures } from "../../packages/platform/src/index.ts";
import { createCdpBrowserEngine, createManagedDesktopEngine, createManagedHostControl, createToolKit,
  type ToolEngines } from "../../packages/tools/src/index.ts";
import { createPiDirectPerform, createPiSkillsAdapter } from "../../packages/pi-adapter/src/index.ts";
import type { SemanticAdapter } from "../../packages/learning/src/index.ts";
import { createManagedHindsight, type ManagedHindsight } from "./hindsight.ts";
import type { HindsightFixture } from "../../packages/platform/src/hindsight-install.ts";
import { createLearning } from "./learning.ts";
import { PRODUCT_MANIFEST as product } from "../../packages/contracts/src/index.ts";
import { createRuntime, type TerminalAuth } from "../../packages/runtime/src/index.ts";
import { companyCommands } from "./commands.ts";
import { createCompanyOrchestrator } from "./orchestrator.ts";

/** The only production composition root. No raw company handle or model credential crosses the pipe. */
export async function startHost(fixture?: Fixture, engines: ToolEngines = {}, semantic?: SemanticAdapter,
  cliFixtures?: { mirrors?: MirrorFixtures; terminal?: TerminalAuth }, driverFixture?: CuaFixture,
  hindsightFixture?: HindsightFixture, desktopCli?: DesktopCli | DesktopLifecycleFixture) {
  if ((cliFixtures || driverFixture || hindsightFixture || desktopCli !== undefined) &&
    (!fixture || process.env[product.envPrefix + "OFFLINE"] !== "1")) throw Error("Not a fixture");
  const writer = acquireWriter(fixture);
  const store = openCompanyWithWriter(writer);
  let memory: ManagedHindsight | undefined;
  let stopExpiry: (() => void) | undefined;
  let lifecycle: DesktopLifecycle | undefined;
  let controller: ReturnType<typeof createCompanyOrchestrator> | undefined;
  try {
    // null explicitly disables discovery; only a production writer can select the real CLI.
    const desktop = lifecycle = createDesktopLifecycle(writer, fixture ? desktopCli ?? null : undefined);
    // A fixture without an explicit driver must never start a real browser during an offline test.
    const drivers = !fixture && !engines.browser ? { ...engines, browser: createCdpBrowserEngine() } : engines;
    const withDesktop = drivers.desktop ? drivers : { ...drivers, desktop: createManagedDesktopEngine(desktop) };
    const managed = engines.host ? undefined :
      createManagedHostControl(writer, () => store.toolsPolicy().hostControl, driverFixture);
    const kit = createToolKit(toolFiles(writer), store, managed ? { ...withDesktop, host: managed.driver } : withDesktop,
      managed?.driverManager);
    const piSkills = createPiSkillsAdapter(writer, kit.skills);
    const runtime = createRuntime(store.instanceId, runtimeFiles(writer, cliFixtures?.mirrors), undefined, cliFixtures?.terminal,
      { directPerform: createPiDirectPerform({ getSkills: () => piSkills.promptSkills() }) });
    const hindsight = memory = createManagedHindsight(writer, store, runtime, hindsightFixture);
    const learning = createLearning(store, semantic ?? hindsight.adapter);
    stopExpiry = learning.observeExpiry();
    const orchestrator = controller = createCompanyOrchestrator(store, runtime, [], kit, learning, piSkills);
    hindsight.onChange(orchestrator.hindsightChanged);
    desktop.onChange(orchestrator.desktopChanged);
    const handle = companyCommands(store, runtime, orchestrator, kit, hindsight, desktop, piSkills);
    const pending = new Set<Promise<unknown>>();
    let closing = false, release: Promise<void> | undefined;
    let drained: Promise<PromiseSettledResult<unknown>[]> | undefined;
    const service = await startIpc(store.instanceId, store.bootId, async (command, signal) => {
      if (closing) return { ok: false, code: "unavailable" };
      const job = handle(command, signal);
      pending.add(job);
      try { return await job; } finally { pending.delete(job); }
    });
    if (!semantic) setImmediate(hindsight.boot);
    async function drain() {
      closing = true;
      desktop.seal();
      stopExpiry?.();
      const results = await Promise.allSettled([service.close(), hindsight.close(), orchestrator.close()]);
      await Promise.allSettled([...pending]);
      return results;
    }
    async function close() {
      const results = await (drained ??= drain());
      // A failed desktop release needs the same live writer to recheck ownership on retry.
      try { await desktop.close(); } catch (error) { release = undefined; throw error; }
      try {
        await managed?.driverManager.close();
        for (const result of results) if (result.status === "rejected") throw result.reason;
      } finally { store.close(); }
    }
    return { bootstrap: service.bootstrap, close: () => release ??= close() };
  } catch (error) {
    lifecycle?.seal();
    stopExpiry?.();
    try {
      await Promise.allSettled([controller?.close(), memory?.close()]);
      await lifecycle?.close();
    } finally { store.close(); }
    throw error;
  }
}
