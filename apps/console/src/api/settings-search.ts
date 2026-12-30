import type { SettingsTab } from "./types.ts";

export interface SettingsSearchEntry {
  readonly id: string;
  readonly title: string;
  readonly pathLabel: string;
  readonly keywords: string;
  readonly tab: Exclude<SettingsTab, "proxies" | "computer">;
  readonly modelsSubTab?: "models" | "accounts" | "proxies" | "channels" | "remote";
  readonly toolsSubTab?: "computer" | "host" | "mcp" | "vault";
  readonly skillsSubTab?: "skills" | "prompts";
  readonly focusFullAccess?: boolean;
  readonly anchorSelector?: string;
}

export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchEntry[] = [
  { id: "theme", title: "深邃碳黑 / 苹果暖白外观", pathLabel: "常规 › 外观", keywords: "外观 主题 浅色 深色 跟随系统 碳黑 暖白 theme dark light", tab: "general" },
  { id: "workspace", title: "默认工作目录", pathLabel: "常规 › 工作目录", keywords: "工作目录 workspace 路径 文件夹 项目目录", tab: "general" },
  { id: "full-access", title: "完整访问权限（一键完全权限）", pathLabel: "常规 › 权限与确认", keywords: "完全权限 完整访问 权限 放行 免确认 安全 护栏 外发 改原件", tab: "general", focusFullAccess: true },
  { id: "routines", title: "定时任务与例行汇总", pathLabel: "常规 › 定时任务", keywords: "定时任务 定时 例行 routine 每日 每周 周期 自动化", tab: "general" },
  { id: "voice", title: "语音朗读与语音输入", pathLabel: "常规 › 语音", keywords: "语音 朗读 识别 麦克风 tts stt 声音", tab: "general", anchorSelector: "#settings-voice-card" },
  { id: "chat-routes", title: "对话与电脑操控模型分流", pathLabel: "模型与连接 › 对话模型与智能分流", keywords: "前台 快模型 总控大脑 强模型 主模型 分流 思考等级 加速 routing 语音操控模型 电脑操控模型 视觉模型 看图 快慢模型 voiceFast voiceSlow", tab: "models", modelsSubTab: "models", anchorSelector: "#settings-chat-routes-card" },
  { id: "api-channels", title: "直连 API 渠道与服务商预设", pathLabel: "模型与连接 › 模型与分流", keywords: "api 渠道 密钥 key openai anthropic claude gemini deepseek openrouter siliconflow qwen 通义千问 kimi 月之暗面 glm 智谱 grok xai meta muse spark wonder ollama lmstudio 中转", tab: "models", modelsSubTab: "models" },
  { id: "cli-accounts", title: "官方订阅工具账号与额度（反重力 / Codex / Claude / OpenCode / Muse）", pathLabel: "模型与连接 › 账号与额度", keywords: "官方 订阅 账号 额度 反重力 antigravity codex claude code opencode muse meta 切号 冷却 登录 安装", tab: "models", modelsSubTab: "accounts" },
  { id: "proxies", title: "固定代理与出口节点", pathLabel: "模型与连接 › 固定代理", keywords: "代理 固定代理 proxy http socks5 出口 节点 翻墙", tab: "models", modelsSubTab: "proxies" },
  { id: "remote-mobile", title: "远程访问与手机端（扫码配对）", pathLabel: "模型与连接 › 远程与互联", keywords: "远程 手机 网页 二维码 扫码 配对 tailscale 局域网 pwa 移动 remote mobile", tab: "models", modelsSubTab: "remote" },
  { id: "peer-connect", title: "双机 PiOS 互联（跨机协作）", pathLabel: "模型与连接 › 远程与互联", keywords: "双机 互联 两台电脑 跨机协作 邀请串 配对 节点 peer 互联电脑", tab: "models", modelsSubTab: "remote" },
  { id: "ext-channels", title: "外部渠道与远程聊天（微信 / 飞书 / Telegram）", pathLabel: "模型与连接 › 外部渠道", keywords: "外部渠道 微信 weixin clawbot 扫码 飞书 telegram webhook 双向 远程聊天 手机 语音回复 通知 推送 机器人", tab: "models", modelsSubTab: "channels" },
  { id: "desktop", title: "助理电脑与安全文件互传", pathLabel: "工具与电脑 › 助理电脑", keywords: "助理电脑 桌面 镜像 开机 实时画面 接管 互传 docker orbstack", tab: "tools", toolsSubTab: "computer" },
  { id: "host-control", title: "本机操控与系统权限", pathLabel: "工具与电脑 › 本机操控", keywords: "本机操控 驱动 macos 辅助功能 屏幕录制 鼠标 键盘 冲突 浏览器 windows uac 提权", tab: "tools", toolsSubTab: "host" },
  { id: "mcp", title: "外部扩展（MCP）", pathLabel: "工具与电脑 › 外部扩展", keywords: "mcp 扩展 插件 stdio http 工具", tab: "tools", toolsSubTab: "mcp" },
  { id: "vault", title: "专属加密密码箱与独立邮箱", pathLabel: "工具与电脑 › 专属密码箱", keywords: "密码箱 保险箱 独立邮箱 邮箱 账号 密钥 加密 vault mail", tab: "tools", toolsSubTab: "vault" },
  { id: "skills", title: "技能库（SKILL.md 导入与发布）", pathLabel: "技能与模板 › 技能库", keywords: "技能 skill skill.md zip 导入 文件夹 目录", tab: "skills", skillsSubTab: "skills" },
  { id: "prompts", title: "提示词快捷模板（/ 调用）", pathLabel: "技能与模板 › 提示词模板", keywords: "提示词 模板 prompt 快捷 / 斜杠", tab: "skills", skillsSubTab: "prompts" },
  { id: "hindsight", title: "Hindsight 1.3.0 语义记忆引擎", pathLabel: "记忆与数据 › 语义记忆引擎", keywords: "hindsight 记忆引擎 语义 向量 安装 启动", tab: "memory" },
  { id: "memory-search", title: "记忆与成长中心入口与三层隔离存储", pathLabel: "记忆与数据 › 记忆与成长入口", keywords: "记忆 成长 搜索 检索 私有 隔离 脱敏 共享 撤销 规矩", tab: "memory" },
  { id: "archived-depts", title: "已归档小组与 60 天自动清理", pathLabel: "记忆与数据 › 已归档小组", keywords: "已归档小组 归档 小组 部门 组织管理 历史记录 历史对话 自动清理 60天 60 天 删除小组", tab: "memory" },
  { id: "dept-memory", title: "专属小组长期记忆", pathLabel: "记忆与数据 › 小组记忆", keywords: "小组 长期记忆 专属 沉淀 召回 撤销 部门记忆", tab: "memory" },
  { id: "about", title: "关于 PiOS、版本号与独立物理隔离", pathLabel: "关于 PiOS", keywords: "关于 版本 物理隔离 开源 更新 pios", tab: "about" },
];

export function searchSettingsIndex(query: string): readonly SettingsSearchEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/).filter(Boolean);
  return SETTINGS_SEARCH_INDEX.filter(entry => {
    const hay = `${entry.title} ${entry.pathLabel} ${entry.keywords}`.toLowerCase();
    return terms.every(t => hay.includes(t));
  });
}
