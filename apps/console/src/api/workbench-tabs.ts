import {
  CLI_KINDS, type CliChannelKind, type CliStatus, type DepartmentView, type DesktopStatus,
  type RoleId, type RoleView,
} from "@pios/contracts";
import type { ConsoleProjection } from "./types.ts";

export type WorkbenchTab =
  | { readonly id: "chat:main"; readonly kind: "main"; readonly title: string }
  | { readonly id: "chat:brain"; readonly kind: "brain"; readonly title: string }
  | { readonly id: `role:${RoleId}`; readonly kind: "role"; readonly roleId: RoleId; readonly title: string }
  | { readonly id: "view:automation"; readonly kind: "automation"; readonly title: string }
  | { readonly id: "view:growth"; readonly kind: "growth"; readonly title: string }
  | { readonly id: "view:files"; readonly kind: "files"; readonly title: string };

export const MAIN_CHAT_TAB: WorkbenchTab = {
  id: "chat:main",
  kind: "main",
  title: "派司 · 主对话",
};

export interface WorkbenchTabState {
  readonly tabs: readonly WorkbenchTab[];
  readonly activeId: WorkbenchTab["id"];
  readonly history: readonly WorkbenchTab["id"][];
  readonly historyIndex: number;
}

export function createInitialTabState(): WorkbenchTabState {
  return {
    tabs: [MAIN_CHAT_TAB],
    activeId: MAIN_CHAT_TAB.id,
    history: [MAIN_CHAT_TAB.id],
    historyIndex: 0,
  };
}

function collapseAdjacent(list: readonly WorkbenchTab["id"][]): WorkbenchTab["id"][] {
  const out: WorkbenchTab["id"][] = [];
  for (const id of list) {
    if (out[out.length - 1] !== id) out.push(id);
  }
  return out;
}

export function openOrFocusTab(state: WorkbenchTabState, tab: WorkbenchTab): WorkbenchTabState {
  const exists = state.tabs.some(t => t.id === tab.id);
  const nextTabs = exists
    ? state.tabs.map(t => (t.id === tab.id ? tab : t))
    : [...state.tabs, tab];
  if (state.activeId === tab.id) {
    return { ...state, tabs: nextTabs };
  }
  const baseHist = state.history.slice(0, state.historyIndex + 1);
  const nextHist = (baseHist[baseHist.length - 1] === tab.id ? baseHist : [...baseHist, tab.id]).slice(-40);
  return {
    tabs: nextTabs,
    activeId: tab.id,
    history: nextHist,
    historyIndex: nextHist.length - 1,
  };
}

export function closeWorkbenchTab(state: WorkbenchTabState, tabId: WorkbenchTab["id"]): WorkbenchTabState {
  if (tabId === MAIN_CHAT_TAB.id) return state;
  const idx = state.tabs.findIndex(t => t.id === tabId);
  if (idx < 0) return state;
  const nextTabs = state.tabs.filter(t => t.id !== tabId);
  const ensured = nextTabs.length > 0 ? nextTabs : [MAIN_CHAT_TAB];
  let nextActive = state.activeId;
  if (state.activeId === tabId) {
    const fallback = ensured[Math.max(0, idx - 1)] ?? MAIN_CHAT_TAB;
    nextActive = fallback.id;
  }
  const filtered = collapseAdjacent(state.history.filter(id => id !== tabId));
  const safeHist = filtered.length > 0 ? filtered : [MAIN_CHAT_TAB.id];
  const finalHist = safeHist.includes(nextActive)
    ? safeHist
    : collapseAdjacent([...safeHist, nextActive]).slice(-40);
  const nextIdx = Math.max(0, Math.min(finalHist.length - 1, finalHist.lastIndexOf(nextActive)));
  return {
    tabs: ensured,
    activeId: nextActive,
    history: finalHist,
    historyIndex: nextIdx,
  };
}

export function pruneMissingRoleTabs(
  state: WorkbenchTabState,
  validRoleIds: ReadonlySet<RoleId>,
): WorkbenchTabState {
  let next = state;
  for (const tab of state.tabs) {
    if (tab.kind === "role" && !validRoleIds.has(tab.roleId)) {
      next = closeWorkbenchTab(next, tab.id);
    }
  }
  return next;
}

