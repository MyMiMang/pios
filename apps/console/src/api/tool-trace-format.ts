import type { ToolTraceEntry } from "./types.ts";

const TOOL_LABELS: Readonly<Record<string, string>> = {
  "pi.read": "读取文件",
  "pi.write": "写入文件",
  "pi.edit": "修改文件",
  "pi.patch": "批量修改文件",
  "pi.grep": "检索内容",
  "pi.find": "查找文件",
  "pi.ls": "查看目录",
  "pi.bash": "运行命令",
  "pi.terminal": "操作常驻终端",
  "pi.attachment.read": "读取附件",
  "pi.memory_recall": "检索记忆",
  "pi.memory_remember": "记住偏好",
  "pi.memory_forget": "清理过时记忆",
  "pi.memory.forget": "清理过时记忆",
  "pi.memory_reflect": "综合反思记忆",
  "pi.memory.reflect": "综合反思记忆",
  "pi.org.manage": "管理小组与成员",
  "pi.org_manage": "管理小组与成员",
  "pi.routine.manage": "管理定时任务",
  "pi.routine_manage": "管理定时任务",
  "pi.app.manage": "管理 PiOS 配置",
  "pi.app_manage": "管理 PiOS 配置",
  "pi.stage.present": "推送工作台视图",
  "pi.stage_present": "推送工作台视图",
  "pi.async_task.start": "启动后台轻任务",
  "pi.async_task.list": "查看后台任务",
  "pi.async_task.cancel": "取消后台任务",
  "pi.brain.escalate": "交由总控大脑",
  "pi.brain.supplement": "补充转交总控大脑",
  "pi.standing.route": "派发常设小组",
  "pi.team.dispatch": "派发本组任务",
  "pi.team.status": "查看本组项目",
  "pi.team.inspect": "查看项目诊断",
  "pi.team.resolve_incident": "组长关闭软故障工单",
  "pi.team.retry_task": "组长重试子任务",
  "pi.team.reopen_review": "组长撤回返工",
  "pi.team.control": "组长调整项目进度",
  "pi.team.retry_closure": "组长续跑项目终审",
  "pi.runtime.status": "查看运行状态与额度",
  "pi.runtime.probe": "探测渠道额度",
  "pi.runtime.account_ops": "同渠道账号调度",
  "pi.diagnostics.recent": "查看近期诊断",
  "pi.diagnosis.record": "记录运行复盘",
  "pi.missions.list": "查看项目列表",
  "pi.mission.inspect": "查看项目详情",
  "pi.mission.control": "调度项目",
  "mission.open": "立项派单",
  "department.view": "查看小组",
  "department.assign": "安排小组任务",
  "staffing.assign": "指派成员",
  "task.view": "查看任务详情",
  "task.review": "复核任务交付",
  "task.report": "上报任务成果",
  "task.depend": "配置任务依赖",
  "task.retry": "重试执行任务",
  "task.reassign": "改派任务负责人",
  "task.cancel_subtask": "取消子任务",
  "task.approve_scope": "审批工作区权限",
  "task.report_blocker": "上报执行阻塞",
  "task.request_decision": "请老板拍板方案",
  "task.git_diff": "审查分支代码改动",
  "task.git_merge": "合并成员分支改动",
  "task.git_rollback": "回滚分支合并",
  "artifact.submit": "提交阶段成品",
  "artifact.revise": "修订阶段成品",
  "artifact.review": "评审成品内容",
  "artifact.read": "读取成品内容",
  "incident.escalate": "升级异常工单",
  "incident.resolve": "关闭异常工单",
  "role.configure": "调整成员配置",
  "role.retire": "停用成员岗位",
  "skill.read": "读取技能",
  "workspace.list": "查看目录",
  "workspace.read": "读取文件",
  "workspace.diff": "比对改动",
  "workspace.write": "写入文件",
  "text.count": "统计字数",
  "browser.open": "打开网页",
  "browser.snapshot": "读取网页",
  "browser.click": "点击网页",
  "browser.type": "填写网页",
  "sandbox.exec": "运行沙箱校验",
  "desktop.start": "启动助理电脑",
  "desktop.attach": "连接助理电脑",
  "desktop.detach": "断开助理电脑",
  "desktop.screen": "查看助理桌面",
  "desktop.input": "操作助理桌面",
  "host.screen": "查看本机画面",
  "host.input": "操作本机应用",
  "pi.host.app": "切换本机应用",
  "pi.vault.list": "查看密码箱目录",
  "pi.mail.list": "查收工作邮件",
  "pi.mail.read": "阅读工作邮件",
  "pi.mail.send": "发送工作邮件",
  "pi.peer.list": "查看互联电脑",
  "pi.peer.ping": "检测互联电脑",
  "pi.peer.ask": "向互联电脑请求协作",
};

