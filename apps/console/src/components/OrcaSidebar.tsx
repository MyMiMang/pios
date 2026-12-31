import { useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import type {
  ArtifactId, CliStatus, DepartmentView, RoleId, RoleView, SegmentSummary, WorkProgress,
} from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import type { ContextMenuPoint } from "../api/context-menu.ts";
import { resolveExecutiveChatLaneState } from "../api/host-projection-chat.ts";
import { findMissionDepartment } from "../api/mission-artifacts.ts";
import { aggregateRoleSupervision, buildRoleNameMap } from "../api/supervision-format.ts";
import type { ConsoleProjection, StreamDraft } from "../api/types.ts";
import {
  ASYNC_ACTIVE_PHASES, formatAsyncKindTitle, formatElapsedClock, selectVisibleWorkItems, workItemKey,
} from "../api/work-tray-format.ts";
import {
  summarizeCliQuotaForSidebar, type WorkbenchTab,
} from "../api/workbench-tabs.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { SidebarTopicList } from "./ChatTopicPicker.tsx";
import { IconSwapSlot } from "./ActionIconButton.tsx";
import {
  BrainIcon, ClockIcon, FilesIcon, GrowthIcon, InboxIcon, KanbanBoardIcon, MoonIcon, RefreshIcon, SearchIcon,
  SettingsIcon, SunIcon,
} from "./Icons.tsx";
import { OrcaSidebarDepartments } from "./OrcaSidebarDepartments.tsx";
import { computeSidebarSearchHits, OrcaSidebarSearchResults } from "./OrcaSidebarSearchResults.tsx";
import { RoleAvatar } from "./RoleAvatar.tsx";

interface OrcaSidebarProps {
  readonly open: boolean;
  readonly data: ConsoleProjection;
  readonly cliStatus: CliStatus | null;
  readonly channels: readonly ChannelOption[];
  readonly piSession: PiSessionActions;
  readonly workProgress: readonly WorkProgress[];
  readonly dismissedWorkKeys: ReadonlySet<string>;
  readonly activeStreams?: readonly StreamDraft[] | undefined;
  readonly brainRunning?: boolean | undefined;
  readonly departmentWorkspaces?: Readonly<Record<string, string>> | undefined;
  readonly activeTabId: WorkbenchTab["id"];
  readonly pendingActive?: boolean | undefined;
  readonly filesActive?: boolean | undefined;
  readonly resolvedTheme: "light" | "dark";
  readonly pendingCount: number;
  readonly routinesCount: number;
  readonly pendingLearnCount: number;
  readonly quotaRefreshing?: boolean | undefined;
  readonly onSelectMain: () => void;
  readonly onSelectBrain: () => void;
  readonly onSelectRole: (roleId: RoleId) => void;
  readonly onOpenPending: () => void;
  readonly onOpenBoard?: (() => void) | undefined;
  readonly onOpenAutomation: () => void;
  readonly onOpenGrowth: () => void;
  readonly onOpenFiles: () => void;
  readonly onOpenArtifactSplit?: ((artifactId: ArtifactId) => void) | undefined;
  readonly onOpenImportSplit?: ((importId: string) => void) | undefined;
  readonly onOpenCreateDept: () => void;
  readonly onCancelAsyncTask: (id: string) => Promise<void>;
  readonly onToggleTheme: () => void;
  readonly onOpenSettings: (tab?: "general" | "models", modelsSub?: "models" | "accounts") => void;
  readonly onRefreshQuota: () => void;
  readonly onContextMenuMain?: ((pos: ContextMenuPoint, activeSeg: SegmentSummary | null, canDelete: boolean) => void) | undefined;
  readonly onContextMenuTopic?: ((pos: ContextMenuPoint, seg: SegmentSummary, canDelete: boolean) => void) | undefined;
  readonly onContextMenuBrain?: ((pos: ContextMenuPoint) => void) | undefined;
  readonly onContextMenuDept?: ((pos: ContextMenuPoint, dept: DepartmentView, collapsed: boolean, toggle: () => void) => void) | undefined;
  readonly onContextMenuRole?: ((pos: ContextMenuPoint, dept: DepartmentView, role: RoleView) => void) | undefined;
}

function moreButtonPos(e: ReactMouseEvent<HTMLButtonElement>): ContextMenuPoint {
  const rect = e.currentTarget.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom + 4 };
}

