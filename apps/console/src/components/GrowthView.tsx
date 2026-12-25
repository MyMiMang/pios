import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type {
  CompanyKind, DepartmentId, DepartmentMemoryView, DepartmentView, Diagnosis, MemoryId,
  MemoryPartition, MemoryView, PrivateScope, ProposalId, ProposalInput,
} from "@pios/contracts";
import { buildRoleNameMap } from "../api/supervision-format.ts";
import type { ConsoleProjection, GrowthLearning } from "../api/types.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { DepartmentMemoryCard } from "./DepartmentMemoryCard.tsx";
import { GrowthDiagnosisList } from "./GrowthDiagnosisList.tsx";
import { GrowthEvolutionColumn } from "./GrowthEvolutionColumn.tsx";
import { MemoryGlobalSection } from "./MemoryGlobalSection.tsx";
import { MemorySharedSection } from "./MemorySharedSection.tsx";

export type MemoryHubTab = "global" | "departments" | "shared" | "review";

export interface HostGrowthHandlers {
  readonly ruleBusyId: string | null;
  readonly proposalBusyId: string | null;
  readonly saveRule: (input: {
    readonly companyKind: CompanyKind;
    readonly title: string;
    readonly content: string;
    readonly id?: MemoryId;
    readonly expectedRev?: number;
  }) => Promise<boolean>;
  readonly toggleHostRule: (id: MemoryId, expectedRev: number, enabled: boolean) => Promise<void>;
  readonly revokeHostMemory: (id: MemoryId, expectedRev: number, isPrivateSource?: boolean) => Promise<boolean>;
  readonly toggleDepartmentMemory?: ((id: MemoryId, departmentId: DepartmentId, enabled: boolean) => Promise<DepartmentMemoryView | null>) | undefined;
  readonly submitProposal?: ((proposal: ProposalInput) => Promise<boolean>) | undefined;
  readonly verifyProposal: (id: ProposalId, expectedRev: number) => Promise<void>;
  readonly startProposalTrial: (id: ProposalId, expectedRev: number, limit: number, days: number) => Promise<boolean>;
  readonly adoptProposal: (id: ProposalId, expectedRev: number) => Promise<void>;
  readonly revertProposal: (id: ProposalId, expectedRev: number) => Promise<void>;
  readonly dismissProposal: (id: ProposalId, expectedRev: number) => Promise<void>;
}

interface GrowthViewProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly hostLearning: HostGrowthHandlers;
  readonly phase3: Phase3Actions;
  readonly departments?: readonly DepartmentView[] | undefined;
  readonly memorySyncSeq?: number | undefined;
  readonly diagnoses?: readonly Diagnosis[] | undefined;
  readonly diagnosisBusyId?: string | null | undefined;
  readonly initialTab?: MemoryHubTab | undefined;
  readonly initialLeftTab?: "proposals" | "diagnoses" | undefined;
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
  readonly onListDepartmentMemories?: ((input?: {
    readonly departmentId?: DepartmentId;
    readonly query?: string;
    readonly limit?: number;
    readonly includeDisabled?: boolean;
  }) => Promise<readonly DepartmentMemoryView[] | null>) | undefined;
  readonly onToggleDepartmentMemory?: ((
    id: MemoryId,
    departmentId: DepartmentId,
    enabled: boolean,
  ) => Promise<DepartmentMemoryView | null>) | undefined;
  readonly onRevokeDepartmentMemory?: ((id: MemoryId, departmentId: DepartmentId) => Promise<boolean>) | undefined;
  readonly onReviewDiagnosis?: ((id: string, status: "reviewed" | "dismissed") => Promise<boolean>) | undefined;
  readonly onRefreshDiagnoses?: (() => Promise<readonly Diagnosis[]>) | undefined;
  readonly onSetLearningStatus: (id: string, status: GrowthLearning["status"]) => void;
  readonly onTestLearning: (id: string) => void;
  readonly onAddRule: (text: string) => void;
  readonly onToggleRule: (id: string) => void;
  readonly onDeleteRule: (id: string) => void;
}

const NOOP_REVIEW = async () => false;

const HUB_TABS: readonly { readonly id: MemoryHubTab; readonly label: string }[] = [
  { id: "global", label: "全局约定与经验" },
  { id: "departments", label: "各小组记忆" },
  { id: "shared", label: "共享与核对" },
  { id: "review", label: "复盘与建议" },
];

