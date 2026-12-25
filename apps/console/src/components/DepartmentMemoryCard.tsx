import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DepartmentId, DepartmentMemoryView, DepartmentView, MemoryId } from "@pios/contracts";
import { formatDepartmentMemorySource, formatShortDateTime } from "../api/learning-format.ts";
import { isImeEvent } from "../utils/ime.ts";

export interface DepartmentMemoryCardProps {
  readonly departments: readonly DepartmentView[];
  readonly memorySyncSeq: number;
  readonly busyId?: string | null | undefined;
  readonly onListMemories: (input?: {
    readonly departmentId?: DepartmentId;
    readonly query?: string;
    readonly limit?: number;
    readonly includeDisabled?: boolean;
  }) => Promise<readonly DepartmentMemoryView[] | null>;
  readonly onToggleMemory?: ((
    id: MemoryId,
    departmentId: DepartmentId,
    enabled: boolean,
  ) => Promise<DepartmentMemoryView | boolean | null>) | undefined;
  readonly onRevokeMemory: (id: MemoryId, departmentId: DepartmentId) => Promise<boolean>;
  readonly initialItems?: readonly DepartmentMemoryView[] | undefined;
  readonly initialLoaded?: boolean | undefined;
  readonly initialConfirmRevokeId?: MemoryId | null | undefined;
}

