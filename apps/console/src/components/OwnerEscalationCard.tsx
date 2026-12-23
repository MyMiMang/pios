import { useEffect, useRef, useState } from "react";
import type { ConsoleSnapshot, IncidentId, ModelPick, RoleId, TaskId } from "@pios/contracts";
import {
  findCatalogModel, formatChannelShortBadge, formatFullModelDisplay, formatThinkingLabel,
  type ChannelOption,
} from "../api/catalog.ts";
import type { FormattedIncident } from "../api/supervision-format.ts";
import type { UnresolvedEffectItem } from "../api/types.ts";
import { findRoleInDepartments } from "../api/workbench-tabs.ts";
import { ChevronDownIcon } from "./Icons.tsx";
import { ModelPickerPopover, type PickerPlacement } from "./ModelPickerPopover.tsx";

export interface OwnerEscalationCardListProps {
  readonly incidents: readonly FormattedIncident[];
  readonly snapshot: ConsoleSnapshot;
  readonly unresolvedEffects: readonly UnresolvedEffectItem[];
  readonly channels: readonly ChannelOption[];
  readonly busyId?: string | null | undefined;
  readonly popoverPlacement?: PickerPlacement | undefined;
  readonly onRetryTask: (
    taskId: TaskId,
    opts?: { readonly incidentId?: IncidentId; readonly selection?: ModelPick; readonly note?: string },
  ) => Promise<boolean>;
  readonly onResolveIncident: (incidentId: IncidentId, note?: string) => Promise<boolean>;
}

function resolveRoleContext(snapshot: ConsoleSnapshot, roleId: RoleId): {
  readonly deptName: string | null;
  readonly modelRoute: ModelPick;
} {
  const entry = findRoleInDepartments(snapshot.departments, roleId);
  if (entry) return { deptName: entry.dept.name, modelRoute: entry.role.profile.modelRoute };
  return { deptName: null, modelRoute: snapshot.executive.profile.modelRoute };
}

