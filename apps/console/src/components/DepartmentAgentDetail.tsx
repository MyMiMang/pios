import type {
  BrowserLiveFrame, BrowserTarget, RoleId, RoleView, RunId,
} from "@pios/contracts";
import type { MissionSupervisionSummary, RoleSupervisionItem } from "../api/supervision-format.ts";
import { formatRoleToolCapLabel, formatSkillRefLabel } from "../api/tools-admin-format.ts";
import type { SpecialistScene, StreamDraft, ToolTraceEntry } from "../api/types.ts";
import { ControlledStepList } from "./ControlledStepList.tsx";
import { DepartmentLiveStream } from "./DepartmentDirectChat.tsx";
import { HostBrowserPanel } from "./HostBrowserPanel.tsx";
import { RoleSupervisionPanel } from "./SupervisionStrip.tsx";
import { ToolTraceBlock } from "./ToolTraceBlock.tsx";

const BROWSER_SLOTS = [
  "4 月 18 日 · 下午场（含上午搭建）",
  "4 月 17 日晚进场 · 4 月 18 日全天",
] as const;

interface DepartmentAgentDetailProps {
  readonly isDemo: boolean;
  readonly role: RoleView;
  readonly scene: SpecialistScene;
  readonly canEditRole?: boolean | undefined;
  readonly canRetireRole?: boolean | undefined;
  readonly activeStreams: readonly StreamDraft[];
  readonly toolTraces: readonly ToolTraceEntry[];
  readonly roleSupervision: RoleSupervisionItem | null;
  readonly missionSupervision: MissionSupervisionSummary | null;
  readonly browserBusyRunId: RunId | null;
  readonly browserReleaseNotice: { readonly roleId: RoleId; readonly text: string } | null;
  readonly onEditRole?: (() => void) | undefined;
  readonly onRetireRole?: (() => void) | undefined;
  readonly onTakeover: (roleId: RoleId) => void;
  readonly onHostTakeover: (roleId: RoleId) => void;
  readonly onHostRelease: (roleId: RoleId) => void;
  readonly onFetchBrowserFrame?: ((target: BrowserTarget) => Promise<BrowserLiveFrame | null>) | undefined;
  readonly onUpdateBrowser: (roleId: RoleId, patch: { selectedSlot?: string; rehearsalIncluded?: boolean }) => void;
  /** 仅限离线单元测试检验步骤展开态；生产入口严禁传 true。 */
  readonly defaultStepsExpanded?: boolean | undefined;
  /** 仅限离线单元测试检验步骤“展开全部”态；默认 false。 */
  readonly defaultStepsShowAll?: boolean | undefined;
}

