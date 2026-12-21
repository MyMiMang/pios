import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import type {
  ApprovalId, ArtifactId, ImportedFileRef, ImportedFileSummary, MissionId, ModelPick,
  PromptTemplateView, RoleId, RunId, WorkProgress,
} from "@pios/contracts";
import { findCatalogModel, type ChannelOption } from "../api/catalog.ts";
import { resolveAttachmentFallbackPrompt } from "../api/chat-format.ts";
import { buildMissionSupervisionSummary, buildRoleNameMap } from "../api/supervision-format.ts";
import type { TeamProvisionDraft } from "../api/team-templates.ts";
import type { ConsoleProjection, StreamDraft, ToolTraceEntry } from "../api/types.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { BackgroundWorkTray } from "./BackgroundWorkTray.tsx";
import { ChatApprovalInline } from "./ChatApprovalInline.tsx";
import {
  ChatErrorBubble, InlineConfirmCard, ModelReceiptBar, StreamingReplyCard, ThinkingIndicator,
  UnresolvedEffectCard,
} from "./ChatCards.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { VolumeIcon } from "./Icons.tsx";
import { MarkdownText } from "./MarkdownText.tsx";
import { PixelCatAvatar } from "./PixelCatAvatar.tsx";
import { MissionSupervisionSection } from "./SupervisionStrip.tsx";
import { ToolTraceBlock } from "./ToolTraceBlock.tsx";

const EMPTY_DISMISSED: ReadonlySet<string> = new Set();
const NOOP_CANCEL = async () => {};
const NOOP_DISMISS = () => {};

interface ChatViewProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly onOpenDesktop: () => void;
  readonly activeStreams: readonly StreamDraft[];
  readonly toolTraces?: readonly ToolTraceEntry[] | undefined;
  readonly workProgress?: readonly WorkProgress[] | undefined;
  readonly dismissedWorkKeys?: ReadonlySet<string> | undefined;
  readonly onCancelAsyncTask?: ((id: string) => Promise<void>) | undefined;
  readonly onDismissWorkItem?: ((key: string) => void) | undefined;
  readonly onGoDepartments?: (() => void) | undefined;
  readonly piSession: PiSessionActions;
  readonly phase3: Phase3Actions;
  readonly channels: readonly ChannelOption[];
  readonly prompts: readonly PromptTemplateView[];
  readonly replyMissionId: MissionId | null;
  readonly importBusyKey: string | null;
  readonly onSelectExecutiveModel: (next: ModelPick) => void;
  readonly onSend: (
    text: string,
    artifactIds: readonly ArtifactId[],
    importedFiles: readonly ImportedFileRef[],
  ) => Promise<boolean>;
  readonly onImportLocalFile: (file: File) => Promise<ImportedFileSummary | null>;
  readonly onRemoveImport: (id: string, name?: string) => Promise<boolean>;
  readonly onPreviewImport: (id: string) => void;
  readonly onTurnTopic: () => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onCancelMission: (id: MissionId) => void;
  readonly onConfirmEffects: (missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) => void;
  readonly onRespondApproval: (id: ApprovalId, approve: boolean, answer?: string) => void;
  readonly onPeekSpecialist: (roleId: RoleId) => void;
  readonly onGoFiles: () => void;
  readonly onSetReplyMission: (id: MissionId | null) => void;
  readonly onOpenModelSettings: () => void;
  readonly onOpenTeamPlan?: ((draft: TeamProvisionDraft) => void) | undefined;
  readonly onShowToast: (msg: string) => void;
}

