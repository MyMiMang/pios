import type {
  ApprovalId, ArtifactId, ArtifactSummary, BusinessCommand, BusinessReply, CompanyCommand,
  CompanySetup, ConsoleSnapshot, DepartmentId, EventPage, Identity, InboxMessage, MessageId,
  MessageInput, MessageResult, MissionId, MissionTree, ModelPick, ModelRef, RoleId, RunId,
  RuntimeView, SettingsChange, StreamPage,
} from "@pios/contracts";
import { connect } from "../handshake.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "./host-projection.ts";
import { ConsoleApiError, parseIpcEnvelope, type CommandErrorContext } from "./ipc-errors.ts";
import type {
  ConsoleProjection, ConsoleTransport, GrowthLearning, HireInput, HostGateStatus, TakeoverState,
} from "./types.ts";

type HostCommandInvoke = (command: string, args?: Readonly<Record<string, unknown>>) => Promise<unknown>;

interface TauriInternalsWindow extends Window {
  __TAURI_INTERNALS__?: { readonly invoke?: HostCommandInvoke };
}

function resolveHostInvoke(): HostCommandInvoke | undefined {
  const w = window as TauriInternalsWindow;
  const coreInvoke = w.__TAURI__?.core?.invoke as HostCommandInvoke | undefined;
  if (typeof coreInvoke === "function") return coreInvoke;
  const internalInvoke = w.__TAURI_INTERNALS__?.invoke;
  if (typeof internalInvoke === "function") return internalInvoke;
  return undefined;
}

