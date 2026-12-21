import type { DepartmentId, DepartmentView, ModelPick, RoleProfile, RoleView } from "@pios/contracts";
import type { ChannelOption } from "./catalog.ts";
import type { ConsoleProjection } from "./types.ts";

export const MAX_PROVISION_MEMBERS = 4;

export const CODE_REPO_TOOL_IDS: readonly string[] = [
  "pi.ls",
  "pi.find",
  "pi.grep",
  "pi.read",
  "pi.edit",
  "pi.write",
  "pi.bash",
];

export const MEMBER_BASIC_TOOL_IDS: readonly string[] = [
  "workspace.list",
  "workspace.read",
  "workspace.diff",
  "workspace.write",
  ...CODE_REPO_TOOL_IDS,
  "text.count",
  "browser.open",
  "browser.snapshot",
  "sandbox.exec",
];

export type TeamTemplateId = "engineering" | "research_writing" | "blank";
export type ThinkingTierHint = "high" | "medium" | "low";

export interface ProvisionMemberDraft {
  readonly draftId: string;
  readonly title: string;
  readonly responsibilities: string;
  readonly persona: string;
  readonly modelRoute: ModelPick;
  readonly toolCaps: readonly string[];
  readonly skillRefs: readonly string[];
}

export interface TeamProvisionDraft {
  readonly templateId: TeamTemplateId;
  readonly deptName: string;
  readonly deptCharter: string;
  readonly headTitle: string;
  readonly headResponsibilities: string;
  readonly headPersona: string;
  readonly headModelRoute: ModelPick;
  readonly headSkillRefs: readonly string[];
  readonly headToolCaps: readonly string[];
  readonly workspaceDir?: string | null;
  readonly members: readonly ProvisionMemberDraft[];
}

interface MemberPresetSeed {
  readonly key: string;
  readonly title: string;
  readonly responsibilities: string;
  readonly persona: string;
  readonly toolCaps: readonly string[];
  readonly modelHint: "primary" | "secondary";
  readonly thinkingHint: ThinkingTierHint;
}

export interface TeamTemplateSpec {
  readonly id: TeamTemplateId;
  readonly label: string;
  readonly badge: string;
  readonly summary: string;
  readonly deptName: string;
  readonly deptCharter: string;
  readonly headTitle: string;
  readonly headResponsibilities: string;
  readonly headPersona: string;
  readonly headToolCaps: readonly string[];
  readonly headThinkingHint: ThinkingTierHint;
  readonly members: readonly MemberPresetSeed[];
}

export const TEAM_TEMPLATES: readonly TeamTemplateSpec[] = [
  {
    id: "engineering",
    label: "研发工程组",
    badge: "组长 + 后端 + 前端",
    summary: "适合功能开发、接口联调、自测与代码复核",
    deptName: "研发工程组",
    deptCharter: "负责需求拆解、前后端功能实现、单元测试与质量把关，交付可直接验收的完整代码与说明",
    headTitle: "研发组长",
    headResponsibilities: "拆解技术方案与接口契约\n协调后端与前端并行推进\n最终代码复核与测试验收",
    headPersona: "架构清晰、务实严谨，先定接口边界再分工，绝不跳过自测验证",
    headToolCaps: ["workspace.list", "workspace.read", "workspace.diff", "sandbox.exec"],
    headThinkingHint: "high",
    members: [
      {
        key: "eng-backend",
        title: "后端开发工程师",
        responsibilities: "实现核心业务逻辑、数据结构与接口\n编写隔离单元测试并验证边界情况",
        persona: "严谨克制、重视数据一致性与错误处理，改动后必跑测试",
        toolCaps: ["workspace.list", "workspace.read", "workspace.diff", "workspace.write", ...CODE_REPO_TOOL_IDS, "sandbox.exec"],
        modelHint: "primary",
        thinkingHint: "medium",
      },
      {
        key: "eng-frontend",
        title: "前端开发工程师",
        responsibilities: "设计并实现界面交互、状态联动与响应式布局\n确保浅深色主题、空态与报错体验自然顺手",
        persona: "注重细节与易用性，用大白话打磨界面文案，不留视觉遮挡与溢出",
        toolCaps: ["workspace.list", "workspace.read", "workspace.diff", "workspace.write", ...CODE_REPO_TOOL_IDS, "browser.open", "browser.snapshot"],
        modelHint: "secondary",
        thinkingHint: "low",
      },
    ],
  },
  {
    id: "research_writing",
    label: "调研写作组",
    badge: "组长 + 资料研究员 + 文案校对",
    summary: "适合行业调研、资料查证、方案起草与文字精修",
    deptName: "调研写作组",
    deptCharter: "负责公开资料检索查证、结构化报告撰写与语言精修，输出有出处、易读懂的正式材料",
    headTitle: "调研写作组长",
    headResponsibilities: "明确调研提纲与写作目标\n汇总事实核查结果并统筹成稿\n把关逻辑结构与最终交付品质",
    headPersona: "条理清晰、重视事实依据，每个核心结论都要求标清出处",
    headToolCaps: ["workspace.list", "workspace.read", "workspace.diff", "text.count"],
    headThinkingHint: "high",
    members: [
      {
        key: "rw-researcher",
        title: "资料研究员",
        responsibilities: "围绕主题查证一手资料、整理数据与关键对比\n明确区分已核实事实与待确认线索",
        persona: "客观细心、追根溯源，不确定来源的内容如实标注绝不臆造",
        toolCaps: ["workspace.list", "workspace.read", "workspace.write", "browser.open", "browser.snapshot"],
        modelHint: "primary",
        thinkingHint: "medium",
      },
      {
        key: "rw-editor",
        title: "文案校对员",
        responsibilities: "逐段润色文字，改为自然顺口的中文大白话\n核对数字、称谓、格式与错别字",
        persona: "表达克制自然、不打官腔，擅长把专业内容讲清楚",
        toolCaps: ["workspace.list", "workspace.read", "workspace.diff", "workspace.write", "text.count"],
        modelHint: "secondary",
        thinkingHint: "low",
      },
    ],
  },
  {
    id: "blank",
    label: "空白自定义小组",
    badge: "仅组长",
    summary: "从零自定义小组定位与成员配置，随时按需增补",
    deptName: "",
    deptCharter: "",
    headTitle: "小组组长",
    headResponsibilities: "",
    headPersona: "务实稳重、先对齐目标再协作交付，发现风险及时提醒",
    headToolCaps: ["workspace.list", "workspace.read"],
    headThinkingHint: "high",
    members: [],
  },
];

