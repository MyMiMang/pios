import {
  type ApprovalId, type ArtifactId, type CompanyCommand, type CompanyId,
  type ConsoleSnapshot, type DepartmentId, type EventPage, type Id,
  type MissionId, type MissionTree, type ModelPick, type RoleId, type SegmentId,
  type VersionId,
} from "@pios/contracts";
import { connect } from "../handshake.ts";
import { formatModelWithThinking } from "./catalog.ts";
import type {
  ConsoleProjection, ConsoleSettings, ConsoleTransport, GrowthLearning,
  HireInput, HostGateStatus, TakeoverState,
} from "./types.ts";

type HostCommandInvoke = (command: string, args?: Readonly<Record<string, unknown>>) => Promise<unknown>;

function defaultSettings(): ConsoleSettings {
  return {
    agyActive: "acc-a",
    agyAccounts: [
      { id: "acc-a", name: "官方账号 A（常用主号）", email: "work@example.com", note: "当前使用中 · 与电脑上其它软件完全隔离" },
      { id: "acc-b", name: "官方账号 B（备用号）", email: "backup@example.com", note: "空闲待命 · 需要时随时切过来" },
    ],
    proxyOn: true,
    proxyText: "固定出口代理 · 新加坡节点（断线就暂停，绝不偷偷直连）",
    builtinBrowser: true,
    assistantDesktop: true,
    hostControl: false,
    askBeforeOutbound: true,
    askBeforeEditFile: true,
    deptMemoryOn: true,
    sharedExpOn: true,
  };
}

function emptyHostSnapshot(): ConsoleSnapshot {
  const companyId = "company-local" as CompanyId;
  const execRoleId = "role-exec" as RoleId;
  const execVerId = "ver-exec-1" as VersionId;
  const segId = "seg-1" as SegmentId;
  const defaultPick: ModelPick = { provider: "api", model: "claude-opus-4-6", thinking: "高", fast: true };
  return {
    snapshotSeq: 0,
    cursor: 0,
    company: {
      id: companyId,
      ownerPrincipal: "owner" as Id<"owner">,
      executiveRoleId: execRoleId,
      segmentId: segId,
      allowedModels: [{ provider: "api", model: "claude-opus-4-6" }],
      orgRev: 1,
      rulesEpoch: 1,
    },
    executive: {
      companyId,
      id: execRoleId,
      kind: "executive",
      departmentId: null,
      profileHead: execVerId,
      rev: 1,
      status: "active",
      profile: {
        id: execVerId,
        roleId: execRoleId,
        kind: "executive",
        parentId: null,
        version: 1,
        authoredBy: "owner" as Id<"owner">,
        createdAt: Date.now(),
        title: "总经理",
        responsibilities: ["与老板对话、建部门、安排工作并把关交付"],
        persona: "直接、靠谱、清晰",
        modelRoute: defaultPick,
        skillRefs: [],
        toolCaps: [],
        workspaceTemplate: "executive",
        hireReason: "默认总经理",
      },
    },
    departments: [],
    missions: [],
    tasks: [],
    messages: [],
    running: [],
    waiting: [],
    recent: [],
  };
}

function projectSnapshot(snapshot: ConsoleSnapshot, prev?: ConsoleProjection): ConsoleProjection {
  const settings = prev?.settings ?? defaultSettings();
  const chat = snapshot.messages.map(msg => ({
    id: msg.id,
    role: "user" as const,
    time: new Date(msg.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }),
    text: msg.content,
    gmModelLabel: formatModelWithThinking(msg.executiveModelSnapshot),
  }));
  const approvals = snapshot.waiting.map(card => ({
    id: card.id,
    missionId: card.missionId,
    who: card.originPath.join(" · ") || "部门员工",
    what: card.action,
    yesText: card.kind === "outbound" ? "确认发送" : "仅允许这一次",
    noText: card.kind === "outbound" ? "别发，留着我看" : "不给看",
    state: card.state === "expired" ? ("cancelled" as const) : card.state,
    note: card.decisionNote ?? "",
  }));
  return {
    snapshot,
    chat,
    missionNotes: prev?.missionNotes ?? {},
    approvals,
    scenes: prev?.scenes ?? {},
    fileDetails: prev?.fileDetails ?? {},
    learnings: prev?.learnings ?? [],
    rules: prev?.rules ?? [],
    settings,
    allPaused: prev?.allPaused ?? false,
  };
}

