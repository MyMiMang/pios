import type {
  ApprovalId, ArtifactId, CompanyCommand, ConsoleSnapshot, DepartmentId, EventPage,
  Identity, MissionId, MissionTree, ModelPick, RoleId,
} from "@pios/contracts";

export type NavView = "chat" | "departments" | "files" | "growth";
export type SettingsTab = "models" | "tools" | "memory" | "about";
export type ThemePref = "light" | "dark" | "system";
export type TakeoverState = "idle" | "taking" | "taken" | "returning" | "returned";

export interface ChatItem {
  readonly id: string;
  readonly role: "user" | "gm" | "divider";
  readonly time: string;
  readonly text: string;
  readonly files?: readonly string[];
  readonly gmModelLabel?: string;
  readonly missionId?: MissionId;
  readonly approvalId?: ApprovalId;
}

export interface MissionProgressNote {
  readonly missionId: MissionId;
  readonly latestUpdate: string;
  readonly updatedAt: string;
  readonly gmSnapshotLabel: string;
}

export interface ApprovalDisplay {
  readonly id: ApprovalId;
  readonly missionId: MissionId;
  readonly who: string;
  readonly what: string;
  readonly yesText: string;
  readonly noText: string;
  readonly state: "pending" | "approved" | "rejected" | "cancelled";
  readonly note: string;
}

export interface TableRowItem {
  readonly cells: readonly [string, string, string];
  readonly tone: "normal" | "warn" | "ok";
}

export interface SpecialistScene {
  readonly roleId: RoleId;
  readonly status: "working" | "done" | "paused";
  readonly statusLabel: string;
  readonly task: string;
  readonly hasBrowser: boolean;
  readonly browserUrl?: string;
  readonly selectedSlot?: string;
  readonly rehearsalIncluded?: boolean;
  readonly takeover: TakeoverState;
  readonly tableRows?: readonly TableRowItem[];
  readonly docPreview?: readonly string[];
  readonly steps: readonly string[];
}

export interface DiffEntry {
  readonly label: string;
  readonly text: string;
  readonly changed: boolean;
}

export interface FileDetail {
  readonly artifactId: ArtifactId;
  readonly projectTitle: string;
  readonly author: string;
  readonly modelUsed: string;
  readonly updatedAt: string;
  readonly summary: string;
  readonly rows: readonly (readonly [string, string, string])[];
  readonly diffV1?: readonly DiffEntry[];
  readonly diffV2?: readonly DiffEntry[];
}

export interface GrowthLearning {
  readonly id: string;
  readonly title: string;
  readonly status: "pending" | "active" | "reverted";
  readonly problem: string;
  readonly solution: string;
  readonly testResult: string | null;
}

export interface BossRule {
  readonly id: string;
  readonly text: string;
  readonly enabled: boolean;
}

export interface AgyAccountItem {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly note: string;
}

export interface ConsoleSettings {
  readonly agyActive: string;
  readonly agyAccounts: readonly AgyAccountItem[];
  readonly proxyOn: boolean;
  readonly proxyText: string;
  readonly builtinBrowser: boolean;
  readonly assistantDesktop: boolean;
  readonly hostControl: boolean;
  readonly askBeforeOutbound: boolean;
  readonly askBeforeEditFile: boolean;
  readonly deptMemoryOn: boolean;
  readonly sharedExpOn: boolean;
}

export interface ConsoleProjection {
  readonly snapshot: ConsoleSnapshot;
  readonly chat: readonly ChatItem[];
  readonly missionNotes: Readonly<Record<string, MissionProgressNote>>;
  readonly approvals: readonly ApprovalDisplay[];
  readonly scenes: Readonly<Record<string, SpecialistScene>>;
  readonly fileDetails: Readonly<Record<string, FileDetail>>;
  readonly learnings: readonly GrowthLearning[];
  readonly rules: readonly BossRule[];
  readonly settings: ConsoleSettings;
  readonly allPaused: boolean;
}

export interface HireInput {
  readonly departmentId: DepartmentId;
  readonly name: string;
  readonly model: ModelPick;
  readonly task: string;
}

export interface ConsoleTransport {
  readonly mode: "host" | "demo";
  load(): Promise<ConsoleProjection>;
  dispatch(command: CompanyCommand): Promise<ConsoleProjection>;
  missionTree?(missionId: MissionId): Promise<MissionTree | null>;
  eventsAfter?(cursor: number): Promise<EventPage | null>;
  hireSpecialist(input: HireInput): Promise<{ projection: ConsoleProjection; newRoleId: RoleId }>;
  swapRoleModel(roleId: RoleId, model: ModelPick): Promise<ConsoleProjection>;
  setTakeover(roleId: RoleId, next: TakeoverState, stepNote?: string): Promise<ConsoleProjection>;
  updateBrowserScene(roleId: RoleId, patch: { selectedSlot?: string; rehearsalIncluded?: boolean }): Promise<ConsoleProjection>;
  reviseFile(artifactId: ArtifactId, instructions: string): Promise<{ projection: ConsoleProjection; newArtifactId: ArtifactId }>;
  setLearningStatus(id: string, status: GrowthLearning["status"]): Promise<ConsoleProjection>;
  testLearning(id: string): Promise<ConsoleProjection>;
  addRule(text: string): Promise<ConsoleProjection>;
  toggleRule(id: string): Promise<ConsoleProjection>;
  deleteRule(id: string): Promise<ConsoleProjection>;
  toggleSetting(key: keyof Pick<ConsoleSettings,
    "proxyOn" | "builtinBrowser" | "assistantDesktop" | "hostControl"
    | "askBeforeOutbound" | "askBeforeEditFile" | "deptMemoryOn" | "sharedExpOn"
  >): Promise<ConsoleProjection>;
  switchAgyAccount(accountId: string): Promise<ConsoleProjection>;
  pauseAll(): Promise<ConsoleProjection>;
  resumeAll(): Promise<ConsoleProjection>;
  loadScenario?(scenario: "default" | "empty"): Promise<ConsoleProjection>;
}

export type HostGateStatus =
  | { readonly state: "checking" }
  | { readonly state: "external" }
  | { readonly state: "blocked" }
  | { readonly state: "ready"; readonly identity: Identity | null; readonly transport: ConsoleTransport };
