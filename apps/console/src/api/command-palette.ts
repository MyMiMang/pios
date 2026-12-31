import type { DepartmentView, RoleId, RoleView, SegmentId, SegmentSummary } from "@pios/contracts";
import { detectConsolePlatform, formatPlatformShortcut, type ConsolePlatform } from "./platform.ts";

export type CommandPaletteGroup = "navigate" | "topics" | "roles" | "actions";

export interface CommandPaletteRoleMeta {
  readonly roleId: RoleId; readonly roleKind: RoleView["kind"];
  readonly departmentId: string; readonly indexInDept: number;
}
export interface CommandPaletteItem {
  readonly id: string; readonly group: CommandPaletteGroup; readonly label: string;
  readonly subtitle?: string | undefined; readonly shortcut?: string | undefined;
  readonly badge?: string | undefined; readonly keywords?: readonly string[] | undefined;
  readonly roleAvatar?: CommandPaletteRoleMeta | undefined; readonly run: () => void;
}
export const COMMAND_PALETTE_GROUP_ORDER: readonly CommandPaletteGroup[] = ["navigate", "topics", "roles", "actions"];
export const COMMAND_PALETTE_GROUP_LABELS: Readonly<Record<CommandPaletteGroup, string>> = {
  navigate: "快捷跳转", topics: "切换话题", roles: "直达小组与成员", actions: "高频操作",
};

export interface BuildCommandPaletteInput {
  readonly platform?: ConsolePlatform | undefined;
  readonly resolvedTheme: "dark" | "light";
  readonly sidebarOpen: boolean;
  readonly inspectorOpen: boolean;
  readonly totalPending: number;
  readonly trustGrantCount: number;
  readonly segments: readonly SegmentSummary[];
  readonly departments: readonly DepartmentView[];
  readonly onOpenMain: () => void;
  readonly onOpenBoard: () => void;
  readonly onOpenPending: () => void;
  readonly onOpenGrowth: () => void;
  readonly onOpenFiles: () => void;
  readonly onOpenAutomation: () => void;
  readonly onOpenBrain: () => void;
  readonly onOpenSettings: () => void;
  readonly onToggleTheme: () => void;
  readonly onToggleSidebar: () => void;
  readonly onToggleInspector: () => void;
  readonly onSelectSegment: (segmentId: SegmentId) => void;
  readonly onOpenRole: (roleId: RoleId) => void;
  readonly onNewTopic: () => void;
  readonly onCreateDept: () => void;
  readonly onPickWorkspaceDir: () => void;
  readonly onClearTrustGrants?: (() => void) | undefined;
}

