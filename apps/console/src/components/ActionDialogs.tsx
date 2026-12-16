import { useEffect, useRef, useState } from "react";
import type { ApprovalId, ArtifactId, DepartmentId, ModelPick, RoleId } from "@pios/contracts";
import { formatFullModelDisplay } from "../api/catalog.ts";
import type { ConsoleProjection, HireInput } from "../api/types.ts";
import type { ActiveModal } from "../state/useConsoleApp.ts";
import { InlineConfirmCard } from "./ChatCards.tsx";

const MODEL_CHOICES: readonly { readonly pick: ModelPick; readonly label: string; readonly desc: string }[] = [
  { pick: { provider: "api", model: "claude-opus-4-6", thinking: "高", fast: true }, label: "直连 API · Claude Opus 4.6", desc: "文字把关与长文复核更稳" },
  { pick: { provider: "antigravity", model: "gemini-4-neon", thinking: "高", fast: true }, label: "反重力 · Gemini 4 Neon", desc: "响应快，适合策划和看网页" },
  { pick: { provider: "api", model: "gpt-5-4", thinking: "高", fast: true }, label: "直连 API · GPT-5.4", desc: "表格与排期检查更细" },
  { pick: { provider: "opencode", model: "deepseek-r2", thinking: "高", fast: false }, label: "OpenCode · DeepSeek R2", desc: "清爽好用的中文整理" },
];

interface ActionDialogsProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly modal: ActiveModal;
  readonly drawerOpen: boolean;
  readonly revisingBusy: boolean;
  readonly onCloseModal: () => void;
  readonly onCloseDrawer: () => void;
  readonly onRespondApproval: (id: ApprovalId, approve: boolean, answer?: string) => void;
  readonly onHire: (input: HireInput) => void;
  readonly onSwapModel: (roleId: RoleId, model: ModelPick) => void;
  readonly onRevise: (artifactId: ArtifactId, instructions: string) => void;
  readonly onPauseAll: () => void;
}

