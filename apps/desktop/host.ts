import { openCompanyWithWriter } from "../../packages/company/src/index.ts";
import { acquireWriter, runtimeFiles, toolFiles, startIpc, type CuaFixture, type Fixture, type MirrorFixtures } from "../../packages/platform/src/index.ts";
import { createCdpBrowserEngine, createManagedHostControl, createToolKit, type ToolEngines } from "../../packages/tools/src/index.ts";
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
  hindsightFixture?: HindsightFixture) {
  if ((cliFixtures || driverFixture || hindsightFixture) && (!fixture || process.env[product.envPrefix + "OFFLINE"] !== "1")) throw Error("Not a fixture");
  const writer = acquireWriter(fixture);
  const store = openCompanyWithWriter(writer);
  let memory: ManagedHindsight | undefined;
  let stopExpiry: (() => void) | undefined;
  try {
    const runtime = createRuntime(store.instanceId, runtimeFiles(writer, cliFixtures?.mirrors), undefined, cliFixtures?.terminal);
    // A fixture without an explicit driver must never start a real browser during an offline test.
    const drivers = !fixture && !engines.browser ? { ...engines, browser: createCdpBrowserEngine() } : engines;
    const managed = engines.host ? undefined :
      createManagedHostControl(writer, () => store.toolsPolicy().hostControl, driverFixture);
    const kit = createToolKit(toolFiles(writer), store, managed ? { ...drivers, host: managed.driver } : drivers,
      managed?.driverManager);
    const hindsight = memory = createManagedHindsight(writer, store, runtime, hindsightFixture);
    const learning = createLearning(store, semantic ?? hindsight.adapter);
    stopExpiry = learning.observeExpiry();
    const orchestrator = createCompanyOrchestrator(store, runtime, [], kit, learning);
    hindsight.onChange(orchestrator.hindsightChanged);
    const handle = companyCommands(store, runtime, orchestrator, kit, hindsight);
    const pending = new Set<Promise<unknown>>();
    let closing: Promise<void> | undefined;
    const service = await startIpc(store.instanceId, store.bootId, async (command, signal) => {
      if (closing) return { ok: false, code: "unavailable" };
      const job = handle(command, signal);
      pending.add(job);
      try { return await job; } finally { pending.delete(job); }
    });
    if (!semantic) setImmediate(hindsight.boot);
    async function close() {
      stopExpiry?.();
      try {
        const results = await Promise.allSettled([service.close(), hindsight.close(), orchestrator.close()]);
        await Promise.allSettled([...pending]);
        for (const result of results) if (result.status === "rejected") throw result.reason;
      } finally {
        try { await managed?.driverManager.close(); } finally { store.close(); }
      }
    }
    return { bootstrap: service.bootstrap, close: () => closing ??= close() };
  } catch (error) {
    stopExpiry?.();
    try { await memory?.close(); } finally { store.close(); }
    throw error;
  }
}
