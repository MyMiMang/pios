import type {
  ApprovalTrustSnapshot, ArtifactDiff, ArtifactId, ChatApprovalCard, DepartmentId,
  DepartmentWorkspaceEntry, DiffLine, MessageId, MissionId, PiMcpServerInput, PiMcpServerView,
  PiMcpTestInput, PiMcpTestResult, PiSkillCatalog, PiSkillDiagnostic, PiSkillView,
  PromptTemplateInput, PromptTemplateRemoveResult, PromptTemplateView, RoleId, RunControlResult,
  RunId, RunTextControlInput, SegmentId, SegmentSummary, SkillBundleImportInput,
  SkillDirectoryImportResult, SkillFileContent, SkillFilesResult, SkillRemoveResult,
  SkillZipImportInput, WorkspaceDirView,
} from "@pios/contracts";
import { createDemoApprovalTrustStore } from "./demo-approval-trust.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import { ROLE_AVATAR_ID_RE } from "./role-avatars.ts";
import type { ApprovalGrantClearFilter, PiExtrasTransport } from "./pi-extras-types.ts";
import {
  deriveSkillDescription, parseSkillFrontmatterPreview, utf8ByteLength,
} from "./skill-catalog-helpers.ts";
import { isValidSkillId } from "./tools-admin-format.ts";
import type { ChatItem, ConsoleProjection } from "./types.ts";

interface DemoDirSkill {
  readonly name: string;
  readonly description: string;
  readonly disableModelInvocation: boolean;
  readonly files: Record<string, string>;
}

interface StoredDemoMcp {
  readonly id: string;
  readonly transport: "stdio" | "http";
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly exposure: "direct" | "deferred";
  readonly enabled: boolean;
  readonly description?: string;
}

const DEMO_SKILLS_DIR = "~/.pios-demo/pi-skills";
const DEMO_DEFAULT_WS = "~/.pios-demo/workspace";
const PROMPT_NAME_RE = /^[a-z][a-z0-9-]{0,47}$/;
const MCP_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;

function initialDirSkills(): Map<string, DemoDirSkill> {
  return new Map<string, DemoDirSkill>([
    [
      "meeting-notes",
      {
        name: "meeting-notes",
        description: "将零散会议记录整理成结论、待办责任人与时间节点三段式纪要。",
        disableModelInvocation: false,
        files: {
          "SKILL.md": "---\nname: meeting-notes\ndescription: 将零散会议记录整理成结论、待办责任人与时间节点三段式纪要。\n---\n\n1. 先列三条核心结论。\n2. 用表格列出待办项、负责人与截止日期。\n3. 末尾附待确认问题清单。",
          "references/template.md": "# 会议纪要标准模板\n\n## 一、核心结论\n- ...\n\n## 二、待办分工\n| 事项 | 负责人 | 截止时间 |\n| --- | --- | --- |\n| 示例事项 | 张三 | 本周五 |",
        },
      },
    ],
  ]);
}

function initialPrompts(): Map<string, PromptTemplateView> {
  return new Map<string, PromptTemplateView>([
    [
      "weekly-brief",
      {
        name: "weekly-brief",
        description: "把零散工作记录浓缩成三段式周报",
        argumentHint: "<本周重点>",
        content: "请围绕「$ARGUMENTS」整理本周工作周报：\n1. 已完成的核心结果（最多 3 条）\n2. 遇到的风险与需要协调的事项\n3. 下周优先推进计划",
        filePath: "~/.pios-demo/pi-prompts/weekly-brief.md",
      },
    ],
    [
      "polish-reply",
      {
        name: "polish-reply",
        description: "把回复改得自然克制、重点清晰",
        argumentHint: "<原句>",
        content: "请把下面这段话润色得更礼貌、直接、少官腔，保留原意：\n\n$ARGUMENTS",
        filePath: "~/.pios-demo/pi-prompts/polish-reply.md",
      },
    ],
  ]);
}