export function ActionDialogs({
  isDemo,
  data,
  modal,
  drawerOpen,
  revisingBusy,
  onCloseModal,
  onCloseDrawer,
  onRespondApproval,
  onHire,
  onSwapModel,
  onRevise,
  onPauseAll,
}: ActionDialogsProps) {
  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const [hireName, setHireName] = useState("文字校对员");
  const [hireTask, setHireTask] = useState("逐段通读最终方案，把拗口和太像官话的句子全改成自然顺口的大白话");
  const [hireModelIdx, setHireModelIdx] = useState(0);
  const [swapIdx, setSwapIdx] = useState(0);
  const [reviseText, setReviseText] = useState("");

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (modal) {
      if (modal.kind === "hire") {
        setHireName("文字校对员");
        setHireTask("逐段通读最终方案，把拗口和太像官话的句子全改成自然顺口的大白话");
        setHireModelIdx(0);
      } else if (modal.kind === "swap") {
        const curRole = data.snapshot.departments.flatMap(d => d.specialists).find(s => s.id === modal.roleId);
        const curLabel = curRole ? formatFullModelDisplay(curRole.profile.modelRoute) : "";
        const firstOther = MODEL_CHOICES.findIndex(c => c.label !== curLabel);
        setSwapIdx(firstOther >= 0 ? firstOther : 0);
      } else if (modal.kind === "revise") {
        setReviseText(isDemo ? "在开场前多加一个 15 分钟嘉宾自由寒暄环节，整体往后微调顺一下" : "");
      }
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [modal, isDemo, data.snapshot.departments]);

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

  const hireDept = modal?.kind === "hire"
    ? data.snapshot.departments.find(d => d.id === modal.departmentId) ?? null
    : null;
  const swapRole = modal?.kind === "swap"
    ? data.snapshot.departments.flatMap(d => d.specialists).find(s => s.id === modal.roleId) ?? null
    : null;
  const reviseArtifact = modal?.kind === "revise"
    ? (data.artifacts.find(a => a.id === modal.artifactId)
      ?? data.snapshot.recent.find(a => a.id === modal.artifactId)
      ?? null)
    : null;

  const dialogTitle = modal?.kind === "hire"
    ? `给「${hireDept?.name ?? "部门"}」招一位新员工`
    : modal?.kind === "swap"
      ? `给「${swapRole?.profile.title ?? "员工"}」换个模型`
      : modal?.kind === "revise"
        ? `让部门接着改 ${reviseArtifact?.title ?? "文件"}`
        : modal?.kind === "pauseAll"
          ? "暂停所有正在做的事？"
          : "";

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
              {data.approvals.length === 0 ? (
                <div className="notice-box" style={{ textAlign: "center" }}>目前没有需要你确认的事。</div>
              ) : (
                data.approvals.map(a => (
                  <InlineConfirmCard key={a.id} approval={a} onRespond={onRespondApproval} />
                ))
              )}
            </div>
          </aside>
        </div>
      )}

      <dialog ref={dlgRef} id="dlg-modal" aria-labelledby="dlg-modal-title">
        {modal && (
          <>
            <div className="dlg-head">
              <h1 id="dlg-modal-title">{dialogTitle}</h1>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onCloseModal}>关闭</button>
            </div>

            {modal.kind === "hire" && (
              <>
                <div className="dlg-body scroller">
                  <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>岗位名称</span>
                    <input type="text" className="text-input" value={hireName} onChange={e => setHireName(e.target.value)} />
                  </label>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>给它配哪个模型</span>
                    <div className="seg-group" style={{ flexWrap: "wrap" }}>
                      {MODEL_CHOICES.slice(0, 3).map((opt, idx) => (
                        <button
                          key={opt.label}
                          type="button"
                          className="seg-btn"
                          aria-pressed={hireModelIdx === idx}
                          onClick={() => setHireModelIdx(idx)}
                        >
                          {opt.label.replace(/^.*·\s*/, "")}
                        </button>
                      ))}
                    </div>
                  </div>
                  <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>让它负责什么</span>
                    <input type="text" className="text-input" value={hireTask} onChange={e => setHireTask(e.target.value)} />
                  </label>
                </div>
                <div className="dlg-foot">
                  <button type="button" className="btn" onClick={onCloseModal}>取消</button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      const picked = MODEL_CHOICES[hireModelIdx] ?? MODEL_CHOICES[0]!;
                      onHire({
                        departmentId: modal.departmentId as DepartmentId,
                        name: hireName.trim() || "新员工",
                        model: picked.pick,
                        task: hireTask.trim() || "协助部门核对与润色成品",
                      });
                    }}
                  >
                    马上上岗
                  </button>
                </div>
              </>
            )}

            {modal.kind === "swap" && swapRole && (
              <>
                <div className="dlg-body scroller">
                  <div className="notice-box">
                    现在用的是 <strong>{formatFullModelDisplay(swapRole.profile.modelRoute)}</strong>。换模型只影响接下来的新步骤，之前写好的内容会保留原来的记录。
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                    {MODEL_CHOICES.map((opt, idx) => {
                      const same = opt.label === formatFullModelDisplay(swapRole.profile.modelRoute);
                      return (
                        <button
                          key={opt.label}
                          type="button"
                          className={`model-card${!same && swapIdx === idx ? " is-selected" : ""}`}
                          disabled={same}
                          onClick={() => setSwapIdx(idx)}
                        >
                          <strong>{opt.label}</strong>
                          <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{opt.desc}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="dlg-foot">
                  <button type="button" className="btn" onClick={onCloseModal}>取消</button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      const picked = MODEL_CHOICES[swapIdx] ?? MODEL_CHOICES[0]!;
                      onSwapModel(swapRole.id, picked.pick);
                    }}
                  >
                    确认换模型
                  </button>
                </div>
              </>
            )}

            {modal.kind === "revise" && reviseArtifact && (
              <>
                <div className="dlg-body scroller">
                  <div className="notice-box">
                    {isDemo
                      ? `改完会生成全新一版，原来的「第 ${reviseArtifact.version} 版」会完整保留，随时能对照看改了哪里。`
                      : `总经理会另开一个新项目安排部门按新要求改一版，原来的「第 ${reviseArtifact.version} 版」会完整保留，随时可导出。`}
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
                        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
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
                    {revisingBusy ? "提交中…" : "发给部门改新版"}
                  </button>
                </div>
              </>
            )}

            {modal.kind === "pauseAll" && (
              <>
                <div className="dlg-body">
                  <p style={{ margin: 0 }}>所有部门会立刻停下手里的活，未处理的确认卡片也会暂时失效。之后随时可以点恢复继续。</p>
                </div>
                <div className="dlg-foot">
                  <button type="button" className="btn" autoFocus onClick={onCloseModal}>取消</button>
                  <button type="button" className="btn btn-danger" onClick={onPauseAll}>确认全部暂停</button>
                </div>
              </>
            )}
          </>
        )}
      </dialog>
    </>
  );
}