function SingleEscalationCard({
  incident,
  snapshot,
  unresolvedEffects,
  channels,
  externalBusy,
  popoverPlacement,
  onRetryTask,
  onResolveIncident,
}: {
  readonly incident: FormattedIncident;
  readonly snapshot: ConsoleSnapshot;
  readonly unresolvedEffects: readonly UnresolvedEffectItem[];
  readonly channels: readonly ChannelOption[];
  readonly externalBusy: boolean;
  readonly popoverPlacement: PickerPlacement;
  readonly onRetryTask: OwnerEscalationCardListProps["onRetryTask"];
  readonly onResolveIncident: OwnerEscalationCardListProps["onResolveIncident"];
}) {
  const [selectedModel, setSelectedModel] = useState<ModelPick | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [localBusy, setLocalBusy] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && e.target instanceof Node && !pickerRef.current.contains(e.target)) {
        setPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPickerOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [pickerOpen]);

  const busy = externalBusy || localBusy;
  const roleCtx = resolveRoleContext(snapshot, incident.ownerRoleId);
  const currentModelLabel = formatFullModelDisplay(roleCtx.modelRoute, channels);
  const hasPendingMissionEffects = unresolvedEffects.some(u =>
    u.runId === incident.runId || (incident.missionId !== null && u.missionId === incident.missionId),
  );
  const hasUnknownEffects = incident.kind === "unknown_effects" && hasPendingMissionEffects;
  const pickedInfo = selectedModel ? findCatalogModel(channels, selectedModel.provider, selectedModel.model) : null;

  const handleSwapRetry = async () => {
    if (!incident.taskId || !selectedModel || busy || hasPendingMissionEffects) return;
    setLocalBusy(true);
    setPickerOpen(false);
    try {
      await onRetryTask(incident.taskId, { incidentId: incident.id, selection: selectedModel });
    } finally {
      setLocalBusy(false);
    }
  };

  const handleSameRetry = async () => {
    if (!incident.taskId || busy || hasPendingMissionEffects) return;
    setLocalBusy(true);
    try {
      await onRetryTask(incident.taskId, { incidentId: incident.id });
    } finally {
      setLocalBusy(false);
    }
  };

  const handleResolve = async () => {
    if (busy || hasUnknownEffects) return;
    setLocalBusy(true);
    try {
      await onResolveIncident(incident.id);
    } finally {
      setLocalBusy(false);
    }
  };

  return (
    <article className="escalation-card" data-owner-escalation-card={incident.id}>
      <div className="escalation-head">
        <div className="escalation-head-left">
          <span className="tag tag-warn">异常升级 · 等你拍板</span>
          <span className="escalation-who">
            {roleCtx.deptName ? `${roleCtx.deptName} · ` : ""}{incident.ownerRoleName}
          </span>
        </div>
        <span className="tag" title="该成员当前绑定的模型">当前模型：{currentModelLabel}</span>
      </div>

      {incident.taskTitle && (
        <div className="escalation-task">涉及任务：{incident.taskTitle}</div>
      )}

      <div className="escalation-summary">{incident.summaryText}</div>

      {incident.resolutionNote && (
        <div className="escalation-note">上级说明：{incident.resolutionNote}</div>
      )}

      {hasPendingMissionEffects ? (
        <div className="notice-box warn" style={{ fontSize: 12 }}>
          这项任务关联尚未核查结果的外部操作，请先在下方「外部操作待核查」卡核对完成后再重试或关闭，避免重复执行。
        </div>
      ) : (
        incident.taskId && (
          <div className="escalation-picker-row" ref={pickerRef}>
            <div className="mp-trigger-wrap">
              <button
                type="button"
                className="mp-trigger"
                style={{ width: "100%", justifyContent: "space-between" }}
                data-escalation-model-picker={incident.id}
                aria-haspopup="dialog"
                aria-expanded={pickerOpen}
                disabled={busy || channels.length === 0}
                onClick={() => setPickerOpen(v => !v)}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  {pickedInfo && selectedModel ? (
                    <>
                      <span className="mp-ch-badge">{formatChannelShortBadge(pickedInfo.channel)}</span>
                      <span className="mp-trigger-label">{pickedInfo.model.shortName}</span>
                      {selectedModel.thinking && (
                        <span className="mp-trigger-effort">· {formatThinkingLabel(selectedModel.thinking)}</span>
                      )}
                    </>
                  ) : (
                    <span className="mp-trigger-label" style={{ color: "var(--text-tertiary)" }}>
                      选择要切换的健康模型（可选）
                    </span>
                  )}
                </span>
                <ChevronDownIcon />
              </button>

              {pickerOpen && (
                <ModelPickerPopover
                  channels={channels}
                  current={selectedModel ?? roleCtx.modelRoute}
                  title="选择替换模型与思考等级"
                  subtitle="选定后点「换模型并重试」，会先切模型再重启这项任务。"
                  placement={popoverPlacement}
                  showSettingsLink={false}
                  disabled={busy}
                  onSelect={pick => setSelectedModel(pick)}
                  onClose={() => setPickerOpen(false)}
                />
              )}
            </div>
          </div>
        )
      )}

      <div className="escalation-actions">
        {!hasPendingMissionEffects && incident.taskId && (
          <>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-escalation-retry-swap={incident.id}
              disabled={busy || !selectedModel}
              onClick={() => void handleSwapRetry()}
            >
              {busy ? "处理中…" : "换模型并重试"}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-soft"
              data-escalation-retry-same={incident.id}
              disabled={busy}
              onClick={() => void handleSameRetry()}
            >
              用当前模型重试
            </button>
          </>
        )}
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          data-escalation-resolve={incident.id}
          disabled={busy || hasUnknownEffects}
          onClick={() => void handleResolve()}
        >
          先停下 / 知道了
        </button>
      </div>
    </article>
  );
}

export function OwnerEscalationCardList({
  incidents,
  snapshot,
  unresolvedEffects,
  channels,
  busyId = null,
  popoverPlacement = "above-left",
  onRetryTask,
  onResolveIncident,
}: OwnerEscalationCardListProps) {
  if (incidents.length === 0) return null;
  return (
    <div className="escalation-stack" data-owner-escalation-list="true" aria-label="异常升级待拍板列表">
      {incidents.map(incident => (
        <SingleEscalationCard
          key={incident.id}
          incident={incident}
          snapshot={snapshot}
          unresolvedEffects={unresolvedEffects}
          channels={channels}
          externalBusy={Boolean(busyId && (busyId === incident.id || busyId === incident.taskId))}
          popoverPlacement={popoverPlacement}
          onRetryTask={onRetryTask}
          onResolveIncident={onResolveIncident}
        />
      ))}
    </div>
  );
}
