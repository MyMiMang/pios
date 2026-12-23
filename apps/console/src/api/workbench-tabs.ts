import {
  CLI_KINDS, isCliKind, type CliChannelKind, type CliStatus, type DepartmentView, type DesktopStatus,
  type RoleId, type RoleView, type RuntimeView, type UnifiedAccountQuota, type UnifiedQuotaGroup,
} from "@pios/contracts";
import { channelName } from "./catalog.ts";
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
  readonly detail?: string;
  readonly exhaustedCount?: number;
  readonly failedCount?: number;
}

const CLI_SHORT_NAMES: Readonly<Record<CliChannelKind, string>> = {
  antigravity: "反重力",
  codex: "Codex",
  "claude-code": "Claude",
  opencode: "OpenCode",
};

function pickPrimaryPercent(groups: readonly UnifiedQuotaGroup[]): number | null {
  const buckets = groups
    .flatMap(g => g.buckets)
    .filter((b): b is typeof b & { readonly remainingPercent: number } =>
      b.remainingPercent !== null && Number.isFinite(b.remainingPercent),
    );
  if (buckets.length === 0) return null;
  const picked = buckets.find(b => b.window === "5h")
    ?? buckets.find(b => b.window === "daily")
    ?? buckets[0]!;
  return Math.max(0, Math.min(100, Math.round(picked.remainingPercent)));
}

function resolveSidebarAccountQuota(
  acc: RuntimeView["accounts"][number],
  channelKind: string,
  cliStatus: CliStatus | null,
): UnifiedAccountQuota | null {
  if (acc.quota) return acc.quota;
  if (isCliKind(channelKind)) {
    const cliAcc = cliStatus?.[channelKind]?.accounts[`${acc.channel}:${acc.id}`];
    if (cliAcc?.unifiedQuota) return cliAcc.unifiedQuota;
    if (cliAcc?.quota && cliAcc.quota.groups.length > 0) {
      return {
        state: "available",
        reason: null,
        source: "active_probe",
        tier: cliAcc.quota.tier,
        fetchedAt: cliAcc.quota.fetchedAt,
        groups: cliAcc.quota.groups,
        balance: null,
      };
    }
    if (cliAcc?.quotaState) {
      return {
        state: cliAcc.quotaState,
        reason: cliAcc.quotaReason ?? null,
        source: cliAcc.quotaSource ?? "cache",
        tier: null,
        fetchedAt: cliAcc.lastCheckedAt,
        groups: [],
        balance: null,
      };
    }
    if (!cliAcc?.loggedIn) {
      return {
        state: "logged_out",
        reason: null,
        source: "cache",
        tier: null,
        fetchedAt: null,
        groups: [],
        balance: null,
      };
    }
  }
  return null;
}

