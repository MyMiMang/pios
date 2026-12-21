import { useEffect, useMemo, useState } from "react";
import type { ArtifactId, CliStatus, RoleId, WorkProgress } from "@pios/contracts";
import { formatFullModelDisplay, type ChannelOption } from "../api/catalog.ts";
import { aggregateRoleSupervision, buildRoleNameMap } from "../api/supervision-format.ts";
import type { ConsoleProjection } from "../api/types.ts";
import {
  ASYNC_ACTIVE_PHASES, formatAsyncKindTitle, formatElapsedClock, selectVisibleWorkItems, workItemKey,
} from "../api/work-tray-format.ts";
import {
  summarizeCliQuotaForSidebar, type WorkbenchTab,
} from "../api/workbench-tabs.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { ChatTopicPicker } from "./ChatTopicPicker.tsx";
import {
  BrainIcon, ClockIcon, FilesIcon, GrowthIcon, InboxIcon, MoonIcon, SearchIcon, SettingsIcon, SunIcon,
} from "./Icons.tsx";
import { PixelCatAvatar } from "./PixelCatAvatar.tsx";

interface OrcaSidebarProps {
  readonly open: boolean;
  readonly data: ConsoleProjection;
  readonly cliStatus: CliStatus | null;
  readonly channels: readonly ChannelOption[];
  readonly piSession: PiSessionActions;
  readonly workProgress: readonly WorkProgress[];
  readonly dismissedWorkKeys: ReadonlySet<string>;
  readonly departmentWorkspaces?: Readonly<Record<string, string>> | undefined;
  readonly activeTabId: WorkbenchTab["id"];
  readonly resolvedTheme: "light" | "dark";
  readonly pendingCount: number;
  readonly routinesCount: number;
  readonly pendingLearnCount: number;
  readonly quotaRefreshing?: boolean | undefined;
  readonly onSelectMain: () => void;
  readonly onSelectBrain: () => void;
  readonly onSelectRole: (roleId: RoleId) => void;
  readonly onOpenPending: () => void;
  readonly onOpenAutomation: () => void;
  readonly onOpenGrowth: () => void;
  readonly onOpenFiles: () => void;
  readonly onOpenArtifactSplit?: ((artifactId: ArtifactId) => void) | undefined;
  readonly onOpenCreateDept: () => void;
  readonly onCancelAsyncTask: (id: string) => Promise<void>;
  readonly onToggleTheme: () => void;
  readonly onOpenSettings: (tab?: "general" | "models", modelsSub?: "models" | "accounts") => void;
  readonly onRefreshQuota: () => void;
}

const COLLAPSED_DEPTS_KEY = "pios-collapsed-depts";

function readCollapsedDepts(): Set<string> {
  try {
    if (typeof localStorage === "undefined") return new Set();
    const raw = localStorage.getItem(COLLAPSED_DEPTS_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0));
  } catch {
    return new Set();
  }
}

function writeCollapsedDepts(ids: ReadonlySet<string>): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(COLLAPSED_DEPTS_KEY, JSON.stringify([...ids]));
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}

function formatWorkspaceBasename(path: string): string {
  const parts = path.trim().replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path.trim();
}

