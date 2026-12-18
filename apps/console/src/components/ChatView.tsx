import { useEffect, useRef, useState } from "react";
import type {
  ApprovalId, ArtifactId, ImportedFileRef, ImportedFileSummary, MissionId, ModelPick, RoleId, RunId,
} from "@pios/contracts";
import { findCatalogModel, type ChannelOption } from "../api/catalog.ts";
import type { ConsoleProjection, StreamDraft } from "../api/types.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { ChatApprovalInline } from "./ChatApprovalInline.tsx";
import {
  InlineConfirmCard, ModelReceiptBar, StreamingReplyCard, ThinkingIndicator, UnresolvedEffectCard,
} from "./ChatCards.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { VolumeIcon } from "./Icons.tsx";
import { MarkdownText } from "./MarkdownText.tsx";
import { PixelCatAvatar } from "./PixelCatAvatar.tsx";

interface ChatViewProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly onOpenDesktop: () => void;
  readonly activeStreams: readonly StreamDraft[];
  readonly piSession: PiSessionActions;
  readonly phase3: Phase3Actions;
  readonly channels: readonly ChannelOption[];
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
  readonly onShowToast: (msg: string) => void;
}

export function ChatView({
  isDemo,
  onOpenDesktop,
  data,
  activeStreams,
  piSession,
  phase3,
  channels,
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
  onShowToast,
}: ChatViewProps) {
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const gmRoute = data.snapshot.executive.profile.modelRoute;
  const execRoleId = data.snapshot.executive.id;
  const executiveStreams = activeStreams.filter(s => !s.roleId || s.roleId === execRoleId);
  const voiceTtsEnabled = Boolean(phase3.voiceConfig?.enabled && phase3.voiceConfig.ttsMode !== "off");
  const activeChatRunId: RunId | null =
    executiveStreams.find(s => s.missionId === null)?.runId
    ?? data.snapshot.running.find(r => r.target.kind === "chat" && r.roleId === execRoleId && (r.state === "running" || r.state === "queued"))?.id
    ?? null;

  useEffect(() => {
    if (scrollRef.current && (data.chat.length > 0 || executiveStreams.length > 0 || piSession.chatApprovals.length > 0)) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [data.chat.length, executiveStreams.length, piSession.chatApprovals.length]);

  const handleSend = async (
    payload: string,
    artIds: readonly ArtifactId[] = [],
    importRefs: readonly ImportedFileRef[] = [],
  ): Promise<boolean> => {
    if (!payload.trim() || sending) return false;
    setSending(true);
    try {
      const ok = await onSend(payload.trim(), artIds, importRefs);
      if (ok) {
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
    <div className="chat-view">
      <button className="ds-mobile-link btn btn-sm btn-soft" type="button" onClick={onOpenDesktop}>
        助理电脑 · 实时画面
      </button>
      <div className="chat-scroll scroller" ref={scrollRef}>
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
                            {item.importedFileNames?.map(name => (
                              <span key={`imp-${name}`} className="tag tag-ok">附件：{name}</span>
                            ))}
                            {item.files?.map(f => (
                              <span key={`art-${f}`} className="tag">已有成品：{f}</span>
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

                return (
                  <div key={item.id} className="msg-gm" data-chat-item={item.id}>
                    <PixelCatAvatar variant="pios" size="md" thinking={Boolean(item.isPending)} />
                    <div className="msg-gm-body">
                      {item.isPending ? (
                        <ThinkingIndicator />
                      ) : item.isError ? (
                        <div className="msg-gm-prose is-error-prose">{item.text}</div>
                      ) : (
                        <div className="msg-gm-prose">
                          <MarkdownText text={item.text} />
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
                            disabled={phase3.voiceBusyKey === `speak:${item.id}`}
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
                .map(draft => (
                  <StreamingReplyCard key={draft.key} draft={draft} />
                ))}

              <ChatApprovalInline
                approvals={piSession.chatApprovals}
                busyId={piSession.approvalBusyId}
                onRespond={piSession.respondChatApproval}
              />
            </>
          )}
        </div>
      </div>

      <ChatComposer
        channels={channels}
        gmRoute={gmRoute}
        importedFiles={data.importedFiles}
        artifacts={data.artifacts}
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
      />
    </div>
  );
}