const COLLAPSED_DEPTS_KEY = "pios-collapsed-depts";

function readCollapsedDepts(): Set<string> {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(COLLAPSED_DEPTS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed)
      ? new Set(parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0))
      : new Set();
  } catch { return new Set(); }
}

function writeCollapsedDepts(ids: ReadonlySet<string>): void {
  try { if (typeof localStorage !== "undefined") localStorage.setItem(COLLAPSED_DEPTS_KEY, JSON.stringify([...ids])); } catch { /* ignore */ }
}

export function OrcaSidebar({
  open,
  data,
  cliStatus,
  channels,
  piSession,
  workProgress,
  dismissedWorkKeys,
  activeStreams,
  brainRunning,
  departmentWorkspaces = {},
  activeTabId,
  pendingActive = false,
  filesActive = false,
  resolvedTheme,
  pendingCount,
  routinesCount,
  pendingLearnCount,
  quotaRefreshing = false,
  onSelectMain,
  onSelectBrain,
  onSelectRole,
  onOpenPending,
  onOpenBoard,
  onOpenAutomation,
  onOpenGrowth,
  onOpenFiles,
  onOpenArtifactSplit,
  onOpenImportSplit,
  onOpenCreateDept,
  onCancelAsyncTask,
  onToggleTheme,
  onOpenSettings,
  onRefreshQuota,
  onContextMenuMain,
  onContextMenuTopic,
  onContextMenuBrain,
  onContextMenuDept,
  onContextMenuRole,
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
  const visibleAsyncWork = useMemo(
    () => selectVisibleWorkItems(workProgress, dismissedWorkKeys).filter(
      (item): item is Extract<WorkProgress, { readonly kind: "async" }> =>
        item.kind === "async" && ASYNC_ACTIVE_PHASES.has(item.task.phase),
    ),
    [workProgress, dismissedWorkKeys],
  );
  const runningRuns = data.snapshot.running.filter(r => r.state === "running");
  const runningMissionIds = new Set(runningRuns.map(r => r.missionId));
  const activeLiveMissions = useMemo(
    () => data.snapshot.missions
      .filter(m => (m.controlState === "active" && runningMissionIds.has(m.id)) || m.controlState === "pausing")
      .slice(0, 3),
    [data.snapshot.missions, data.snapshot.running],
  );
  const quotaSummary = useMemo(
    () => summarizeCliQuotaForSidebar(cliStatus, data.runtimeView),
    [cliStatus, data.runtimeView],
  );
  const isBrainRunning = useMemo(
    () => brainRunning ?? resolveExecutiveChatLaneState({
      snapshot: data.snapshot,
      activeStreams: activeStreams ?? [],
    }).brainRunning,
    [brainRunning, data.snapshot, activeStreams],
  );

  const activeDepts = data.snapshot.departments.filter(d => d.lifecycle !== "archived");

  const filteredDepts = useMemo(() => {
    if (!q) return activeDepts;
    return activeDepts.filter(d => {
      if (d.name.toLowerCase().includes(q) || d.charter.toLowerCase().includes(q)) return true;
      if (d.head.profile.title.toLowerCase().includes(q)) return true;
      return d.specialists.some(s => s.status === "active" && s.profile.title.toLowerCase().includes(q));
    });
  }, [activeDepts, q]);

  const searchHits = useMemo(
    () => computeSidebarSearchHits({
      queryText: q,
      segments: piSession.segments,
      chat: data.chat,
      artifacts: data.artifacts,
      importedFiles: data.importedFiles,
      fileDetails: data.fileDetails,
    }),
    [q, piSession.segments, data.chat, data.artifacts, data.importedFiles, data.fileDetails],
  );

  const boardActiveCount = data.snapshot.missions.filter(
    m => m.controlState === "active" || m.controlState === "pausing" || m.controlState === "paused",
  ).length;
  const fileTotalCount = data.artifacts.length + data.importedFiles.length;
  const activeSeg = piSession.segments.find(s => s.active) ?? piSession.segments[0] ?? null;
  const canDeleteActiveTopic = Boolean(activeSeg && piSession.segments.length > 1);
  const handleCreateTopic = async () => {
    const ok = await piSession.createSegment();
    if (ok) onSelectMain();
  };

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
          <button
            type="button"
            className={`orca-side-row${pendingActive ? " is-active" : ""}`}
            aria-pressed={pendingActive}
            data-side-entry="pending"
            onClick={onOpenPending}
          >
            <span className="orca-side-row-left">
              <InboxIcon />
              <span className="orca-side-row-title">待你确认</span>
            </span>
            {pendingCount > 0 && <span className="orca-side-badge tabular">{pendingCount}</span>}
          </button>

          <button
            type="button"
            className={`orca-side-row${activeTabId === "view:board" ? " is-active" : ""}`}
            aria-pressed={activeTabId === "view:board"}
            data-side-entry="board"
            onClick={() => onOpenBoard?.()}
          >
            <span className="orca-side-row-left">
              <KanbanBoardIcon />
              <span className="orca-side-row-title">任务看板</span>
            </span>
            {boardActiveCount > 0 && <span className="orca-side-badge tabular">{boardActiveCount}</span>}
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
              <span className="orca-side-row-title">记忆与成长</span>
            </span>
            {pendingLearnCount > 0 && <span className="orca-side-badge tabular">{pendingLearnCount}</span>}
          </button>

          <button
            type="button"
            className={`orca-side-row${filesActive || activeTabId === "view:files" ? " is-active" : ""}`}
            aria-pressed={filesActive || activeTabId === "view:files"}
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

          <div
            className="orca-side-item-wrap"
            onContextMenu={e => {
              if (!onContextMenuMain) return;
              e.preventDefault();
              e.stopPropagation();
              onContextMenuMain({ x: e.clientX, y: e.clientY }, activeSeg, canDeleteActiveTopic);
            }}
          >
            <button
              type="button"
              className={`orca-side-row${activeTabId === "chat:main" ? " is-active" : ""}`}
              data-side-pios="true"
              onClick={onSelectMain}
            >
              <span className="orca-side-row-left">
                <RoleAvatar roleId={data.snapshot.executive.id} roleKind="executive" size="sm" />
                <span className="orca-side-row-title">派司</span>
              </span>
            </button>
            <div className="orca-side-row-actions">
              <button
                type="button"
                className="orca-side-action-btn"
                data-main-new-topic="true"
                aria-label="新建话题"
                title="新建话题"
                disabled={piSession.segmentBusy}
                onClick={e => {
                  e.stopPropagation();
                  void handleCreateTopic();
                }}
              >
                +
              </button>
              {onContextMenuMain && (
                <button
                  type="button"
                  className="orca-side-action-btn"
                  data-main-more="true"
                  aria-label="派司与话题更多操作"
                  title="更多操作"
                  onClick={e => {
                    e.stopPropagation();
                    onContextMenuMain(moreButtonPos(e), activeSeg, canDeleteActiveTopic);
                  }}
                >
                  ⋯
                </button>
              )}
            </div>
          </div>

          <div className="orca-side-tree">
            <SidebarTopicList
              segments={piSession.segments}
              loading={piSession.segmentsLoading}
              busy={piSession.segmentBusy}
              queryText={q}
              onSelect={async segId => {
                const ok = await piSession.selectSegment(segId);
                if (ok) onSelectMain();
                return ok;
              }}
              onFocusActive={onSelectMain}
              onContextMenuTopic={onContextMenuTopic}
            />

            {visibleAsyncWork.map(item => {
              const key = workItemKey(item);
              return (
                <div key={key} className="orca-subtask" data-sidebar-subtask={key}>
                  <span className="orca-subtask-left">
                    <span className="orca-ring-spin" aria-hidden="true" />
                    <span className="orca-subtask-name" title={formatAsyncKindTitle(item.task)}>
                      {formatAsyncKindTitle(item.task)}
                    </span>
                  </span>
                  <span className="tabular" style={{ fontSize: 10.5, color: "var(--text-tertiary)" }}>
                    {formatElapsedClock(item.task.elapsedMs)}
                  </span>
                  <button
                    type="button"
                    className="orca-subtask-stop"
                    onClick={() => void onCancelAsyncTask(item.task.id)}
                  >
                    停
                  </button>
                </div>
              );
            })}

            {activeLiveMissions.map(m => {
              const dept = findMissionDepartment(data, m);
              const targetRole = dept?.specialists.find(s => s.status === "active") ?? dept?.head ?? null;
              const pausing = m.controlState === "pausing";
              return (
                <button
                  key={`global-m-${m.id}`}
                  type="button"
                  className="orca-subtask orca-subtask-btn"
                  data-sidebar-global-mission={m.id}
                  title={dept ? `${m.title} · ${dept.name}` : m.title}
                  onClick={() => (targetRole ? onSelectRole(targetRole.id) : onSelectMain())}
                >
                  <span className="orca-subtask-left">
                    <span className="orca-ring-spin" aria-hidden="true" />
                    <span className="orca-subtask-name">{m.title}</span>
                  </span>
                  <span className="orca-subtask-badge">
                    {pausing ? "暂停中" : (dept?.name ?? "进行中")}
                  </span>
                </button>
              );
            })}

            <div
              className="orca-side-item-wrap"
              onContextMenu={e => {
                if (!onContextMenuBrain) return;
                e.preventDefault();
                e.stopPropagation();
                onContextMenuBrain({ x: e.clientX, y: e.clientY });
              }}
            >
              <button
                type="button"
                className={`orca-side-row${activeTabId === "chat:brain" ? " is-active" : ""}`}
                data-side-brain="true"
                onClick={onSelectBrain}
              >
                <span className="orca-side-row-left">
                  <BrainIcon />
                  <span className="orca-side-row-title">总控大脑</span>
                </span>
                {isBrainRunning && (
                  <span
                    className="orca-brain-dot orca-dot-pulse"
                    data-brain-sidebar-active="true"
                    aria-label="总控大脑后台推演中"
                  />
                )}
              </button>
              {onContextMenuBrain && (
                <button
                  type="button"
                  className="orca-side-more-btn"
                  data-brain-more="true"
                  aria-label="总控大脑更多操作"
                  title="更多操作"
                  onClick={e => {
                    e.stopPropagation();
                    onContextMenuBrain(moreButtonPos(e));
                  }}
                >
                  ⋯
                </button>
              )}
            </div>
          </div>

          <OrcaSidebarDepartments
            filteredDepts={filteredDepts} queryText={q} collapsedDepts={collapsedDepts}
            departmentWorkspaces={departmentWorkspaces} scenes={data.scenes} supervision={supervision}
            channels={channels} activeTabId={activeTabId} onToggleDeptCollapsed={toggleDeptCollapsed}
            onSelectRole={onSelectRole} onContextMenuDept={onContextMenuDept} onContextMenuRole={onContextMenuRole}
          />

          <OrcaSidebarSearchResults
            queryText={q} hits={searchHits} matchedDeptCount={filteredDepts.length}
            activeSegmentTitle={activeSeg?.title ?? null} onSelectMain={onSelectMain} onOpenFiles={onOpenFiles}
            onOpenArtifactSplit={onOpenArtifactSplit} onOpenImportSplit={onOpenImportSplit}
          />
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
            className="orca-icon-btn"
            aria-label={resolvedTheme === "dark" ? "切换到浅色外观" : "切换到深色外观"}
            title={resolvedTheme === "dark" ? "切换到浅色外观" : "切换到深色外观"}
            onClick={onToggleTheme}
          >
            <IconSwapSlot
              icon={<SunIcon />}
              activeIcon={<MoonIcon />}
              active={resolvedTheme === "light"}
              spin
            />
          </button>
        </div>

        <div className="orca-quota-row tabular" data-sidebar-quota="true">
          <button
            type="button"
            className="orca-quota-text"
            onClick={() => onOpenSettings("models", "accounts")}
            title={quotaSummary.detail ?? quotaSummary.text}
          >
            {quotaSummary.text}
          </button>
          <button
            type="button"
            className={`orca-quota-refresh${quotaRefreshing ? " is-spinning" : ""}`}
            data-quota-refresh-btn="sidebar"
            aria-label="刷新实时额度"
            title="实测刷新全部账号额度"
            disabled={quotaRefreshing}
            onClick={onRefreshQuota}
          >
            <span className="orca-quota-refresh-icon" aria-hidden="true"><RefreshIcon /></span>
          </button>
        </div>
      </footer>
    </aside>
  );
}