const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|[\s\S]*)/gi;
const SENSITIVE_TRACE_RE = /(?:Bearer\s+\S+|(?:sk|pk|ghp|gho|ghu|xox|eyJ|AIza)[-_A-Za-z0-9]{8,}|(?:token|secret|password|apikey|api_key)\s*[=:]\s*\S+)/gi;

export function formatToolDisplayName(tool: string): string {
  const clean = tool.trim();
  const normalized = clean.replace(/__/g, ".");
  const mapped = TOOL_LABELS[clean] ?? TOOL_LABELS[normalized];
  if (mapped) return mapped;
  if (normalized.startsWith("mcp.")) {
    const parts = normalized.split(".");
    if (parts.length >= 3) return `外部扩展 · ${parts[2]}`;
    return "外部扩展工具";
  }
  if (normalized.startsWith("pi.team.")) return "组长自助调度";
  if (normalized.startsWith("pi.runtime.")) return "运行时自省与调度";
  if (normalized.startsWith("task.")) return "调度小组任务";
  if (normalized.startsWith("artifact.")) return "处理阶段成品";
  if (normalized.startsWith("incident.")) return "处理执行异常";
  if (normalized.startsWith("role.")) return "调整岗位配置";
  if (normalized.startsWith("pi.mail.")) return "处理工作邮件";
  if (normalized.startsWith("browser.")) return "操作内置网页";
  if (normalized.startsWith("desktop.")) return "操作助理电脑";
  if (normalized.startsWith("host.")) return "操作本机应用";
  if (normalized.startsWith("workspace.")) return "处理工作区文件";
  return "调用内置能力";
}

const TOOL_TOKEN_RE = /^[a-z][a-z0-9_]*(?:\.|__)[a-z0-9_.-]+$/i;

export function formatToolDetailText(raw: string | null | undefined): string | null {
  const clean = raw?.trim() ?? "";
  if (!clean) return null;
  if (TOOL_LABELS[clean] || TOOL_TOKEN_RE.test(clean)) {
    return formatToolDisplayName(clean);
  }
  const firstSpace = clean.indexOf(" ");
  if (firstSpace > 0) {
    const head = clean.slice(0, firstSpace);
    const tail = clean.slice(firstSpace + 1).trim();
    if (TOOL_LABELS[head] || TOOL_TOKEN_RE.test(head)) {
      const label = formatToolDisplayName(head);
      return tail ? `${label} · ${tail}` : label;
    }
  }
  return clean;
}

export function sanitizeTraceText(raw: string | undefined, maxLen = 140): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ")
    .replace(PEM_PRIVATE_KEY_RE, "[已脱敏]")
    .replace(SENSITIVE_TRACE_RE, "[已脱敏]")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

export function formatTraceDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

export interface ToolTraceSummary {
  readonly total: number;
  readonly runningCount: number;
  readonly errorCount: number;
  readonly totalDurationMs: number;
  readonly durationLabel: string;
  readonly isRunning: boolean;
  readonly headline: string;
  readonly metaLabel: string;
}

export function summarizeToolTraces(traces: readonly ToolTraceEntry[]): ToolTraceSummary {
  const total = traces.length;
  let runningCount = 0;
  let errorCount = 0;
  let totalDurationMs = 0;
  let activeStep: ToolTraceEntry | null = null;
  let activeIndex = total;

  for (let i = 0; i < traces.length; i += 1) {
    const item = traces[i]!;
    if (item.status === "running") {
      runningCount += 1;
      activeStep = item;
      activeIndex = i + 1;
    } else if (item.status === "error") {
      errorCount += 1;
    }
    if (typeof item.durationMs === "number" && Number.isFinite(item.durationMs) && item.durationMs > 0) {
      totalDurationMs += item.durationMs;
    }
  }

  const isRunning = runningCount > 0;
  const activeName = activeStep ? formatToolDisplayName(activeStep.tool) : "";
  const headline = isRunning
    ? `正在${activeName} · 第 ${activeIndex} 步`
    : errorCount > 0
      ? `已执行 ${total} 步工具（${errorCount} 步异常）`
      : `已执行 ${total} 步工具`;

  const durText = formatTraceDuration(totalDurationMs);
  const metaLabel = isRunning
    ? (durText ? `共 ${total} 步 · ${durText}` : `共 ${total} 步`)
    : (durText ? `总耗时 ${durText}` : `共 ${total} 步`);

  return {
    total,
    runningCount,
    errorCount,
    totalDurationMs,
    durationLabel: durText,
    isRunning,
    headline,
    metaLabel,
  };
}
