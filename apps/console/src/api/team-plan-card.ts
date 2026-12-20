import type { ModelPick } from "@pios/contracts";
import type { ChannelOption } from "./catalog.ts";
import {
  CODE_REPO_TOOL_IDS, MAX_PROVISION_MEMBERS, pickTemplateModel, type ProvisionMemberDraft,
  type TeamProvisionDraft, type ThinkingTierHint,
} from "./team-templates.ts";

export type TeamPlanEffort = "light" | "balanced" | "deep";

export interface ParsedTeamPlanHead {
  readonly title: string;
  readonly responsibilities: string;
  readonly persona: string;
}

export interface ParsedTeamPlanMember {
  readonly title: string;
  readonly responsibilities: string;
  readonly persona: string;
  readonly effort: TeamPlanEffort;
}

export interface ParsedTeamPlan {
  readonly name: string;
  readonly charter: string;
  readonly head: ParsedTeamPlanHead;
  readonly members: readonly ParsedTeamPlanMember[];
}

const MAX_PLAN_CODE_CHARS = 24_000;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readClippedText(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

function readResponsibilities(value: unknown, maxLen: number): string {
  if (typeof value === "string") {
    return value.replace(/\r\n?/g, "\n").trim().slice(0, maxLen);
  }
  if (Array.isArray(value)) {
    const lines = value
      .filter((item): item is string => typeof item === "string")
      .map(item => item.trim())
      .filter(Boolean);
    return lines.join("\n").slice(0, maxLen);
  }
  return "";
}

function parseEffort(value: unknown): TeamPlanEffort {
  if (typeof value !== "string") return "balanced";
  const normalized = value.trim().toLowerCase();
  if (normalized === "light" || normalized === "low") return "light";
  if (normalized === "deep" || normalized === "high") return "deep";
  return "balanced";
}

export function formatTeamPlanEffortLabel(effort: TeamPlanEffort): string {
  return effort === "deep" ? "深度思考" : effort === "light" ? "轻量省额" : "均衡思考";
}

export function effortToThinkingHint(effort: TeamPlanEffort): ThinkingTierHint {
  return effort === "deep" ? "high" : effort === "light" ? "low" : "medium";
}

export function parseTeamPlanBlock(rawCode: string): ParsedTeamPlan | null {
  const trimmed = rawCode.trim();
  if (!trimmed || trimmed.length > MAX_PLAN_CODE_CHARS) return null;

  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { return null; }
  if (!isRecord(parsed)) return null;

  const name = readClippedText(parsed.name, 60);
  const charter = readClippedText(parsed.charter, 400);
  if (!name || !charter) return null;

  if (!isRecord(parsed.head)) return null;
  const headTitle = readClippedText(parsed.head.title, 40);
  if (!headTitle) return null;
  const head: ParsedTeamPlanHead = {
    title: headTitle,
    responsibilities: readResponsibilities(parsed.head.responsibilities, 400),
    persona: readClippedText(parsed.head.persona, 240),
  };

  const members: ParsedTeamPlanMember[] = [];
  if (parsed.members !== undefined) {
    if (!Array.isArray(parsed.members)) return null;
    for (const entry of parsed.members.slice(0, MAX_PROVISION_MEMBERS)) {
      if (!isRecord(entry)) return null;
      const title = readClippedText(entry.title, 40);
      if (!title) return null;
      members.push({
        title,
        responsibilities: readResponsibilities(entry.responsibilities, 400),
        persona: readClippedText(entry.persona, 240),
        effort: parseEffort(entry.effort),
      });
    }
  }

  return { name, charter, head, members };
}

const ENGINEERING_HINT_RE = /(?:开发|研发|前端|后端|全栈|架构|代码|测试|门禁|工程|重构|修复|bug|code|dev|eng|frontend|backend|qa)/i;

export function buildProvisionDraftFromTeamPlan(
  plan: ParsedTeamPlan,
  channels: readonly ChannelOption[],
  fallbackModel: ModelPick,
): TeamProvisionDraft {
  const isCodeTeam = ENGINEERING_HINT_RE.test(`${plan.name} ${plan.charter}`);
  const members: ProvisionMemberDraft[] = plan.members.slice(0, MAX_PROVISION_MEMBERS).map((m, idx) => {
    const useCodeTools = isCodeTeam || ENGINEERING_HINT_RE.test(`${m.title} ${m.responsibilities}`);
    return {
      draftId: `plan-mem-${idx + 1}`,
      title: m.title,
      responsibilities: m.responsibilities || `按组长拆解的任务推进「${m.title}」相关工作并做好自查`,
      persona: m.persona || "细心靠谱、直奔重点，拿不准的细节及时说明",
      modelRoute: pickTemplateModel(
        channels,
        fallbackModel,
        m.effort === "light" ? "secondary" : "primary",
        effortToThinkingHint(m.effort),
      ),
      toolCaps: useCodeTools
        ? ["workspace.list", "workspace.read", "workspace.diff", "workspace.write", ...CODE_REPO_TOOL_IDS]
        : ["workspace.list", "workspace.read", "workspace.diff", "workspace.write"],
      skillRefs: [],
    };
  });

  return {
    templateId: "blank",
    deptName: plan.name,
    deptCharter: plan.charter,
    headTitle: plan.head.title,
    headResponsibilities: plan.head.responsibilities || "拆解任务并协调组内成员推进\n把关产出质量与最终交付",
    headPersona: plan.head.persona || "统筹清晰、务实严谨，先明确目标边界再分工协作",
    headModelRoute: pickTemplateModel(channels, fallbackModel, "primary", "high"),
    headSkillRefs: [],
    headToolCaps: ["workspace.list", "workspace.read", "workspace.diff", "sandbox.exec"],
    members,
  };
}
