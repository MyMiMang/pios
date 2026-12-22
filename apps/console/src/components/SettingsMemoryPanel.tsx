import { isImeEvent } from "../utils/ime.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DepartmentId, DepartmentMemoryView, DepartmentView, MemoryId, MemoryPartition, MemoryView,
  ModelRef, PrivateScope, ProxyProfile,
} from "@pios/contracts";
import {
  formatMemoryLayerLabel, formatShortDateTime, type PrivateScopeOption,
} from "../api/learning-format.ts";
import type { ConsoleSettings } from "../api/types.ts";
import type { HindsightActions } from "../state/useHindsightActions.ts";
import { DepartmentMemoryCard } from "./DepartmentMemoryCard.tsx";
import { SettingsHindsightCard } from "./SettingsHindsightCard.tsx";

interface SettingsMemoryPanelProps {
  readonly isDemo: boolean;
  readonly settings: ConsoleSettings;
  readonly privateScopes: readonly PrivateScopeOption[];
  readonly memorySyncSeq: number;
  readonly memoryBusyId: string | null;
  readonly hindsight: HindsightActions;
  readonly proxies: readonly ProxyProfile[];
  readonly allowedModels: readonly ModelRef[];
  readonly onToggleSetting: (key: "deptMemoryOn" | "sharedExpOn") => void;
  readonly onSearchMemory: (input: {
    readonly query: string;
    readonly layer?: MemoryPartition["layer"];
    readonly scope?: PrivateScope;
    readonly limit?: number;
  }) => Promise<readonly MemoryView[] | null>;
  readonly onPromoteMemory: (input: {
    readonly id: MemoryId;
    readonly expectedRev: number;
    readonly title: string;
    readonly content: string;
  }) => Promise<boolean>;
  readonly onRevokeMemory: (id: MemoryId, expectedRev: number, isPrivateSource?: boolean) => Promise<boolean>;
  readonly departments?: readonly DepartmentView[] | undefined;
  readonly onListDepartmentMemories?: ((input?: {
    readonly departmentId?: DepartmentId;
    readonly query?: string;
    readonly limit?: number;
  }) => Promise<readonly DepartmentMemoryView[] | null>) | undefined;
  readonly onRevokeDepartmentMemory?: ((id: MemoryId, departmentId: DepartmentId) => Promise<boolean>) | undefined;
  readonly hiddenArchivedCount?: number | undefined;
  readonly onRestoreHiddenArchivedDepts?: (() => void) | undefined;
}

type SearchTarget = "public_all" | "published" | "company" | `private:${string}`;

