import { isImeEvent } from "../utils/ime.ts";
import { useState } from "react";
import type { CompanyKind, MemoryId, RuleBook, RuleView } from "@pios/contracts";
import {
  COMPANY_KIND_OPTIONS, formatCompanyKindLabel, formatShortDateTime,
} from "../api/learning-format.ts";

interface GrowthRulesColumnProps {
  readonly ruleBook: RuleBook | null;
  readonly busyId: string | null;
  readonly onSaveRule: (input: {
    readonly companyKind: CompanyKind;
    readonly title: string;
    readonly content: string;
    readonly id?: MemoryId;
    readonly expectedRev?: number;
  }) => Promise<boolean>;
  readonly onToggleRule: (id: MemoryId, expectedRev: number, enabled: boolean) => Promise<void>;
  readonly onRevokeRule: (id: MemoryId, expectedRev: number) => Promise<boolean>;
}

export function GrowthRulesColumn({
  ruleBook,
  busyId,
  onSaveRule,
  onToggleRule,
  onRevokeRule,
}: GrowthRulesColumnProps) {
  const [kind, setKind] = useState<CompanyKind>("rule");
  const [titleDraft, setTitleDraft] = useState("");
  const [contentDraft, setContentDraft] = useState("");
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

  const handleAdd = async () => {
    if (isAdding || !contentDraft.trim()) return;
    const ok = await onSaveRule({
      companyKind: kind,
      title: titleDraft,
      content: contentDraft,
    });
    if (ok) {
      setTitleDraft("");
      setContentDraft("");
    }
  };

  const beginEdit = (r: RuleView) => {
    setConfirmRevokeId(null);
    setEditingRule({
      id: r.id,
      rev: r.rev,
      companyKind: r.scope.kind,
      title: r.title,
      content: r.content,
    });
  };

  const handleEditSave = async () => {
    if (!editingRule) return;
    const ok = await onSaveRule({
      id: editingRule.id,
      expectedRev: editingRule.rev,
      companyKind: editingRule.companyKind,
      title: editingRule.title,
      content: editingRule.content,
    });
    if (ok) setEditingRule(null);
  };

  return (
    <aside className="growth-col right scroller" aria-label="我定过的规矩" data-host-rules="true">
      <div className="section-head">
        <h2>我定过的规矩</h2>
        <p>写下来的长期要求会保存到本机数据库并立即生效，删除后永久作废，不会再冒出来。</p>
      </div>

      <div className="learning-form-card">
        <div className="seg-group" role="group" aria-label="选择规矩类型">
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

        <input
          type="text"
          id="host-rule-title"
          className="text-input"
          maxLength={120}
          value={titleDraft}
          disabled={isAdding}
          onChange={e => setTitleDraft(e.target.value)}
          placeholder="简短标题（选填，留空自动按正文生成，最多 120 字）"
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
              void handleAdd();
            }
          }}
          placeholder="写一条规矩、习惯偏好或已核验的事实，保存后派司和所有小组马上照办…"
        />

        <div className="learning-form-foot">
          <span className="learning-hint">改动规矩会同步作废旧的待答与未领票确认卡</span>
          <button
            type="button"
            id="btn-host-rule-add"
            className="btn btn-sm btn-primary"
            disabled={isAdding || !contentDraft.trim()}
            onClick={() => void handleAdd()}
          >
            {isAdding ? "保存中…" : "保存规矩"}
          </button>
        </div>
      </div>

      {rules.length === 0 ? (
        <div className="notice-box" data-rules-empty="true">
          还没有定过长期规矩。在上面写下一条，派司和所有小组都会立刻按你的要求执行。
        </div>
      ) : (
        <div className="learning-stack">
          {rules.map(rule => {
            const isRowBusy = busyId === rule.id;
            const isEditing = editingRule?.id === rule.id;
            const isConfirmingRevoke = confirmRevokeId === rule.id;

            return (
              <article
                key={rule.id}
                className={`rule-card${rule.enabled ? "" : " off"}`}
                data-host-rule-id={rule.id}
                data-rule-enabled={String(rule.enabled)}
              >
                {isEditing && editingRule ? (
                  <div className="learning-edit-box">
                    <div className="rule-card-head">
                      <span className="tag tag-accent">{formatCompanyKindLabel(rule.scope.kind)}</span>
                      <span className="learning-hint">修改正文后将自动换为新版本</span>
                    </div>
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
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isRowBusy}
                        onClick={() => setEditingRule(null)}
                      >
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
                        aria-label={`开关规矩：${rule.title}`}
                        onClick={() => void onToggleRule(rule.id, rule.rev, !rule.enabled)}
                      />
                    </div>

                    <div className="rule-card-content">{rule.content}</div>

                    <div className="rule-card-foot">
                      <span className="learning-hint">
                        {rule.enabled ? "生效中" : "已停用"} · {formatShortDateTime(rule.updatedAt)}
                      </span>
                      <div className="learning-inline-actions">
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          disabled={isRowBusy}
                          onClick={() => beginEdit(rule)}
                        >
                          修改
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          style={{ color: "var(--danger)" }}
                          data-rule-revoke-ask={rule.id}
                          disabled={isRowBusy}
                          onClick={() => setConfirmRevokeId(isConfirmingRevoke ? null : rule.id)}
                        >
                          删除
                        </button>
                      </div>
                    </div>

                    {isConfirmingRevoke && (
                      <div className="revoke-confirm-bar" data-rule-revoke-bar={rule.id}>
                        <span>删除后将永久作废，不会死灰复燃。确定彻底撤销吗？</span>
                        <div className="learning-inline-actions">
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={isRowBusy}
                            onClick={() => setConfirmRevokeId(null)}
                          >
                            先留着
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            data-rule-revoke-confirm={rule.id}
                            disabled={isRowBusy}
                            onClick={async () => {
                              const ok = await onRevokeRule(rule.id, rule.rev);
                              if (ok) setConfirmRevokeId(null);
                            }}
                          >
                            {isRowBusy ? "撤销中…" : "确认永久删除"}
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
    </aside>
  );
}
