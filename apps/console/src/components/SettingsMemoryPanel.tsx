import type {
  DepartmentId, DepartmentMemoryView, MemoryId, MemoryPartition, MemoryView,
  ModelRef, PrivateScope, ProxyProfile, RoleId,
} from "@pios/contracts";
import type { PrivateScopeOption } from "../api/learning-format.ts";
import type { ConsolePlatform } from "../api/platform.ts";
import type { ConsoleSettings } from "../api/types.ts";
import type { HindsightActions } from "../state/useHindsightActions.ts";
import { SettingsArchivedDeptsCard, type DepartmentWithArchiveMeta } from "./SettingsArchivedDeptsCard.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";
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
  readonly departments?: readonly DepartmentWithArchiveMeta[] | undefined;
  readonly onListDepartmentMemories?: ((input?: {
    readonly departmentId?: DepartmentId;
    readonly query?: string;
    readonly limit?: number;
    readonly includeDisabled?: boolean;
  }) => Promise<readonly DepartmentMemoryView[] | null>) | undefined;
  readonly onRevokeDepartmentMemory?: ((id: MemoryId, departmentId: DepartmentId) => Promise<boolean>) | undefined;
  readonly onOpenArchivedRole?: ((roleId: RoleId) => void) | undefined;
  readonly platform?: ConsolePlatform | undefined;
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
  onOpenArchivedRole,
  platform,
}: SettingsMemoryPanelProps) {
  const activeDeptCount = departments.filter(d => d.lifecycle !== "archived").length;

  return (
    <>
      <div className="settings-page-head">
        <div className="settings-head-row">
          <h1>记忆与数据</h1>
          <SettingHelpTip
            label="记忆与数据说明"
            text="管理语义记忆引擎、本地隔离存储边界与已归档小组（保留 60 天超期自动清理）；日常记忆条目与复盘统一归口到「记忆与成长」。"
          />
        </div>
        <p className="settings-sub">管理语义记忆引擎、隔离存储与已归档小组</p>
      </div>

      <section className="set-card memory-hub-banner" data-memory-hub-banner="true">
        <div className="memory-hub-banner-body">
          <div className="set-row-name">
            <span>统一管理长期约定、小组记忆与复盘</span>
            <SettingHelpTip
              label="记忆与成长入口说明"
              text="日常的长期约定、小组记忆、自动沉淀经验与复盘已统一归口到「记忆与成长」中心。"
            />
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
        platform={platform}
      />

      {isDemo ? (
        <section className="set-card" data-demo-memory-isolation="true">
          <div className="set-card-title"><span>三层隔离存储开关</span></div>
          <div className="set-row">
            <div>
              <div className="set-row-name">
                <span>各小组独立项目记忆</span>
                <SettingHelpTip
                  label="小组独立记忆说明"
                  text="不同小组的资料各自独立存放，互相看不到对方项目的敏感原件。"
                />
              </div>
              <div className="set-row-desc">按小组隔离，互不串看项目原件</div>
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
              <div className="set-row-name">
                <span>脱敏共享经验库</span>
                <SettingHelpTip
                  label="脱敏共享经验库说明"
                  text="仅共享经过脱敏改写的通用做法，方便其它小组复用。"
                />
              </div>
              <div className="set-row-desc">仅共享脱敏改写后的通用做法</div>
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
          <div style={{ marginTop: 6 }}>
            <div className="set-row">
              <div>
                <div className="set-row-name">
                  <span>全局约定与经验</span>
                  <SettingHelpTip text="在「记忆与成长」里维护的规矩与自动沉淀经验全局生效，撤销后永久作废。" />
                </div>
                <div className="set-row-desc">全局生效，撤销后永久作废</div>
              </div>
              <span className="tag tag-ok">全局生效</span>
            </div>
            <div className="set-row">
              <div>
                <div className="set-row-name">
                  <span>小组私有核对记录</span>
                  <SettingHelpTip text="严格按小组与项目隔离存放，绝不串给其它项目。" />
                </div>
                <div className="set-row-desc">按小组与项目隔离存放</div>
              </div>
              <span className="tag tag-warn">按项目隔离</span>
            </div>
            <div className="set-row">
              <div>
                <div className="set-row-name">
                  <span>脱敏共享经验库</span>
                  <SettingHelpTip text="仅收录你亲手脱敏改写的通用做法，不含客户与项目原文。" />
                </div>
                <div className="set-row-desc">仅收录脱敏通用做法</div>
              </div>
              <span className="tag tag-accent">脱敏共享</span>
            </div>
          </div>
        </details>
      )}

      <SettingsArchivedDeptsCard
        departments={departments}
        onOpenArchivedRole={onOpenArchivedRole}
      />
    </>
  );
}