export function DepartmentMemoryCard({
  departments,
  memorySyncSeq,
  busyId = null,
  onListMemories,
  onToggleMemory,
  onRevokeMemory,
  initialItems,
  initialLoaded = false,
  initialConfirmRevokeId = null,
}: DepartmentMemoryCardProps) {
  const [selectedDeptId, setSelectedDeptId] = useState<DepartmentId | "all">("all");
  const [queryText, setQueryText] = useState("");
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<readonly DepartmentMemoryView[]>(() => initialItems ?? []);
  const [loaded, setLoaded] = useState(() => initialLoaded || Boolean(initialItems));
  const [confirmRevokeId, setConfirmRevokeId] = useState<MemoryId | null>(initialConfirmRevokeId);
  const [togglingId, setTogglingId] = useState<MemoryId | null>(null);
  const [revokingId, setRevokingId] = useState<MemoryId | null>(null);

  const reqSeqRef = useRef(0);
  const queryRef = useRef(queryText);
  queryRef.current = queryText;
  const didMountQueryRef = useRef(false);

  const activeDepartments = useMemo(() => departments.filter(d => d.lifecycle !== "archived"), [departments]);
  const deptNameMap = useMemo(() => new Map<string, string>(departments.map(d => [d.id, d.name])), [departments]);

  const loadMemories = useCallback(async (
    overrideDept?: DepartmentId | "all",
    overrideQuery?: string,
  ) => {
    const seq = ++reqSeqRef.current;
    const deptFilter = overrideDept ?? selectedDeptId;
    const cleanQuery = (overrideQuery ?? queryRef.current).trim();
    setLoading(true);
    try {
      const list = await onListMemories({
        ...(deptFilter !== "all" ? { departmentId: deptFilter } : {}),
        ...(cleanQuery ? { query: cleanQuery } : {}),
        limit: 40,
        includeDisabled: true,
      });
      if (seq !== reqSeqRef.current) return;
      if (list) setItems(list);
      setLoaded(true);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [selectedDeptId, onListMemories]);

  useEffect(() => {
    void loadMemories();
  }, [selectedDeptId, memorySyncSeq, loadMemories]);

  useEffect(() => {
    if (!didMountQueryRef.current) {
      didMountQueryRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => { void loadMemories(undefined, queryText); }, 300);
    return () => window.clearTimeout(timer);
  }, [queryText, loadMemories]);

  const handleToggle = async (entry: DepartmentMemoryView) => {
    if (!onToggleMemory) return;
    setTogglingId(entry.id);
    try {
      const updated = await onToggleMemory(entry.id, entry.scope.departmentId, !entry.enabled);
      if (updated) void loadMemories();
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmRevoke = async (entry: DepartmentMemoryView) => {
    setRevokingId(entry.id);
    try {
      const ok = await onRevokeMemory(entry.id, entry.scope.departmentId);
      if (ok) {
        setConfirmRevokeId(null);
        void loadMemories();
      }
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <section className="set-card" data-dept-memory-panel="true">
      <div className="set-card-title">
        <span>专属小组长期记忆</span>
        <div className="learning-inline-actions">
          <span className="tag">{loading ? "加载中…" : `${items.length} 条记忆`}</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-dept-memory-refresh="true"
            disabled={loading}
            onClick={() => void loadMemories()}
          >
            刷新
          </button>
        </div>
      </div>

      <p className="learning-hint" style={{ margin: 0 }}>
        各常设小组在日常对话、结项复盘或任务中沉淀的专属经验，仅对该小组后续任务生效。点开关停用可随时恢复；永久撤销后不可恢复且不再召回。
      </p>

      <div className="memory-search-bar">
        <input
          type="text"
          className="text-input"
          style={{ flex: 1 }}
          data-dept-memory-query="true"
          value={queryText}
          onChange={e => setQueryText(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !isImeEvent(e)) {
              e.preventDefault();
              void loadMemories();
            }
          }}
          placeholder="输入关键词筛选小组长期记忆（留空查最近记录）…"
        />
        <button
          type="button"
          className="btn btn-sm btn-primary"
          data-dept-memory-search="true"
          disabled={loading}
          onClick={() => void loadMemories()}
        >
          {loading ? "检索中…" : "搜索"}
        </button>
      </div>

      <div className="chip-group" role="group" aria-label="按小组筛选长期记忆">
        <button
          type="button"
          className={`pill-choice${selectedDeptId === "all" ? " is-selected" : ""}`}
          data-dept-memory-filter="all"
          aria-pressed={selectedDeptId === "all"}
          onClick={() => setSelectedDeptId("all")}
        >
          全部小组
        </button>
        {activeDepartments.map(dept => (
          <button
            key={dept.id}
            type="button"
            className={`pill-choice${selectedDeptId === dept.id ? " is-selected" : ""}`}
            data-dept-memory-filter={dept.id}
            aria-pressed={selectedDeptId === dept.id}
            onClick={() => setSelectedDeptId(dept.id)}
          >
            {dept.name}
          </button>
        ))}
      </div>

      {loaded && items.length === 0 ? (
        <div className="notice-box" data-dept-memory-empty="true">
          当前筛选下还没有专属小组长期记忆；小组在对话或完成项目后沉淀的经验会自动出现在这里。
        </div>
      ) : (
        <div className="memory-results-list scroller">
          {items.map(entry => {
            const deptName = deptNameMap.get(entry.scope.departmentId) ?? "常设小组";
            const src = formatDepartmentMemorySource(entry.sourceKind);
            const srcTagCls = !entry.enabled ? "" : (src.tone === "ok" ? "tag-ok" : (src.tone === "accent" ? "tag-accent" : ""));
            const isRowBusy = revokingId === entry.id || togglingId === entry.id || busyId === entry.id;
            const isConfirming = confirmRevokeId === entry.id;

            return (
              <article
                key={entry.id}
                className={`memory-item-card${entry.enabled ? "" : " off"}`}
                data-dept-memory-id={entry.id}
                data-dept-memory-source={entry.sourceKind}
                data-dept-memory-enabled={String(entry.enabled)}
              >
                <div className="memory-item-head">
                  <div className="rule-card-title-wrap">
                    <span className="tag" data-dept-memory-dept={entry.scope.departmentId}>{deptName}</span>
                    <span className={`tag ${srcTagCls}`} data-dept-memory-source-badge={entry.sourceKind}>
                      {src.label}
                    </span>
                    <strong className="rule-card-title">{entry.title}</strong>
                  </div>
                  <button
                    type="button"
                    className="switch-btn"
                    role="switch"
                    data-dept-memory-toggle={entry.id}
                    aria-checked={entry.enabled}
                    disabled={isRowBusy}
                    aria-label={`开关小组记忆：${entry.title}`}
                    onClick={() => void handleToggle(entry)}
                  />
                </div>

                <div className="rule-card-content">{entry.content}</div>

                <div className="memory-item-foot">
                  <span className="learning-hint tabular">
                    {entry.enabled ? "生效中" : "已停用（可随时恢复）"} · {formatShortDateTime(entry.updatedAt)}
                  </span>
                  <div className="learning-inline-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost rule-revoke-btn"
                      data-dept-memory-revoke-ask={entry.id}
                      disabled={isRowBusy}
                      onClick={() => setConfirmRevokeId(isConfirming ? null : entry.id)}
                    >
                      永久撤销
                    </button>
                  </div>
                </div>

                {isConfirming && (
                  <div className="revoke-confirm-bar" data-dept-memory-revoke-confirm={entry.id}>
                    <span>永久撤销后不可恢复，该小组后续任务将不再召回；若只是暂不需要，可点右上角开关停用。确定永久撤销吗？</span>
                    <div className="learning-inline-actions">
                      <button type="button" className="btn btn-sm" data-dept-memory-revoke-cancel={entry.id} onClick={() => setConfirmRevokeId(null)}>
                        取消
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        data-dept-memory-revoke-do={entry.id}
                        disabled={isRowBusy}
                        onClick={() => void handleConfirmRevoke(entry)}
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
  );
}