export function closeOtherWorkbenchTabs(
  state: WorkbenchTabState,
  keepTabId: WorkbenchTab["id"],
): WorkbenchTabState {
  let next = state;
  for (const tab of state.tabs) {
    if (tab.id !== MAIN_CHAT_TAB.id && tab.id !== keepTabId) {
      next = closeWorkbenchTab(next, tab.id);
    }
  }
  return next;
}

export function closeTabsToRight(
  state: WorkbenchTabState,
  tabId: WorkbenchTab["id"],
): WorkbenchTabState {
  const idx = state.tabs.findIndex(t => t.id === tabId);
  if (idx < 0) return state;
  let next = state;
  for (let i = state.tabs.length - 1; i > idx; i -= 1) {
    const t = state.tabs[i];
    if (t && t.id !== MAIN_CHAT_TAB.id) {
      next = closeWorkbenchTab(next, t.id);
    }
  }
  return next;
}

export function closeTabsForRoles(
  state: WorkbenchTabState,
  roleIds: ReadonlySet<RoleId>,
): WorkbenchTabState {
  if (roleIds.size === 0) return state;
  let next = state;
  for (const tab of state.tabs) {
    if (tab.kind === "role" && roleIds.has(tab.roleId)) {
      next = closeWorkbenchTab(next, tab.id);
    }
  }
  return next;
}

export function syncRoleTabTitles(
  state: WorkbenchTabState,
  departments: readonly DepartmentView[],
): WorkbenchTabState {
  let changed = false;
  const nextTabs = state.tabs.map(tab => {
    if (tab.kind !== "role") return tab;
    const entry = findRoleInDepartments(departments, tab.roleId);
    if (!entry) return tab;
    const nextTitle = `${entry.dept.name} · ${entry.role.profile.title}`;
    if (nextTitle === tab.title) return tab;
    changed = true;
    return { ...tab, title: nextTitle };
  });
  return changed ? { ...state, tabs: nextTabs } : state;
}

export function stepHistoryBack(state: WorkbenchTabState): WorkbenchTabState {
  for (let i = state.historyIndex - 1; i >= 0; i -= 1) {
    const target = state.history[i];
    if (target && target !== state.activeId && state.tabs.some(t => t.id === target)) {
      return { ...state, activeId: target, historyIndex: i };
    }
  }
  return state;
}

export function stepHistoryForward(state: WorkbenchTabState): WorkbenchTabState {
  for (let i = state.historyIndex + 1; i < state.history.length; i += 1) {
    const target = state.history[i];
    if (target && target !== state.activeId && state.tabs.some(t => t.id === target)) {
      return { ...state, activeId: target, historyIndex: i };
    }
  }
  return state;
}

export function canStepBack(state: WorkbenchTabState): boolean {
  for (let i = state.historyIndex - 1; i >= 0; i -= 1) {
    const id = state.history[i];
    if (id && id !== state.activeId && state.tabs.some(t => t.id === id)) return true;
  }
  return false;
}

export function canStepForward(state: WorkbenchTabState): boolean {
  for (let i = state.historyIndex + 1; i < state.history.length; i += 1) {
    const id = state.history[i];
    if (id && id !== state.activeId && state.tabs.some(t => t.id === id)) return true;
  }
  return false;
}

export function findRoleInDepartments(
  departments: readonly DepartmentView[],
  roleId: RoleId,
): { readonly dept: DepartmentView; readonly role: RoleView } | null {
  for (const dept of departments) {
    if (dept.head.id === roleId) return { dept, role: dept.head };
    const sp = dept.specialists.find(s => s.id === roleId);
    if (sp) return { dept, role: sp };
  }
  return null;
}

export function findDefaultActiveDepartmentRole(
  departments: readonly DepartmentView[],
): RoleView | null {
  const activeDept = departments.find(d => d.lifecycle !== "archived");
  if (!activeDept) return null;
  return activeDept.specialists.find(s => s.status === "active") ?? activeDept.head;
}

export function collectDepartmentRoleIds(departments: readonly DepartmentView[]): Set<RoleId> {
  const ids = new Set<RoleId>();
  for (const dept of departments) {
    ids.add(dept.head.id);
    for (const sp of dept.specialists) ids.add(sp.id);
  }
  return ids;
}