export function ChatView({
  isDemo,
  onOpenDesktop,
  data,
  activeStreams,
  toolTraces = [],
  workProgress = [],
  dismissedWorkKeys,
  onCancelAsyncTask,
  onDismissWorkItem,
  onGoDepartments,
  piSession,
  phase3,
  channels,
  prompts,
  replyMissionId,
  importBusyKey,
  onSelectExecutiveModel,
  onSend,
  onImportLocalFile,
  onRemoveImport,
  onPreviewImport,
  onTurnTopic,
  onPauseMission,
  onResumeMission,
  onCancelMission,
  onConfirmEffects,
  onRespondApproval,
  onPeekSpecialist,
  onGoFiles,
  onSetReplyMission,
  onOpenModelSettings,
  onOpenTeamPlan,
  onShowToast,
}: ChatViewProps) {
  const [sending, setSending] = useState(false);
  const [viewDragOver, setViewDragOver] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const dropIngestRef = useRef<((files: readonly File[]) => Promise<void>) | null>(null);
  const clearViewDrag = useCallback(() => setViewDragOver(false), []);

  useEffect(() => {
    if (!viewDragOver) return;
    const reset = () => setViewDragOver(false);
    window.addEventListener("dragend", reset);
    window.addEventListener("drop", reset);
    return () => {
      window.removeEventListener("dragend", reset);
      window.removeEventListener("drop", reset);
    };
  }, [viewDragOver]);

  const handleViewDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!viewDragOver) setViewDragOver(true);
  };

  const handleViewDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setViewDragOver(false);
    }
  };

  const handleViewDrop = (e: DragEvent<HTMLDivElement>) => {
    const list = e.dataTransfer?.files;
    if (!list || list.length === 0) {
      setViewDragOver(false);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    setViewDragOver(false);
    void dropIngestRef.current?.(Array.from(list));
  };

  const gmRoute = data.snapshot.executive.profile.modelRoute;
  const execRoleId = data.snapshot.executive.id;
  const roleNames = buildRoleNameMap(data.snapshot);
  const currentSegmentId = data.snapshot.company.segmentId;
  const executiveStreams = activeStreams.filter(
    s => (!s.roleId || s.roleId === execRoleId) && (!s.segmentId || s.segmentId === currentSegmentId),
  );
  const streamTextLen = executiveStreams.reduce((sum, s) => sum + s.text.length, 0);
  const voiceTtsEnabled = Boolean(phase3.voiceConfig?.enabled && phase3.voiceConfig.ttsMode !== "off");
  const activeChatRunId: RunId | null =
    executiveStreams.find(s => s.missionId === null)?.runId
    ?? data.snapshot.running.find(r => r.target.kind === "chat" && r.roleId === execRoleId && (r.state === "running" || r.state === "queued"))?.id
    ?? null;

  useEffect(() => {
    shouldAutoScrollRef.current = true;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [currentSegmentId]);

  useEffect(() => {
    if (
      shouldAutoScrollRef.current
      && scrollRef.current
      && (data.chat.length > 0 || executiveStreams.length > 0 || piSession.chatApprovals.length > 0)
    ) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [data.chat.length, executiveStreams.length, streamTextLen, piSession.chatApprovals.length]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    shouldAutoScrollRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
  };

  const handleSend = async (
    payload: string,
    artIds: readonly ArtifactId[] = [],
    importRefs: readonly ImportedFileRef[] = [],
  ): Promise<boolean> => {
    const hasAttach = artIds.length > 0 || importRefs.length > 0;
    if ((!payload.trim() && !hasAttach) || sending) return false;
    const imgCount = importRefs.filter(r => r.mediaType.toLowerCase().startsWith("image/")).length;
    const finalText = payload.trim() || resolveAttachmentFallbackPrompt({
      imageCount: imgCount,
      fileCount: artIds.length + (importRefs.length - imgCount),
    });
    setSending(true);
    try {
      const ok = await onSend(finalText, artIds, importRefs);
      if (ok) {
        shouldAutoScrollRef.current = true;
        requestAnimationFrame(() => {
          if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        });
      }
      return ok;
    } finally {
      setSending(false);
    }
  };

  const replyMission = replyMissionId
    ? data.snapshot.missions.find(m => m.id === replyMissionId) ?? null
    : null;

  const renderedApprovalIds = new Set(
    data.chat.map(item => item.approvalId).filter((id): id is ApprovalId => Boolean(id)),
  );
  const orphanPendingApprovals = data.approvals.filter(
    a => a.state === "pending" && !renderedApprovalIds.has(a.id),
  );
  const streamedMessageIds = new Set(executiveStreams.map(s => s.messageId).filter(Boolean));

  return (
    <div
      className="chat-view"
      style={{ position: "relative" }}
      data-chat-drag-over={viewDragOver ? "true" : undefined}
      onDragOver={handleViewDragOver}
      onDragLeave={handleViewDragLeave}
      onDrop={handleViewDrop}
    >
      {viewDragOver && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: "absolute",
            inset: 12,
            zIndex: 30,
            pointerEvents: "none",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: "var(--r-lg)",
            border: "2px dashed var(--accent)",
            background: "var(--accent-soft)",
          }}
        >
          <span className="tag tag-accent" style={{ fontSize: 13.5, padding: "6px 14px" }}>
            松手即可导入图片或文件到本条消息
          </span>
        </div>
      )}
      <button className="ds-mobile-link btn btn-sm btn-soft" type="button" onClick={onOpenDesktop}>
        助理电脑 · 实时画面
      </button>
      <div className="chat-scroll scroller" ref={scrollRef} onScroll={handleScroll}>
        <div className="chat-stream">
          {data.chat.length === 0 && executiveStreams.length === 0 ? (
            <div className="welcome-empty">
              <PixelCatAvatar variant="pios" size="lg" />
              <h2>你好，我是派司</h2>
              <p>想聊什么直接说；有复杂的事要落地，我来按需拉起专长小组一起做完交给你。</p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center", marginTop: 6 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleSend("帮我新开个项目，做一份春季新品发布会方案和活动排期表，先别往外发。")}
                >
                  试试安排第一件事
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleSend("帮我把给合作方的开场白润色得自然克制一点。")}
                >
                  先随便聊一句
                </button>
              </div>
            </div>
          ) : (
            <>
              {data.chat.map(item => {
                if (item.isPending && item.messageId && streamedMessageIds.has(item.messageId)) {
                  return null;
                }
                if (item.role === "divider") {
                  return <div key={item.id} className="topic-divider"><span>{item.text}</span></div>;
                }
                if (item.role === "user") {
                  const hasImports = Boolean(item.importedFileNames && item.importedFileNames.length > 0);
                  const hasFiles = Boolean(item.files && item.files.length > 0);
                  return (
                    <div key={item.id} className="msg-user-wrap">
                      <div className="msg-user">
                        {item.text}
                        {(hasImports || hasFiles) && (
                          <div className="msg-user-files">
                            {item.importedFileNames?.map((name, idx) => (
                              <span key={`imp-${idx}-${name}`} className="tag tag-ok">附件：{name}</span>
                            ))}
                            {item.files?.map((f, idx) => (
                              <span key={`art-${idx}-${f}`} className="tag">已有成品：{f}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }

                const mission = item.missionId
                  ? data.snapshot.missions.find(m => m.id === item.missionId) ?? null
                  : null;
                const dept = mission
                  ? (data.snapshot.departments.find(d => d.missionId === mission.id)
                    ?? (() => {
                      const taskDeptId = data.snapshot.tasks.find(t => t.missionId === mission.id)?.departmentId;
                      return taskDeptId
                        ? data.snapshot.departments.find(d => d.id === taskDeptId) ?? null
                        : null;
                    })())
                  : null;
                const note = mission ? data.missionNotes[mission.id] : undefined;
                const approval = item.approvalId
                  ? data.approvals.find(a => a.id === item.approvalId) ?? null
                  : null;
                const missionUnresolved = mission
                  ? data.unresolvedEffects.filter(u => u.missionId === mission.id)
                  : [];
                const isPausing = mission?.controlState === "pausing";
                const isPaused = mission?.controlState === "paused";
                const isDone = mission?.controlState === "completed";
                const isCancelled = mission?.controlState === "cancelled";
                const hasUnresolved = missionUnresolved.length > 0;
                const firstSp = dept?.specialists[0];
                const missionTree = mission ? data.missionTrees[mission.id] : undefined;
                const supervision = missionTree ? buildMissionSupervisionSummary(missionTree, roleNames) : null;
                const itemTraces = item.messageId
                  ? toolTraces.filter(t => t.messageId === item.messageId && t.roleId === execRoleId)
                  : [];

                return (
                  <div
                    key={item.id}
                    className="msg-gm"
                    data-chat-item={item.id}
                    data-chat-lane={item.chatLane}
                  >
                    <PixelCatAvatar variant="pios" size="md" thinking={Boolean(item.isPending)} />
                    <div className="msg-gm-body">
                      {item.chatLane === "brain" && (
                        <div className="chat-lane-row">
                          <span className="chat-lane-badge" data-lane-badge="brain">
                            <span className="chat-lane-dot" aria-hidden="true" />
                            总控大脑
                          </span>
                        </div>
                      )}
                      {itemTraces.length > 0 && <ToolTraceBlock traces={itemTraces} />}
                      {item.isPending ? (
                        <ThinkingIndicator />
                      ) : item.isError ? (
                        <ChatErrorBubble
                          text={item.text}
                          failureKey={item.failureKey}
                          diagnosticSummary={item.diagnosticSummary}
                          gmModelLabel={item.gmModelLabel}
                          time={item.time}
                        />
                      ) : (
                        <div className="msg-gm-prose">
                          <MarkdownText
                            text={item.text}
                            onOpenTeamPlan={onOpenTeamPlan}
                            teamPlanChannels={channels}
                            teamPlanFallbackModel={gmRoute}
                          />
                        </div>
                      )}

                      {mission && (
                        <div className={`progress-card${isPaused || isPausing ? " is-paused" : ""}`} data-proj-id={mission.id}>
                          <div className="pc-top">
                            <div className="pc-title-side">
                              <span className="pc-title">{mission.title}</span>
                              <span className="pc-status">
                                <span
                                  className={`dot${isDone ? "" : (isPausing ? " warn" : (isPaused || isCancelled ? " muted" : " accent"))}`}
                                />
                                {isDone
                                  ? "已完成，文件已放好"
                                  : isCancelled
                                    ? "已取消"
                                    : isPausing
                                      ? "正在安全停下…"
                                      : isPaused
                                        ? (hasUnresolved ? "已暂停 · 有结果待核实" : "已暂停")
                                        : `正在做 · ${dept ? dept.specialists.length : 0} 位成员协作中`}
                              </span>
                              {supervision && supervision.activeIncidentCount > 0 && (
                                <span
                                  className={`tag ${supervision.ownerEscalatedIncidents.length > 0 ? "tag-danger" : "tag-warn"}`}
                                  data-mission-incident-count={supervision.activeIncidentCount}
                                >
                                  {supervision.ownerEscalatedIncidents.length > 0
                                    ? `需老板关注 · ${supervision.ownerEscalatedIncidents.length}`
                                    : `${supervision.activeIncidentCount} 项异常待处理`}
                                </span>
                              )}
                            </div>
                            <div className="pc-actions">
                              {firstSp && (
                                <button type="button" className="btn btn-sm btn-soft" onClick={() => onPeekSpecialist(firstSp.id)}>
                                  看看现场
                                </button>
                              )}
                              {isDone ? (
                                <button type="button" className="btn btn-sm btn-soft" onClick={onGoFiles}>看文件</button>
                              ) : isPausing ? (
                                <button type="button" className="btn btn-sm" disabled>停下中…</button>
                              ) : isPaused ? (
                                <>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-soft"
                                    disabled={hasUnresolved}
                                    onClick={() => onResumeMission(mission.id)}
                                  >
                                    继续做
                                  </button>
                                  {!isDemo && (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-danger-ghost"
                                      disabled={hasUnresolved}
                                      onClick={() => onCancelMission(mission.id)}
                                    >
                                      取消这件事
                                    </button>
                                  )}
                                </>
                              ) : !isCancelled ? (
                                <button type="button" className="btn btn-sm" onClick={() => onPauseMission(mission.id)}>暂停</button>
                              ) : null}
                            </div>
                          </div>

                          {dept && (
                            <div className="pc-team">
                              <span style={{ fontWeight: 550, color: "var(--text-primary)" }}>{dept.head.profile.title}</span>
                              <span>→</span>
                              {dept.specialists.map(sp => {
                                const spModel = findCatalogModel(channels, sp.profile.modelRoute.provider, sp.profile.modelRoute.model).model.shortName;
                                return (
                                  <button
                                    key={sp.id}
                                    type="button"
                                    className="pc-member"
                                    onClick={() => onPeekSpecialist(sp.id)}
                                  >
                                    {sp.profile.title} <span>{spModel}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {note && <div className="pc-update">{note.latestUpdate}</div>}

                          {supervision && (
                            <MissionSupervisionSection
                              summary={supervision}
                              onPeekRole={onPeekSpecialist}
                            />
                          )}

                          <div className="pc-foot">
                            <span>当时由 {note?.gmSnapshotLabel ?? item.gmModelLabel} 安排 · {note?.updatedAt ?? item.time}</span>
                            {mission.controlState === "active" && (
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                style={{ height: 24, padding: "0 6px", fontSize: 12 }}
                                onClick={() => onSetReplyMission(mission.id)}
                              >
                                + 补充一句
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {missionUnresolved.map(u => (
                        <UnresolvedEffectCard key={u.runId} item={u} onConfirm={onConfirmEffects} />
                      ))}

                      {approval && <InlineConfirmCard approval={approval} onRespond={onRespondApproval} />}

                      <div className="msg-gm-foot-row">
                        <div className="msg-gm-foot-main">
                          {item.receipt ? (
                            <ModelReceiptBar receipt={item.receipt} time={item.time} />
                          ) : (
                            !mission && item.gmModelLabel && (
                              <div className="msg-gm-meta">{item.gmModelLabel} · {item.time}</div>
                            )
                          )}
                        </div>
                        {voiceTtsEnabled && !item.isPending && !item.isError && item.text.trim() && (
                          <button
                            type="button"
                            className={`msg-speak-btn${phase3.speakingId === item.id ? " is-speaking" : ""}`}
                            data-speak-msg={item.id}
                            disabled={phase3.speakingId !== item.id && phase3.voiceBusyKey === `speak:${item.id}`}
                            onClick={() => void phase3.speakText(item.text, item.id)}
                          >
                            <VolumeIcon />
                            <span>{phase3.speakingId === item.id ? "停止" : "朗读"}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {orphanPendingApprovals.map(card => (
                <InlineConfirmCard key={card.id} approval={card} onRespond={onRespondApproval} />
              ))}

              {executiveStreams
                .filter(draft => draft.messageId !== null || draft.text.trim().length > 0)
                .map(draft => {
                  const streamTraces = toolTraces.filter(
                    t => t.runId === draft.runId || (draft.messageId !== null && t.messageId === draft.messageId),
                  );
                  return <StreamingReplyCard key={draft.key} draft={draft} traces={streamTraces} />;
                })}

              <ChatApprovalInline
                approvals={piSession.chatApprovals}
                busyId={piSession.approvalBusyId}
                onRespond={piSession.respondChatApproval}
              />
            </>
          )}
        </div>
      </div>

      <BackgroundWorkTray
        items={workProgress}
        dismissedKeys={dismissedWorkKeys ?? EMPTY_DISMISSED}
        onCancelAsyncTask={onCancelAsyncTask ?? NOOP_CANCEL}
        onDismissItem={onDismissWorkItem ?? NOOP_DISMISS}
        onOpenDepartments={onGoDepartments}
      />

      <ChatComposer
        channels={channels}
        gmRoute={gmRoute}
        importedFiles={data.importedFiles}
        artifacts={data.artifacts}
        skills={data.skillCatalog?.skills ?? []}
        prompts={prompts}
        replyMission={replyMission}
        activeChatRunId={activeChatRunId}
        importBusyKey={importBusyKey}
        sending={sending}
        piSession={piSession}
        phase3={phase3}
        onSelectExecutiveModel={onSelectExecutiveModel}
        onSend={handleSend}
        onImportLocalFile={onImportLocalFile}
        onRemoveImport={onRemoveImport}
        onPreviewImport={onPreviewImport}
        onTurnTopic={onTurnTopic}
        onSetReplyMission={onSetReplyMission}
        onOpenModelSettings={onOpenModelSettings}
        onShowToast={onShowToast}
        externalDragOver={viewDragOver}
        onClearExternalDrag={clearViewDrag}
        dropIngestRef={dropIngestRef}
      />
    </div>
  );
}
