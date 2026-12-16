import type { ModelPick } from "@pios/contracts";

export interface ModelOption {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly desc: string;
  readonly thinkingLevels: readonly string[];
  readonly defaultThinking: string;
  readonly supportsFast: boolean;
}

export interface ChannelOption {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly models: readonly ModelOption[];
}

export const CHANNEL_CATALOG: readonly ChannelOption[] = [
  {
    id: "api",
    name: "直连 API",
    note: "使用已填好的自有接口连接",
    models: [
      {
        id: "claude-opus-4-6",
        name: "Claude Opus 4.6",
        shortName: "Claude Opus 4.6",
        desc: "统筹思路清晰、写长方案和把关最稳",
        thinkingLevels: ["低", "中", "高", "极高"],
        defaultThinking: "高",
        supportsFast: true,
      },
      {
        id: "gpt-5-4",
        name: "GPT-5.4",
        shortName: "GPT-5.4",
        desc: "看表格、核对排期和找漏项特别快",
        thinkingLevels: ["低", "中", "高", "极高"],
        defaultThinking: "高",
        supportsFast: true,
      },
      {
        id: "gemini-2-5-pro",
        name: "Gemini 2.5 Pro",
        shortName: "Gemini 2.5 Pro",
        desc: "适合一次看很多份长文档",
        thinkingLevels: ["低", "中", "高"],
        defaultThinking: "中",
        supportsFast: false,
      },
    ],
  },
  {
    id: "antigravity",
    name: "反重力",
    note: "独立官方账号隔离运行，不影响电脑上其它软件",
    models: [
      {
        id: "gemini-4-neon",
        name: "Gemini 4 Neon",
        shortName: "Gemini 4 Neon",
        desc: "反应快、适合策划方案和看网页",
        thinkingLevels: ["低", "中", "高", "极高"],
        defaultThinking: "极高",
        supportsFast: true,
      },
      {
        id: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        shortName: "Claude Sonnet 4.6",
        desc: "速度与中文表达都很均衡",
        thinkingLevels: ["低", "中", "高"],
        defaultThinking: "高",
        supportsFast: false,
      },
    ],
  },
  {
    id: "codex",
    name: "Codex",
    note: "独立登录环境，每次任务单独隔离",
    models: [
      {
        id: "gpt-5-4-codex",
        name: "GPT-5.4 Codex",
        shortName: "GPT-5.4 Codex",
        desc: "擅长整理复杂表格与数据对比",
        thinkingLevels: ["中", "高", "极高", "深度"],
        defaultThinking: "高",
        supportsFast: true,
      },
    ],
  },
  {
    id: "claude",
    name: "Claude",
    note: "独立私密环境，按需读取项目文件",
    models: [
      {
        id: "claude-opus-local",
        name: "Claude · Opus 4.6",
        shortName: "Claude Opus 4.6",
        desc: "严谨复核、挑毛病和精修文字很拿手",
        thinkingLevels: ["低", "中", "高"],
        defaultThinking: "高",
        supportsFast: false,
      },
    ],
  },
  {
    id: "opencode",
    name: "OpenCode",
    note: "已关闭自带高危命令，只在安全范围内干活",
    models: [
      {
        id: "deepseek-r2",
        name: "OpenCode · DeepSeek R2",
        shortName: "DeepSeek R2",
        desc: "清爽好用的中文分析与资料整理",
        thinkingLevels: ["中", "高"],
        defaultThinking: "高",
        supportsFast: false,
      },
    ],
  },
];

export function findChannelModel(provider: string, modelId: string): {
  readonly channel: ChannelOption;
  readonly model: ModelOption;
} {
  const fallbackChannel = CHANNEL_CATALOG[0]!;
  const channel = CHANNEL_CATALOG.find(item => item.id === provider) ?? fallbackChannel;
  const model = channel.models.find(item => item.id === modelId) ?? channel.models[0]!;
  return { channel, model };
}

export function formatModelDisplay(pick: ModelPick): string {
  const { model } = findChannelModel(pick.provider, pick.model);
  return model.name;
}

export function formatFullModelDisplay(pick: ModelPick): string {
  const { channel, model } = findChannelModel(pick.provider, pick.model);
  return `${channel.name} · ${model.shortName}`;
}

export function formatModelWithThinking(pick: ModelPick): string {
  const { model } = findChannelModel(pick.provider, pick.model);
  return pick.thinking ? `${model.shortName}（${pick.thinking}思考）` : model.shortName;
}