export function DepartmentAgentDetail({
  isDemo,
  role,
  scene,
  canEditRole = false,
  canRetireRole = false,
  activeStreams,
  toolTraces,
  roleSupervision,
  missionSupervision,
  browserBusyRunId,
  browserReleaseNotice,
  onEditRole,
  onRetireRole,
  onTakeover,
  onHostTakeover,
  onHostRelease,
  onFetchBrowserFrame,
  onUpdateBrowser,
  defaultStepsExpanded = false,
  defaultStepsShowAll = false,
}: DepartmentAgentDetailProps) {
  const roleTraces = toolTraces.filter(t => t.roleId === role.id);
  const showEdit = Boolean(canEditRole && onEditRole);
  const showRetire = Boolean(canRetireRole && onRetireRole);

  return (
    <div className="agent-detail-pane scroller agent-pane-enter" data-agent-detail-pane={role.id}>
      {(showEdit || showRetire) && (
        <div className="agent-detail-actions-bar" data-agent-detail-actions="true">
          <div className="agent-detail-actions-left">
            <span className="agent-detail-actions-label">角色与模型设定</span>
            {showEdit && (
              <button type="button" id="btn-edit-role" className="btn btn-sm btn-soft" onClick={onEditRole}>
                调整角色与模型
              </button>
            )}
          </div>
          {showRetire && (
            <button type="button" id="btn-retire-role" className="btn btn-sm btn-danger-ghost" onClick={onRetireRole}>
              停用成员
            </button>
          )}
        </div>
      )}

      <div style={{ fontSize: 14, color: "var(--text-primary)", lineHeight: 1.6 }}>{scene.task}</div>

      <DepartmentLiveStream role={role} streams={activeStreams} />

      {roleTraces.length > 0 && <ToolTraceBlock traces={roleTraces} />}

      <RoleSupervisionPanel
        roleKind={role.kind}
        roleSummary={roleSupervision}
        missionSummary={missionSupervision}
      />

      {(role.profile.skillRefs.length > 0 || role.profile.toolCaps.length > 0) && (
        <div className="role-cap-box" data-role-grants="true">
          {role.profile.skillRefs.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="role-cap-group-title">已分配技能：</span>
              {role.profile.skillRefs.map(ref => (
                <span key={ref} className="tag tag-ok">{formatSkillRefLabel(ref)}</span>
              ))}
            </div>
          )}
          {role.profile.toolCaps.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="role-cap-group-title">已开放工具：</span>
              {role.profile.toolCaps.map(cap => (
                <span key={cap} className="tag">{formatRoleToolCapLabel(cap)}</span>
              ))}
            </div>
          )}
        </div>
      )}

      {!isDemo ? (
        <>
          <HostBrowserPanel
            roleId={role.id}
            worker={scene.liveWorker}
            browser={scene.liveBrowser ?? null}
            pageSummary={scene.lastPageSummary ?? null}
            screenshotIndex={scene.screenshotIndex ?? null}
            busyRunId={browserBusyRunId}
            releaseNotice={browserReleaseNotice?.roleId === role.id ? browserReleaseNotice.text : null}
            onTakeover={onHostTakeover}
            onRelease={onHostRelease}
            onFetchFrame={onFetchBrowserFrame}
          />
          <div className="notice-box" style={{ display: "flex", flexDirection: "column", gap: 8, color: "var(--text-primary)" }}>
            {(scene.docPreview ?? []).map(line => <div key={line}>{line}</div>)}
          </div>
        </>
      ) : scene.hasBrowser ? (
        <>
          <div className={`browser-box${scene.takeover === "taken" ? " is-taken" : ""}`}>
            <div className="browser-top">
              <span className={`dot${scene.takeover === "taken" ? " accent" : ""}`} />
              <div className="browser-addr">{scene.browserUrl}</div>
              <span>{scene.takeover === "taken" ? "你正在操作" : "正在看网页"}</span>
            </div>
            <div className="browser-content">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 14 }}>上海展馆 B 馆 · 春季可用档期</strong>
                <span className={`tag ${scene.rehearsalIncluded ? "tag-ok" : "tag-warn"}`}>
                  {scene.rehearsalIncluded ? "已包含提前彩排时段" : "未含彩排时段"}
                </span>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {BROWSER_SLOTS.map(slot => {
                  const active = scene.selectedSlot === slot;
                  return (
                    <button
                      key={slot}
                      type="button"
                      className={`btn btn-sm${active ? " btn-soft" : ""}`}
                      disabled={scene.takeover !== "taken"}
                      onClick={() => onUpdateBrowser(role.id, { selectedSlot: slot })}
                    >
                      {active ? `✓ ${slot}` : slot}
                    </button>
                  );
                })}
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={scene.takeover !== "taken"}
                  onClick={() => onUpdateBrowser(role.id, { rehearsalIncluded: !scene.rehearsalIncluded })}
                >
                  切换是否含彩排
                </button>
              </div>
              <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                当前选中：<strong>{scene.selectedSlot}</strong>
              </div>
            </div>
            <div className={`takeover-strip${scene.takeover === "taken" ? " is-live" : ""}`}>
              <span
                style={{
                  fontSize: 12.5,
                  color: scene.takeover === "taken" ? "var(--accent)" : "var(--text-secondary)",
                  fontWeight: scene.takeover === "taken" ? 600 : 400,
                }}
              >
                {scene.takeover === "taken"
                  ? "正在由你操作 · 成员已停手等你，直接点上面网页即可"
                  : scene.takeover === "returned"
                    ? "已交回 · 成员正按你刚选的结果继续处理"
                    : "它在用内置浏览器看网页，你随时可以接手自己点"}
              </span>
              <button
                type="button"
                id="btn-takeover"
                className={`btn btn-sm ${scene.takeover === "taken" ? "btn-primary" : "btn-soft"}`}
                disabled={scene.takeover === "taking" || scene.takeover === "returning" || scene.status === "paused"}
                onClick={() => onTakeover(role.id)}
              >
                {scene.takeover === "taken"
                  ? "交回给它继续"
                  : scene.takeover === "taking"
                    ? "正在交给你…"
                    : scene.takeover === "returning"
                      ? "正在交回…"
                      : "我来接手操作"}
              </button>
            </div>
          </div>

          {scene.tableRows && scene.tableRows.length > 0 && (
            <div style={{ border: "1px solid var(--border-hairline)", borderRadius: "var(--r-md)", overflow: "hidden" }}>
              <table className="clean-table">
                <thead>
                  <tr><th>环节</th><th>原来排的时间</th><th>调顺之后</th></tr>
                </thead>
                <tbody>
                  {scene.tableRows.map(row => (
                    <tr key={row.cells[0]} className={row.tone === "warn" ? "warn-row" : (row.tone === "ok" ? "ok-row" : "")}>
                      <td style={{ fontWeight: 550 }}>{row.cells[0]}</td>
                      <td style={{ color: "var(--text-secondary)" }}>{row.cells[1]}</td>
                      <td style={{ fontWeight: 600 }}>{row.cells[2]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : (
        <div className="notice-box" style={{ display: "flex", flexDirection: "column", gap: 8, color: "var(--text-primary)" }}>
          {(scene.docPreview ?? []).map(line => <div key={line}>{line}</div>)}
        </div>
      )}

      {scene.steps.length > 0 && (
        <ControlledStepList
          items={scene.steps}
          getItemKey={(step, idx) => `${idx}-${step}`}
          variant="flat"
          className="fold-steps"
          itemUnit="步"
          summary={`刚才做了哪几步（${scene.steps.length} 步）`}
          defaultExpanded={defaultStepsExpanded}
          defaultShowAll={defaultStepsShowAll}
          dataAttributes={{ "data-agent-steps": scene.steps.length }}
          renderItem={(step, idx) => (
            <div className="csl-plain-step" data-agent-step-index={idx}>
              <span className="csl-step-index tabular">{idx + 1}.</span>
              <span className="csl-step-text">{step}</span>
            </div>
          )}
        />
      )}
    </div>
  );
}
