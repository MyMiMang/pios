import type { LocalKwsModelId, LocalKwsStatusView } from "../../packages/contracts/src/index.ts";
import { createLocalKwsInstaller, type LocalVoiceFixture, type Writer } from "../../packages/platform/src/index.ts";
import type { Runtime } from "../../packages/runtime/src/index.ts";
import { manageModels, type SharedAsr, type Transfer } from "./local-tts.ts";

const id = "kws-zh-en-3m";
export type LocalKwsService = ReturnType<typeof createLocalKwsService>;
export function createLocalKwsService(writer: Writer, runtime: Runtime, shared: SharedAsr,
  opts: { fixture?: LocalVoiceFixture<LocalKwsModelId> } = {}) {
  const installer = createLocalKwsInstaller(writer, opts.fixture);
  const service = manageModels(runtime, shared, installer, "cApiLibPath");
  function status(): LocalKwsStatusView {
    const { installed, sizeMb } = installer.describe()[0]!;
    return { ...service.status(installed), installed, sizeMb };
  }
  return {
    status, onChange: service.onChange, close: service.close,
    install(options?: Transfer) { service.install(id, options); return status(); },
    cancel() { service.cancel(); return status(); },
    uninstall() { service.uninstall(id); return status(); },
  };
}