function createHostTransport(invokeRaw: HostCommandInvoke): ConsoleTransport {
  let runtimeView: RuntimeView | null = null;
  let initialized = false;
  let snapshot: ConsoleSnapshot = emptyHostSnapshot();
  let artifacts: readonly ArtifactSummary[] = [];
  let missionTrees: Record<string, MissionTree> = {};
  const messageResults: Record<string, MessageResult> = {};

  function buildProjection(): ConsoleProjection {
    return projectHostSnapshot({
      initialized,
      snapshot,
      runtimeView,
      artifacts,
      missionTrees,
      messageResults,
    });
  }

  async function callBusiness<C extends BusinessCommand>(
    command: C,
    context: CommandErrorContext = "general",
  ): Promise<BusinessReply<C>> {
    let raw: unknown;
    try {
      raw = await invokeRaw("company_command", { command });
    } catch {
      throw new ConsoleApiError("transport_error", context);
    }
    const envelope = parseIpcEnvelope<BusinessReply<C>>(raw);
    if (!envelope) {
      throw new ConsoleApiError("identity_mismatch", context);
    }
    if (!envelope.ok) {
      throw new ConsoleApiError(envelope.code, context);
    }
    return envelope.value;
  }

  async function hydrateAuxiliary(): Promise<void> {
    if (!initialized) return;
    const nextTrees: Record<string, MissionTree> = {};
    for (const m of snapshot.missions) {
      try {
        nextTrees[m.id] = await callBusiness({ kind: "mission.tree", missionId: m.id });
      } catch {
        // Keep best-effort mission tree enrichment without aborting snapshot load.
      }
    }
    missionTrees = nextTrees;

    try {
      artifacts = await callBusiness({ kind: "artifact.list" });
    } catch {
      artifacts = snapshot.recent;
    }

    const repliedIds = new Set(snapshot.replies.map(r => r.messageId).filter((x): x is MessageId => x !== null));
    const liveMsgIds = new Set(
      snapshot.running
        .filter(r => r.target.kind === "chat")
        .map(r => (r.target.kind === "chat" ? r.target.messageId : null))
        .filter((x): x is MessageId => x !== null),
    );
    const tail = snapshot.messages.slice(-6);
    for (const msg of tail) {
      if (repliedIds.has(msg.id) || liveMsgIds.has(msg.id)) continue;
      try {
        messageResults[msg.id] = await callBusiness({ kind: "message.result", messageId: msg.id });
      } catch {
        // Ignore transient lookup failure on secondary reconciliation.
      }
    }
  }

  async function syncAll(): Promise<ConsoleProjection> {
    runtimeView = await callBusiness({ kind: "runtime.view" }, "runtime_settings");
    try {
      snapshot = await callBusiness({ kind: "console.snapshot" }, "onboarding");
      initialized = true;
    } catch (err) {
      if (err instanceof ConsoleApiError && err.code === "not_found") {
        initialized = false;
        snapshot = emptyHostSnapshot();
        artifacts = [];
        missionTrees = {};
        return buildProjection();
      }
      throw err;
    }
    await hydrateAuxiliary();
    return buildProjection();
  }

  return {
    mode: "host",
    async load() {
      return syncAll();
    },
    async refreshRuntimeView() {
      runtimeView = await callBusiness({ kind: "runtime.view" }, "runtime_settings");
      return buildProjection();
    },
    async initializeCompany(setup: CompanySetup) {
      await callBusiness({ kind: "company.initialize", setup }, "onboarding");
      return syncAll();
    },
    async changeSettings(change: SettingsChange) {
      runtimeView = await callBusiness(change, "runtime_settings");
      if (initialized) return syncAll();
      return buildProjection();
    },
    async updateAllowedModels(models: readonly ModelRef[], expectedRulesEpoch: number) {
      await callBusiness({ kind: "company.models", models, expectedRulesEpoch }, "company_models");
      return syncAll();
    },
    async submitMessage(message: MessageInput) {
      const ctx: CommandErrorContext = message.targetMissionId ? "message_submit_mission" : "general";
      const receipt: InboxMessage = await callBusiness({ kind: "message.submit", message }, ctx);
      const projection = await syncAll();
      return { projection, receipt };
    },
    async dispatch(command: CompanyCommand) {
      const ctx: CommandErrorContext = command.kind === "decision.respond"
        ? "approval"
        : command.kind === "company.models"
          ? "company_models"
          : "general";
      await callBusiness(command, ctx);
      return syncAll();
    },
    async missionTree(missionId: MissionId) {
      const tree = await callBusiness({ kind: "mission.tree", missionId });
      missionTrees = { ...missionTrees, [missionId]: tree };
      return tree;
    },
    async eventsAfter(cursor: number, waitMs?: number): Promise<EventPage> {
      return callBusiness({
        kind: "events.after",
        cursor,
        ...(waitMs !== undefined ? { waitMs } : {}),
      });
    },
    async streamAfter(cursor: number, bootId?: string, waitMs?: number): Promise<StreamPage> {
      return callBusiness({
        kind: "stream.after",
        cursor,
        ...(bootId ? { bootId } : {}),
        ...(waitMs !== undefined ? { waitMs } : {}),
      });
    },
    async messageResult(messageId: MessageId): Promise<MessageResult> {
      const res = await callBusiness({ kind: "message.result", messageId });
      messageResults[messageId] = res;
      return res;
    },
    async listArtifacts(missionId?: MissionId) {
      const list = await callBusiness({
        kind: "artifact.list",
        ...(missionId ? { missionId } : {}),
      });
      if (!missionId) artifacts = list;
      return list;
    },
    async acceptArtifact(id: ArtifactId, note: string) {
      await callBusiness({ kind: "artifact.accept", id, note }, "artifact");
      return syncAll();
    },
    async exportArtifact(id: ArtifactId) {
      return callBusiness({ kind: "artifact.export", id }, "artifact");
    },
    async confirmEffects(missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) {
      await callBusiness({ kind: "effects.confirm", missionId, runId, expectedEpoch, note });
      return syncAll();
    },
    async cancelMission(missionId: MissionId, expectedEpoch: number) {
      await callBusiness({ kind: "mission.cancel", missionId, expectedEpoch });
      return syncAll();
    },
    async hireSpecialist(_input: HireInput) {
      return { projection: buildProjection(), newRoleId: snapshot.executive.id };
    },
    async swapRoleModel(_roleId: RoleId, _model: ModelPick) { return buildProjection(); },
    async setTakeover(_roleId: RoleId, _next: TakeoverState) { return buildProjection(); },
    async updateBrowserScene(_roleId: RoleId) { return buildProjection(); },
    async reviseFile(artifactId: ArtifactId) { return { projection: buildProjection(), newArtifactId: artifactId }; },
    async setLearningStatus(_id: string, _status: GrowthLearning["status"]) { return buildProjection(); },
    async testLearning(_id: string) { return buildProjection(); },
    async addRule(_text: string) { return buildProjection(); },
    async toggleRule(_id: string) { return buildProjection(); },
    async deleteRule(_id: string) { return buildProjection(); },
    async toggleSetting(_key) { return buildProjection(); },
    async switchAgyAccount(_accountId: string) { return buildProjection(); },
    async pauseAll() {
      for (const m of snapshot.missions) {
        if (m.controlState === "active") {
          await callBusiness({ kind: "mission.pause", missionId: m.id, expectedEpoch: m.epoch });
        }
      }
      return syncAll();
    },
    async resumeAll() {
      for (const m of snapshot.missions) {
        if (m.controlState === "paused") {
          await callBusiness({ kind: "mission.resume", missionId: m.id, expectedEpoch: m.epoch });
        }
      }
      return syncAll();
    },
  };
}

export function isDevDemoRequested(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    return new URLSearchParams(window.location.search).get("demo") === "1";
  } catch {
    return false;
  }
}

export async function bootstrapConsoleHost(): Promise<HostGateStatus> {
  if (import.meta.env.DEV && isDevDemoRequested()) {
    const mod = await import("./demo-transport.ts");
    return { state: "ready", identity: null, transport: mod.createDemoTransport() };
  }
  const invoke = resolveHostInvoke();
  if (!invoke) return { state: "external" };
  try {
    const identity: Identity = await connect(
      ((cmd: "verify_sidecar") => invoke(cmd)) as Parameters<typeof connect>[0],
    );
    const transport = createHostTransport(invoke);
    return { state: "ready", identity, transport };
  } catch {
    return { state: "blocked" };
  }
}

export type { ApprovalId, DepartmentId };