function initialPiMcp(): Map<string, StoredDemoMcp> {
  return new Map<string, StoredDemoMcp>([
    [
      "local-docs",
      {
        id: "local-docs",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "./docs"],
        env: { DOCS_MODE: "readonly" },
        exposure: "deferred",
        enabled: true,
        description: "按需检索本地项目文档（演示）",
      },
    ],
  ]);
}

function toMcpView(s: StoredDemoMcp): PiMcpServerView {
  return {
    id: s.id,
    transport: s.transport,
    ...(s.command !== undefined ? { command: s.command } : {}),
    ...(s.args !== undefined ? { args: [...s.args] } : {}),
    ...(s.env && Object.keys(s.env).length > 0 ? { envKeys: Object.keys(s.env).sort() } : {}),
    ...(s.url !== undefined ? { url: s.url } : {}),
    ...(s.headers && Object.keys(s.headers).length > 0 ? { headerKeys: Object.keys(s.headers).sort() } : {}),
    exposure: s.exposure,
    enabled: s.enabled,
    ...(s.description ? { description: s.description } : {}),
  };
}

export function createDemoPiExtras(deps: {
  readonly get: () => ConsoleProjection;
  readonly set: (next: ConsoleProjection) => void;
  readonly nextId: (prefix: string) => string;
  readonly nowHHMM: () => string;
}): PiExtrasTransport & { readonly reset: () => void; readonly recordMissionTrust: (missionId: MissionId) => void } {
  let dirSkills = initialDirSkills();
  let prompts = initialPrompts();
  let mcpServers = initialPiMcp();
  let workspaceDir: WorkspaceDirView = { path: DEMO_DEFAULT_WS, defaultPath: DEMO_DEFAULT_WS, isCustom: false, agentsFiles: ["AGENTS.md"] };
  let chatApprovals: ChatApprovalCard[] = [];
  const trustStore = createDemoApprovalTrustStore(deps.get);
  let departmentWorkspaces = new Map<string, string>();
  let roleAvatars = new Map<string, string>();
  let segments: SegmentSummary[] = [];
  let segmentChats = new Map<string, readonly ChatItem[]>();

  function ensureSegments() {
    const st = deps.get();
    const curSegId = st.snapshot.company.segmentId;
    if (segments.length === 0) {
      const now = Date.now();
      const prevId = "seg-demo-prev" as SegmentId;
      segments = [
        {
          id: curSegId,
          title: st.chat[0]?.text.slice(0, 18) || "当前对话",
          createdAt: now - 1_200_000,
          updatedAt: now,
          messageCount: st.chat.length,
          lastPreview: st.chat[st.chat.length - 1]?.text.slice(0, 48) ?? "",
          active: true,
        },
        {
          id: prevId,
          title: "春季供应商资质核查",
          createdAt: now - 9_600_000,
          updatedAt: now - 8_400_000,
          messageCount: 2,
          lastPreview: "12 家供应商全部查完，有 2 家证照 30 天内到期已标出来提醒。",
          active: false,
        },
      ];
      segmentChats.set(curSegId, st.chat);
      segmentChats.set(prevId, [
        { id: "prev-u1", role: "user", time: "11:20:05", createdAt: now - 7_200_000, text: "帮我查一下今年 12 家合作供应商的证照有效期，快到期的标出来。" },
        {
          id: "prev-g1", role: "gm", time: "11:34:18", createdAt: now - 6_340_000, gmModelLabel: "DeepSeek R2",
          text: "12 家供应商全部查完，有 **2 家证照 30 天内到期** 已标出来提醒，其它 10 家都很稳。完整核查表已放到「文件」里。",
        },
      ]);
    } else {
      const activeSeg = segments.find(s => s.active);
      if (activeSeg) {
        segmentChats.set(activeSeg.id, st.chat);
        segments = segments.map(s => (s.id === activeSeg.id
          ? {
              ...s,
              messageCount: st.chat.length,
              lastPreview: st.chat[st.chat.length - 1]?.text.slice(0, 48) ?? s.lastPreview,
            }
          : s));
      }
    }
  }

  function rebuildCatalog(st: ConsoleProjection): PiSkillCatalog {
    const entries: PiSkillView[] = [];
    const diagnostics: PiSkillDiagnostic[] = [];
    const regNames = new Set<string>();
    for (const sk of st.skills) {
      const fm = parseSkillFrontmatterPreview(sk.body);
      const name = fm.hasFrontmatter && fm.name && isValidSkillId(fm.name) ? fm.name : sk.id;
      regNames.add(name);
      entries.push({
        name,
        description: fm.description || deriveSkillDescription(fm.body || sk.body),
        source: "registry",
        disableModelInvocation: fm.disableModelInvocation,
        version: sk.version,
        ref: sk.ref,
        location: `pios-registry:${sk.ref}`,
      });
    }
    for (const ds of dirSkills.values()) {
      const loc = `${DEMO_SKILLS_DIR}/${ds.name}/SKILL.md`;
      if (regNames.has(ds.name)) {
        diagnostics.push({ type: "collision", message: `Skill "${ds.name}" shadowed by versioned registry entry`, path: loc });
        continue;
      }
      entries.push({
        name: ds.name,
        description: ds.description,
        source: "directory",
        disableModelInvocation: ds.disableModelInvocation,
        version: null,
        ref: null,
        location: loc,
      });
    }
    return {
      skills: entries.sort((a, b) => a.name.localeCompare(b.name)),
      diagnostics,
      skillsDir: DEMO_SKILLS_DIR,
    };
  }

  return {
    reset() {
      dirSkills = initialDirSkills();
      prompts = initialPrompts();
      mcpServers = initialPiMcp();
      workspaceDir = { path: DEMO_DEFAULT_WS, defaultPath: DEMO_DEFAULT_WS, isCustom: false, agentsFiles: ["AGENTS.md"] };
      chatApprovals = [];
      trustStore.reset();
      departmentWorkspaces = new Map();
      segments = [];
      segmentChats = new Map();
    },
    recordMissionTrust(missionId: MissionId) { trustStore.recordMissionGrant(missionId); },

    async importSkillBundle(input: SkillBundleImportInput): Promise<{ readonly result: SkillDirectoryImportResult; readonly projection: ConsoleProjection }> {
      if (!input.files.length) throw new ConsoleApiError("bad_request", "tools_skills");
      const skillFile = input.files.find(f => f.path === "SKILL.md");
      if (!skillFile) throw new ConsoleApiError("bad_request", "tools_skills");
      const raw = skillFile.encoding === "base64" ? atob(skillFile.content) : skillFile.content;
      const fm = parseSkillFrontmatterPreview(raw);
      const name = (input.id?.trim() || fm.name || "").trim();
      if (!isValidSkillId(name)) throw new ConsoleApiError("bad_request", "tools_skills");
      if (dirSkills.has(name) && !input.overwrite) throw new ConsoleApiError("conflict", "tools_skills");
      const description = fm.description || deriveSkillDescription(fm.body || raw) || "自定义多文件技能";
      const fileMap: Record<string, string> = {};
      for (const f of input.files) {
        fileMap[f.path] = f.encoding === "base64" ? `[二进制资源 · ${Math.round((f.content.length * 3) / 4)} 字节]` : f.content;
      }
      dirSkills.set(name, { name, description, disableModelInvocation: fm.disableModelInvocation, files: fileMap });
      const st = deps.get();
      const nextProj: ConsoleProjection = { ...st, skillCatalog: rebuildCatalog(st) };
      deps.set(nextProj);
      return {
        result: { name, description, files: Object.keys(fileMap).sort(), location: `${DEMO_SKILLS_DIR}/${name}/SKILL.md` },
        projection: nextProj,
      };
    },

    async importSkillZip(input: SkillZipImportInput): Promise<{ readonly result: SkillDirectoryImportResult; readonly projection: ConsoleProjection }> {
      if (!input.dataBase64.trim()) throw new ConsoleApiError("bad_request", "tools_skills");
      const name = input.id?.trim() || "imported-zip-skill";
      if (!isValidSkillId(name)) throw new ConsoleApiError("bad_request", "tools_skills");
      if (dirSkills.has(name) && !input.overwrite) throw new ConsoleApiError("conflict", "tools_skills");
      const description = "由演示模式从 .zip 技能包导入的多文件技能。";
      const fileMap: Record<string, string> = {
        "SKILL.md": `---\nname: ${name}\ndescription: ${description}\n---\n\n演示环境已解包并挂载此技能目录。`,
        "references/notes.md": "此文件来自演示模式的 ZIP 解包模拟。",
      };
      dirSkills.set(name, { name, description, disableModelInvocation: false, files: fileMap });
      const st = deps.get();
      const nextProj: ConsoleProjection = { ...st, skillCatalog: rebuildCatalog(st) };
      deps.set(nextProj);
      return {
        result: { name, description, files: Object.keys(fileMap).sort(), location: `${DEMO_SKILLS_DIR}/${name}/SKILL.md` },
        projection: nextProj,
      };
    },

    async listSkillFiles(name: string): Promise<SkillFilesResult> {
      const ds = dirSkills.get(name);
      if (ds) return { name, source: "directory", files: Object.keys(ds.files).sort() };
      const reg = deps.get().skills.find(s => s.id === name);
      if (reg) return { name, source: "registry", files: ["SKILL.md"] };
      throw new ConsoleApiError("not_found", "tools_skills");
    },

    async readSkillFile(name: string, path: string): Promise<SkillFileContent> {
      const ds = dirSkills.get(name);
      if (ds && Object.hasOwn(ds.files, path)) {
        const content = ds.files[path]!;
        return { name, path, content, sizeBytes: utf8ByteLength(content) };
      }
      throw new ConsoleApiError("not_found", "tools_skills");
    },

    async removeSkill(name: string): Promise<{ readonly result: SkillRemoveResult; readonly projection: ConsoleProjection }> {
      if (!dirSkills.has(name)) throw new ConsoleApiError("not_found", "tools_skills");
      dirSkills.delete(name);
      const st = deps.get();
      const nextProj: ConsoleProjection = { ...st, skillCatalog: rebuildCatalog(st) };
      deps.set(nextProj);
      return { result: { name, removed: true }, projection: nextProj };
    },

    async listPrompts(): Promise<readonly PromptTemplateView[]> {
      return [...prompts.values()].sort((a, b) => a.name.localeCompare(b.name));
    },

    async putPrompt(input: PromptTemplateInput): Promise<PromptTemplateView> {
      const name = input.name.trim();
      if (!PROMPT_NAME_RE.test(name) || name.includes("--") || name.endsWith("-") || !input.content.trim()) {
        throw new ConsoleApiError("bad_request", "pi_prompts");
      }
      const view: PromptTemplateView = {
        name,
        description: input.description?.trim() || deriveSkillDescription(input.content) || name,
        ...(input.argumentHint?.trim() ? { argumentHint: input.argumentHint.trim() } : {}),
        content: input.content.trim(),
        filePath: `~/.pios-demo/pi-prompts/${name}.md`,
      };
      prompts.set(name, view);
      return view;
    },

    async removePrompt(name: string): Promise<PromptTemplateRemoveResult> {
      if (!prompts.delete(name)) throw new ConsoleApiError("not_found", "pi_prompts");
      return { name, removed: true };
    },

    async abortRun(runId?: RunId): Promise<RunControlResult> {
      return { ok: true, runId: runId ?? null, action: runId ? "aborted" : "idle" };
    },

    async steerRun(runId: RunId, _text: string, _extra?: Omit<RunTextControlInput, "runId" | "text">): Promise<RunControlResult> {
      return { ok: true, runId, action: "steered", messageId: deps.nextId("msg") as MessageId };
    },

    async followUpRun(runId: RunId, _text: string, _extra?: Omit<RunTextControlInput, "runId" | "text">): Promise<RunControlResult> {
      return { ok: true, runId, action: "followed_up", messageId: deps.nextId("msg") as MessageId };
    },

    async listSegments(): Promise<readonly SegmentSummary[]> {
      ensureSegments();
      return [...segments];
    },

    async selectSegment(segmentId: SegmentId): Promise<{ readonly segment: SegmentSummary; readonly projection: ConsoleProjection }> {
      ensureSegments();
      const found = segments.find(s => s.id === segmentId);
      if (!found) throw new ConsoleApiError("not_found", "general");
      segments = segments.map(s => ({ ...s, active: s.id === segmentId }));
      const st = deps.get();
      const nextChat = segmentChats.get(segmentId) ?? [];
      const nextProj: ConsoleProjection = {
        ...st,
        chat: nextChat,
        snapshot: { ...st.snapshot, company: { ...st.snapshot.company, segmentId } },
      };
      deps.set(nextProj);
      return { segment: { ...found, active: true }, projection: nextProj };
    },

    async createSegment(title?: string): Promise<{ readonly segment: SegmentSummary; readonly projection: ConsoleProjection }> {
      ensureSegments();
      const id = deps.nextId("seg") as SegmentId;
      const now = Date.now();
      const created: SegmentSummary = {
        id,
        title: title?.trim() || `新话题 ${deps.nowHHMM()}`,
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
        lastPreview: "",
        active: true,
      };
      segments = [created, ...segments.map(s => ({ ...s, active: false }))];
      segmentChats.set(id, []);
      const st = deps.get();
      const nextProj: ConsoleProjection = {
        ...st,
        chat: [],
        snapshot: { ...st.snapshot, company: { ...st.snapshot.company, segmentId: id } },
      };
      deps.set(nextProj);
      return { segment: created, projection: nextProj };
    },

    async renameSegment(segmentId: SegmentId, title: string): Promise<SegmentSummary> {
      ensureSegments();
      const clean = title.trim();
      if (!clean) throw new ConsoleApiError("bad_request", "general");
      const found = segments.find(s => s.id === segmentId);
      if (!found) throw new ConsoleApiError("not_found", "general");
      const updated: SegmentSummary = { ...found, title: clean, updatedAt: Date.now() };
      segments = segments.map(s => (s.id === segmentId ? updated : s));
      return updated;
    },

    async removeSegment(
      segmentId: SegmentId,
    ): Promise<{ readonly id: SegmentId; readonly removed: true; readonly projection: ConsoleProjection }> {
      ensureSegments();
      const target = segments.find(s => s.id === segmentId);
      if (!target) throw new ConsoleApiError("not_found", "general");
      segments = segments.filter(s => s.id !== segmentId);
      segmentChats.delete(segmentId);
      let st = deps.get();
      if (target.active) {
        let nextActive = segments[0];
        if (!nextActive) {
          const freshId = deps.nextId("seg") as SegmentId;
          const now = Date.now();
          nextActive = {
            id: freshId,
            title: "新话题",
            createdAt: now,
            updatedAt: now,
            messageCount: 0,
            lastPreview: "",
            active: true,
          };
          segments = [nextActive];
          segmentChats.set(freshId, []);
        } else {
          segments = segments.map((s, idx) => ({ ...s, active: idx === 0 }));
        }
        st = {
          ...st,
          chat: segmentChats.get(nextActive.id) ?? [],
          snapshot: { ...st.snapshot, company: { ...st.snapshot.company, segmentId: nextActive.id } },
        };
        deps.set(st);
      }
      return { id: segmentId, removed: true, projection: st };
    },

    async getWorkspaceDir(): Promise<WorkspaceDirView> {
      return workspaceDir;
    },

    async setWorkspaceDir(path: string | null): Promise<WorkspaceDirView> {
      if (path === null) {
        workspaceDir = { path: DEMO_DEFAULT_WS, defaultPath: DEMO_DEFAULT_WS, isCustom: false, agentsFiles: ["AGENTS.md"] };
        return workspaceDir;
      }
      const trimmed = path.trim();
      if (!trimmed || !trimmed.startsWith("/")) throw new ConsoleApiError("bad_request", "workspace_dir");
      if (/^\/(System|etc|usr|bin|sbin)|\/(\.ssh|\.aws|\.gnupg|\.pi)(\/|$)/i.test(trimmed)) {
        throw new ConsoleApiError("denied", "workspace_dir");
      }
      workspaceDir = { path: trimmed, defaultPath: DEMO_DEFAULT_WS, isCustom: true, agentsFiles: ["AGENTS.md", "CLAUDE.md"] };
      return workspaceDir;
    },

    async listDepartmentWorkspaces(): Promise<Readonly<Record<string, string>>> {
      return Object.fromEntries(departmentWorkspaces.entries());
    },

    async setDepartmentWorkspace(
      departmentId: DepartmentId,
      path?: string | null,
    ): Promise<DepartmentWorkspaceEntry> {
      const dept = deps.get().snapshot.departments.find(d => d.id === departmentId);
      const raw = typeof path === "string" ? path.trim() : "";
      const autoCreated = !raw;
      if (raw && !raw.startsWith("/")) throw new ConsoleApiError("bad_request", "workspace_dir");
      const slug = (dept?.name || departmentId).replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "-").replace(/^-+|-+$/g, "") || departmentId;
      const projectDir = raw || `${workspaceDir.path.replace(/\/+$/, "")}/projects/${slug}`;
      departmentWorkspaces.set(departmentId, projectDir);
      return { departmentId, projectDir, autoCreated, updatedAt: Date.now() };
    },

    async listChatApprovals(): Promise<readonly ChatApprovalCard[]> { return [...chatApprovals]; },
    async respondChatApproval(id: string, decision: "approved" | "denied", _note?: string, scope?: "once" | "session"): Promise<ChatApprovalCard> {
      const idx = chatApprovals.findIndex(c => c.id === id);
      if (idx < 0) throw new ConsoleApiError("not_found", "approval");
      const card = chatApprovals[idx]!;
      if (card.state === "expired" || (card.state === "pending" && card.expiresAt <= Date.now())) {
        chatApprovals[idx] = { ...card, state: "expired" };
        throw new ConsoleApiError("conflict", "approval", "approval_expired");
      }
      if (card.state !== "pending") throw new ConsoleApiError("conflict", "approval", "approval_already_settled");
      const updated: ChatApprovalCard = { ...card, state: decision };
      chatApprovals[idx] = updated;
      if (decision === "approved" && scope === "session") trustStore.recordChatGrant(card);
      return updated;
    },
    async listApprovalGrants(): Promise<ApprovalTrustSnapshot> { return trustStore.list(); },
    async clearApprovalGrants(filter?: ApprovalGrantClearFilter): Promise<ApprovalTrustSnapshot> { return trustStore.clear(filter); },

    async listPiMcp(): Promise<readonly PiMcpServerView[]> {
      return [...mcpServers.values()].sort((a, b) => a.id.localeCompare(b.id)).map(toMcpView);
    },

    async putPiMcp(input: PiMcpServerInput): Promise<PiMcpServerView> {
      const id = input.id.trim();
      if (!MCP_ID_RE.test(id)) throw new ConsoleApiError("bad_request", "pi_mcp");
      if (input.transport === "stdio" && !input.command?.trim()) throw new ConsoleApiError("bad_request", "pi_mcp");
      if (input.transport === "http" && !/^https?:\/\//i.test(input.url?.trim() ?? "")) {
        throw new ConsoleApiError("bad_request", "pi_mcp");
      }
      const prev = mcpServers.get(id);
      const next: StoredDemoMcp = {
        id,
        transport: input.transport,
        ...(input.transport === "stdio"
          ? {
              command: input.command!.trim(),
              args: input.args ? [...input.args] : [],
              ...(input.env ? { env: { ...input.env } } : (prev?.transport === "stdio" && prev.env ? { env: prev.env } : {})),
            }
          : {
              url: input.url!.trim(),
              ...(input.headers ? { headers: { ...input.headers } } : (prev?.transport === "http" && prev.headers ? { headers: prev.headers } : {})),
            }),
        exposure: input.exposure === "deferred" ? "deferred" : "direct",
        enabled: input.enabled !== false,
        ...(input.description?.trim() ? { description: input.description.trim() } : {}),
      };
      mcpServers.set(id, next);
      return toMcpView(next);
    },

    async removePiMcp(id: string): Promise<Readonly<{ id: string; removed: true }>> {
      if (!mcpServers.delete(id)) throw new ConsoleApiError("not_found", "pi_mcp");
      return { id, removed: true };
    },

    async testPiMcp(input: PiMcpTestInput): Promise<PiMcpTestResult> {
      const cleanId = input.id?.trim();
      if (cleanId && !MCP_ID_RE.test(cleanId)) throw new ConsoleApiError("bad_request", "pi_mcp");
      if (input.transport === "stdio" && !input.command?.trim()) throw new ConsoleApiError("bad_request", "pi_mcp");
      if (input.transport === "http" && !/^https?:\/\//i.test(input.url?.trim() ?? "")) {
        throw new ConsoleApiError("bad_request", "pi_mcp");
      }
      return {
        ok: true,
        latencyMs: 42,
        tools: [
          { name: "list_docs", description: "列出工作目录内可读文档" },
          { name: "search_notes", description: "按关键词检索参考笔记" },
        ],
      };
    },

    async diffArtifact(id: ArtifactId): Promise<ArtifactDiff> {
      const st = deps.get();
      const art = st.artifacts.find(a => a.id === id) ?? st.snapshot.recent.find(a => a.id === id);
      if (!art) throw new ConsoleApiError("not_found", "artifact_read");
      const detail = st.fileDetails[id];
      const hunks: DiffLine[] = [];
      let added = 0;
      let removed = 0;
      if (detail?.diffV1 && detail?.diffV2) {
        for (let i = 0; i < Math.max(detail.diffV1.length, detail.diffV2.length); i += 1) {
          const oldRow = detail.diffV1[i];
          const newRow = detail.diffV2[i];
          if (oldRow && newRow && !oldRow.changed && !newRow.changed) {
            hunks.push({ kind: "same", text: `${newRow.label}：${newRow.text}` });
          } else {
            if (oldRow) { hunks.push({ kind: "del", text: `${oldRow.label}：${oldRow.text}` }); removed += 1; }
            if (newRow) { hunks.push({ kind: "add", text: `${newRow.label}：${newRow.text}` }); added += 1; }
          }
        }
      } else {
        hunks.push({ kind: "same", text: `${art.title}（第 ${art.version} 版，无更早版本差异）` });
      }
      return {
        fromId: art.parentArtifactId, fromVersion: Math.max(1, art.version - 1),
        toId: art.id, toVersion: art.version, added, removed, hunks,
      };
    },
    async listRoleAvatars(): Promise<Readonly<Record<string, string>>> {
      return Object.fromEntries(roleAvatars);
    },
    async setRoleAvatar(roleId: RoleId, avatarId: string | null): Promise<Readonly<{ roleId: RoleId; avatarId: string | null }>> {
      if (avatarId === null) { roleAvatars.delete(roleId); return { roleId, avatarId: null }; }
      const clean = avatarId.trim();
      if (!ROLE_AVATAR_ID_RE.test(clean)) throw new ConsoleApiError("bad_request");
      roleAvatars.set(roleId, clean);
      return { roleId, avatarId: clean };
    },
  };
}