function createHostTransport(invokeRaw: HostCommandInvoke): ConsoleTransport {
  let cached: ConsoleProjection = projectSnapshot(emptyHostSnapshot());

  async function tryInvokeCommand<T>(command: CompanyCommand): Promise<T | null> {
    try {
      const res = await invokeRaw("company_command", { command });
      if (res && typeof res === "object") return res as T;
      return null;
    } catch {
      return null;
    }
  }

  return {
    mode: "host",
    async load() {
      const snap = await tryInvokeCommand<ConsoleSnapshot>({ kind: "console.snapshot" });
      if (snap && "company" in snap) cached = projectSnapshot(snap, cached);
      return cached;
    },
    async dispatch(command) {
      const result = await tryInvokeCommand<ConsoleSnapshot>(command);
      if (result && "company" in result) {
        cached = projectSnapshot(result, cached);
        return cached;
      }
      const refreshed = await tryInvokeCommand<ConsoleSnapshot>({ kind: "console.snapshot" });
      if (refreshed && "company" in refreshed) cached = projectSnapshot(refreshed, cached);
      return cached;
    },
    async missionTree(missionId: MissionId) {
      return tryInvokeCommand<MissionTree>({ kind: "mission.tree", missionId });
    },
    async eventsAfter(cursor: number) {
      return tryInvokeCommand<EventPage>({ kind: "events.after", cursor });
    },
    async hireSpecialist(_input: HireInput) {
      return { projection: cached, newRoleId: cached.snapshot.executive.id };
    },
    async swapRoleModel(_roleId: RoleId, _model: ModelPick) { return cached; },
    async setTakeover(_roleId: RoleId, _next: TakeoverState) { return cached; },
    async updateBrowserScene(_roleId: RoleId) { return cached; },
    async reviseFile(artifactId: ArtifactId) { return { projection: cached, newArtifactId: artifactId }; },
    async setLearningStatus(_id: string, _status: GrowthLearning["status"]) { return cached; },
    async testLearning(_id: string) { return cached; },
    async addRule(text: string) {
      cached = {
        ...cached,
        rules: [{ id: `rule-${Date.now()}`, text, enabled: true }, ...cached.rules],
      };
      return cached;
    },
    async toggleRule(id: string) {
      cached = {
        ...cached,
        rules: cached.rules.map(r => (r.id === id ? { ...r, enabled: !r.enabled } : r)),
      };
      return cached;
    },
    async deleteRule(id: string) {
      cached = { ...cached, rules: cached.rules.filter(r => r.id !== id) };
      return cached;
    },
    async toggleSetting(key) {
      cached = { ...cached, settings: { ...cached.settings, [key]: !cached.settings[key] } };
      return cached;
    },
    async switchAgyAccount(accountId: string) {
      cached = { ...cached, settings: { ...cached.settings, agyActive: accountId } };
      return cached;
    },
    async pauseAll() {
      cached = { ...cached, allPaused: true };
      return cached;
    },
    async resumeAll() {
      cached = { ...cached, allPaused: false };
      return cached;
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
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return { state: "external" };
  try {
    const identity = await connect(invoke);
    const transport = createHostTransport(invoke as unknown as HostCommandInvoke);
    return { state: "ready", identity, transport };
  } catch {
    return { state: "blocked" };
  }
}

export type { ApprovalId, DepartmentId };
