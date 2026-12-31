import type {
  ApprovalTrustCategory, ApprovalTrustGrantView, ApprovalTrustSnapshot, ChatApprovalCard, MissionId,
} from "@pios/contracts";
import type { ApprovalGrantClearFilter } from "./pi-extras-types.ts";
import type { ConsoleProjection } from "./types.ts";

const TRUST_CATEGORY_LABELS: Readonly<Record<ApprovalTrustCategory, string>> = {
  workspace_edit: "工作区文件修改",
  workspace_shell: "工作区终端命令",
  browser_action: "内置浏览器操作",
  mcp_call: "外部扩展调用",
  app_manage: "工作台配置调整",
};

const HIGH_RISK_RE = /(邮件|外发|发布|推送|删除|清空|转账|支付|本机桌面|助理电脑|跨机|重启)/;

export interface DemoApprovalTrustStore {
  readonly list: () => ApprovalTrustSnapshot;
  readonly recordChatGrant: (card: ChatApprovalCard) => void;
  readonly recordMissionGrant: (missionId: MissionId, category?: ApprovalTrustCategory, label?: string) => void;
  readonly clear: (filter?: ApprovalGrantClearFilter) => ApprovalTrustSnapshot;
  readonly reset: () => void;
}

export function createDemoApprovalTrustStore(getProjection: () => ConsoleProjection): DemoApprovalTrustStore {
  let grants: ApprovalTrustGrantView[] = [];

  function upsert(grant: ApprovalTrustGrantView) {
    grants = [
      ...grants.filter(g => !(g.scope === grant.scope && g.category === grant.category && g.missionId === grant.missionId)),
      grant,
    ];
  }

  function buildMissionTrustable(): ApprovalTrustSnapshot["missionTrustable"] {
    const map: Record<string, Readonly<{ category: ApprovalTrustCategory; label: string }>> = {};
    for (const a of getProjection().approvals) {
      if (a.state !== "pending" || a.kind !== "tool") continue;
      if (HIGH_RISK_RE.test(a.what)) continue;
      map[a.id] = { category: "workspace_edit", label: TRUST_CATEGORY_LABELS.workspace_edit };
    }
    return map;
  }

  return {
    list() {
      return { grants: [...grants], missionTrustable: buildMissionTrustable() };
    },
    recordChatGrant(card) {
      if (!card.trustCategory) return;
      upsert({
        scope: "session",
        category: card.trustCategory,
        label: card.trustLabel || TRUST_CATEGORY_LABELS[card.trustCategory],
        grantedAt: Date.now(),
      });
    },
    recordMissionGrant(missionId, category = "workspace_edit", label) {
      upsert({
        scope: "mission",
        category,
        label: label || TRUST_CATEGORY_LABELS[category],
        grantedAt: Date.now(),
        missionId,
      });
    },
    clear(filter) {
      const scope = filter?.scope ?? "all";
      if (scope === "all" && !filter?.category && !filter?.missionId) {
        grants = [];
      } else {
        grants = grants.filter(g => {
          if (scope !== "all" && g.scope !== scope) return true;
          if (filter?.category && g.category !== filter.category) return true;
          if (filter?.missionId && g.missionId !== filter.missionId) return true;
          return false;
        });
      }
      return { grants: [...grants], missionTrustable: buildMissionTrustable() };
    },
    reset() {
      grants = [];
    },
  };
}
