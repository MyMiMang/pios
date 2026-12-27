import type {
  HostDriverStatus, ImportedFileSummary, McpExtensionView, PiSkillCatalog, SkillSummary, ToolCapabilities,
} from "@pios/contracts";
import { detectHostPlatform } from "./catalog.ts";
import { buildDemoSkillCatalog } from "./skill-catalog-helpers.ts";

export function pseudoSha256(seed: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i += 1) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  const block = h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
  return (block + block + block + block).slice(0, 64);
}

export function createInitialDemoToolsAdmin(): {
  readonly toolCapabilities: ToolCapabilities;
  readonly hostDriverStatus: HostDriverStatus;
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly skills: readonly SkillSummary[];
  readonly skillCatalog: PiSkillCatalog;
  readonly mcpExtensions: readonly McpExtensionView[];
  readonly importBodies: Record<string, string | null>;
  readonly artifactBodies: Record<string, string>;
} {
  const now = Date.now();
  const body1 = `# 上海展馆 B 馆 · 春季场馆报价单（内部参考）\n\n- 场馆位置：上海 B 馆主厅（可容纳 220 人）\n- 提前进场搭建：4 月 17 日 18:00 后免费开放卸货口\n- 全场彩排时段：4 月 18 日 10:00 - 13:00（含灯光音响测试）\n- 闭门品鉴正场：4 月 18 日 13:30 签到，14:00 正式开场\n- 备注：确认档期前不对外公布活动日期。`;
  const body2 = `客户名称,区域,续费意向,核心反馈\n星辰精密,苏州,待沟通,希望售后工单 24 小时内给明确排期\n宏图智造,杭州,高,对新版本体验满意，想增加 10 个席位\n明远医疗,南京,中,定制报表来回确认周期偏长\n华耀机电,无锡,高,期待春季闭门品鉴会现场交流`;

  const imp1: ImportedFileSummary = {
    id: "imp-venue-quote",
    name: "春季场馆报价单.md",
    mediaType: "text/markdown",
    sizeBytes: new TextEncoder().encode(body1).byteLength,
    sha256: pseudoSha256(body1),
    isText: true,
    createdAt: now - 1_800_000,
  };
  const imp2: ImportedFileSummary = {
    id: "imp-east-clients",
    name: "华东客户回访纪要.csv",
    mediaType: "text/csv",
    sizeBytes: new TextEncoder().encode(body2).byteLength,
    sha256: pseudoSha256(body2),
    isText: true,
    createdAt: now - 3_600_000,
  };

  const sk1Body = "1. 所有活动排期必须逐项核对起止时间，严禁搭建、彩排与正式开场出现时间重叠。\n2. 涉及对外发送的邮件或联络文案，必须先核对是否标记「仅内部看」，未经你确认绝不外发。\n3. 交付前在文末附一段三行以内的核心结论，方便你 30 秒看完。";
  const sk2Body = "1. 全文使用自然顺口的简体中文大白话，每句不超过 35 字。\n2. 不确定或未查证的数字必须直接标「待确认」，绝不自行估算编造。";
  const sk1Hash = pseudoSha256("publish-checklist@2:" + sk1Body);
  const sk2Hash = pseudoSha256("plain-chinese-style@1:" + sk2Body);

  const skills: readonly SkillSummary[] = [
    {
      id: "publish-checklist",
      version: 2,
      ref: `publish-checklist@2:${sk1Hash}`,
      sha256: sk1Hash,
      preview: sk1Body.split("\n").slice(0, 2).join(" "),
      body: sk1Body,
      totalVersions: 2,
    },
    {
      id: "plain-chinese-style",
      version: 1,
      ref: `plain-chinese-style@1:${sk2Hash}`,
      sha256: sk2Hash,
      preview: sk2Body.split("\n").slice(0, 2).join(" "),
      body: sk2Body,
      totalVersions: 1,
    },
  ];

  const mcpExtensions: readonly McpExtensionView[] = [
    {
      id: "crm-local",
      endpoint: "http://127.0.0.1:19800/mcp",
      tokenConfigured: true,
      tools: [
        { alias: "lookup-client", remote: "crm_search_clients", risk: "read" },
        { alias: "draft-note", remote: "crm_append_note", risk: "write" },
        { alias: "send-notice", remote: "crm_send_email", risk: "outbound" },
      ],
    },
  ];

  const artifactBodies: Record<string, string> = {
    "file-schedule": `# 春季新品闭门品鉴会 · 活动排期核对表（第 2 版）\n\n> 已核对无时间冲突；所有对外通知均保留草稿未发送。\n\n| 时间节点 | 环节名称 | 执行安排与缓冲 |\n| --- | --- | --- |\n| 4 月 17 日 18:00 - 21:30 | 主舞台与视听进场搭建 | 提前一晚完工，彻底错开次日彩排 |\n| 4 月 18 日 10:00 - 13:00 | 全场灯光音响与动线彩排 | 留足 3 小时，现场问题当场修正 |\n| 4 月 18 日 13:30 - 14:00 | 180 位受邀伙伴签到体验 | 体验区提前 30 分钟开放 |\n| 4 月 18 日 14:00 - 16:00 | 新品闭门品鉴会正式开场 | 25 分钟主讲 + 实机体验 + 面对面交流 |`,
    "file-plan": `# 「把复杂留给后台，把顺手还给你」春季新品闭门品鉴会全案（第 2 版）\n\n## 一、核心定位\n面向 180 位华东核心渠道与老客户代表，打造不浮夸、可上手体验的闭门品鉴会。\n\n## 二、流程节奏\n1. 13:30 签到与实机上手体验区开放\n2. 14:00 主题分享（25 分钟，讲清 3 个真实解决痛点的新能力）\n3. 14:40 分组深度体验与现场答疑\n4. 15:30 重点客户一对一交流与合作意向登记\n\n## 三、外发控制\n严格按你的要求，本案及展馆沟通文案全部仅存内部，未对外发出任何邮件或消息。`,
    "file-supply": `供应商名称,证照状态,剩余有效期,建议动作\n华盛印务,即将到期,18 天,本周提醒续期并补交回执\n星河搭建,即将到期,26 天,同步备选一家备用搭建方\n青蓝视听,正常有效,14 个月,正常合作\n明光舞美,正常有效,11 个月,正常合作`,
  };

  const isMac = detectHostPlatform() === "darwin";

  return {
    toolCapabilities: {
      builtinBrowser: { available: true, detail: "检测到本机 Chrome（独立隔离运行）", reason: null },
      assistantDesktop: {
        available: false,
        detail: "已检测到本机容器工具（OrbStack），但尚未配置独立虚拟桌面镜像；绝不借用你的本机代替",
        reason: "desktop_image_not_configured",
      },
      hostControl: isMac
        ? {
            available: true,
            detail: "macOS 原生视觉操控引擎内置就绪（免安装外部驱动，授予辅助功能与屏幕录制权限即可使用）",
            reason: null,
          }
        : { available: false, detail: "尚未安装独立本机驱动", reason: "host_driver_not_installed" },
    },
    hostDriverStatus: isMac
      ? {
          installed: true,
          version: "native-macos",
          availableVersion: "0.76.3",
          operation: null,
          progress: null,
          error: null,
          daemonRunning: true,
          engineKind: "native_macos",
          nativeReady: true,
          permissionsGuide: "macOS 已内置原生视觉操控引擎，无需下载安装外部驱动。请打开「系统设置 › 隐私与安全性」，分别为「辅助功能」和「屏幕录制」勾选允许 PiOS；授权后开启本机操控总开关即可使用。",
        }
      : {
          installed: false,
          version: null,
          availableVersion: "0.76.3",
          operation: null,
          progress: null,
          error: null,
          daemonRunning: false,
          engineKind: "cua",
          nativeReady: false,
          permissionsGuide: "请在本机系统设置中授予 PiOS 独立的 CuaDriver 辅助功能与屏幕录制权限；装好驱动不等于已授权系统权限，也不会自动开启总开关。",
        },
    importedFiles: [imp1, imp2],
    skills,
    skillCatalog: buildDemoSkillCatalog(skills),
    mcpExtensions,
    importBodies: { [imp1.id]: body1, [imp2.id]: body2 },
    artifactBodies,
  };
}