export function buildCommandPaletteItems(input: BuildCommandPaletteInput): readonly CommandPaletteItem[] {
  const plat = input.platform ?? detectConsolePlatform();
  const sc = (mac: string) => formatPlatformShortcut(mac, plat);
  const items: CommandPaletteItem[] = [
    { id: "nav:main", group: "navigate", label: "派司主对话", subtitle: "回到默认对话窗口", keywords: ["chat", "main", "pios"], run: input.onOpenMain },
    { id: "nav:board", group: "navigate", label: "任务看板", subtitle: "跨小组四栏项目看板与列表", shortcut: sc("⌘J"), keywords: ["board", "kanban", "missions"], run: input.onOpenBoard },
    {
      id: "nav:pending", group: "navigate", label: "待你确认",
      subtitle: input.totalPending > 0 ? "查看待拍板、待放行与网页接管事项" : "当前暂无待确认事项",
      shortcut: input.totalPending > 0 ? sc("⌘.") : undefined,
      badge: input.totalPending > 0 ? `${input.totalPending} 项` : undefined,
      keywords: ["pending", "approval", "inbox"],
      run: input.onOpenPending,
    },
    { id: "nav:growth", group: "navigate", label: "记忆与成长", subtitle: "长期规矩、团队记忆与复盘", keywords: ["memory", "growth"], run: input.onOpenGrowth },
    { id: "nav:files", group: "navigate", label: "文件", subtitle: "成品交付物与参考资料", keywords: ["files", "artifacts"], run: input.onOpenFiles },
    { id: "nav:automation", group: "navigate", label: "定时与自动化", subtitle: "定时任务与主动提醒", keywords: ["routine", "cron", "automation"], run: input.onOpenAutomation },
    { id: "nav:brain", group: "navigate", label: "总控大脑", subtitle: "强模型直聊与深度推演", keywords: ["brain", "strong"], run: input.onOpenBrain },
    { id: "nav:settings", group: "navigate", label: "设置", subtitle: "外观、模型渠道、工具与远程互联", shortcut: sc("⌘,"), keywords: ["settings", "preferences"], run: input.onOpenSettings },
    {
      id: "nav:theme", group: "navigate",
      label: input.resolvedTheme === "dark" ? "切换到浅色主题" : "切换到深色主题",
      keywords: ["theme", "dark", "light", "外观"],
      run: input.onToggleTheme,
    },
    {
      id: "nav:sidebar", group: "navigate",
      label: input.sidebarOpen ? "收起左侧栏" : "展开左侧栏",
      shortcut: sc("⌘B"), keywords: ["sidebar", "left"],
      run: input.onToggleSidebar,
    },
    {
      id: "nav:inspector", group: "navigate",
      label: input.inspectorOpen ? "收起右侧工作台" : "展开右侧工作台",
      shortcut: input.totalPending === 0 ? sc("⌘.") : undefined,
      keywords: ["inspector", "stage", "right"],
      run: input.onToggleInspector,
    },
  ];

  for (const seg of input.segments) {
    items.push({
      id: `topic:${seg.id}`,
      group: "topics",
      label: seg.title || "未命名话题",
      subtitle: seg.lastPreview || `${seg.messageCount} 条消息`,
      badge: seg.active ? "当前" : undefined,
      keywords: ["topic", "segment", "话题"],
      run: () => input.onSelectSegment(seg.id),
    });
  }

  for (const dept of input.departments) {
    if (dept.lifecycle === "archived") continue;
    const members: readonly RoleView[] = [dept.head, ...dept.specialists.filter(s => s.status === "active")];
    members.forEach((role, idx) => {
      items.push({
        id: `role:${role.id}`,
        group: "roles",
        label: role.profile.title,
        subtitle: role.kind === "head" ? `${dept.name} · 组长` : `${dept.name} · 专员`,
        keywords: [dept.name, role.kind === "head" ? "组长" : "专员", "小组", "成员"],
        roleAvatar: { roleId: role.id, roleKind: role.kind, departmentId: dept.id, indexInDept: idx },
        run: () => input.onOpenRole(role.id),
      });
    });
  }

  items.push(
    { id: "act:new-topic", group: "actions", label: "新建话题", subtitle: "开启空白对话并保留历史话题", shortcut: sc("⌘N"), keywords: ["new", "topic", "segment"], run: input.onNewTopic },
    { id: "act:create-dept", group: "actions", label: "新建专长小组", subtitle: "按目标创建新的专长团队", keywords: ["dept", "team", "create"], run: input.onCreateDept },
    { id: "act:workspace-dir", group: "actions", label: "选择默认工作目录", subtitle: "为派司设置或更换本地工作目录", keywords: ["workspace", "folder", "dir", "目录"], run: input.onPickWorkspaceDir },
  );
  if (input.trustGrantCount > 0 && input.onClearTrustGrants) {
    items.push({
      id: "act:clear-trust",
      group: "actions",
      label: "收回全部临时信任授权",
      subtitle: "恢复所有操作的逐次确认",
      badge: `${input.trustGrantCount} 项`,
      keywords: ["trust", "revoke", "approval", "授权", "收回"],
      run: input.onClearTrustGrants,
    });
  }
  return items;
}

export function filterCommandPaletteItems(
  items: readonly CommandPaletteItem[],
  rawQuery: string,
): readonly CommandPaletteItem[] {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return items;
  return items.filter(item => {
    const hay = `${item.label} ${item.subtitle ?? ""} ${(item.keywords ?? []).join(" ")}`.toLowerCase();
    return tokens.every(tok => hay.includes(tok));
  });
}
