import type { ChatApprovalCard, ConsoleSnapshot, HeadDecisionRecord, RoleId } from "@pios/contracts";
import type { FormattedIncident } from "./supervision-format.ts";
import type { ApprovalDisplay, SpecialistScene, UnresolvedEffectItem } from "./types.ts";
import { findRoleInDepartments } from "./workbench-tabs.ts";

export interface PendingTakeoverItem {
  readonly roleId: RoleId;
  readonly roleName: string;
  readonly deptName: string | null;
  readonly displayName: string;
  readonly taskSummary: string | null;
  readonly browserUrl: string | null;
  readonly scene: SpecialistScene;
}

export interface OwnerPendingSummary {
  readonly pendingApprovals: readonly ApprovalDisplay[];
  readonly pendingChatApprovals: readonly ChatApprovalCard[];
  readonly pendingHeadDecisions: readonly HeadDecisionRecord[];
  readonly awaitingTakeoverItems: readonly PendingTakeoverItem[];
  readonly ownerEscalatedIncidents: readonly FormattedIncident[];
  readonly unresolvedEffects: readonly UnresolvedEffectItem[];
  readonly awaitingTakeoverCount: number;
  readonly totalPending: number;
}

export interface CollectOwnerPendingInput {
  readonly snapshot: ConsoleSnapshot;
  readonly approvals: readonly ApprovalDisplay[];
  readonly chatApprovals: readonly ChatApprovalCard[];
  readonly scenes: Readonly<Record<string, SpecialistScene | undefined>>;
  readonly ownerEscalatedIncidents: readonly FormattedIncident[];
  readonly unresolvedEffects: readonly UnresolvedEffectItem[];
}

export interface PendingParamDisplay {
  readonly id: string;
  readonly label: string;
  readonly value: string;
}

export const OWNER_PENDING_EMPTY_TITLE = "现在没有需要你确认的事";
export const OWNER_PENDING_EMPTY_DESC =
  "团队能自己推进的都会直接处理。遇到需要你拍板、授权操作、核实外部结果，或网页需要你亲自登录验证时，都会出现在这里。";

export const OWNER_PENDING_ACTION_HINTS = {
  headDecision: "请查看组长的分析依据与建议方案，选定方向、填写回复或取消本次任务。",
  escalation: "请决定换个模型重试、按原模型重试，还是先停下来。",
  takeover: "请前往接管该网页，亲自完成登录或验证后再交回团队继续。",
  chatApproval: "请决定是否允许这一次执行。",
  approvalQuestion: "请简短回复后让团队继续。",
  approvalAction: "请决定是否同意继续执行。",
  unresolvedEffect: "请先确认外部结果，再填一句结论避免重复操作。",
} as const;

const PARAM_KEY_LABELS: Readonly<Record<string, string>> = {
  path: "文件",
  filepath: "文件",
  file: "文件",
  targetpath: "文件",
  command: "命令",
  cmd: "命令",
  to: "收件人",
  recipient: "收件人",
  cc: "抄送",
  bcc: "密送",
  subject: "主题",
  url: "网址",
  href: "网址",
  title: "标题",
  text: "内容",
  content: "内容",
  body: "内容",
  message: "内容",
  appname: "应用",
  app: "应用",
  pattern: "关键词",
  query: "检索词",
  kind: "类型",
  type: "类型",
  action: "操作",
  tool: "工具",
  name: "名称",
  server: "服务",
  reason: "原因",
  note: "说明",
  summary: "说明",
  folder: "目录",
  dir: "目录",
  directory: "目录",
  cwd: "目录",
  ref: "页面位置",
  keys: "按键",
  direction: "方向",
  amount: "幅度",
  mailboxid: "邮箱",
  display: "屏幕",
  oldtext: "原内容",
  newtext: "新内容",
};

function resolveTakeoverIdentity(
  snapshot: ConsoleSnapshot,
  roleId: RoleId,
  scene: SpecialistScene,
): { readonly roleName: string; readonly deptName: string | null; readonly displayName: string } {
  const deptRole = findRoleInDepartments(snapshot.departments, roleId);
  if (deptRole) {
    const roleName = deptRole.role.profile.title.trim() || "小组成员";
    const deptName = deptRole.dept.name.trim() || null;
    return {
      roleName,
      deptName,
      displayName: deptName ? `${deptName} · ${roleName}` : roleName,
    };
  }
  if (snapshot.executive.id === roleId) {
    const roleName = snapshot.executive.profile.title.trim() || "派司";
    return { roleName, deptName: null, displayName: roleName };
  }
  const liveTitle = scene.liveWorker?.roleTitle?.trim();
  if (liveTitle) {
    return { roleName: liveTitle, deptName: null, displayName: liveTitle };
  }
  return { roleName: "助理成员", deptName: null, displayName: "助理成员" };
}

