import { isImeEvent } from "../utils/ime.ts";
import { useEffect, useRef, useState } from "react";
import type { ApprovalId, ArtifactId, MissionId, SegmentId } from "@pios/contracts";
import type { ConsoleProjection } from "../api/types.ts";
import type { ActiveModal } from "../state/useConsoleApp.ts";
import { InlineConfirmCard } from "./ChatCards.tsx";

interface ActionDialogsProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly modal: ActiveModal;
  readonly drawerOpen: boolean;
  readonly revisingBusy: boolean;
  readonly topicBusy?: boolean | undefined;
  readonly onCloseModal: () => void;
  readonly onCloseDrawer: () => void;
  readonly onRespondApproval: (id: ApprovalId, approve: boolean, answer?: string) => void;
  readonly onRevise: (artifactId: ArtifactId, instructions: string) => void;
  readonly onPauseAll: () => void;
  readonly onConfirmCancelMission?: ((missionId: MissionId) => void) | undefined;
  readonly onRenameTopic?: ((segmentId: SegmentId, title: string) => Promise<boolean>) | undefined;
  readonly onDeleteTopic?: ((segmentId: SegmentId) => Promise<boolean>) | undefined;
}

export function ActionDialogs({
  isDemo,
  data,
  modal,
  drawerOpen,
  revisingBusy,
  topicBusy = false,
  onCloseModal,
  onCloseDrawer,
  onRespondApproval,
  onRevise,
  onPauseAll,
  onConfirmCancelMission,
  onRenameTopic,
  onDeleteTopic,
}: ActionDialogsProps) {
  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const [reviseText, setReviseText] = useState("");
  const [topicTitle, setTopicTitle] = useState(modal?.kind === "renameTopic" ? modal.currentTitle : "");
  const isGeneralModal = modal?.kind === "revise"
    || modal?.kind === "pauseAll"
    || modal?.kind === "cancelMission"
    || modal?.kind === "renameTopic"
    || modal?.kind === "deleteTopic";

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (isGeneralModal && modal) {
      if (modal.kind === "revise") {
        setReviseText(isDemo ? "在开场前多加一个 15 分钟嘉宾自由寒暄环节，整体往后微调顺一下" : "");
      } else if (modal.kind === "renameTopic") {
        setTopicTitle(modal.currentTitle);
      }
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [isGeneralModal, modal, isDemo]);

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    const onClose = () => {
      dlg.returnValue = "";
      onCloseModal();
    };
    let downOut = false;
    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => { downOut = isOutside(e); };
    const onUp = (e: PointerEvent) => { if (downOut && isOutside(e)) dlg.close(); };
    dlg.addEventListener("close", onClose);
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("close", onClose);
      dlg.removeEventListener("pointerdown", onDown);
      dlg.removeEventListener("pointerup", onUp);
    };
  }, [onCloseModal]);

  const reviseArtifact = modal?.kind === "revise"
    ? (data.artifacts.find(a => a.id === modal.artifactId)
      ?? data.snapshot.recent.find(a => a.id === modal.artifactId)
      ?? null)
    : null;

  const dialogTitle = modal?.kind === "revise"
    ? `让小组接着改 ${reviseArtifact?.title ?? "文件"}`
    : modal?.kind === "pauseAll"
      ? "暂停所有正在做的事？"
      : modal?.kind === "cancelMission"
        ? `取消整个项目「${modal.title}」？`
        : modal?.kind === "renameTopic"
          ? "重命名当前话题"
          : modal?.kind === "deleteTopic"
            ? `删除话题「${modal.title}」？`
            : "";

  const submitRenameTopic = async () => {
    if (modal?.kind !== "renameTopic" || !onRenameTopic || topicBusy || !topicTitle.trim()) return;
    const ok = await onRenameTopic(modal.segmentId, topicTitle.trim());
    if (ok) onCloseModal();
  };

  const submitDeleteTopic = async () => {
    if (modal?.kind !== "deleteTopic" || !onDeleteTopic || topicBusy) return;
    const ok = await onDeleteTopic(modal.segmentId);
    if (ok) onCloseModal();
  };

  return (
    <>
      {drawerOpen && (
        <div
          className="drawer-mask"
          id="confirm-drawer"
          onClick={e => { if (e.target === e.currentTarget) onCloseDrawer(); }}
        >
          <aside className="drawer-panel" aria-label="等你确认">
            <div className="drawer-head">
              <strong style={{ fontSize: 15 }}>等你确认</strong>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onCloseDrawer}>关闭</button>
            </div>
            <div className="drawer-body scroller">
              {(() => {
                const pendingApprovals = data.approvals.filter(a => a.state === "pending");
                return pendingApprovals.length === 0 ? (
                  <div className="notice-box" style={{ textAlign: "center" }}>目前没有需要你确认的事。</div>
                ) : (
                  pendingApprovals.map(a => (
                    <InlineConfirmCard key={a.id} approval={a} onRespond={onRespondApproval} />
                  ))
                );
              })()}
            </div>
          </aside>
        </div>
      )}

      <dialog ref={dlgRef} id="dlg-modal" aria-labelledby="dlg-modal-title">
        {isGeneralModal && modal && (
          <>
            <div className="dlg-head">
              <h1 id="dlg-modal-title">{dialogTitle}</h1>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onCloseModal}>关闭</button>
            </div>

            {modal.kind === "revise" && reviseArtifact && (
              <>
                <div className="dlg-body scroller">
                  <div className="notice-box">
                    {isDemo
                      ? `改完会生成全新一版，原来的「第 ${reviseArtifact.version} 版」会完整保留，随时能对照看改了哪里。`
                      : `派司会另开一个新项目安排小组按新要求改一版，原来的「第 ${reviseArtifact.version} 版」会完整保留，随时可导出。`}
                  </div>
                  <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>想怎么改</span>
                    <textarea
                      id="input-revise-instruction"
                      className="text-input text-area"
                      rows={3}
                      value={reviseText}
                      disabled={revisingBusy}
                      placeholder="写清楚想补充、精简或调整的地方，例如：补充关键时间节点并把语气改得更简洁直接…"
                      onChange={e => setReviseText(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !isImeEvent(e)) {
                          e.preventDefault();
                          if (!revisingBusy && reviseText.trim()) onRevise(reviseArtifact.id, reviseText);
                        }
                      }}
                    />
                  </label>
                </div>
                <div className="dlg-foot">
                  <button type="button" className="btn" disabled={revisingBusy} onClick={onCloseModal}>取消</button>
                  <button
                    type="button"
                    id="btn-confirm-revise"
                    className="btn btn-primary"
                    disabled={revisingBusy || !reviseText.trim()}
                    onClick={() => onRevise(reviseArtifact.id, reviseText)}
                  >
                    {revisingBusy ? "提交中…" : "发给小组改新版"}
                  </button>
                </div>
              </>
            )}

            {modal.kind === "pauseAll" && (
              <>
                <div className="dlg-body">
                  <p style={{ margin: 0 }}>所有小组会立刻停下手里的活，未处理的确认卡片也会暂时失效。之后随时可以点恢复继续。</p>
                </div>
                <div className="dlg-foot">
                  <button type="button" className="btn" autoFocus onClick={onCloseModal}>取消</button>
                  <button type="button" className="btn btn-danger" onClick={onPauseAll}>确认全部暂停</button>
                </div>
              </>
            )}

            {modal.kind === "cancelMission" && (
              <CancelMissionDialogBody modal={modal} onDismiss={onCloseModal} onConfirm={onConfirmCancelMission} />
            )}

            {modal.kind === "renameTopic" && (
              <>
                <div className="dlg-body">
                  <label className="field-label">
                    <span>话题名称</span>
                    <input
                      type="text"
                      id="input-rename-topic"
                      data-rename-topic-input="true"
                      className="text-input"
                      autoFocus
                      disabled={topicBusy}
                      value={topicTitle}
                      placeholder="例如：Q2 产品发布统筹"
                      onChange={e => setTopicTitle(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === "Enter" && !isImeEvent(e)) {
                          e.preventDefault();
                          void submitRenameTopic();
                        }
                      }}
                    />
                  </label>
                </div>
                <div className="dlg-foot">
                  <button type="button" className="btn" disabled={topicBusy} onClick={onCloseModal}>取消</button>
                  <button
                    type="button"
                    id="btn-confirm-rename-topic"
                    className="btn btn-primary"
                    disabled={topicBusy || !topicTitle.trim()}
                    onClick={() => void submitRenameTopic()}
                  >
                    {topicBusy ? "保存中…" : "保存名称"}
                  </button>
                </div>
              </>
            )}

            {modal.kind === "deleteTopic" && (
              <>
                <div className="dlg-body">
                  <p style={{ margin: 0, lineHeight: 1.65 }}>
                    删除「{modal.title}」后会移除该话题的对话视图并自动切回其他话题，已交付的成品文件不会丢失。
                  </p>
                </div>
                <div className="dlg-foot">
                  <button type="button" className="btn" disabled={topicBusy} autoFocus onClick={onCloseModal}>取消</button>
                  <button
                    type="button"
                    id="btn-confirm-delete-topic"
                    className="btn btn-danger"
                    disabled={topicBusy}
                    onClick={() => void submitDeleteTopic()}
                  >
                    {topicBusy ? "删除中…" : "确认删除话题"}
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </dialog>
    </>
  );
}

export function CancelMissionDialogBody({ modal, onDismiss, onConfirm }: {
  readonly modal: Extract<ActiveModal, { kind: "cancelMission" }>;
  readonly onDismiss: () => void;
  readonly onConfirm?: ((missionId: MissionId) => void) | undefined;
}) {
  return (
    <>
      <div className="dlg-body" data-cancel-mission-dialog={modal.missionId}>
        <p style={{ margin: 0, lineHeight: 1.65 }}>
          这将<strong>取消整个项目</strong>「{modal.title}」（并非取消单个子任务），项目下未完成步骤会一并停止。已产出的成品、任务树与历史记录会完整保留，后续仍可在项目列表中受控恢复。
        </p>
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" autoFocus onClick={onDismiss}>暂不取消</button>
        <button
          type="button"
          className="btn btn-danger"
          data-confirm-cancel-mission={modal.missionId}
          onClick={() => onConfirm?.(modal.missionId)}
        >
          确认取消整个项目
        </button>
      </div>
    </>
  );
}
