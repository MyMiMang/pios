import { useEffect, useRef, useState } from "react";
import type { ApprovalId, MissionId, ModelPick, RoleId } from "@pios/contracts";
import { findChannelModel } from "../api/catalog.ts";
import type { ApprovalDisplay, ConsoleProjection } from "../api/types.ts";
import { ChevronDownIcon, ClipIcon, SplitIcon } from "./Icons.tsx";
import { ModelPickerPopover } from "./ModelPickerPopover.tsx";

const SAMPLE_FILES = ["春季场馆平面图.pdf", "华东客户名单.xlsx", "去年活动总结.docx"] as const;

export function InlineConfirmCard({
  approval,
  onRespond,
}: {
  readonly approval: ApprovalDisplay;
  readonly onRespond: (id: ApprovalId, approve: boolean) => void;
}) {
  const isPending = approval.state === "pending";
  return (
    <div className={`confirm-inline${isPending ? "" : " is-done"}`} data-confirm-id={approval.id}>
      <div className="ci-who">
        {approval.who}
        {isPending ? " · 需要你点个头" : ""}
      </div>
      <div className="ci-what">{approval.what}</div>
      {isPending ? (
        <div className="ci-actions">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onRespond(approval.id, true)}>
            {approval.yesText}
          </button>
          <button type="button" className="btn btn-sm" onClick={() => onRespond(approval.id, false)}>
            {approval.noText}
          </button>
        </div>
      ) : (
        <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>{approval.note}</div>
      )}
    </div>
  );
}

interface ChatViewProps {
  readonly data: ConsoleProjection;
  readonly replyMissionId: MissionId | null;
  readonly onSelectExecutiveModel: (next: ModelPick) => void;
  readonly onSend: (text: string, files: readonly string[]) => void;
  readonly onTurnTopic: () => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onRespondApproval: (id: ApprovalId, approve: boolean) => void;
  readonly onPeekSpecialist: (roleId: RoleId) => void;
  readonly onGoFiles: () => void;
  readonly onSetReplyMission: (id: MissionId | null) => void;
  readonly onOpenModelSettings: () => void;
}