let memberDraftCounter = 0;

function nextMemberDraftId(prefix = "mem"): string {
  memberDraftCounter += 1;
  return `${prefix}-${memberDraftCounter}`;
}

export function cloneModelPick(pick: ModelPick): ModelPick {
  return {
    provider: pick.provider,
    model: pick.model,
    thinking: pick.thinking,
    fast: Boolean(pick.fast),
  };
}

const THINKING_PREFERENCE_ORDER: Readonly<Record<ThinkingTierHint, readonly string[]>> = {
  high: ["high", "高", "xhigh", "极高", "max", "最高", "ultra", "深度", "medium", "中"],
  medium: ["medium", "中", "low", "低", "high", "高"],
  low: ["low", "低", "minimal", "极低", "medium", "中"],
};

function resolvePreferredThinkingLevel(
  levels: readonly string[],
  defaultThinking: string | null,
  hint?: ThinkingTierHint,
): string | null {
  if (levels.length === 0 || !hint) return defaultThinking;
  const byLower = new Map<string, string>();
  for (const lvl of levels) {
    byLower.set(lvl.trim().toLowerCase(), lvl);
  }
  for (const candidate of THINKING_PREFERENCE_ORDER[hint]) {
    const matched = byLower.get(candidate.toLowerCase());
    if (matched) return matched;
  }
  return defaultThinking;
}

export function pickTemplateModel(
  channels: readonly ChannelOption[],
  fallback: ModelPick,
  hint: "primary" | "secondary",
  thinkingHint?: ThinkingTierHint,
): ModelPick {
  const flat = channels.flatMap(ch => ch.models.map(m => ({
    provider: ch.id,
    model: m.id,
    thinkingLevels: m.thinkingLevels,
    defaultThinking: m.defaultThinking,
  })));
  if (flat.length === 0) {
    return { ...cloneModelPick(fallback), fast: false };
  }
  const chosen = (hint === "secondary" && flat.length >= 2) ? flat[1]! : flat[0]!;
  return {
    provider: chosen.provider,
    model: chosen.model,
    thinking: resolvePreferredThinkingLevel(chosen.thinkingLevels, chosen.defaultThinking, thinkingHint),
    fast: false,
  };
}

export function createDraftFromTemplate(
  templateId: TeamTemplateId,
  channels: readonly ChannelOption[],
  fallbackModel: ModelPick,
): TeamProvisionDraft {
  const spec = TEAM_TEMPLATES.find(t => t.id === templateId) ?? TEAM_TEMPLATES[0]!;
  return {
    templateId: spec.id,
    deptName: spec.deptName,
    deptCharter: spec.deptCharter,
    headTitle: spec.headTitle,
    headResponsibilities: spec.headResponsibilities,
    headPersona: spec.headPersona,
    headModelRoute: pickTemplateModel(channels, fallbackModel, "primary", spec.headThinkingHint),
    headSkillRefs: [],
    headToolCaps: [...spec.headToolCaps],
    workspaceDir: null,
    members: spec.members.map(m => ({
      draftId: nextMemberDraftId(m.key),
      title: m.title,
      responsibilities: m.responsibilities,
      persona: m.persona,
      modelRoute: pickTemplateModel(channels, fallbackModel, m.modelHint, m.thinkingHint),
      toolCaps: [...m.toolCaps],
      skillRefs: [],
    })),
  };
}

