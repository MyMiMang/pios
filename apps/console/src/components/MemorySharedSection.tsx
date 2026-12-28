import { useCallback, useEffect, useRef, useState } from "react";
import type { MemoryId, MemoryPartition, MemoryView, PrivateScope } from "@pios/contracts";
import {
  formatMemoryLayerLabel, formatShortDateTime, type PrivateScopeOption,
} from "../api/learning-format.ts";
import { isImeEvent } from "../utils/ime.ts";
import { CloseIcon } from "./Icons.tsx";

export interface MemorySharedSectionProps {
  readonly isDemo: boolean;
  readonly privateScopes: readonly PrivateScopeOption[];
  readonly memorySyncSeq: number;
  readonly memoryBusyId: string | null;
  readonly onSearchMemory?: ((input: {
    readonly query: string;
    readonly layer?: MemoryPartition["layer"];
    readonly scope?: PrivateScope;
    readonly limit?: number;
  }) => Promise<readonly MemoryView[] | null>) | undefined;
  readonly onPromoteMemory?: ((input: {
    readonly id: MemoryId;
    readonly expectedRev: number;
    readonly title: string;
    readonly content: string;
  }) => Promise<boolean>) | undefined;
  readonly onRevokeMemory: (id: MemoryId, expectedRev: number, isPrivateSource?: boolean) => Promise<boolean>;
}

type SharedTarget = "published" | `private:${string}`;

