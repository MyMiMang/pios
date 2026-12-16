import type {
  BrowserState, TakeoverReason, ToolAuditEntry, ToolOutcome, ToolSwitches, WorkerScene,
} from "@pios/contracts";

export function formatTakeoverReason(reason: TakeoverReason | null): string {
  switch (reason) {
    case "owner":
      return "本人接管操作";
    case "login":
      return "网站需要登录";
    case "mfa":
      return "需要二次验证";
    case "captcha":
      return "需要完成验证码";
    case "challenge":
      return "需要完成人机验证";
    default:
      return "需要你亲自处理一下网页";
  }
}

export function formatBrowserStateInfo(
  state: BrowserState,
): { readonly label: string; readonly tone: "accent" | "warn" | "ok" | "muted" } {
  switch (state) {
    case "idle":
      return { label: "浏览器准备中", tone: "muted" };
    case "agent_active":
      return { label: "员工正在浏览", tone: "accent" };
    case "takeover_requested":
      return { label: "待你接手", tone: "warn" };
    case "human_control":
      return { label: "由你操作中", tone: "accent" };
    case "returning":
      return { label: "正在交回", tone: "warn" };
    case "closed":
      return { label: "已关闭", tone: "muted" };
  }
}

function describeToolAction(toolName: string): string {
  switch (toolName) {
    case "browser.open":
      return "通过独立浏览器打开网页";
    case "browser.snapshot":
      return "读取独立浏览器页面内容";
    case "browser.click":
      return "在独立浏览器里点击页面元素";
    case "browser.type":
      return "在独立浏览器里填写内容";
    case "workspace.read":
      return "读取工作区文件";
    case "workspace.list":
      return "查看工作区文件目录";
    case "workspace.write":
      return "写入工作区文件";
    case "sandbox.exec":
      return "在隔离环境运行核验程序";
    case "desktop.start":
      return "启动助理独立桌面";
    case "desktop.stop":
      return "关闭助理独立桌面";
    case "desktop.input":
      return "在助理独立桌面执行操作";
    case "host.input":
      return "经授权操作本机电脑";
    default: {
      if (toolName.startsWith("browser.")) return "使用独立浏览器";
      if (toolName.startsWith("workspace.")) return "处理工作区文件";
      if (toolName.startsWith("sandbox.")) return "在隔离环境运行核验";
      if (toolName.startsWith("desktop.")) return "使用助理独立桌面";
      if (toolName.startsWith("host.")) return "受控操作本机电脑";
      if (toolName.startsWith("mcp.")) return "调用已授权的外部扩展";
      return "使用受控工具";
    }
  }
}

function formatToolOutcomeLabel(outcome: ToolOutcome): string {
  switch (outcome) {
    case "waiting":
      return "等待你确认";
    case "started":
      return "正在执行";
    case "succeeded":
      return "已完成";
    case "denied":
      return "未放行";
    case "failed":
      return "未成功";
    case "unknown":
      return "结果待核实";
  }
}

export function formatWorkerStatusTag(
  scene: WorkerScene,
): { readonly status: "working" | "done" | "paused"; readonly label: string } {
  if (scene.awaitingTakeover || scene.browser?.state === "takeover_requested") {
    return { status: "working", label: "待你接手" };
  }
  if (scene.browser?.state === "human_control") {
    return { status: "working", label: "由你操作中" };
  }
  if (scene.browser?.state === "returning") {
    return { status: "working", label: "正在交回" };
  }
  switch (scene.state) {
    case "queued":
      return { status: "working", label: "排队待开始" };
    case "waiting_approval":
      return { status: "working", label: "等待你确认" };
    case "draining":
      return { status: "paused", label: "已安全停下" };
    case "paused":
      return { status: "paused", label: "已暂停" };
    case "succeeded":
      return { status: "done", label: "已完成" };
    case "failed":
      return { status: "paused", label: "已停下" };
    case "cancelled":
      return { status: "paused", label: "已取消" };
    case "running":
      return {
        status: "working",
        label: scene.lastTool?.outcome === "started" ? "使用受控工具中" : "正在处理任务",
      };
  }
}

export function formatWorkerStepText(scene: WorkerScene): string {
  if (scene.browser?.state === "takeover_requested") {
    return `网页暂停等待：${formatTakeoverReason(scene.browser.takeoverReason)}，请由你亲自处理。`;
  }
  if (scene.browser?.state === "human_control") {
    return "当前正由你亲自操作独立浏览器，员工已完全停手等待你交回。";
  }
  if (scene.browser?.state === "returning") {
    return "正在把网页画面交回给员工并检查页面状态…";
  }
  if (scene.state === "waiting_approval") {
    return "等待你确认下一步受控操作，确认后会自动继续。";
  }
  if (scene.state === "draining") {
    return "正在安全停下手头操作，确保没有未收尾的动作。";
  }
  if (scene.state === "queued") {
    return "正在排队等待开始处理这项工作。";
  }
  if (scene.step === "model") {
    return "正在思考并整理当前任务内容。";
  }
  if (scene.lastTool?.outcome === "started") {
    return `正在使用受控工具：${describeToolAction(scene.lastTool.toolName)}。`;
  }
  return `正在处理任务（${describeToolAction(scene.step)}）。`;
}

export function formatLastToolSummary(entry: ToolAuditEntry | null): string | null {
  if (!entry) return null;
  const action = describeToolAction(entry.toolName);
  const outcome = formatToolOutcomeLabel(entry.outcome);
  const time = entry.createdAt
    ? new Date(entry.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })
    : "";
  return `${time ? `${time} ` : ""}最近动作：${action}（${outcome}）`;
}

export function formatPageElementRole(role: string): string {
  switch (role.toLowerCase()) {
    case "button":
      return "按钮";
    case "link":
      return "链接";
    case "textbox":
    case "input":
    case "searchbox":
      return "输入框";
    case "text":
    case "paragraph":
      return "文字";
    case "heading":
      return "标题";
    case "checkbox":
    case "radio":
    case "switch":
      return "选项";
    case "menuitem":
    case "tab":
      return "标签";
    default:
      return "页面元素";
  }
}

export function formatToolSwitchName(key: keyof ToolSwitches): string {
  switch (key) {
    case "builtinBrowser":
      return "内置浏览器";
    case "assistantDesktop":
      return "助理电脑";
    case "hostControl":
      return "允许经我点头后操作这台电脑";
    case "askBeforeOutbound":
      return "往外发邮件或消息前必须问我";
    case "askBeforeEditFile":
      return "修改原文件前必须问我";
  }
}
