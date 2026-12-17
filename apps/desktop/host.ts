import { openCompanyWithWriter } from "../../packages/company/src/index.ts";
import { acquireWriter, runtimeFiles, toolFiles, startIpc, type CuaFixture, type Fixture, type MirrorFixtures } from "../../packages/platform/src/index.ts";
import { createCdpBrowserEngine, createManagedHostControl, createToolKit, type ToolEngines } from "../../packages/tools/src/index.ts";
import type { SemanticAdapter } from "../../packages/learning/src/index.ts";
import { createLearning } from "./learning.ts";
import { PRODUCT_MANIFEST as product } from "../../packages/contracts/src/index.ts";
import { createRuntime, type TerminalAuth } from "../../packages/runtime/src/index.ts";
import { companyCommands } from "./commands.ts";
import { createCompanyOrchestrator } from "./orchestrator.ts";

/** The only production composition root. No raw company handle or model credential crosses the pipe. */
export async function startHost(fixture?: Fixture, engines: ToolEngines = {}, semantic?: SemanticAdapter,
  cliFixtures?: { mirrors?: MirrorFixtures; terminal?: TerminalAuth }, driverFixture?: CuaFixture) {
  if ((cliFixtures || driverFixture) && (!fixture || process.env[product.envPrefix + "OFFLINE"] !== "1")) throw Error("Not a fixture");
  const writer = acquireWriter(fixture);
  const store = openCompanyWithWriter(writer);
  let stopExpiry: (() => void) | undefined;
  try {
    const runtime = createRuntime(store.instanceId, runtimeFiles(writer, cliFixtures?.mirrors), undefined, cliFixtures?.terminal);
    // A fixture without an explicit driver must never start a real browser during an offline test.
    const drivers = !fixture && !engines.browser ? { ...engines, browser: createCdpBrowserEngine() } : engines;
    const managed = engines.host ? undefined :
      createManagedHostControl(writer, () => store.toolsPolicy().hostControl, driverFixture);
    const kit = createToolKit(toolFiles(writer), store, managed ? { ...drivers, host: managed.driver } : drivers,
      managed?.driverManager);
    const learning = createLearning(store, semantic);
    stopExpiry = learning.observeExpiry();
    const orchestrator = createCompanyOrchestrator(store, runtime, [], kit, learning);
    const handle = companyCommands(store, runtime, orchestrator, kit);
    const pending = new Set<Promise<unknown>>();
    let closing: Promise<void> | undefined;
    const service = await startIpc(store.instanceId, store.bootId, async (command, signal) => {
      if (closing) return { ok: false, code: "unavailable" };
      const job = handle(command, signal);
      pending.add(job);
      try { return await job; } finally { pending.delete(job); }
    });
    async function close() {
      stopExpiry?.();
      try {
        await service.close();
        await orchestrator.close();
        await Promise.allSettled([...pending]);
      } finally {
        try { await managed?.driverManager.close(); } finally { store.close(); }
      }
    }
    return { bootstrap: service.bootstrap, close: () => closing ??= close() };
  } catch (error) { stopExpiry?.(); store.close(); throw error; }
}
