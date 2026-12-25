import type {
  DepartmentId, DepartmentMemoryView, DepartmentView, MemoryId, MemoryPartition, MemoryView,
  ModelRef, PrivateScope, ProxyProfile,
} from "@pios/contracts";
import type { PrivateScopeOption } from "../api/learning-format.ts";
import type { ConsoleSettings } from "../api/types.ts";
import type { HindsightActions } from "../state/useHindsightActions.ts";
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
  readonly globalMemoryCount?: number | undefined;
  readonly onOpenMemoryHub?: (() => void) | undefined;
  readonly onToggleSetting: (key: "deptMemoryOn" | "sharedExpOn") => void;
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
  readonly onRevokeMemory?: ((id: MemoryId, expectedRev: number, isPrivateSource?: boolean) => Promise<boolean>) | undefined;
  readonly departments?: readonly DepartmentView[] | undefined;
  readonly onListDepartmentMemories?: ((input?: {
    readonly departmentId?: DepartmentId;
    readonly query?: string;
    readonly limit?: number;
    readonly includeDisabled?: boolean;
  }) => Promise<readonly DepartmentMemoryView[] | null>) | undefined;
  readonly onRevokeDepartmentMemory?: ((id: MemoryId, departmentId: DepartmentId) => Promise<boolean>) | undefined;
  readonly hiddenArchivedCount?: number | undefined;
  readonly onRestoreHiddenArchivedDepts?: (() => void) | undefined;
}

export function SettingsMemoryPanel({
  isDemo,
  settings,
  privateScopes,
  hindsight,
  proxies,
  allowedModels,
  globalMemoryCount,
  onOpenMemoryHub,
  onToggleSetting,
  departments = [],
  hiddenArchivedCount = 0,
  onRestoreHiddenArchivedDepts,
}: SettingsMemoryPanelProps) {
  const activeDeptCount = departments.filter(d => d.lifecycle !== "archived").length;

  return (
    <>
      <div>
        <h1>记忆与数据</h1>
        <p className="settings-sub">管理语义记忆引擎、本地隔离存储边界与归档恢复；日常记忆条目与复盘统一归口到「记忆与成长」。</p>
      </div>

      <section className="set-card memory-hub-banner" data-memory-hub-banner="true">
        <div className="memory-hub-banner-body">
          <div className="set-row-name">统一管理长期约定、小组记忆与复盘</div>
          <div className="set-row-desc">
            日常的长期约定、小组记忆、自动沉淀经验与复盘已统一归口到「记忆与成长」中心。
          </div>
          <div className="learning-hint tabular">
            {globalMemoryCount !== undefined ? `全局记忆 ${globalMemoryCount} 条 · ` : ""}
            常设小组 {activeDeptCount} 个
            {privateScopes.length > 0 ? ` · 项目私有范围 ${privateScopes.length} 个` : ""}
          </div>
        </div>
        {onOpenMemoryHub && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-open-memory-hub="true"
            onClick={onOpenMemoryHub}
          >
            前往记忆与成长 →
          </button>
        )}
      </section>

      <SettingsHindsightCard
        status={hindsight.status}
        actions={hindsight}
        proxies={proxies}
        allowedModels={allowedModels}
      />

      {isDemo ? (
        <section className="set-card" data-demo-memory-isolation="true">
          <div className="set-card-title"><span>三层隔离存储开关</span></div>
          <div className="set-row">
            <div>
              <div className="set-row-name">各小组独立项目记忆</div>
              <div className="set-row-desc">不同小组的资料各自独立存放，互相看不到对方项目的敏感原件。</div>
            </div>
            <button
              type="button"
              className="switch-btn"
              role="switch"
              aria-checked={settings.deptMemoryOn}
              aria-label="各小组独立记忆"
              onClick={() => onToggleSetting("deptMemoryOn")}
            />
          </div>
          <div className="set-row">
            <div>
              <div className="set-row-name">脱敏共享经验库</div>
              <div className="set-row-desc">仅共享经过脱敏改写的通用做法，方便其它小组复用。</div>
            </div>
            <button
              type="button"
              className="switch-btn"
              role="switch"
              aria-checked={settings.sharedExpOn}
              aria-label="共享经验库"
              onClick={() => onToggleSetting("sharedExpOn")}
            />
          </div>
        </section>
      ) : (
        <details className="fold-steps" data-host-memory-layers="true">
          <summary>了解三层隔离存储说明（本机隔离存储）</summary>
          <div className="set-card" style={{ marginTop: 10 }}>
            <div className="set-row">
              <div>
                <div className="set-row-name">全局约定与经验</div>
                <div className="set-row-desc">在「记忆与成长」里维护的规矩与自动沉淀经验全局生效，撤销后永久作废。</div>
              </div>
              <span className="tag tag-ok">全局生效</span>
            </div>
            <div className="set-row">
              <div>
                <div className="set-row-name">小组私有核对记录</div>
                <div className="set-row-desc">严格按小组与项目隔离存放，绝不串给其它项目。</div>
              </div>
              <span className="tag tag-warn">按项目隔离</span>
            </div>
            <div className="set-row">
              <div>
                <div className="set-row-name">脱敏共享经验库</div>
                <div className="set-row-desc">仅收录你亲手脱敏改写的通用做法，不含客户与项目原文。</div>
              </div>
              <span className="tag tag-accent">脱敏共享</span>
            </div>
          </div>
        </details>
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