export function collectOwnerPendingSummary(input: CollectOwnerPendingInput): OwnerPendingSummary {
  const pendingApprovals = input.approvals.filter(a => a.state === "pending");
  const pendingChatApprovals = input.chatApprovals.filter(a => a.state === "pending");
  const pendingHeadDecisions = (input.snapshot.pendingHeadDecisions ?? []).filter(d => d.state === "pending");
  const awaitingTakeoverItems: PendingTakeoverItem[] = [];

  for (const [key, scene] of Object.entries(input.scenes)) {
    if (!scene?.awaitingTakeover) continue;
    const roleId = (scene.roleId || key) as RoleId;
    const identity = resolveTakeoverIdentity(input.snapshot, roleId, scene);
    const taskSummary = scene.task.trim() || null;
    const browserUrl = scene.browserUrl?.trim() || null;
    awaitingTakeoverItems.push({
      roleId,
      roleName: identity.roleName,
      deptName: identity.deptName,
      displayName: identity.displayName,
      taskSummary,
      browserUrl,
      scene,
    });
  }

  const awaitingTakeoverCount = awaitingTakeoverItems.length;
  const totalPending = pendingApprovals.length
    + pendingChatApprovals.length
    + pendingHeadDecisions.length
    + awaitingTakeoverCount
    + input.ownerEscalatedIncidents.length
    + input.unresolvedEffects.length;

  return {
    pendingApprovals,
    pendingChatApprovals,
    pendingHeadDecisions,
    awaitingTakeoverItems,
    ownerEscalatedIncidents: input.ownerEscalatedIncidents,
    unresolvedEffects: input.unresolvedEffects,
    awaitingTakeoverCount,
    totalPending,
  };
}

export function formatPendingParamLabel(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "详情";
  const mapped = PARAM_KEY_LABELS[trimmed.toLowerCase()];
  if (mapped) return mapped;
  if (/[\u4e00-\u9fff]/.test(trimmed)) return trimmed;
  return "详情";
}

export function formatPendingParamValue(raw: string): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  return clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
}

export function formatChatApprovalParamsForOwner(
  parameters: Readonly<Record<string, string>>,
  maxItems = 5,
): readonly PendingParamDisplay[] {
  const result: PendingParamDisplay[] = [];
  for (const [key, raw] of Object.entries(parameters)) {
    const value = formatPendingParamValue(raw ?? "");
    if (!value) continue;
    result.push({
      id: `${key}-${result.length}`,
      label: formatPendingParamLabel(key),
      value,
    });
    if (result.length >= maxItems) break;
  }
  return result;
}

export function formatPendingChatActionLabel(tool: string): string {
  const normalized = tool.trim().replace(/__/g, ".");
  if (normalized === "pi.write") return "写入工作区文件";
  if (normalized === "pi.edit") return "修改工作区文件";
  if (normalized === "pi.patch") return "批量修改工作区文件";
  if (normalized === "pi.bash") return "执行终端命令";
  if (normalized === "pi.terminal") return "操作常驻终端";
  if (normalized.startsWith("pi.browser.")) return "操作内置浏览器";
  if (normalized.startsWith("pi.desktop.")) return "操作助理电脑";
  if (normalized.startsWith("pi.host.")) return "操作本机桌面";
  if (normalized === "pi.mail.send") return "对外发送工作邮件";
  if (normalized === "pi.peer.ask") return "向互联电脑发送跨机协作请求";
  if (normalized === "pi.app.restart") return "重启并续跑 PiOS 应用";
  if (normalized === "pi.app.manage" || normalized === "pi.app_manage") return "管理 PiOS 配置";
  if (normalized === "pi.memory_remember" || normalized === "pi.memory.remember") return "记录长期规矩或偏好";
  if (normalized === "pi.memory_forget" || normalized === "pi.memory.forget") return "清理过时记忆";
  if (normalized === "pi.memory_reflect" || normalized === "pi.memory.reflect") return "综合反思记忆";
  if (normalized === "pi.org.manage" || normalized === "pi.org_manage") return "管理小组与成员";
  if (normalized === "pi.routine.manage" || normalized === "pi.routine_manage") return "管理定时任务";
  if (normalized === "pi.stage.present" || normalized === "pi.stage_present") return "推送工作台视图";
  if (normalized === "pi.mcp.call" || normalized.startsWith("pi.mcp.") || normalized.startsWith("mcp.")) {
    return "调用已登记的外部扩展";
  }
  return "执行辅助操作";
}

export function formatApprovalActionHint(approval: Pick<ApprovalDisplay, "kind">): string {
  return approval.kind === "question"
    ? OWNER_PENDING_ACTION_HINTS.approvalQuestion
    : OWNER_PENDING_ACTION_HINTS.approvalAction;
}
