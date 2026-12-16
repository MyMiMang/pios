import type {
  Capability, CompanyId, Id, ModelRouteSnapshot, RoleVersion, Run, VersionId,
} from "../../contracts/src/index.ts";

export type { ModelRouteSnapshot } from "../../contracts/src/index.ts";
export type ChannelCapabilities = Readonly<{
  execution: "api" | "cli_bridge" | "native_acp";
  contextOwner: "host" | "provider"; isolatedSessions: boolean;
  tools: "none" | "brokered" | "native_one_shot" | "uncontrolled";
  fileBoundary: "none" | "read_only" | "sandbox" | "host";
  cancellation: "per_run" | "process" | "unsupported";
  thinkingLevels: readonly string[]; fast: "supported" | "requestable_unverified" | "unsupported";
  modalities: readonly ("text" | "vision" | "audio")[];
  accountIsolation: "per_profile" | "shared" | "unknown";
  dataRegions: readonly string[]; history: "ephemeral" | "retained" | "unknown";
  billing: "bounded" | "reported" | "unknown"; resumable: boolean;
}>;

export type RunContext = Readonly<{
  instanceId: string; companyId: CompanyId; runId: Run["id"]; target: Run["target"];
  targetRev: number; attempt: number; role: RoleVersion; policyEpoch: number; ruleHead: VersionId;
  execSessionId: Run["execSessionId"]; route: ModelRouteSnapshot; granted: readonly Capability[];
  workspace: Run["workspace"]; inputManifest: VersionId;
  fences: Readonly<Record<string, number>>; budgetReservation: Id<"reservation">;
}>;
export type ExecutionEvent = Readonly<
  | { kind: "delta"; text: string }
  | { kind: "tool_request"; capability: Capability; callId: Id<"call">; payload: unknown }
  | { kind: "finished"; outcome: "success" | "cancelled" | "failed" | "unknown" }
>;
export interface ExecutionAdapter {
  readonly id: string;
  capabilities(route: ModelRouteSnapshot): ChannelCapabilities;
  execute(context: RunContext, signal: AbortSignal): AsyncIterable<ExecutionEvent>;
}

export function createAdapterRegistry() {
  const entries = new Map<string, ExecutionAdapter>();
  return Object.freeze({
    register(adapter: ExecutionAdapter) {
      if (!/^[a-z][a-z0-9_-]{0,63}$/.test(adapter.id) || entries.has(adapter.id)) throw new Error("Invalid or duplicate adapter");
      entries.set(adapter.id, adapter);
    },
    require(id: string): ExecutionAdapter {
      const entry = entries.get(id);
      if (!entry) throw new Error("No such adapter");
      return entry;
    },
    list: () => [...entries.keys()],
  });
}