export function createEmptyMemberDraft(
  channels: readonly ChannelOption[],
  fallbackModel: ModelPick,
  index: number,
): ProvisionMemberDraft {
  return {
    draftId: nextMemberDraftId("custom"),
    title: `专职成员 ${index + 1}`,
    responsibilities: "按组长拆解的任务完成资料整理、初稿撰写或执行核对",
    persona: "细心靠谱、直奔重点，拿不准的细节及时说明",
    modelRoute: pickTemplateModel(
      channels,
      fallbackModel,
      index > 0 ? "secondary" : "primary",
      index > 0 ? "low" : "medium",
    ),
    toolCaps: ["workspace.list", "workspace.read", "workspace.write"],
    skillRefs: [],
  };
}

export function addMemberDraft(
  draft: TeamProvisionDraft,
  channels: readonly ChannelOption[],
  fallbackModel: ModelPick,
): TeamProvisionDraft {
  if (draft.members.length >= MAX_PROVISION_MEMBERS) return draft;
  const added = createEmptyMemberDraft(channels, fallbackModel, draft.members.length);
  return { ...draft, members: [...draft.members, added] };
}

export function removeMemberDraft(draft: TeamProvisionDraft, draftId: string): TeamProvisionDraft {
  return { ...draft, members: draft.members.filter(m => m.draftId !== draftId) };
}

export function updateMemberDraft(
  draft: TeamProvisionDraft,
  draftId: string,
  patch: Partial<Omit<ProvisionMemberDraft, "draftId">>,
): TeamProvisionDraft {
  return {
    ...draft,
    members: draft.members.map(m => (m.draftId === draftId ? { ...m, ...patch } : m)),
  };
}

export function toggleMemberToolCap(
  draft: TeamProvisionDraft,
  draftId: string,
  cap: string,
): TeamProvisionDraft {
  return {
    ...draft,
    members: draft.members.map(m => {
      if (m.draftId !== draftId) return m;
      const nextCaps = m.toolCaps.includes(cap)
        ? m.toolCaps.filter(c => c !== cap)
        : [...m.toolCaps, cap];
      return { ...m, toolCaps: nextCaps };
    }),
  };
}

export function parseResponsibilityLines(raw: string, fallback: string): readonly string[] {
  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return lines.length > 0 ? lines : [fallback.trim()].filter(Boolean);
}

const ABS_WORKSPACE_PATH_RE = /^(?:\/|~\/|[A-Za-z]:[\\/])/;

export function validateTeamProvisionDraft(
  draft: TeamProvisionDraft,
  hasEnabledModels: boolean,
): string | null {
  if (!draft.deptName.trim() || !draft.deptCharter.trim()) {
    return "请填写小组名称和小组核心职责。";
  }
  if (!draft.headTitle.trim() || !draft.headPersona.trim()) {
    return "请填写组长称呼和风格人设。";
  }
  if (!hasEnabledModels) {
    return "请先在「设置 › 模型与连接」勾选启用至少一个模型。";
  }
  const wsDir = draft.workspaceDir?.trim();
  if (wsDir && !ABS_WORKSPACE_PATH_RE.test(wsDir)) {
    return "专属工作区目录请填写完整绝对路径（如 /Users/你/projects/app 或 ~/projects/app），或留空自动新建独立目录。";
  }
  if (draft.members.length > MAX_PROVISION_MEMBERS) {
    return `初始专职成员最多预配 ${MAX_PROVISION_MEMBERS} 位，其余可在小组页随时补加。`;
  }
  for (let i = 0; i < draft.members.length; i += 1) {
    const member = draft.members[i]!;
    if (!member.title.trim()) {
      return `请填写第 ${i + 1} 位初始成员的岗位职称。`;
    }
    if (!member.responsibilities.trim()) {
      return `请填写第 ${i + 1} 位初始成员（${member.title.trim()}）的职责描述。`;
    }
    if (!member.modelRoute.provider.trim() || !member.modelRoute.model.trim()) {
      return `请为第 ${i + 1} 位初始成员（${member.title.trim()}）选择可用模型。`;
    }
  }
  return null;
}