export function ChatView({
  data,
  replyMissionId,
  onSelectExecutiveModel,
  onSend,
  onTurnTopic,
  onPauseMission,
  onResumeMission,
  onRespondApproval,
  onPeekSpecialist,
  onGoFiles,
  onSetReplyMission,
  onOpenModelSettings,
}: ChatViewProps) {
  const [text, setText] = useState("");
  const [attachedFiles, setAttachedFiles] = useState<readonly string[]>([]);
  const [modelPopOpen, setModelPopOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);

  const gmRoute = data.snapshot.executive.profile.modelRoute;
  const gmModelInfo = findChannelModel(gmRoute.provider, gmRoute.model);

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

  const handleSend = (override?: string) => {
    const payload = (override ?? text).trim();
    if (!payload) return;
    onSend(payload, override ? [] : attachedFiles);
    if (!override) {
      setText("");
      setAttachedFiles([]);
    }
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
  };

  const replyMission = replyMissionId
    ? data.snapshot.missions.find(m => m.id === replyMissionId) ?? null
    : null;

  return (
    <div className="chat-view">
      <div className="chat-scroll scroller" ref={scrollRef}>
        <div className="chat-stream">
          {data.chat.length === 0 ? (
            <div className="welcome-empty">
              <div className="gm-orb" style={{ width: 42, height: 42, borderRadius: 12, fontSize: 16 }}>总</div>
              <h2>你好，我是你的总经理</h2>
              <p>不用预先建部门，也不用管怎么分工。想聊什么直接说；有事要落地，我来建部门、挑合适的员工同步做完交给你。</p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center", marginTop: 6 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => handleSend("帮我新开个项目，做一份春季新品发布会方案和活动排期表，先别往外发。")}
                >
                  试试安排第一件事
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => handleSend("帮我把给合作方的开场白润色得自然克制一点。")}
                >
                  先随便聊一句
                </button>
              </div>
            </div>
          ) : (
            data.chat.map(item => {
              if (item.role === "divider") {
                return <div key={item.id} className="topic-divider"><span>{item.text}</span></div>;
              }
              if (item.role === "user") {
                return (
                  <div key={item.id} className="msg-user-wrap">
                    <div className="msg-user">
                      {item.text}
                      {item.files && item.files.length > 0 && (
                        <div className="msg-user-files">
                          {item.files.map(f => <span key={f} className="tag tag-ok">{f}</span>)}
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
                ? data.snapshot.departments.find(d => d.missionId === mission.id) ?? null
                : null;
              const note = mission ? data.missionNotes[mission.id] : undefined;
              const approval = item.approvalId
                ? data.approvals.find(a => a.id === item.approvalId) ?? null
                : null;
              const isPaused = mission?.controlState === "paused";
              const isDone = mission?.controlState === "completed";
              const firstSp = dept?.specialists[0];

              return (
                <div key={item.id} className="msg-gm">
                  <div className="gm-orb" aria-hidden="true">总</div>
                  <div className="msg-gm-body">
                    <div className="msg-gm-prose">{item.text}</div>
                    {mission && (
                      <div className={`progress-card${isPaused ? " is-paused" : ""}`} data-proj-id={mission.id}>
                        <div className="pc-top">
                          <div className="pc-title-side">
                            <span className="pc-title">{mission.title}</span>
                            <span className="pc-status">
                              <span className={`dot${isDone ? "" : (isPaused ? " muted" : " accent")}`} />
                              {isDone
                                ? "已完成，文件已放好"
                                : isPaused
                                  ? "已暂停"
                                  : `正在做 · ${dept ? dept.specialists.length : 0} 位员工干活中`}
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
                            ) : isPaused ? (
                              <button type="button" className="btn btn-sm btn-soft" onClick={() => onResumeMission(mission.id)}>继续做</button>
                            ) : (
                              <button type="button" className="btn btn-sm" onClick={() => onPauseMission(mission.id)}>暂停</button>
                            )}
                          </div>
                        </div>

                        {dept && (
                          <div className="pc-team">
                            <span style={{ fontWeight: 550, color: "var(--text-primary)" }}>{dept.head.profile.title}</span>
                            <span>→</span>
                            {dept.specialists.map(sp => {
                              const spModel = findChannelModel(sp.profile.modelRoute.provider, sp.profile.modelRoute.model).model.shortName;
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
                          {!isDone && (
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
                    {approval && <InlineConfirmCard approval={approval} onRespond={onRespondApproval} />}
                    {!mission && item.gmModelLabel && (
                      <div className="msg-gm-meta">{item.gmModelLabel} · {item.time}</div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Bottom Floating Minimal Composer with Integrated Upward GM Model & Thinking Selector */}
      <div className="composer-shell">
        <div className="composer-box" ref={composerRef}>
          {modelPopOpen && (
            <ModelPickerPopover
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
            <div className="file-pick-menu" role="menu" aria-label="选择要传的文件">
              {SAMPLE_FILES.map(f => (
                <button
                  key={f}
                  type="button"
                  className="ex-item"
                  onClick={() => {
                    if (!attachedFiles.includes(f)) setAttachedFiles(prev => [...prev, f]);
                    setFileMenuOpen(false);
                  }}
                >
                  <strong>{f}</strong>
                  <span>只读传给总经理，不会改你的原文件</span>
                </button>
              ))}
            </div>
          )}

          {(replyMission || attachedFiles.length > 0) && (
            <div className="composer-chips">
              {replyMission && (
                <span className="c-chip">
                  补充到：{replyMission.title}
                  <button type="button" aria-label="取消补充" onClick={() => onSetReplyMission(null)}>×</button>
                </span>
              )}
              {attachedFiles.map(f => (
                <span key={f} className="c-chip file">
                  {f}
                  <button
                    type="button"
                    aria-label="移除文件"
                    onClick={() => setAttachedFiles(prev => prev.filter(x => x !== f))}
                  >
                    ×
                  </button>
                </span>
              ))}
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
                handleSend();
              }
            }}
            placeholder={
              replyMission
                ? "输入想补充给这个项目的要求…"
                : "直接跟总经理说，聊想法、安排做事，或定条规矩…"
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
                {gmRoute.thinking && <span className="composer-model-think">· {gmRoute.thinking}思考</span>}
                <ChevronDownIcon />
              </button>
              <button
                type="button"
                className="icon-action"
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
            <button type="button" id="btn-send" className="btn btn-primary btn-sm" onClick={() => handleSend()}>
              发送
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