export function OrcaSidebar({
  open,
  data,
  cliStatus,
  channels,
  piSession,
  workProgress,
  dismissedWorkKeys,
  departmentWorkspaces = {},
  activeTabId,
  resolvedTheme,
  pendingCount,
  routinesCount,
  pendingLearnCount,
  quotaRefreshing = false,
  onSelectMain,
  onSelectBrain,
  onSelectRole,
  onOpenPending,
  onOpenAutomation,
  onOpenGrowth,
  onOpenFiles,
  onOpenCreateDept,
  onCancelAsyncTask,
  onToggleTheme,
  onOpenSettings,
  onRefreshQuota,
}: OrcaSidebarProps) {
  const [query, setQuery] = useState("");
  const [collapsedDepts, setCollapsedDepts] = useState<ReadonlySet<string>>(readCollapsedDepts);
  const q = query.trim().toLowerCase();

  const toggleDeptCollapsed = (deptId: string) => {
    if (q) return;
    setCollapsedDepts(prev => {
      const next = new Set(prev);
      if (next.has(deptId)) next.delete(deptId);
      else next.add(deptId);
      writeCollapsedDepts(next);
      return next;
    });
  };

  useEffect(() => {
    if (!activeTabId.startsWith("role:")) return;
    const targetRoleId = activeTabId.slice("role:".length);
    const ownerDept = data.snapshot.departments.find(
      d => d.lifecycle !== "archived"
        && (d.head.id === targetRoleId || d.specialists.some(s => s.status === "active" && s.id === targetRoleId)),
    );
    if (!ownerDept) return;
    setCollapsedDepts(prev => {
      if (!prev.has(ownerDept.id)) return prev;
      const next = new Set(prev);
      next.delete(ownerDept.id);
      writeCollapsedDepts(next);
      return next;
    });
  }, [activeTabId, data.snapshot.departments]);

  const roleNames = useMemo(() => buildRoleNameMap(data.snapshot), [data.snapshot]);
  const supervision = useMemo(
    () => aggregateRoleSupervision(data.missionTrees, roleNames),
    [data.missionTrees, roleNames],
  );
  const visibleWork = useMemo(
    () => selectVisibleWorkItems(workProgress, dismissedWorkKeys),
    [workProgress, dismissedWorkKeys],
  );
  const quotaSummary = useMemo(() => summarizeCliQuotaForSidebar(cliStatus), [cliStatus]);

  const activeDepts = data.snapshot.departments.filter(d => d.lifecycle !== "archived");
  const archivedDepts = data.snapshot.departments.filter(d => d.lifecycle === "archived");

  const filteredDepts = useMemo(() => {
    if (!q) return activeDepts;
    return activeDepts.filter(d => {
      if (d.name.toLowerCase().includes(q) || d.charter.toLowerCase().includes(q)) return true;
      if (d.head.profile.title.toLowerCase().includes(q)) return true;
      return d.specialists.some(s => s.status === "active" && s.profile.title.toLowerCase().includes(q));
    });
  }, [activeDepts, q]);

  const fileTotalCount = data.artifacts.length + data.importedFiles.length;
  const activeSeg = piSession.segments.find(s => s.active) ?? piSession.segments[0] ?? null;

  return (
    <aside
      className={`orca-sidebar${open ? "" : " is-hidden"}`}
      aria-label="工作台侧栏"
      data-orca-sidebar="true"
    >
      <div className="orca-side-search-wrap">
        <div className="orca-side-search">
          <SearchIcon />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="搜索对话、成员、文件…"
            aria-label="搜索对话、成员、文件"
            data-sidebar-search="true"
          />
        </div>
      </div>

      <div className="orca-side-scroll scroller">
        <div className="orca-side-quick">
          <button type="button" className="orca-side-row" data-side-entry="pending" onClick={onOpenPending}>
            <span className="orca-side-row-left">
              <InboxIcon />
              <span className="orca-side-row-title">待你确认</span>
            </span>
            {pendingCount > 0 && <span className="orca-side-badge tabular">{pendingCount}</span>}
          </button>

          <button
            type="button"
            className={`orca-side-row${activeTabId === "view:automation" ? " is-active" : ""}`}
            data-side-entry="automation"
            onClick={onOpenAutomation}
          >
            <span className="orca-side-row-left">
              <ClockIcon />
              <span className="orca-side-row-title">定时与自动化</span>
            </span>
            {routinesCount > 0 && <span className="orca-side-badge is-muted tabular">{routinesCount}</span>}
          </button>

          <button
            type="button"
            className={`orca-side-row${activeTabId === "view:growth" ? " is-active" : ""}`}
            data-side-entry="growth"
            onClick={onOpenGrowth}
          >
            <span className="orca-side-row-left">
              <GrowthIcon />
              <span className="orca-side-row-title">成长与复盘</span>
            </span>
            {pendingLearnCount > 0 && <span className="orca-side-badge tabular">{pendingLearnCount}</span>}
          </button>

          <button
            type="button"
            className={`orca-side-row${activeTabId === "view:files" ? " is-active" : ""}`}
            data-side-entry="files"
            onClick={onOpenFiles}
          >
            <span className="orca-side-row-left">
              <FilesIcon />
              <span className="orca-side-row-title">文件</span>
            </span>
            {fileTotalCount > 0 && <span className="orca-side-badge is-muted tabular">{fileTotalCount}</span>}
          </button>
        </div>

        <section className="orca-side-section" aria-label="助理与小组">
          <div className="orca-side-head">
            <span>助理与小组</span>
            <button
              type="button"
              id="btn-sidebar-create-dept"
              className="orca-side-add"
              title="新建专长小组"
              aria-label="新建专长小组"
              onClick={onOpenCreateDept}
            >
              +
            </button>
          </div>

          <button
            type="button"
            className={`orca-side-row${activeTabId === "chat:main" ? " is-active" : ""}`}
            data-side-pios="true"
            onClick={onSelectMain}
          >
            <span className="orca-side-row-left">
              <PixelCatAvatar variant="pios" size="sm" />
              <span className="orca-side-row-text">
                <span className="orca-side-row-title">派司</span>
                <span className="orca-side-row-sub">{activeSeg?.title || "主助理对话"}</span>
              </span>
            </span>
          </button>

          <div className="orca-side-tree">
            <div className="orca-side-topic-row" data-side-topic-row="true">
              <ChatTopicPicker
                segments={piSession.segments}
                loading={piSession.segmentsLoading}
                busy={piSession.segmentBusy}
                onRefresh={piSession.refreshSegments}
                onSelect={async segId => {
                  const ok = await piSession.selectSegment(segId);
                  if (ok) onSelectMain();
                  return ok;
                }}
                onCreate={async title => {
                  const ok = await piSession.createSegment(title);
                  if (ok) onSelectMain();
                  return ok;
                }}
                onRename={piSession.renameSegment}
                onRemove={piSession.removeSegment}
              />
            </div>

            {visibleWork.map(item => {
              const key = workItemKey(item);
              if (item.kind === "async") {
                const active = ASYNC_ACTIVE_PHASES.has(item.task.phase);
                return (
                  <div key={key} className="orca-subtask" data-sidebar-subtask={key}>
                    <span className="orca-subtask-left">
                      {active ? <span className="orca-ring-spin" aria-hidden="true" /> : <span className="dot" aria-hidden="true" />}
                      <span className="orca-subtask-name" title={formatAsyncKindTitle(item.task)}>
                        {formatAsyncKindTitle(item.task)}
                      </span>
                    </span>
                    <span className="tabular" style={{ fontSize: 10.5, color: "var(--text-tertiary)" }}>
                      {formatElapsedClock(item.task.elapsedMs)}
                    </span>
                    {active && (
                      <button
                        type="button"
                        className="orca-subtask-stop"
                        onClick={() => void onCancelAsyncTask(item.task.id)}
                      >
                        停
                      </button>
                    )}
                  </div>
                );
              }
              const paused = item.task.missionState === "paused" || item.task.phase.trim() === "已暂停";
              return (
                <div key={key} className="orca-subtask" data-sidebar-subtask={key}>
                  <span className="orca-subtask-left">
                    {paused ? <span className="dot muted" aria-hidden="true" /> : <span className="orca-ring-spin" aria-hidden="true" />}
                    <span className="orca-subtask-name" title={item.task.title}>{item.task.title}</span>
                  </span>
                  <span className="tabular" style={{ fontSize: 10.5, color: "var(--text-tertiary)" }}>
                    {formatElapsedClock(item.task.elapsedMs)}
                  </span>
                </div>
              );
            })}

            <button
              type="button"
              className={`orca-side-row${activeTabId === "chat:brain" ? " is-active" : ""}`}
              data-side-brain="true"
              onClick={onSelectBrain}
            >
              <span className="orca-side-row-left">
                <BrainIcon />
                <span className="orca-side-row-text">
                  <span className="orca-side-row-title">总控大脑</span>
                  <span className="orca-side-row-sub">强模型深度推演</span>
                </span>
              </span>
            </button>
          </div>

          {filteredDepts.map(dept => {
            const members = [dept.head, ...dept.specialists.filter(s => s.status === "active")];
            const collapsed = !q && collapsedDepts.has(dept.id);
            const deptWs = departmentWorkspaces[dept.id];
            const deptHasWarn = members.some(r => {
              const sc = data.scenes[r.id];
              const sup = supervision.byRole[r.id];
              const needsTakeover = Boolean(sc?.awaitingTakeover && sc.liveBrowser?.state !== "human_control");
              return needsTakeover || Boolean(sup && sup.activeIncidents.length > 0);
            });
            const deptWorking = members.some(r => data.scenes[r.id]?.status === "working");
            return (
              <div key={dept.id} data-side-dept={dept.id}>
                <button
                  type="button"
                  className="orca-dept-group-toggle"
                  aria-expanded={!collapsed}
                  data-dept-toggle={dept.id}
                  onClick={() => toggleDeptCollapsed(dept.id)}
                >
                  <span className="orca-dept-toggle-left">
                    <span className="orca-dept-chevron" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
                    <span className="orca-dept-name">{dept.name}</span>
                    {deptWs && (
                      <span className="orca-dept-ws-tag" title={deptWs} data-dept-workspace={dept.id}>
                        📁 {formatWorkspaceBasename(deptWs)}
                      </span>
                    )}
                  </span>
                  <span className="orca-dept-toggle-right">
                    {collapsed && (
                      deptHasWarn ? (
                        <span className="dot warn" aria-label="组内有待处理异常" />
                      ) : deptWorking ? (
                        <span className="orca-ring-spin" aria-hidden="true" />
                      ) : null
                    )}
                    <span className="tabular">{members.length} 位</span>
                  </span>
                </button>
                {!collapsed && members.map(role => {
                  const tabId = `role:${role.id}` as const;
                  const sc = data.scenes[role.id];
                  const sup = supervision.byRole[role.id];
                  const needsTakeover = Boolean(sc?.awaitingTakeover && sc.liveBrowser?.state !== "human_control");
                  const hasIncidents = Boolean(sup && sup.activeIncidents.length > 0);
                  const modelShort = formatFullModelDisplay(role.profile.modelRoute, channels);
                  return (
                    <button
                      key={role.id}
                      type="button"
                      className={`orca-side-row${activeTabId === tabId ? " is-active" : ""}`}
                      data-side-role={role.id}
                      onClick={() => onSelectRole(role.id)}
                    >
                      <span className="orca-side-row-left">
                        <PixelCatAvatar variant={role.kind === "head" ? "lead" : "member"} size="sm" />
                        <span className="orca-side-row-text">
                          <span className="orca-side-row-title">
                            {role.profile.title}{role.kind === "head" ? " · 组长" : ""}
                          </span>
                          <span className="orca-side-row-sub">
                            {needsTakeover ? "等你接手网页" : (sc?.statusLabel || modelShort)}
                          </span>
                        </span>
                      </span>
                      {(needsTakeover || hasIncidents) ? (
                        <span className="dot warn" aria-label="需要关注" />
                      ) : sc?.status === "working" ? (
                        <span className="orca-ring-spin" aria-hidden="true" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            );
          })}

          {archivedDepts.length > 0 && !q && (
            <details style={{ padding: "4px 6px", fontSize: 11.5, color: "var(--text-tertiary)" }}>
              <summary style={{ cursor: "pointer" }}>已归档小组（{archivedDepts.length}）</summary>
              <div style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 4 }}>
                {archivedDepts.map(d => (
                  <button
                    key={d.id}
                    type="button"
                    className="orca-side-row"
                    onClick={() => onSelectRole(d.head.id)}
                  >
                    <span className="orca-side-row-title">{d.name}</span>
                  </button>
                ))}
              </div>
            </details>
          )}
        </section>
      </div>

      <footer className="orca-side-footer" data-orca-sidebar-footer="true">
        <div className="orca-foot-top">
          <button
            type="button"
            id="btn-open-settings"
            className="orca-foot-btn"
            onClick={() => onOpenSettings("general")}
          >
            <SettingsIcon />
            <span>设置</span>
          </button>
          <button
            type="button"
            id="btn-theme-toggle"
            className="orca-foot-btn"
            aria-label="切换浅色或深色外观"
            onClick={onToggleTheme}
          >
            {resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
            <span>{resolvedTheme === "dark" ? "浅色" : "深色"}</span>
          </button>
        </div>

        <div className="orca-quota-row tabular" data-sidebar-quota="true">
          <button
            type="button"
            className="orca-quota-text"
            onClick={() => onOpenSettings("models", "accounts")}
            title={quotaSummary.text}
          >
            {quotaSummary.text}
          </button>
          <button
            type="button"
            className="orca-quota-refresh"
            aria-label="刷新官方额度"
            title="刷新官方额度"
            disabled={quotaRefreshing}
            onClick={onRefreshQuota}
          >
            ↻
          </button>
        </div>
      </footer>
    </aside>
  );
}
