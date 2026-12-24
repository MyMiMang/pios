import { useMemo, useState } from "react";
import type { CompanyKind, MemoryId, RuleBook, RuleView } from "@pios/contracts";
import {
  COMPANY_KIND_OPTIONS, formatCompanyKindLabel, formatShortDateTime,
} from "../api/learning-format.ts";
import type { BossRule } from "../api/types.ts";
import { isImeEvent } from "../utils/ime.ts";

export interface MemoryGlobalSectionProps {
  readonly isDemo: boolean;
  readonly ruleBook: RuleBook | null;
  readonly demoRules: readonly BossRule[];
  readonly autoEffectRuleIds: ReadonlySet<string>;
  readonly busyId: string | null;
  readonly addOpen: boolean;
  readonly onCloseAdd: () => void;
  readonly onSaveHostRule: (input: {
    readonly companyKind: CompanyKind;
    readonly title: string;
    readonly content: string;
    readonly id?: MemoryId;
    readonly expectedRev?: number;
  }) => Promise<boolean>;
  readonly onToggleHostRule: (id: MemoryId, expectedRev: number, enabled: boolean) => Promise<void>;
  readonly onRevokeHostRule: (id: MemoryId, expectedRev: number) => Promise<boolean>;
  readonly onAddDemoRule: (text: string) => void;
  readonly onToggleDemoRule: (id: string) => void;
  readonly onDeleteDemoRule: (id: string) => void;
}

type SourceFilter = "all" | "manual" | "auto";

export function isAutoDistilledGlobalRule(rule: RuleView, autoEffectRuleIds: ReadonlySet<string>): boolean {
  return autoEffectRuleIds.has(rule.id) || rule.scope.kind === "verified";
}

export function filterGlobalMemoryRules(
  rules: readonly RuleView[],
  autoEffectRuleIds: ReadonlySet<string>,
  sourceFilter: SourceFilter,
  query: string,
): readonly RuleView[] {
  const q = query.trim().toLowerCase();
  return rules.filter(r => {
    const isAuto = isAutoDistilledGlobalRule(r, autoEffectRuleIds);
    if (sourceFilter === "auto" && !isAuto) return false;
    if (sourceFilter === "manual" && isAuto) return false;
    if (!q) return true;
    return r.title.toLowerCase().includes(q) || r.content.toLowerCase().includes(q);
  });
}

