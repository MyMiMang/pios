import type { HindsightPatch, HindsightStatus } from "@pios/contracts";
import type { CallBusinessFn } from "./host-tools-admin.ts";
import type { HindsightTransport } from "./types.ts";

/** Host side of the semantic memory engine: eight commands, every one answers with the full status. */
export function createHostHindsight(callBusiness: CallBusinessFn): HindsightTransport {
  return {
    status: (): Promise<HindsightStatus> => callBusiness({ kind: "memory.hindsight.status" }, "hindsight"),
    configure: (patch: HindsightPatch): Promise<HindsightStatus> =>
      callBusiness({ kind: "memory.hindsight.configure", patch }, "hindsight"),
    install: (): Promise<HindsightStatus> => callBusiness({ kind: "memory.hindsight.install" }, "hindsight"),
    cancel: (): Promise<HindsightStatus> => callBusiness({ kind: "memory.hindsight.cancel" }, "hindsight"),
    start: (): Promise<HindsightStatus> => callBusiness({ kind: "memory.hindsight.start" }, "hindsight"),
    stop: (): Promise<HindsightStatus> => callBusiness({ kind: "memory.hindsight.stop" }, "hindsight"),
    rebuild: (): Promise<HindsightStatus> => callBusiness({ kind: "memory.hindsight.rebuild" }, "hindsight"),
    consolidate: (): Promise<HindsightStatus> => callBusiness({ kind: "memory.hindsight.consolidate" }, "hindsight"),
  };
}