export function GrowthView({
  isDemo,
  data,
  hostLearning,
  phase3,
  departments,
  memorySyncSeq = 0,
  diagnoses = [],
  diagnosisBusyId = null,
  initialTab,
  initialLeftTab,
  onSearchMemory,
  onPromoteMemory,
  onListDepartmentMemories,
  onToggleDepartmentMemory,
  onRevokeDepartmentMemory,
  onReviewDiagnosis,
  onRefreshDiagnoses,
  onSetLearningStatus,
  onTestLearning,
  onAddRule,
  onToggleRule,
  onDeleteRule,
}: GrowthViewProps) {
  const resolvedInitial: MemoryHubTab = initialTab ?? (initialLeftTab ? "review" : "global");
  const [activeTab, setActiveTab] = useState<MemoryHubTab>(resolvedInitial);
  const [addOpen, setAddOpen] = useState(false);
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const { refreshEvolutionEffects } = phase3;

  useEffect(() => {
    void refreshEvolutionEffects();
  }, [refreshEvolutionEffects, data.evolution?.proposals.length, data.learnings]);

  useEffect(() => {
    if (activeTab === "review") void onRefreshDiagnoses?.();
  }, [activeTab, onRefreshDiagnoses]);

  const effectiveDepts = departments ?? data.snapshot.departments;
  const roleNames = useMemo(() => buildRoleNameMap(data.snapshot), [data.snapshot]);
  const autoEffectRuleIds = useMemo(() => {
    const ids = new Set<string>();
    for (const ef of phase3.evolutionEffects) {
      if (ef.ruleId) ids.add(ef.ruleId);
    }
    return ids;
  }, [phase3.evolutionEffects]);

  const globalCount = isDemo ? data.rules.length : (data.ruleBook?.rules.length ?? 0);
  const pendingDesignCount = useMemo(
    () => diagnoses.filter(d => d.category === "design" && d.proposal?.status === "pending").length,
    [diagnoses],
  );
  const pendingProposalCount = isDemo
    ? data.learnings.filter(l => l.status === "pending").length
    : (data.evolution?.proposals.filter(p => p.status === "proposed" || p.status === "verified").length ?? 0);
  const reviewAttentionCount = pendingDesignCount + pendingProposalCount;

  const handleTabKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const ids = HUB_TABS.map(t => t.id);
    const idx = ids.indexOf(activeTab);
    const nextIdx = e.key === "Home"
      ? 0
      : e.key === "End"
        ? ids.length - 1
        : e.key === "ArrowRight"
          ? (idx + 1) % ids.length
          : (idx - 1 + ids.length) % ids.length;
    const nextTab = ids[nextIdx];
    if (!nextTab) return;
    setActiveTab(nextTab);
    tabListRef.current?.querySelector<HTMLElement>(`[data-memory-hub-tab="${nextTab}"]`)?.focus();
  };

  return (
    <div className="memory-hub scroller" data-memory-hub="true">
      <div className="memory-hub-inner">
        <header className="memory-hub-head">
          <div className="memory-hub-head-copy">
            <h1 className="memory-hub-title">记忆与成长</h1>
            <p className="memory-hub-summary tabular">
              {isDemo
                ? `全局记忆 ${globalCount} 条 · 演示工作区`
                : `全局记忆 ${globalCount} 条 · 自动沉淀与去重已开启`}
            </p>
          </div>
          <div className="memory-hub-head-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-memory-add-toggle="true"
              onClick={() => {
                setActiveTab("global");
                setAddOpen(v => (activeTab === "global" ? !v : true));
              }}
            >
              + 新增约定
            </button>
            <button
              type="button"
              id="btn-evolution-reflect"
              className="btn btn-sm btn-soft"
              disabled={phase3.reflectBusy || hostLearning.proposalBusyId !== null}
              onClick={() => {
                setActiveTab("review");
                void phase3.runEvolutionReflect();
              }}
            >
              {phase3.reflectBusy ? "复盘中…" : "立即复盘"}
            </button>
          </div>
        </header>

        <div
          ref={tabListRef}
          className="memory-hub-tabs"
          role="tablist"
          aria-label="记忆与成长分类"
          onKeyDown={handleTabKeyDown}
        >
          {HUB_TABS.map(tab => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`memory-hub-tab${selected ? " is-active" : ""}`}
                data-memory-hub-tab={tab.id}
                onClick={() => setActiveTab(tab.id)}
              >
                <span>{tab.label}</span>
                {tab.id === "review" && reviewAttentionCount > 0 && (
                  <span
                    className="seg-badge-count tabular"
                    data-diagnosis-pending-count={pendingDesignCount > 0 ? pendingDesignCount : undefined}
                  >
                    {reviewAttentionCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {activeTab === "global" && (
          <MemoryGlobalSection
            isDemo={isDemo}
            ruleBook={data.ruleBook}
            demoRules={data.rules}
            autoEffectRuleIds={autoEffectRuleIds}
            busyId={hostLearning.ruleBusyId}
            addOpen={addOpen}
            onCloseAdd={() => setAddOpen(false)}
            onSaveHostRule={hostLearning.saveRule}
            onToggleHostRule={hostLearning.toggleHostRule}
            onRevokeHostRule={(id, rev) => hostLearning.revokeHostMemory(id, rev, false)}
            onAddDemoRule={onAddRule}
            onToggleDemoRule={onToggleRule}
            onDeleteDemoRule={onDeleteRule}
          />
        )}

        {activeTab === "departments" && (
          <section className="memory-hub-section" data-memory-departments-section="true">
            {onListDepartmentMemories && onRevokeDepartmentMemory ? (
              <DepartmentMemoryCard
                departments={effectiveDepts}
                memorySyncSeq={memorySyncSeq}
                busyId={hostLearning.ruleBusyId}
                onListMemories={onListDepartmentMemories}
                onToggleMemory={onToggleDepartmentMemory ?? hostLearning.toggleDepartmentMemory}
                onRevokeMemory={onRevokeDepartmentMemory}
              />
            ) : (
              <div className="growth-empty">
                暂无常设小组，新建专长小组后沉淀的专属经验会集中显示在这里。
              </div>
            )}
          </section>
        )}

        {activeTab === "shared" && (
          <MemorySharedSection
            isDemo={isDemo}
            privateScopes={data.privateScopes}
            memorySyncSeq={memorySyncSeq}
            memoryBusyId={hostLearning.ruleBusyId}
            onSearchMemory={onSearchMemory}
            onPromoteMemory={onPromoteMemory}
            onRevokeMemory={hostLearning.revokeHostMemory}
          />
        )}

        {activeTab === "review" && (
          <section className="memory-hub-review" data-memory-review-section="true">
            <div className="memory-hub-block">
              <h2 className="memory-hub-block-title">运行复盘</h2>
              <GrowthDiagnosisList
                diagnoses={diagnoses}
                busyId={diagnosisBusyId}
                roleNames={roleNames}
                onReview={onReviewDiagnosis ?? NOOP_REVIEW}
              />
            </div>

            <div className="memory-hub-block">
              <h2 className="memory-hub-block-title">改进提案</h2>
              {!isDemo ? (
                <GrowthEvolutionColumn
                  evolution={data.evolution}
                  effects={phase3.evolutionEffects}
                  busyId={hostLearning.proposalBusyId}
                  onVerify={hostLearning.verifyProposal}
                  onTrial={async (id, rev, limit, days) => {
                    const ok = await hostLearning.startProposalTrial(id, rev, limit, days);
                    if (ok) void refreshEvolutionEffects();
                    return ok;
                  }}
                  onAdopt={async (id, rev) => {
                    await hostLearning.adoptProposal(id, rev);
                    void refreshEvolutionEffects();
                  }}
                  onRevert={async (id, rev) => {
                    await hostLearning.revertProposal(id, rev);
                    void refreshEvolutionEffects();
                  }}
                  onDismiss={hostLearning.dismissProposal}
                />
              ) : data.learnings.length === 0 ? (
                <div className="growth-empty" data-learnings-empty="true">暂无改进提案</div>
              ) : (
                <div className="learning-stack">
                  {data.learnings.map(lrn => {
                    const isActive = lrn.status === "active";
                    const isPending = lrn.status === "pending";
                    const effect = phase3.evolutionEffects.find(e => e.proposalId === lrn.id);
                    return (
                      <article key={lrn.id} className="learn-card" data-learn-id={lrn.id}>
                        <div className="learn-card-head">
                          <div className="learn-card-title-row">
                            <strong className="learn-card-title">{lrn.title}</strong>
                            <span className={`tag ${isActive ? "tag-ok" : (isPending ? "tag-warn" : "")}`}>
                              {isActive ? "生效中" : (isPending ? "建议试用" : "已撤回")}
                            </span>
                            {effect && (
                              <span className={`tag ${effect.status === "active" ? "tag-ok" : ""}`} data-proposal-effect={lrn.id}>
                                {effect.status === "reverted"
                                  ? "已撤回停用"
                                  : effect.skillId
                                    ? `技能 v${effect.skillVersion ?? 1}`
                                    : "长期规矩"}
                              </span>
                            )}
                          </div>
                          {isPending ? (
                            <button type="button" className="btn btn-sm btn-primary" onClick={() => onSetLearningStatus(lrn.id, "active")}>
                              试用
                            </button>
                          ) : isActive ? (
                            <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => onSetLearningStatus(lrn.id, "reverted")}>
                              撤回
                            </button>
                          ) : (
                            <button type="button" className="btn btn-sm btn-soft" onClick={() => onSetLearningStatus(lrn.id, "active")}>
                              重新启用
                            </button>
                          )}
                        </div>
                        <div className="learn-pair">
                          <div className="learn-box">
                            <div className="learn-box-label">遇到的问题</div>
                            {lrn.problem}
                          </div>
                          <div className="learn-box next">
                            <div className="learn-box-label">建议改为</div>
                            {lrn.solution}
                          </div>
                        </div>
                        {lrn.id === "lrn-overlap" && (
                          <div className="learn-card-test">
                            <span className="learn-card-test-text">
                              {lrn.testResult ?? "未运行撞车排期验证"}
                            </span>
                            <button type="button" id="btn-test-learn" className="btn btn-sm btn-soft" onClick={() => onTestLearning(lrn.id)}>
                              测一下效果
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