/** Strictly reads real CLI + API account quota snapshots. Never fabricates numbers. */
export function summarizeCliQuotaForSidebar(
  cliStatus: CliStatus | null,
  runtimeView?: RuntimeView | null,
): SidebarQuotaSummary {
  if (runtimeView && runtimeView.accounts.length > 0) {
    const items: SidebarQuotaItem[] = [];
    const highlights: string[] = [];
    const detailParts: string[] = [];
    let exhaustedCount = 0;
    let failedCount = 0;
    let uncheckedCount = 0;
    let unsupportedCount = 0;
    let loggedOutCount = 0;

    for (const ch of runtimeView.channels) {
      const chAccounts = runtimeView.accounts
        .filter(a => a.channel === ch.id)
        .map((acc, idx) => ({ acc, order: acc.priority ?? idx + 1 }))
        .sort((a, b) => a.order - b.order);
      if (chAccounts.length === 0) continue;

      const label = isCliKind(ch.kind) ? CLI_SHORT_NAMES[ch.kind] : channelName(runtimeView, ch.id);
      const activeFirst = [...chAccounts].sort((a, b) => Number(b.acc.active) - Number(a.acc.active));
      let channelHighlighted = false;
      const perAccDetails: string[] = [];

      for (const { acc } of activeFirst) {
        const quota = resolveSidebarAccountQuota(acc, ch.kind, cliStatus);
        if (!quota) {
          uncheckedCount += 1;
          continue;
        }
        const pct = pickPrimaryPercent(quota.groups);
        const bal = quota.balance && quota.balance.amount !== null && Number.isFinite(quota.balance.amount)
          ? `${quota.balance.currency} ${quota.balance.amount.toFixed(2)}`
          : null;
        const accName = acc.identity?.trim() || acc.id;

        if (quota.state === "exhausted") {
          exhaustedCount += 1;
          perAccDetails.push(`${accName} 已耗尽`);
        } else if (quota.state === "probe_failed") {
          failedCount += 1;
          perAccDetails.push(`${accName} 探测失败`);
        } else if (quota.state === "unsupported") {
          unsupportedCount += 1;
          perAccDetails.push(`${accName} 不支持`);
        } else if (quota.state === "logged_out") {
          loggedOutCount += 1;
          perAccDetails.push(`${accName} 未登录`);
        } else if (quota.state === "unchecked") {
          uncheckedCount += 1;
          perAccDetails.push(`${accName} 未检测`);
        } else if (pct !== null) {
          perAccDetails.push(`${accName} ${pct}%`);
          if (!channelHighlighted) {
            channelHighlighted = true;
            highlights.push(`${label} ${pct}%`);
            if (isCliKind(ch.kind)) {
              const tone: "ok" | "warn" | "danger" = pct >= 50 ? "ok" : (pct >= 20 ? "warn" : "danger");
              items.push({ kind: ch.kind, label, percent: pct, tone });
            }
          }
        } else if (bal) {
          perAccDetails.push(`${accName} ${bal}`);
          if (!channelHighlighted) {
            channelHighlighted = true;
            highlights.push(`${label} ${bal}`);
          }
        }
      }

      if (perAccDetails.length > 0) {
        detailParts.push(`${label}：${perAccDetails.join(" / ")}`);
      }
    }

    const issueTags: string[] = [];
    if (exhaustedCount > 0) issueTags.push(`${exhaustedCount} 耗尽`);
    if (failedCount > 0) issueTags.push(`${failedCount} 异常`);
    const detail = detailParts.join("；");

    if (highlights.length > 0) {
      const segs = [...highlights.slice(0, 2), ...issueTags];
      return {
        connected: true,
        items,
        text: `额度 · ${segs.join(" · ")}`,
        ...(detail ? { detail } : {}),
        exhaustedCount,
        failedCount,
      };
    }
    if (exhaustedCount > 0 || failedCount > 0) {
      return {
        connected: true,
        items,
        text: `额度 · ${issueTags.join(" · ")}`,
        ...(detail ? { detail } : {}),
        exhaustedCount,
        failedCount,
      };
    }
    if (uncheckedCount > 0) {
      return {
        connected: false,
        items,
        text: "额度 · 待实测（点击刷新）",
        ...(detail ? { detail } : {}),
        exhaustedCount,
        failedCount,
      };
    }
    if (unsupportedCount > 0 && loggedOutCount === 0) {
      return {
        connected: false,
        items,
        text: "额度 · 当前渠道不支持查询",
        ...(detail ? { detail } : {}),
        exhaustedCount,
        failedCount,
      };
    }
    return {
      connected: false,
      items,
      text: "官方额度未连接 · 点设置配置",
      ...(detail ? { detail } : {}),
      exhaustedCount,
      failedCount,
    };
  }

  if (!cliStatus) {
    return { connected: false, items: [], text: "官方额度未连接 · 点设置配置" };
  }
  const items: SidebarQuotaItem[] = [];
  let exhaustedCount = 0;
  let failedCount = 0;
  for (const kind of CLI_KINDS) {
    const chStatus = cliStatus[kind];
    if (!chStatus || !chStatus.installed) continue;
    const accounts = Object.values(chStatus.accounts);
    for (const acc of accounts) {
      const st = acc.unifiedQuota?.state ?? acc.quotaState;
      if (st === "exhausted") exhaustedCount += 1;
      else if (st === "probe_failed") failedCount += 1;
    }
    const logged = accounts.find(a => a.loggedIn && ((a.unifiedQuota?.groups.length ?? 0) > 0 || (a.quota?.groups.length ?? 0) > 0))
      ?? accounts.find(a => (a.unifiedQuota?.groups.length ?? 0) > 0 || (a.quota?.groups.length ?? 0) > 0);
    const groups = logged?.unifiedQuota?.groups ?? logged?.quota?.groups ?? [];
    const pct = pickPrimaryPercent(groups);
    if (pct === null) continue;
    const tone: "ok" | "warn" | "danger" = pct >= 50 ? "ok" : (pct >= 20 ? "warn" : "danger");
    items.push({ kind, label: CLI_SHORT_NAMES[kind], percent: pct, tone });
  }
  const issueTags: string[] = [];
  if (exhaustedCount > 0) issueTags.push(`${exhaustedCount} 耗尽`);
  if (failedCount > 0) issueTags.push(`${failedCount} 异常`);
  if (items.length === 0) {
    if (issueTags.length > 0) {
      return { connected: true, items: [], text: `额度 · ${issueTags.join(" · ")}`, exhaustedCount, failedCount };
    }
    return { connected: false, items: [], text: "官方额度未连接 · 点设置配置" };
  }
  const segs = [...items.map(i => `${i.label} ${i.percent}%`), ...issueTags];
  return { connected: true, items, text: `额度 · ${segs.join(" · ")}`, exhaustedCount, failedCount };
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