export function SettingsMemoryPanel({
  isDemo,
  settings,
  privateScopes,
  memorySyncSeq,
  memoryBusyId,
  hindsight,
  proxies,
  allowedModels,
  onToggleSetting,
  onSearchMemory,
  onPromoteMemory,
  onRevokeMemory,
  departments = [],
  onListDepartmentMemories,
  onRevokeDepartmentMemory,
  hiddenArchivedCount = 0,
  onRestoreHiddenArchivedDepts,
}: SettingsMemoryPanelProps) {
  const [queryText, setQueryText] = useState("");
  const [target, setTarget] = useState<SearchTarget>("public_all");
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

  const runSearch = useCallback(async (overrideTarget?: SearchTarget, overrideQuery?: string) => {
    if (isDemo) return;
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
      if (activeTarget === "public_all") {
        req = { query: q, limit: 40 };
      } else if (activeTarget === "published" || activeTarget === "company") {
        req = { query: q, layer: activeTarget, limit: 40 };
      } else {
        const key = activeTarget.slice("private:".length);
        const found = privateScopes.find(s => s.key === key);
        if (!found) {
          if (seq === searchSeqRef.current) {
            setResults([]);
            setHasSearched(true);
          }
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
    if (!isDemo) {
      void runSearch();
    }
  }, [isDemo, target, memorySyncSeq, runSearch]);

  useEffect(() => {
    if (isDemo) return;
    if (!didMountQueryRef.current) {
      didMountQueryRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      void runSearch(undefined, queryText);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [isDemo, queryText, runSearch]);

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
    if (!promoteEntry) return;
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

  return (
    <>
      <div>
        <h1>记忆与数据</h1>
        <p className="settings-sub">你的偏好、各个小组手头的项目资料和共享经验完全分开放，不会串味也不会乱翻。</p>
      </div>

      <SettingsHindsightCard
        status={hindsight.status}
        actions={hindsight}
        proxies={proxies}
        allowedModels={allowedModels}
      />

      {isDemo ? (
        <section className="set-card">
          <div className="set-card-title"><span>三层分开记</span></div>
          <div className="set-row">
            <div><div className="set-row-name">我的习惯与规矩</div><div className="set-row-desc">你在「成长」里写下的规矩立即生效，删除后彻底作废，不会莫名其妙又冒出来。</div></div>
            <span className="tag tag-ok">始终生效</span>
          </div>
          <div className="set-row">
            <div><div className="set-row-name">各小组独立项目记忆</div><div className="set-row-desc">不同小组的资料各自独立存放，互相看不到对方项目的敏感原件。</div></div>
            <button type="button" className="switch-btn" role="switch" aria-checked={settings.deptMemoryOn} aria-label="各小组独立记忆" onClick={() => onToggleSetting("deptMemoryOn")} />
          </div>
          <div className="set-row">
            <div><div className="set-row-name">共享经验库</div><div className="set-row-desc">把好用、去掉具体客户信息的做法整理成通用模板，方便别的小组复用。</div></div>
            <button type="button" className="switch-btn" role="switch" aria-checked={settings.sharedExpOn} aria-label="共享经验库" onClick={() => onToggleSetting("sharedExpOn")} />
          </div>
        </section>
      ) : (
        <>
          <section className="set-card" data-host-memory-search="true">
            <div className="set-card-title">
              <span>记忆搜索</span>
              <span className="tag">{loading ? "检索中…" : `${results.length} 条记录`}</span>
            </div>

            <div className="memory-search-bar">
              <input
                type="text"
                id="input-memory-query"
                className="text-input"
                style={{ flex: 1 }}
                value={queryText}
                onChange={e => setQueryText(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter" && !isImeEvent(e)) {
                    e.preventDefault();
                    void runSearch();
                  }
                }}
                placeholder="输入关键词检索记忆（留空查最近记录）…"
              />
              <button
                type="button"
                id="btn-memory-search"
                className="btn btn-sm btn-primary"
                disabled={loading}
                onClick={() => void runSearch()}
              >
                {loading ? "检索中…" : "搜索"}
              </button>
            </div>

            <div className="chip-group" role="group" aria-label="选择记忆范围">
              <button
                type="button"
                className={`pill-choice${target === "public_all" ? " is-selected" : ""}`}
                data-memory-scope="public_all"
                aria-pressed={target === "public_all"}
                onClick={() => setTarget("public_all")}
              >
                全部公开（全局与共享）
              </button>
              <button
                type="button"
                className={`pill-choice${target === "published" ? " is-selected" : ""}`}
                data-memory-scope="published"
                aria-pressed={target === "published"}
                onClick={() => setTarget("published")}
              >
                仅脱敏共享经验
              </button>
              <button
                type="button"
                className={`pill-choice${target === "company" ? " is-selected" : ""}`}
                data-memory-scope="company"
                aria-pressed={target === "company"}
                onClick={() => setTarget("company")}
              >
                仅我的规矩与偏好
              </button>
              {privateScopes.map(sc => {
                const key = `private:${sc.key}` as const;
                return (
                  <button
                    key={sc.key}
                    type="button"
                    className={`pill-choice${target === key ? " is-selected" : ""}`}
                    data-memory-scope={key}
                    data-private-scope-label={sc.label}
                    aria-pressed={target === key}
                    onClick={() => setTarget(key)}
                  >
                    私有：{sc.label}
                  </button>
                );
              })}
            </div>

            {hasSearched && results.length === 0 ? (
              <div className="notice-box" data-memory-empty="true">
                {target.startsWith("private:")
                  ? "这个小组项目下目前没有可显示的私有核对记录。"
                  : "当前范围还没有匹配的记忆记录。"}
              </div>
            ) : (
              <div className="memory-results-list scroller">
                {results.map(entry => {
                  const layerInfo = formatMemoryLayerLabel(entry.scope);
                  const isPrivate = entry.scope.layer === "private";
                  const isRowBusy = memoryBusyId === entry.id;
                  const isConfirming = confirmRevokeId === entry.id;
                  const tagCls = layerInfo.tone === "ok"
                    ? "tag-ok"
                    : layerInfo.tone === "warn"
                      ? "tag-warn"
                      : "tag-accent";

                  return (
                    <article
                      key={entry.id}
                      className="memory-item-card"
                      data-memory-id={entry.id}
                      data-memory-layer={entry.scope.layer}
                    >
                      <div className="memory-item-head">
                        <div className="rule-card-title-wrap">
                          <span className={`tag ${tagCls}`}>{layerInfo.label}</span>
                          <strong>{entry.title}</strong>
                        </div>
                        <span className="learning-hint">{formatShortDateTime(entry.updatedAt)}</span>
                      </div>

                      <div className="rule-card-content">{entry.content}</div>

                      <div className="memory-item-foot">
                        <span className="learning-hint">
                          {entry.enabled ? "已生效" : "已停用"}
                        </span>
                        <div className="learning-inline-actions">
                          {isPrivate && (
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
                            className="btn btn-sm btn-ghost"
                            style={{ color: "var(--danger)" }}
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
                              : "撤销后将永久作废，以后不会重新生效。确定吗？"}
                          </span>
                          <div className="learning-inline-actions">
                            <button type="button" className="btn btn-sm" onClick={() => setConfirmRevokeId(null)}>
                              取消
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              disabled={isRowBusy}
                              onClick={async () => {
                                const ok = await onRevokeMemory(entry.id, entry.rev, isPrivate);
                                if (ok) {
                                  setConfirmRevokeId(null);
                                  void runSearch();
                                }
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
          </section>

          {onListDepartmentMemories && onRevokeDepartmentMemory && (
            <DepartmentMemoryCard
              departments={departments}
              memorySyncSeq={memorySyncSeq}
              busyId={memoryBusyId}
              onListMemories={onListDepartmentMemories}
              onRevokeMemory={onRevokeDepartmentMemory}
            />
          )}

          <details className="fold-steps" data-host-memory-layers="true">
            <summary>了解三层隔离存储说明（本机隔离存储）</summary>
            <div className="set-card" style={{ marginTop: 10 }}>
              <div className="set-row">
                <div><div className="set-row-name">我的习惯与规矩</div><div className="set-row-desc">在「成长」里写下的长期偏好立即全局生效，撤销后永久作废；临时聊天不留痕。</div></div>
                <span className="tag tag-ok">全局生效</span>
              </div>
              <div className="set-row">
                <div><div className="set-row-name">小组私有核对记录</div><div className="set-row-desc">严格按小组与项目隔离，绝不串给其它项目。</div></div>
                <span className="tag tag-warn">按项目隔离</span>
              </div>
              <div className="set-row">
                <div><div className="set-row-name">脱敏共享经验库</div><div className="set-row-desc">仅收录你亲手脱敏改写的通用做法，不含客户原文。</div></div>
                <span className="tag tag-accent">脱敏共享</span>
              </div>
            </div>
          </details>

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
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPromoteEntry(null)}>
                    关闭
                  </button>
                </div>
                <div className="dlg-body scroller">
                  <div className="notice-box warn">
                    <strong>为保护隐私，这里不会自动带入私有原文：</strong>请用你自己的话写一条去掉具体项目、客户信息、邮箱、路径与引号的通用做法，发布后所有小组都可复用。
                  </div>
                  {promoteInlineErr && (
                    <div className="release-warn-box" role="alert" data-promote-error="true">
                      {promoteInlineErr}
                    </div>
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
                      placeholder="例如：成文时把已核实的事实与主观推断分开列出，每项结论标明核对依据。"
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
        </>
      )}

      {hiddenArchivedCount > 0 && onRestoreHiddenArchivedDepts && (
        <section className="set-card" data-hidden-archived-restore="true">
          <div className="set-card-title">
            <span>历史删除的小组记录</span>
            <span className="tag">{hiddenArchivedCount} 个已隐藏</span>
          </div>
          <div className="set-row">
            <div>
              <div className="set-row-name">已隐藏 {hiddenArchivedCount} 个历史删除的小组</div>
              <div className="set-row-desc">
                历史对话与交付账本仍完整保存在本地，需要查阅往期记录时可随时恢复到侧栏底部显示。
              </div>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-soft"
              data-restore-hidden-archived="true"
              onClick={onRestoreHiddenArchivedDepts}
            >
              恢复在侧栏显示
            </button>
          </div>
        </section>
      )}
    </>
  );
}
