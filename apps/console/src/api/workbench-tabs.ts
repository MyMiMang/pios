import {
  CLI_KINDS, isCliKind, type CliChannelKind, type CliStatus, type DepartmentView, type DesktopStatus,
  type RoleId, type RoleView, type RuntimeView,
} from "@pios/contracts";
import { channelName } from "./catalog.ts";
import { pickPrimaryQuotaPercent, resolveAccountUnifiedQuota } from "./quota-format.ts";
import type { ConsoleProjection } from "./types.ts";

export {
  canStepBack, canStepForward, closeOtherWorkbenchTabs, closeTabsForRoles, closeTabsToRight,
  closeWorkbenchTab, collectDepartmentRoleIds, createInitialTabState, findDefaultActiveDepartmentRole,
  findRoleInDepartments, MAIN_CHAT_TAB, openOrFocusTab, pruneMissingRoleTabs, stepHistoryBack,
  stepHistoryForward, syncRoleTabTitles, type WorkbenchTab, type WorkbenchTabState,
} from "./workbench-tab-state.ts";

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
  muse: "Muse Code",
};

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
        const quota = resolveAccountUnifiedQuota(acc, ch.kind, cliStatus);
        const pct = pickPrimaryQuotaPercent(quota.groups);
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
    const pct = pickPrimaryQuotaPercent(groups);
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