export function MemorySharedSection({
  isDemo,
  privateScopes,
  memorySyncSeq,
  memoryBusyId,
  onSearchMemory,
  onPromoteMemory,
  onRevokeMemory,
}: MemorySharedSectionProps) {
  const [queryText, setQueryText] = useState("");
  const [target, setTarget] = useState<SharedTarget>("published");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<readonly MemoryView[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<MemoryId | null>(null);

  const [promoteEntry, setPromoteEntry] = useState<MemoryView | null>(null);
  const [promoteTitle, setPromoteTitle] = useState("");
  const [promoteContent, setPromoteContent] = useState("");
  const [promoteInlineErr, setPromoteInlineErr] = useState<string | null>(null);
  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const searchSeqRef = useRef(0);
  const queryRef = useRef(queryText);
  queryRef.current = queryText;
  const didMountQueryRef = useRef(false);

  const runSearch = useCallback(async (overrideTarget?: SharedTarget, overrideQuery?: string) => {
    if (isDemo || !onSearchMemory) return;
    const seq = ++searchSeqRef.current;
    const activeTarget = overrideTarget ?? target;
    const q = (overrideQuery ?? queryRef.current).trim();
    setLoading(true);
    try {
      let req: {
        readonly query: string;
        readonly layer?: MemoryPartition["layer"];
        readonly scope?: PrivateScope;
        readonly limit?: number;
      };
      if (activeTarget === "published") {
        req = { query: q, layer: "published", limit: 40 };
      } else {
        const key = activeTarget.slice("private:".length);
        const found = privateScopes.find(s => s.key === key);
        if (!found) {
          if (seq === searchSeqRef.current) { setResults([]); setHasSearched(true); }
          return;
        }
        req = { query: q, scope: { departmentId: found.departmentId, missionId: found.missionId }, limit: 40 };
      }
      const list = await onSearchMemory(req);
      if (seq !== searchSeqRef.current) return;
      if (list) setResults(list);
      setHasSearched(true);
    } finally {
      if (seq === searchSeqRef.current) setLoading(false);
    }
  }, [isDemo, target, privateScopes, onSearchMemory]);

  useEffect(() => {
    if (!isDemo && onSearchMemory) void runSearch();
  }, [isDemo, target, memorySyncSeq, runSearch, onSearchMemory]);

  useEffect(() => {
    if (isDemo || !onSearchMemory) return;
    if (!didMountQueryRef.current) { didMountQueryRef.current = true; return; }
    const timer = window.setTimeout(() => { void runSearch(undefined, queryText); }, 300);
    return () => window.clearTimeout(timer);
  }, [isDemo, queryText, runSearch, onSearchMemory]);

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (promoteEntry) {
      // Strictly never prefill private text into public promotion fields.
      setPromoteTitle("");
      setPromoteContent("");
      setPromoteInlineErr(null);
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [promoteEntry]);

  const handlePromoteSubmit = async () => {
    if (!promoteEntry || !onPromoteMemory) return;
    setPromoteInlineErr(null);
    const ok = await onPromoteMemory({
      id: promoteEntry.id,
      expectedRev: promoteEntry.rev,
      title: promoteTitle,
      content: promoteContent,
    });
    if (ok) {
      setPromoteEntry(null);
      void runSearch();
    } else {
      setPromoteInlineErr("发布未通过，请确认标题和正文不含文件路径、邮箱电话、敏感信息或私有原文摘录后重试。");
    }
  };

  if (isDemo) {
    return (
      <section className="memory-hub-section" data-memory-shared-section="true">
        <div className="growth-empty">
          演示模式暂不连接本机私有与脱敏共享库；正式运行中可按项目核对私有记录，或手动脱敏发布给全团队复用。
        </div>
      </section>
    );
  }

  return (
    <section className="memory-hub-section" data-memory-shared-section="true">
      <div className="memory-hub-toolbar">
        <input
          type="text"
          id="input-memory-query"
          className="text-input memory-hub-search"
          value={queryText}
          onChange={e => setQueryText(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !isImeEvent(e)) {
              e.preventDefault();
              void runSearch();
            }
          }}
          placeholder="搜索脱敏共享经验或项目私有核对记录…"
        />
        <button
          type="button"
          id="btn-memory-search"
          className="btn btn-sm btn-soft"
          disabled={loading}
          onClick={() => void runSearch()}
        >
          {loading ? "检索中…" : "搜索"}
        </button>
      </div>

      <div className="chip-group" role="group" aria-label="选择共享或项目范围">
        <button
          type="button"
          className={`pill-choice${target === "published" ? " is-selected" : ""}`}
          data-memory-scope="published"
          aria-pressed={target === "published"}
          onClick={() => setTarget("published")}
        >
          脱敏共享经验
        </button>
        {privateScopes.map(sc => {
          const key = `private:${sc.key}` as const;
          return (
            <button
              key={sc.key}
              type="button"
              className={`pill-choice${target === key ? " is-selected" : ""}`}
              data-memory-scope={key}
              aria-pressed={target === key}
              onClick={() => setTarget(key)}
            >
              私有：{sc.label}
            </button>
          );
        })}
      </div>

      {hasSearched && results.length === 0 ? (
        <div className="growth-empty" data-memory-empty="true">
          {target.startsWith("private:")
            ? "该项目下目前没有私有核对记录。"
            : "还没有脱敏共享经验。"}
        </div>
      ) : (
        <div className="memory-hub-list">
          {results.map(entry => {
            const layerInfo = formatMemoryLayerLabel(entry.scope);
            const isPrivate = entry.scope.layer === "private";
            const isRowBusy = memoryBusyId === entry.id;
            const isConfirming = confirmRevokeId === entry.id;
            const tagCls = layerInfo.tone === "ok" ? "tag-ok" : (layerInfo.tone === "warn" ? "tag-warn" : "tag-accent");

            return (
              <article
                key={entry.id}
                className="rule-card"
                data-memory-id={entry.id}
                data-memory-layer={entry.scope.layer}
              >
                <div className="rule-card-head">
                  <div className="rule-card-title-wrap">
                    <span className={`tag ${tagCls}`}>{layerInfo.label}</span>
                    <strong className="rule-card-title">{entry.title}</strong>
                  </div>
                  <span className="learning-hint tabular">{formatShortDateTime(entry.updatedAt)}</span>
                </div>
                <div className="rule-card-content">{entry.content}</div>
                <div className="rule-card-foot">
                  <span className="learning-hint">{entry.enabled ? "生效中" : "已停用"}</span>
                  <div className="learning-inline-actions">
                    {isPrivate && onPromoteMemory && (
                      <button
                        type="button"
                        className="btn btn-sm btn-soft"
                        data-memory-promote-open={entry.id}
                        disabled={isRowBusy}
                        onClick={() => setPromoteEntry(entry)}
                      >
                        整理成脱敏共享经验
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost rule-revoke-btn"
                      data-memory-revoke-ask={entry.id}
                      disabled={isRowBusy}
                      onClick={() => setConfirmRevokeId(isConfirming ? null : entry.id)}
                    >
                      永久撤销
                    </button>
                  </div>
                </div>
                {isConfirming && (
                  <div className="revoke-confirm-bar">
                    <span>
                      {isPrivate
                        ? "撤销这条私有记录会永久作废，并连带撤销由此整理出的共享经验。确定吗？"
                        : "撤销后将永久作废，不会再恢复生效。确定吗？"}
                    </span>
                    <div className="learning-inline-actions">
                      <button type="button" className="btn btn-sm" onClick={() => setConfirmRevokeId(null)}>取消</button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={isRowBusy}
                        onClick={async () => {
                          const ok = await onRevokeMemory(entry.id, entry.rev, isPrivate);
                          if (ok) { setConfirmRevokeId(null); void runSearch(); }
                        }}
                      >
                        {isRowBusy ? "撤销中…" : "确认撤销"}
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <dialog
        ref={dlgRef}
        id="dlg-memory-promote"
        aria-labelledby="dlg-promote-title"
        onClose={() => setPromoteEntry(null)}
      >
        {promoteEntry && (
          <>
            <div className="dlg-head">
              <h1 id="dlg-promote-title">整理成脱敏共享经验</h1>
              <button type="button" className="pios-icon-close" aria-label="关闭" title="关闭" onClick={() => setPromoteEntry(null)}>
                <CloseIcon />
              </button>
            </div>
            <div className="dlg-body scroller">
              <div className="notice-box warn">
                <strong>为保护隐私，这里不会自动带入私有原文：</strong>请用自己的话写一条去掉项目、客户信息、邮箱与路径的通用做法。
              </div>
              {promoteInlineErr && (
                <div className="release-warn-box" role="alert" data-promote-error="true">{promoteInlineErr}</div>
              )}
              <label className="field-label">
                <span>公开标题（最多 120 字）</span>
                <input
                  type="text"
                  id="input-promote-title"
                  className="text-input"
                  maxLength={120}
                  value={promoteTitle}
                  onChange={e => setPromoteTitle(e.target.value)}
                  placeholder="例如：交付前统一核对事实与推断"
                />
              </label>
              <label className="field-label">
                <span>脱敏后的通用做法（最多 1024 字）</span>
                <textarea
                  id="input-promote-content"
                  className="text-input text-area"
                  rows={4}
                  maxLength={1024}
                  value={promoteContent}
                  onChange={e => setPromoteContent(e.target.value)}
                  placeholder="例如：成文时把已核实的事实与推断分开列出，每项结论标明依据。"
                />
              </label>
            </div>
            <div className="dlg-foot">
              <button type="button" className="btn" onClick={() => setPromoteEntry(null)}>取消</button>
              <button
                type="button"
                id="btn-promote-confirm"
                className="btn btn-primary"
                disabled={memoryBusyId === promoteEntry.id || !promoteTitle.trim() || !promoteContent.trim()}
                onClick={() => void handlePromoteSubmit()}
              >
                {memoryBusyId === promoteEntry.id ? "发布中…" : "发布到共享经验库"}
              </button>
            </div>
          </>
        )}
      </dialog>
    </section>
  );
}
