import { openCompanyWithWriter } from "../../packages/company/src/index.ts";
import { acquireWriter, runtimeFiles, toolFiles, startIpc, type Fixture } from "../../packages/platform/src/index.ts";
import { createToolKit, type ToolEngines } from "../../packages/tools/src/index.ts";
import { createRuntime } from "../../packages/runtime/src/index.ts";
import { companyCommands } from "./commands.ts";
import { createCompanyOrchestrator } from "./orchestrator.ts";

/** The only production composition root. No raw company handle or model credential crosses the pipe. */
export async function startHost(fixture?: Fixture, engines: ToolEngines = {}) {
  const writer = acquireWriter(fixture);
  const store = openCompanyWithWriter(writer);
  try {
    const runtime = createRuntime(store.instanceId, runtimeFiles(writer));
    const kit = createToolKit(toolFiles(writer), store, engines);
    const orchestrator = createCompanyOrchestrator(store, runtime, [], kit);
    const handle = companyCommands(store, runtime, orchestrator);
    const pending = new Set<Promise<unknown>>();
    let closing: Promise<void> | undefined;
    const service = await startIpc(store.instanceId, store.bootId, async (command, signal) => {
      if (closing) return { ok: false, code: "unavailable" };
      const job = handle(command, signal);
      pending.add(job);
      try { return await job; } finally { pending.delete(job); }
    });
    async function close() {
      try {
        await service.close();
        await orchestrator.close();
        await Promise.allSettled([...pending]);
      } finally { store.close(); }
    }
    return { bootstrap: service.bootstrap, close: () => closing ??= close() };
  } catch (error) { store.close(); throw error; }
}