/**
 * Picks which role's built-in browser panel to show in the Inspector:
 * 1. Explicit preferredRole (e.g. clicked from takeover alert) if it has browser activity.
 * 2. activeRole when it has awaitingTakeover or liveBrowser; otherwise urgent awaitingTakeover anywhere.
 * 3. activeRole if it has lastPageSummary; otherwise scan all department roles ([head, ...specialists])
 *    by priority: liveBrowser > lastPageSummary.
 */
export function selectInspectorBrowserRole(
  activeRole: RoleView | null,
  departments: readonly DepartmentView[],
  scenes: ConsoleProjection["scenes"],
  preferredRoleId?: RoleId | null,
): RoleView | null {
  const allRoles = departments.flatMap(d => [d.head, ...d.specialists]);
  if (preferredRoleId) {
    const pref = allRoles.find(r => r.id === preferredRoleId);
    const prefScene = pref ? scenes[pref.id] : undefined;
    if (pref && prefScene && (prefScene.awaitingTakeover || prefScene.liveBrowser || prefScene.lastPageSummary)) {
      return pref;
    }
  }
  const activeScene = activeRole ? scenes[activeRole.id] : undefined;
  if (activeRole && activeScene && (activeScene.awaitingTakeover || activeScene.liveBrowser)) {
    return activeRole;
  }
  const awaiting = allRoles.find(r => scenes[r.id]?.awaitingTakeover);
  if (awaiting) return awaiting;
  if (activeRole && activeScene?.lastPageSummary) {
    return activeRole;
  }
  return allRoles.find(r => scenes[r.id]?.liveBrowser)
    ?? allRoles.find(r => scenes[r.id]?.lastPageSummary)
    ?? null;
}

export interface SidebarQuotaItem {
  readonly kind: CliChannelKind;
  readonly label: string;
  readonly percent: number;
  readonly tone: "ok" | "warn" | "danger";
}

export interface SidebarQuotaSummary {
  readonly connected: boolean;
  readonly items: readonly SidebarQuotaItem[];
  readonly text: string;
}

const CLI_SHORT_NAMES: Readonly<Record<CliChannelKind, string>> = {
  antigravity: "反重力",
  codex: "Codex",
  "claude-code": "Claude",
  opencode: "OpenCode",
};

/** Strictly reads real CLI quota buckets from cliStatus. Never fabricates numbers. */
export function summarizeCliQuotaForSidebar(cliStatus: CliStatus | null): SidebarQuotaSummary {
  if (!cliStatus) {
    return { connected: false, items: [], text: "官方额度未连接 · 点设置配置" };
  }
  const items: SidebarQuotaItem[] = [];
  for (const kind of CLI_KINDS) {
    const chStatus = cliStatus[kind];
    if (!chStatus || !chStatus.installed) continue;
    const accounts = Object.values(chStatus.accounts);
    const logged = accounts.find(a => a.loggedIn && a.quota && a.quota.groups.length > 0)
      ?? accounts.find(a => a.quota && a.quota.groups.length > 0);
    if (!logged?.quota) continue;
    const buckets = logged.quota.groups.flatMap(g => g.buckets);
    if (buckets.length === 0) continue;
    const picked = buckets.find(b => b.window === "5h")
      ?? buckets.find(b => b.window === "daily")
      ?? buckets[0]!;
    const pct = Math.max(0, Math.min(100, Math.round(picked.remainingPercent)));
    const tone: "ok" | "warn" | "danger" = pct >= 50 ? "ok" : (pct >= 20 ? "warn" : "danger");
    items.push({ kind, label: CLI_SHORT_NAMES[kind], percent: pct, tone });
  }
  if (items.length === 0) {
    return { connected: false, items: [], text: "官方额度未连接 · 点设置配置" };
  }
  const text = `额度 · ${items.map(i => `${i.label} ${i.percent}%`).join(" · ")}`;
  return { connected: true, items, text };
}

export function classifyDesktopDot(
  status: DesktopStatus | null,
  uncertain: boolean,
): "ok" | "warn" | "muted" {
  if (uncertain || !status) return "muted";
  if (status.takenOver) return "warn";
  if (status.state === "running" || status.state === "ready") return "ok";
  if (status.error) return "warn";
  return "muted";
}
