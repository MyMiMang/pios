import type { SpinWarning } from "./spin-guard.ts";
import type {
  ChannelCapabilities, CompanyId, ContextBudgetSnapshot, Id, ModelReceipt, ModelRouteSnapshot, RoleVersion, Run, Usage,
} from "../../contracts/src/index.ts";
import type { AccountLease, AttemptFiles, RuntimeFiles } from "./settings.ts";
import type { Obj } from "./guard.ts";

export type RunContext = Readonly<{
  qaVerification?: boolean; qaShellSandboxAvailable?: boolean; readOnlyRoots?: readonly string[];
  instanceId: string; companyId: CompanyId; missionId: Run["missionId"]; missionEpoch: Run["missionEpoch"];
  target: Run["target"]; targetRev: number; runId: Run["id"]; attempt: number; execSessionId: Run["execSessionId"];
  roleId: Run["roleId"]; roleVersionId: Run["roleVersionId"]; role: RoleVersion; depth: 0 | 1 | 2;
  modelRoute: ModelRouteSnapshot; accountGeneration: number; toolWhitelist: readonly string[];
  workspaceRoot: string; abortSignal: AbortSignal; oneShot: boolean; ephemeral?: boolean; threadKey?: string | null;
}>;
export interface CliSessionStore {
  get(key: string): string | undefined;
  set(key: string, id: string): void;
  delete(key: string): void;
}
export type ToolDefinition = Readonly<{ name: string; description: string; inputSchema: Obj }>;
export type ModelImage = Readonly<{ mediaType: string; base64: string }>;
export type ToolReply = Readonly<{ value: unknown; terminal?: boolean; images?: readonly ModelImage[] }>;
export type ToolDialogResult = Readonly<{ text: string; images?: readonly ModelImage[] }>;
export type PriorDialogTurn = Readonly<{ role: "user" | "assistant"; text: string; images?: readonly ModelImage[] }>;
export type DialogPromptLayout = Readonly<{
  priorTurns?: readonly PriorDialogTurn[];
  contextBaseline?: string;
  contextFingerprint?: string;
  turnPrompt?: string;
}>;
export type ContextBudgetOptions = Readonly<{
  freshSession?: boolean;
  contextWindowTokens?: number;
  handoffSupported?: boolean;
  onContextBudget?(snapshot: ContextBudgetSnapshot): void;
  shouldInvalidateCliSession?(): boolean;
}>;
export type RunInput = ContextBudgetOptions & DialogPromptLayout & Readonly<{
  system: string; prompt: string; resumePrompt?: string; images?: readonly ModelImage[];
  tools: readonly ToolDefinition[];
  invoke(context: RunContext, tool: string, args: Obj): Promise<ToolReply>;
  onDelta(text: string): void;
  beforeAccept?(state: Readonly<{ text: string; nudgeCount: number; terminal: boolean; budget: ContextBudgetSnapshot; handoffRequired: boolean }>):
    Promise<Readonly<{ nudge: string }> | null | undefined> | Readonly<{ nudge: string }> | null | undefined;
  onHostHandoff?(state: Readonly<{ text: string; budget: ContextBudgetSnapshot; toolConclusions: readonly string[]; successfulBusinessToolCount: number }>):
    Promise<boolean> | boolean;
  maxClosureNudges?: number;
  onClosureNudge?(info: Readonly<{ count: number; nudge: string }>): void;
  onSpinWarning?(warning: SpinWarning): void;
  onActivity?(): void;
  hasBackupAccount?(): boolean;
  onRetryBoundary?(): void;
  onTransportRetry?(reason: string): void;
  /** Optional synchronous ledger acceptance, still fenced by the account and attempt lease. */
  accept?(result: SessionResult): undefined;
  /** The account lease lasts until all attempt-local resources have stopped. */
  drain?(): Promise<void>;
}>;
export type SessionResult = Readonly<{ text: string; receipt: ModelReceipt; contextBudget?: ContextBudgetSnapshot; toolConclusions?: readonly string[]; hostHandedOff?: boolean }>;
export type RunBinding = ContextBudgetOptions & Readonly<{
  qaVerification?: boolean; qaShellSandboxAvailable?: boolean; readOnlyRoots?: readonly string[];
  companyId: CompanyId; run: Run; role: RoleVersion; tools: readonly string[];
  abortSignal: AbortSignal; oneShot: boolean; ephemeral: boolean; threadKey?: string | null; assertLive(): void;
}>;
export type ExecutionEvent = Readonly<
  | { kind: "delta"; text: string }
  | { kind: "tool_request"; callId: Id<"call">; name: string; payload: unknown }
  | { kind: "finished"; outcome: "success" | "cancelled" | "failed" | "unknown" }
