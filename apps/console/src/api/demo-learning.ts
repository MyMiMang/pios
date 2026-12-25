import type { CompanyId, DepartmentId, DepartmentMemoryView, MemoryId, UtcMillis } from "@pios/contracts";
import { ConsoleApiError } from "./ipc-errors.ts";
import type { ConsoleTransport } from "./types.ts";

const DEMO_COMPANY_ID = "cmp-pios-demo" as CompanyId;

type DemoDepartmentMemoryMethods = Pick<
  ConsoleTransport,
  "listDepartmentMemories" | "toggleDepartmentMemory" | "revokeDepartmentMemory"
>;

function buildDefaultDemoDepartmentMemories(): DepartmentMemoryView[] {
  const now = Date.now();
  return [
    {
      id: "demo-dmem-launch-1" as MemoryId,
      scope: { layer: "department", companyId: DEMO_COMPANY_ID, departmentId: "dept-launch" as DepartmentId },
      title: "展馆搭建与彩排必须隔夜错峰",
      content: "大型发布会搭建统一安排在活动前一晚 18:00 后完成，次日 10:00–13:00 专留灯光音响与动线彩排，避免时间撞车。",
      sourceKind: "auto_mission",
      sourceId: "m-launch",
      enabled: true,
      createdAt: (now - 86_400_000 * 3) as UtcMillis,
      updatedAt: (now - 3_600_000 * 5) as UtcMillis,
    },
    {
      id: "demo-dmem-ops-1" as MemoryId,
      scope: { layer: "department", companyId: DEMO_COMPANY_ID, departmentId: "dept-ops" as DepartmentId },
      title: "华东客户复盘简报一页讲清前三因",
      content: "每次续费复盘先列前三大流失或增购动因并注明客户样本来源，全文控制在一页内，默认仅内部参阅不外发。",
      sourceKind: "auto_chat",
      sourceId: "seg-1",
      enabled: true,
      createdAt: (now - 86_400_000 * 2) as UtcMillis,
      updatedAt: (now - 3_600_000 * 2) as UtcMillis,
    },
    {
      id: "demo-dmem-launch-2" as MemoryId,
      scope: { layer: "department", companyId: DEMO_COMPANY_ID, departmentId: "dept-launch" as DepartmentId },
      title: "旧版纸质邀请函邮寄流程",
      content: "活动前 7 天通过顺丰寄出纸质邀请函并逐一电话确认回执（现已全面改为线上电子邀约，暂先停用，需要时可随时恢复）。",
      sourceKind: "agent",
      sourceId: "role-head-launch",
      enabled: false,
      createdAt: (now - 86_400_000 * 14) as UtcMillis,
      updatedAt: (now - 86_400_000 * 4) as UtcMillis,
    },
  ];
}

export function createDemoLearning(seedDefault = true): {
  readonly methods: DemoDepartmentMemoryMethods;
  readonly reset: (withSeed?: boolean) => void;
} {
  let items: DepartmentMemoryView[] = seedDefault ? buildDefaultDemoDepartmentMemories() : [];

  const methods: DemoDepartmentMemoryMethods = {
    async listDepartmentMemories(input?: {
      readonly departmentId?: DepartmentId;
      readonly query?: string;
      readonly limit?: number;
      readonly includeDisabled?: boolean;
    }): Promise<readonly DepartmentMemoryView[]> {
      const cleanQuery = input?.query?.trim().toLowerCase() ?? "";
      const includeDisabled = input?.includeDisabled === true;
      const filtered = items.filter(entry => {
        if (!includeDisabled && !entry.enabled) return false;
        if (input?.departmentId && entry.scope.departmentId !== input.departmentId) return false;
        if (cleanQuery && !entry.title.toLowerCase().includes(cleanQuery) && !entry.content.toLowerCase().includes(cleanQuery)) {
          return false;
        }
        return true;
      });
      const limit = input?.limit !== undefined && input.limit > 0 ? input.limit : filtered.length;
      return filtered.slice(0, limit).map(entry => ({ ...entry, scope: { ...entry.scope } }));
    },
    async toggleDepartmentMemory(input: {
      readonly id: MemoryId;
      readonly departmentId: DepartmentId;
      readonly enabled: boolean;
    }): Promise<DepartmentMemoryView> {
      const idx = items.findIndex(entry => entry.id === input.id && entry.scope.departmentId === input.departmentId);
      if (idx < 0) throw new ConsoleApiError("not_found", "learning_memory");
      const current = items[idx]!;
      const updated: DepartmentMemoryView = {
        ...current,
        enabled: input.enabled,
        updatedAt: Date.now() as UtcMillis,
      };
      items = items.map((entry, i) => (i === idx ? updated : entry));
      return { ...updated, scope: { ...updated.scope } };
    },
    async revokeDepartmentMemory(input: {
      readonly id: MemoryId;
      readonly departmentId: DepartmentId;
    }): Promise<Readonly<{ readonly id: MemoryId; readonly departmentId: DepartmentId; readonly revoked: true }>> {
      const exists = items.some(entry => entry.id === input.id && entry.scope.departmentId === input.departmentId);
      if (!exists) throw new ConsoleApiError("not_found", "learning_memory");
      items = items.filter(entry => !(entry.id === input.id && entry.scope.departmentId === input.departmentId));
      return { id: input.id, departmentId: input.departmentId, revoked: true };
    },
  };

  return {
    methods,
    reset(withSeed = true) {
      items = withSeed ? buildDefaultDemoDepartmentMemories() : [];
    },
  };
}