export function MemoryGlobalSection({
  isDemo,
  ruleBook,
  demoRules,
  autoEffectRuleIds,
  busyId,
  addOpen,
  onCloseAdd,
  onSaveHostRule,
  onToggleHostRule,
  onRevokeHostRule,
  onAddDemoRule,
  onToggleDemoRule,
  onDeleteDemoRule,
}: MemoryGlobalSectionProps) {
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [kind, setKind] = useState<CompanyKind>("rule");
  const [titleDraft, setTitleDraft] = useState("");
  const [contentDraft, setContentDraft] = useState("");
  const [demoDraft, setDemoDraft] = useState("");
  const [editingRule, setEditingRule] = useState<{
    readonly id: MemoryId;
    readonly rev: number;
    readonly companyKind: CompanyKind;
    readonly title: string;
    readonly content: string;
  } | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<MemoryId | null>(null);

  const rules = ruleBook?.rules ?? [];
  const isAdding = busyId === "new";
  const q = query.trim().toLowerCase();

  const filteredHostRules = useMemo(
    () => filterGlobalMemoryRules(rules, autoEffectRuleIds, sourceFilter, query),
    [rules, autoEffectRuleIds, sourceFilter, query],
  );

  const filteredDemoRules = useMemo(() => {
    if (!q) return demoRules;
    return demoRules.filter(r => r.text.toLowerCase().includes(q));
  }, [demoRules, q]);

  const handleAddHost = async () => {
    if (isAdding || !contentDraft.trim()) return;
    const ok = await onSaveHostRule({ companyKind: kind, title: titleDraft, content: contentDraft });
    if (ok) {
      setTitleDraft("");
      setContentDraft("");
      onCloseAdd();
    }
  };

  const handleAddDemo = () => {
    const clean = demoDraft.trim();
    if (!clean) return;
    onAddDemoRule(clean);
    setDemoDraft("");
    onCloseAdd();
  };

  const beginEdit = (r: RuleView) => {
    setConfirmRevokeId(null);
    setEditingRule({ id: r.id, rev: r.rev, companyKind: r.scope.kind, title: r.title, content: r.content });
  };

  const handleEditSave = async () => {
    if (!editingRule) return;
    const ok = await onSaveHostRule({
      id: editingRule.id,
      expectedRev: editingRule.rev,
      companyKind: editingRule.companyKind,
      title: editingRule.title,
      content: editingRule.content,
    });
    if (ok) setEditingRule(null);
  };

  if (isDemo) {
    return (
      <section className="memory-hub-section" data-memory-global-section="true">
        {addOpen && (
          <div className="memory-hub-add" data-memory-add-panel="true">
            <div className="growth-rule-form">
              <input
                type="text"
                id="new-rule-input"
                className="text-input growth-rule-input"
                value={demoDraft}
                onChange={e => setDemoDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter" && !isImeEvent(e)) {
                    e.preventDefault();
                    handleAddDemo();
                  }
                }}
                placeholder="输入一条长期约定或偏好，回车即刻生效…"
              />
              <button type="button" className="btn btn-sm btn-primary" disabled={!demoDraft.trim()} onClick={handleAddDemo}>
                保存
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onCloseAdd}>取消</button>
            </div>
          </div>
        )}

        <div className="memory-hub-toolbar">
          <input
            type="search"
            className="text-input memory-hub-search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="筛选全局约定与习惯…"
            aria-label="筛选全局约定与习惯"
          />
        </div>

        {filteredDemoRules.length === 0 ? (
          <div className="growth-empty" data-rules-empty="true">暂无全局约定</div>
        ) : (
          <div className="growth-rule-list">
            {filteredDemoRules.map(rule => (
              <div key={rule.id} className={`rule-item${rule.enabled ? "" : " off"}`} data-rule-id={rule.id}>
                <div className="rule-item-text">{rule.text}</div>
                <div className="rule-item-actions">
                  <span className="tag">我定过的</span>
                  <button
                    type="button"
                    className="switch-btn"
                    role="switch"
                    aria-checked={rule.enabled}
                    aria-label="开关这条约定"
                    onClick={() => onToggleDemoRule(rule.id)}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost rule-item-del"
                    onClick={() => onDeleteDemoRule(rule.id)}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="memory-hub-section" data-host-rules="true" data-memory-global-section="true">
      {addOpen && (
        <div className="memory-hub-add" data-memory-add-panel="true">
          <div className="memory-hub-add-top">
            <div className="seg-group" role="group" aria-label="选择约定类型">
              {COMPANY_KIND_OPTIONS.map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  className="seg-btn"
                  data-rule-kind={opt.id}
                  aria-pressed={kind === opt.id}
                  onClick={() => setKind(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button type="button" className="btn btn-sm btn-ghost" onClick={onCloseAdd}>收起</button>
          </div>
          <div className="memory-hub-add-inputs">
            <input
              type="text"
              id="host-rule-title"
              className="text-input"
              maxLength={120}
              value={titleDraft}
              disabled={isAdding}
              onChange={e => setTitleDraft(e.target.value)}
              placeholder="标题（选填，留空自动提炼）"
            />
            <textarea
              id="host-rule-content"
              className="text-input text-area"
              rows={2}
              maxLength={2048}
              value={contentDraft}
              disabled={isAdding}
              onChange={e => setContentDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !isImeEvent(e)) {
                  e.preventDefault();
                  void handleAddHost();
                }
              }}
              placeholder="写下你的规矩、偏好或背景口径，保存后派司和所有小组立即照办…"
            />
          </div>
          <div className="learning-form-foot">
            <span className="learning-hint">保存后立即全局生效，删除后永久作废</span>
            <button
              type="button"
              id="btn-host-rule-add"
              className="btn btn-sm btn-primary"
              disabled={isAdding || !contentDraft.trim()}
              onClick={() => void handleAddHost()}
            >
              {isAdding ? "保存中…" : "保存约定"}
            </button>
          </div>
        </div>
      )}

      <div className="memory-hub-toolbar">
        <input
          type="search"
          className="text-input memory-hub-search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="搜索全局约定、偏好与自动沉淀经验…"
          aria-label="搜索全局约定与经验"
        />
        <div className="seg-group" role="group" aria-label="按来源筛选">
          {([
            ["all", "全部"],
            ["manual", "我定过的"],
            ["auto", "自动沉淀"],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="seg-btn"
              aria-pressed={sourceFilter === id}
              onClick={() => setSourceFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {filteredHostRules.length === 0 ? (
        <div className="growth-empty" data-rules-empty="true">
          {rules.length === 0
            ? "暂无全局约定。点击右上角「+ 新增约定」，或等日常对话自动沉淀。"
            : "当前筛选条件下没有匹配的记录。"}
        </div>
      ) : (
        <div className="memory-hub-list">
          {filteredHostRules.map(rule => {
            const isRowBusy = busyId === rule.id;
            const isEditing = editingRule?.id === rule.id;
            const isConfirming = confirmRevokeId === rule.id;
            const isAuto = isAutoDistilledGlobalRule(rule, autoEffectRuleIds);

            return (
              <article
                key={rule.id}
                className={`rule-card${rule.enabled ? "" : " off"}`}
                data-host-rule-id={rule.id}
                data-rule-enabled={String(rule.enabled)}
                data-rule-source={isAuto ? "auto" : "manual"}
              >
                {isEditing && editingRule ? (
                  <div className="learning-edit-box">
                    <input
                      type="text"
                      className="text-input"
                      maxLength={120}
                      value={editingRule.title}
                      disabled={isRowBusy}
                      onChange={e => setEditingRule({ ...editingRule, title: e.target.value })}
                      placeholder="标题"
                    />
                    <textarea
                      className="text-input text-area"
                      rows={2}
                      maxLength={2048}
                      value={editingRule.content}
                      disabled={isRowBusy}
                      onChange={e => setEditingRule({ ...editingRule, content: e.target.value })}
                      placeholder="正文内容"
                    />
                    <div className="learning-inline-actions">
                      <button type="button" className="btn btn-sm" disabled={isRowBusy} onClick={() => setEditingRule(null)}>
                        取消
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={isRowBusy || !editingRule.content.trim()}
                        onClick={() => void handleEditSave()}
                      >
                        {isRowBusy ? "保存中…" : "保存修改"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="rule-card-head">
                      <div className="rule-card-title-wrap">
                        <span className={`tag ${rule.enabled ? "tag-accent" : ""}`}>
                          {formatCompanyKindLabel(rule.scope.kind)}
                        </span>
                        <strong className="rule-card-title">{rule.title}</strong>
                      </div>
                      <button
                        type="button"
                        className="switch-btn"
                        role="switch"
                        data-rule-toggle={rule.id}
                        aria-checked={rule.enabled}
                        disabled={isRowBusy}
                        aria-label={`开关约定：${rule.title}`}
                        onClick={() => void onToggleHostRule(rule.id, rule.rev, !rule.enabled)}
                      />
                    </div>
                    <div className="rule-card-content">{rule.content}</div>
                    <div className="rule-card-foot">
                      <span className="learning-hint tabular">
                        {isAuto ? "自动沉淀" : "我定过的"} · {rule.enabled ? "生效中" : "已停用"} · {formatShortDateTime(rule.updatedAt)}
                      </span>
                      <div className="learning-inline-actions">
                        <button type="button" className="btn btn-sm btn-ghost" disabled={isRowBusy} onClick={() => beginEdit(rule)}>
                          编辑
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost rule-revoke-btn"
                          data-rule-revoke-ask={rule.id}
                          disabled={isRowBusy}
                          onClick={() => setConfirmRevokeId(isConfirming ? null : rule.id)}
                        >
                          永久撤销
                        </button>
                      </div>
                    </div>
                    {isConfirming && (
                      <div className="revoke-confirm-bar" data-rule-revoke-bar={rule.id}>
                        <span>撤销后将永久作废，不会再恢复生效。确定吗？</span>
                        <div className="learning-inline-actions">
                          <button type="button" className="btn btn-sm" disabled={isRowBusy} onClick={() => setConfirmRevokeId(null)}>
                            取消
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            data-rule-revoke-confirm={rule.id}
                            disabled={isRowBusy}
                            onClick={async () => {
                              const ok = await onRevokeHostRule(rule.id, rule.rev);
                              if (ok) setConfirmRevokeId(null);
                            }}
                          >
                            {isRowBusy ? "撤销中…" : "确认撤销"}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
