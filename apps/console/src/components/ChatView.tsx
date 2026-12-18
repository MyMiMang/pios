import { useEffect, useRef, useState } from "react";
import type {
  ApprovalId, ArtifactId, ImportedFileRef, ImportedFileSummary, MissionId, ModelPick, RoleId, RunId,
} from "@pios/contracts";
import { findCatalogModel, formatThinkingLabel, type ChannelOption } from "../api/catalog.ts";
import { toImportedFileRef } from "../api/tools-admin-format.ts";
import type { ConsoleProjection, StreamDraft } from "../api/types.ts";
import { InlineConfirmCard, ModelReceiptBar, StreamingReplyCard, ThinkingIndicator, UnresolvedEffectCard } from "./ChatCards.tsx";
import { ChatImportPicker } from "./ChatImportPicker.tsx";
import { ChevronDownIcon, ClipIcon, SplitIcon } from "./Icons.tsx";
import { MarkdownText } from "./MarkdownText.tsx";
import { ModelPickerPopover } from "./ModelPickerPopover.tsx";
import { PixelCatAvatar } from "./PixelCatAvatar.tsx";

interface ChatViewProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly onOpenDesktop: () => void;
  readonly activeStreams: readonly StreamDraft[];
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
}

export function ChatView({
  isDemo,
  onOpenDesktop,
  data,
  activeStreams,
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
}: ChatViewProps) {
  const [text, setText] = useState("");
  const [selectedArtifactIds, setSelectedArtifactIds] = useState<readonly ArtifactId[]>([]);
  const [selectedImportIds, setSelectedImportIds] = useState<readonly string[]>([]);
  const [sending, setSending] = useState(false);
  const [modelPopOpen, setModelPopOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);

  const gmRoute = data.snapshot.executive.profile.modelRoute;
  const gmModelInfo = findCatalogModel(channels, gmRoute.provider, gmRoute.model);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (!composerRef.current) return;
      if (e.target instanceof Node && !composerRef.current.contains(e.target)) {
        setModelPopOpen(false);
        setFileMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModelPopOpen(false);
        setFileMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (replyMissionId && inputRef.current) inputRef.current.focus();
  }, [replyMissionId]);

  useEffect(() => {
    if (scrollRef.current && (data.chat.length > 0 || activeStreams.length > 0)) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [data.chat.length, activeStreams.length]);

  const validSelectedImports = selectedImportIds
    .map(id => data.importedFiles.find(f => f.id === id))
    .filter((f): f is ImportedFileSummary => Boolean(f));

  const validSelectedArtifacts = selectedArtifactIds
    .filter(id => data.artifacts.some(a => a.id === id));

  const handleToggleImport = (id: string) => {
    setSelectedImportIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleToggleArtifact = (id: ArtifactId) => {
    setSelectedArtifactIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleRemoveImport = async (id: string, name: string): Promise<boolean> => {
    const ok = await onRemoveImport(id, name);
    if (ok) setSelectedImportIds(prev => prev.filter(x => x !== id));
    return ok;
  };

  const handleSend = async (override?: string) => {
    const payload = (override ?? text).trim();
    if (!payload || sending) return;
    setSending(true);
    try {
      const importRefs = override ? [] : validSelectedImports.map(toImportedFileRef);
      const artIds = override ? [] : validSelectedArtifacts;
      const ok = await onSend(payload, artIds, importRefs);
      if (ok && !override) {
        setText("");
        setSelectedArtifactIds([]);
        setSelectedImportIds([]);
        setFileMenuOpen(false);
      }
    } finally {
      setSending(false);
    }
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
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
  const streamedMessageIds = new Set(activeStreams.map(s => s.messageId).filter(Boolean));

  return (
    <div className="chat-view">
      <button className="ds-mobile-link btn btn-sm btn-soft" type="button" onClick={onOpenDesktop}>
        助理电脑 · 实时画面
      </button>
      <div className="chat-scroll scroller" ref={scrollRef}>
        <div className="chat-stream">
          {data.chat.length === 0 && activeStreams.length === 0 ? (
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
                              <span key={`imp-${name}`} className="tag tag-ok">参考资料：{name}</span>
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

                      {item.receipt ? (
                        <ModelReceiptBar receipt={item.receipt} time={item.time} />
                      ) : (
                        !mission && item.gmModelLabel && (
                          <div className="msg-gm-meta">{item.gmModelLabel} · {item.time}</div>
                        )
                      )}
                    </div>
                  </div>
                );
              })}

              {orphanPendingApprovals.map(card => (
                <InlineConfirmCard key={card.id} approval={card} onRespond={onRespondApproval} />
              ))}

              {activeStreams
                .filter(draft => draft.messageId !== null || draft.text.trim().length > 0)
                .map(draft => (
                  <StreamingReplyCard key={draft.key} draft={draft} />
                ))}
            </>
          )}
        </div>
      </div>

      <div className="composer-shell">
        <div className="composer-box" ref={composerRef}>
          {modelPopOpen && (
            <ModelPickerPopover
              channels={channels}
              current={gmRoute}
              onSelect={onSelectExecutiveModel}
              onClose={() => setModelPopOpen(false)}
              onOpenSettings={() => {
                setModelPopOpen(false);
                onOpenModelSettings();
              }}
            />
          )}

          {fileMenuOpen && (
            <ChatImportPicker
              importedFiles={data.importedFiles}
              artifacts={data.artifacts}
              selectedImportIds={selectedImportIds}
              selectedArtifactIds={selectedArtifactIds}
              busyKey={importBusyKey}
              onImportLocalFile={onImportLocalFile}
              onToggleImport={handleToggleImport}
              onPreviewImport={onPreviewImport}
              onRemoveImport={handleRemoveImport}
              onToggleArtifact={handleToggleArtifact}
              onClose={() => setFileMenuOpen(false)}
            />
          )}

          {(replyMission || validSelectedImports.length > 0 || validSelectedArtifacts.length > 0) && (
            <div className="composer-chips">
              {replyMission && (
                <span className="c-chip">
                  补充到：{replyMission.title}
                  <button type="button" aria-label="取消补充" onClick={() => onSetReplyMission(null)}>×</button>
                </span>
              )}
              {validSelectedImports.map(imp => (
                <span key={imp.id} className="c-chip import" data-attached-import={imp.id}>
                  参考资料：{imp.name}
                  <button
                    type="button"
                    aria-label={`移除参考资料 ${imp.name}`}
                    onClick={() => handleToggleImport(imp.id)}
                  >
                    ×
                  </button>
                </span>
              ))}
              {validSelectedArtifacts.map(artId => {
                const title = data.artifacts.find(a => a.id === artId)?.title ?? artId;
                return (
                  <span key={artId} className="c-chip file" data-attached-artifact={artId}>
                    已有成品：{title}
                    <button
                      type="button"
                      aria-label={`移除成品 ${title}`}
                      onClick={() => handleToggleArtifact(artId)}
                    >
                      ×
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          <textarea
            ref={inputRef}
            id="chat-input"
            className="composer-input"
            rows={1}
            value={text}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              replyMission
                ? "输入想补充给这个项目的要求…"
                : "直接跟派司说，聊想法、安排做事，或输入 /skill:技能名 调用技能…"
            }
          />

          <div className="composer-foot">
            <div className="composer-left">
              <button
                type="button"
                id="btn-composer-model"
                className="composer-model-btn"
                aria-expanded={modelPopOpen}
                aria-haspopup="dialog"
                onClick={() => {
                  setModelPopOpen(prev => !prev);
                  setFileMenuOpen(false);
                }}
              >
                <span className="composer-model-label">{gmModelInfo.model.shortName}</span>
                {gmRoute.thinking && (
                  <span className="composer-model-think">· {formatThinkingLabel(gmRoute.thinking)}思考</span>
                )}
                <ChevronDownIcon />
              </button>
              <button
                type="button"
                id="btn-chat-attach"
                className="icon-action"
                aria-expanded={fileMenuOpen}
                onClick={() => {
                  setFileMenuOpen(prev => !prev);
                  setModelPopOpen(false);
                }}
              >
                <ClipIcon /> 传文件
              </button>
              <button type="button" className="icon-action" onClick={onTurnTopic}>
                <SplitIcon /> 翻篇
              </button>
            </div>
            <button
              type="button"
              id="btn-send"
              className="btn btn-primary btn-sm"
              disabled={sending || !text.trim()}
              onClick={() => void handleSend()}
            >
              {sending ? "发送中…" : "发送"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