>;
export interface AdapterIO extends DialogPromptLayout {
  readonly account: AccountLease;
  readonly files: RuntimeFiles;
  readonly attempt: AttemptFiles;
  readonly tools: readonly ToolDefinition[];
  readonly system: string;
  readonly prompt: string;
  readonly resumePrompt?: string;
  readonly cliSession?: CliSessionStore;
  readonly images: NonNullable<RunInput["images"]>;
  readonly timeoutMs: number;
  assertLive(): void;
  delta(text: string): void;
  activity?(): void;
  hasBackupAccount?(): boolean;
  markRetryBoundary?(): void;
  onTransportRetry?(reason: string): void;
  terminal(): boolean;
  beforeFinish?(): Promise<string | null> | string | null;
  /** Stage an in-memory dialog checkpoint; the runtime publishes it only after ledger acceptance. */
  deferDialogCommit?(commit: () => void): void;
  /** Monotonic host time, including a still pending private bridge call. */
  toolWaitMs(): number;
  disconnect(): void;
  tool(id: string, wireName: string, args: unknown): Promise<ToolReply>;
  dispatched(fast: boolean): void;
  /** Billing receipt and latest-call occupancy may use different counters on managed CLIs. */
  observed(model: unknown, tier: unknown, usage?: Usage, contextUsage?: Usage): void;
  liveUsage?(usage: Usage): void;
  contextBudget?(): ContextBudgetSnapshot;
  toolConclusions?(): string | null;
  markCompactionExhausted?(): void;
}
export interface ExecutionAdapter {
  readonly id: string;
  capabilities(route: ModelRouteSnapshot): ChannelCapabilities;
  execute(context: RunContext, signal: AbortSignal, io: AdapterIO): AsyncIterable<ExecutionEvent>;
}
/** Transport-only context. Internal one-shot extraction cannot impersonate a ledger role. */
export type ModelContext = Pick<RunContext, "abortSignal" | "workspaceRoot" | "oneShot" | "ephemeral" | "threadKey"> & {
  readonly modelRoute: Pick<ModelRouteSnapshot, "sent" | "transport">;
  readonly companyId?: RunContext["companyId"];
  readonly toolWhitelist?: RunContext["toolWhitelist"];
  readonly roleId?: RunContext["roleId"];
  readonly missionId?: RunContext["missionId"];
  readonly execSessionId?: RunContext["execSessionId"];
  readonly runId?: RunContext["runId"];
  readonly target?: RunContext["target"];
  readonly role?: RunContext["role"];
};
export type Perform = (ctx: ModelContext, signal: AbortSignal, io: AdapterIO) => Promise<void>;
export const wireName = (name: string) => name.replaceAll(".", "__");
export { MAX_MODEL_CALLS } from "../../contracts/src/index.ts";
export const AGY_MAX_CHARS = 100_000;
export const AGY_TOOL_RESULT_MAX_BYTES = 24_000;
export const AGY_TOOL_RESULT_MAX_CHARS = AGY_TOOL_RESULT_MAX_BYTES;
export const AGY_TURN_TOTAL_CHARS = 640_000;
export function toolSchemaChars(tools: readonly ToolDefinition[]): number {
  return tools.length ? JSON.stringify(tools.map(({ name, description, inputSchema }) =>
    ({ name: wireName(name), description, inputSchema }))).length : 0;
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