export function buildHeadProfileFromDraft(draft: TeamProvisionDraft): RoleProfile {
  return {
    title: draft.headTitle.trim(),
    responsibilities: parseResponsibilityLines(draft.headResponsibilities, draft.deptCharter),
    persona: draft.headPersona.trim(),
    modelRoute: cloneModelPick(draft.headModelRoute),
    skillRefs: [...draft.headSkillRefs],
    toolCaps: [...draft.headToolCaps],
    workspaceTemplate: "head",
    hireReason: `新建常设小组「${draft.deptName.trim()}」`,
  };
}

export function buildMemberProfilesFromDraft(draft: TeamProvisionDraft): readonly RoleProfile[] {
  const deptName = draft.deptName.trim();
  return draft.members.map(m => ({
    title: m.title.trim(),
    responsibilities: parseResponsibilityLines(m.responsibilities, m.title),
    persona: m.persona.trim() || "务实严谨、沟通清晰，完成后主动自查结果",
    modelRoute: cloneModelPick(m.modelRoute),
    skillRefs: [...m.skillRefs],
    toolCaps: [...m.toolCaps],
    workspaceTemplate: "specialist",
    hireReason: `随「${deptName}」预配初始成员`,
  }));
}

export interface ProvisionDepartmentInput {
  readonly name: string;
  readonly charter: string;
  readonly head: RoleProfile;
  readonly members: readonly RoleProfile[];
  readonly existingDepartment?: DepartmentView | null;
  readonly startMemberIndex?: number;
}

export interface ProvisionDepartmentResult {
  readonly ok: boolean;
  readonly department: DepartmentView | null;
  readonly createdMemberCount: number;
  readonly failedMemberIndex: number | null;
  readonly failedMemberTitle: string | null;
  readonly errorMessage: string | null;
}

export function formatProvisionSuccessToast(result: ProvisionDepartmentResult): string {
  const deptName = result.department?.name ?? "新小组";
  return result.createdMemberCount > 0
    ? `专长小组「${deptName}」已成立，组长与 ${result.createdMemberCount} 位初始成员已就位`
    : `专长小组「${deptName}」已成立，组长已就位`;
}

export async function executeTeamProvisioning(params: {
  readonly name: string;
  readonly charter: string;
  readonly head: RoleProfile;
  readonly members: readonly RoleProfile[];
  readonly existingDepartment?: DepartmentView | null;
  readonly startMemberIndex?: number;
  readonly createDepartment: (
    name: string,
    charter: string,
    head: RoleProfile,
  ) => Promise<{ readonly department: DepartmentView; readonly projection: ConsoleProjection }>;
  readonly hireRole: (
    departmentId: DepartmentId,
    expectedDepartmentRev: number,
    profile: RoleProfile,
  ) => Promise<{ readonly role: RoleView; readonly projection: ConsoleProjection }>;
  readonly onStepApplied: (projection: ConsoleProjection, department: DepartmentView) => void;
  readonly formatError: (err: unknown) => string;
}): Promise<ProvisionDepartmentResult> {
  let activeDept: DepartmentView;
  let createdCount = params.startMemberIndex ?? 0;

  if (params.existingDepartment) {
    activeDept = params.existingDepartment;
  } else {
    try {
      const created = await params.createDepartment(params.name.trim(), params.charter.trim(), params.head);
      const freshDept = created.projection.snapshot.departments.find(d => d.id === created.department.id)
        ?? created.department;
      activeDept = freshDept;
      params.onStepApplied(created.projection, freshDept);
    } catch (err) {
      return {
        ok: false,
        department: null,
        createdMemberCount: 0,
        failedMemberIndex: null,
        failedMemberTitle: null,
        errorMessage: params.formatError(err),
      };
    }
  }

  for (let i = createdCount; i < params.members.length; i += 1) {
    const memberProfile = params.members[i]!;
    const targetId = activeDept.id;
    const expectedRev = activeDept.rev;
    try {
      const hired = await params.hireRole(targetId, expectedRev, memberProfile);
      const updatedDept: DepartmentView = hired.projection.snapshot.departments.find(d => d.id === targetId)
        ?? { ...activeDept, rev: expectedRev + 1 };
      activeDept = updatedDept;
      createdCount = i + 1;
      params.onStepApplied(hired.projection, updatedDept);
    } catch (err) {
      const reason = params.formatError(err);
      return {
        ok: false,
        department: activeDept,
        createdMemberCount: createdCount,
        failedMemberIndex: i + 1,
        failedMemberTitle: memberProfile.title,
        errorMessage: `小组与组长已建好，第 ${i + 1} 位成员「${memberProfile.title}」创建失败（${reason}）。`,
      };
    }
  }

  return {
    ok: true,
    department: activeDept,
    createdMemberCount: createdCount,
    failedMemberIndex: null,
    failedMemberTitle: null,
    errorMessage: null,
  };
}
