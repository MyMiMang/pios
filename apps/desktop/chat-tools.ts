import { createHostOverlayCoordinator, type HostOverlayCoordinator } from "./host-overlay-coordinator.ts";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import {
  PRODUCT_MANIFEST as product, type ApprovalCard, type ChatLane, type ImportedFileRef, type RoleId, type Run, type RunId,
} from "../../packages/contracts/src/index.ts";
import { ImportError } from "../../packages/platform/src/index.ts";
import {
  createPiTerminalPool, PI_TERMINAL_TOOL_DEFINITION, PI_TERMINAL_TOOL_NAME, isTerminalReadOnlyAction,
  createPiWorkspaceTools, type PiWorkspaceConfig, type PiWorkspaceToolSpec,
} from "../../packages/pi-adapter/src/index.ts";
import { isExecutiveManagementTool, isRoleChatTool, RuntimeError, runtimeToolFeedback,
  type Obj, type RunContext, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import {
  challenge, checkFocus, desktopInputSchema, inputSchema, parseDesktopInput, ToolError,
  type BrowserPort, type DesktopHandle, type ToolEngines, type ToolKit,
} from "../../packages/tools/src/index.ts";
import { APP_RESTART_TOOL_DEFINITION, APP_RESTART_TOOL_NAME, type AppRestartService } from "./app-restart.ts";
import type { ChatApprovals } from "./chat-approvals.ts";
import type { createCoordinationTools } from "./coordination-tools.ts";
import { FRONT_LANE_BLOCKED_TOOLS, isFrontLane } from "./front-lane-gate.ts";
import { checkAttempt } from "./gateway.ts";
import { riskyOriginal } from "./approval-trust.ts";
import { asText, cleanBrowserText, formatCaughtToolError, safeErrorText, sanitizeBrowserFrame, schema, summarizeArgs } from "./chat-tools-format.ts";
import type { AssistantVaultService } from "./assistant-vault.ts";
import type { RepoQueueService } from "./repo-queue.ts";
import {
  EXECUTIVE_TOOL_DEFINITIONS, EXECUTIVE_TOOL_NAMES, FRONT_MISSION_CONTROL, invokeExecutiveTool, type ExecutiveControlCallbacks,
} from "./executive-tools.ts";
import { HEAD_TOOL_DEFINITIONS, HEAD_TOOL_NAMES, invokeHeadTool } from "./head-tools.ts";
import { executeGuardedHost, type GuardedHostCall, type GuardedHostContext, type GuardedHostOverlay } from "./host-action-executor.ts";
import { createSpecialistHostAppTool, hostAppDefinition, type HostAppGuard } from "./host-app-tools.ts";
import type { NativeMacHostBackend } from "./host-native-backend.ts";
import { createHostScreenHistory, HOST_HISTORY_TOOL_DEFINITION, invokeHostHistoryTool, type HostScreenHistory } from "./host-screen-history.ts";
import type { createLearning } from "./learning.ts";
import { invokeMemoryTool, MEMORY_FORGET, memoryForgetApproval, memoryToolDefinitions, memoryToolNames } from "./memory-tools.ts";
import { createProjectMcpTools, MCP_CHAT_DEFINITIONS, MCP_CHAT_NAMES, invokeMcpBridge } from "./mcp-bridge-tools.ts";
import type { PiMcpHub } from "../../packages/pi-adapter/src/mcp-hub.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";
import type { HostTool } from "./tool-definitions.ts";
import { createSpecialistVaultTools, invokeVaultTool, VAULT_TOOL_DEFINITIONS, VAULT_TOOL_NAMES } from "./vault-tools.ts";
import { RUNTIME_OPS_DEFINITIONS, RUNTIME_OPS_NAMES, type RuntimeOpsService } from "./runtime-ops-tools.ts";
import type { WorkerWorktreesService } from "./worker-worktree.ts";
import { STAGE_PRESENT_TOOL_DEFINITION, STAGE_PRESENT_TOOL_NAME, type StageCardsService } from "./stage-cards.ts";
import type { SelfManageService } from "./self-manage-tools.ts";
import { PEER_TOOL_NAMES, peerToolSpecs, type createPeerTools } from "./peer-tools.ts";
type LearningService = ReturnType<typeof createLearning>;
type ChatDefinitionOptions = Readonly<{ hasAttachments?: boolean; roleKind?: RunContext["role"]["kind"]; chatLane?: ChatLane;
  mission?: boolean; ephemeral?: boolean; targetKind?: Run["target"]["kind"]; clientId?: string | undefined }>;
export interface ChatToolsService {
  readonly specialistHostTools: readonly HostTool[];
  readonly screenHistory: HostScreenHistory;
  chatDefinitionsFor(policy: Readonly<{ builtinBrowser: boolean; assistantDesktop: boolean; hostControl: boolean }>,
    options?: ChatDefinitionOptions): readonly ToolDefinition[];
  hasChatTool(name: string): boolean;
  guardedAgentHost(call: GuardedHostCall, context: Pick<GuardedHostContext, "run" | "signal" | "assertLive" | "authorize" | "begin">): Promise<ToolReply>;
  guardedHost: (run: Run, signal: AbortSignal, name: "pi.host.screen" | "pi.host.input" | "pi.host.app", args: Obj,
    generation?: string, options?: Readonly<{ userIntent?: string; onOverlay?: GuardedHostOverlay }>) => Promise<ToolReply>;
  invokeChatTool(ctx: RunContext, run: Run, name: string, args: Obj, fixedProxy: string | null,
    invalidate?: (card: ApprovalCard) => void, assertLive?: () => void): Promise<ToolReply>;
  reconcilePolicy(policy: Readonly<{ builtinBrowser: boolean; assistantDesktop: boolean }>): Promise<void>;
  finishRun(runId: RunId): Promise<void>;
  close(): Promise<void>;
}
export function createChatTools(
  writerRoot: string,
  store: CompanyStore,
  workspaceConfig: PiWorkspaceConfig,
  approvals: ChatApprovals,
  learning: LearningService,
  engines: ToolEngines,
  imports?: ToolKit["imports"],
  channelKind?: (provider: string) => string | undefined,
  resolveSpecialistRoot?: (ctx: RunContext) => string,
  vault?: AssistantVaultService,
  appRestart?: AppRestartService,
  executiveControls?: () => ExecutiveControlCallbacks | undefined,
  missionWorkspaces?: MissionWorkspacesService,
  worktrees?: WorkerWorktreesService,
  coordination?: ReturnType<typeof createCoordinationTools>,
  piMcp?: PiMcpHub,
  runtimeOps?: RuntimeOpsService,
  repoQueue?: RepoQueueService,
  stageCards?: StageCardsService,
  selfManage?: SelfManageService,
  hostGuard?: HostAppGuard,
  legacyHostFixture = false,
  nativeBackend?: NativeMacHostBackend, deps?: Readonly<{ hostOverlay?: HostOverlayCoordinator; peerTools?: ReturnType<typeof createPeerTools> }>,
): ChatToolsService {
  const overlay = deps?.hostOverlay ?? (nativeBackend ? createHostOverlayCoordinator(nativeBackend) : undefined);
  const runHost: HostOverlayCoordinator["runHostCall"] = overlay?.runHostCall ?? ((_, __, fn) => fn(undefined));
  const terminals = createPiTerminalPool();
  const wsTools = createPiWorkspaceTools(), screenHistory = createHostScreenHistory(writerRoot);
  const wsMap = new Map<string, PiWorkspaceToolSpec>(wsTools.map(t => [t.name, t]));
  const browsers = new Map<RunId, { port: BrowserPort; revision: string | null; dir: string }>();
  const desktops = new Map<RunId, DesktopHandle>();
  const extraChatDefs: ToolDefinition[] = [
    ...memoryToolDefinitions,
    ...(imports ? [{
      name: "pi.attachment.read",
      description: "按字符分页读取当前话题的文本附件，无需绑定目录。",
      inputSchema: schema({
        id: { type: "string" },
        offsetChars: { type: "integer", minimum: 0 },
        maxChars: { type: "integer", minimum: 1, maximum: 24_000 },
      }, ["id"]),
    }] : []),
    {
      name: "pi.browser.open",
      description: "按浏览器开关及确认门禁打开指定网页。",
      inputSchema: schema({ url: { type: "string" } }),
    },
    {
      name: "pi.browser.snapshot",
      description: "读取当前聊天网页的安全摘要与可交互元素。",
      inputSchema: schema({}),
    },
    {
      name: "pi.browser.act",
      description: "经确认点击网页或输入，禁止操作验证码或密码框。",
      inputSchema: schema({
        kind: { type: "string", enum: ["click", "type"] },
        ref: { type: "string" },
        text: { type: "string" },
      }, ["kind", "ref"]),
    },
    {
      name: "pi.desktop.screen",
      description: "按开关查看独立助理电脑屏幕；停机可经确认启动。",
      inputSchema: schema({}),
    },
    {
      name: "pi.desktop.input",
      description: "经确认向助理电脑发送点击、输入、快捷键或滚动，受安全窗口守卫约束。",
      inputSchema: schema(desktopInputSchema, ["kind"]),
    },
    {
      name: "pi.host.screen",
      description: "按操控开关和隐私守卫读取本机前台截图、摘要与视觉坐标。",
      inputSchema: schema({}),
    },
    {
      name: "pi.host.input",
      description: '向本机前台窗口发送受分级风控和安全底线约束的单次动作：click/double_click/right_click/drag/scroll 传坐标，可选 coordSpace（"image" 或 "logical"）和 display（默认主屏 "primary"）；type 仅传 kind 与 text，hotkey 仅传 kind 与 keys。',
      inputSchema: schema(inputSchema, ["kind"]),
    },
    hostAppDefinition, HOST_HISTORY_TOOL_DEFINITION,
  ];
  const allChatDefinitions: readonly ToolDefinition[] = Object.freeze([
    ...wsTools.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    ...extraChatDefs, PI_TERMINAL_TOOL_DEFINITION,
    ...EXECUTIVE_TOOL_DEFINITIONS,
    ...HEAD_TOOL_DEFINITIONS,
    ...(runtimeOps ? RUNTIME_OPS_DEFINITIONS : []), ...(deps?.peerTools ? peerToolSpecs : []),
    ...(coordination?.definitions ?? []),
    ...(piMcp ? MCP_CHAT_DEFINITIONS : []),
    ...(vault ? VAULT_TOOL_DEFINITIONS : []),
    ...(appRestart?.available ? [APP_RESTART_TOOL_DEFINITION] : []),
    ...(stageCards ? [STAGE_PRESENT_TOOL_DEFINITION] : []),
    ...(selfManage?.definitions ?? []),
  ]);
  const chatToolNames = new Set(allChatDefinitions.map(d => d.name));
  const enabledMcp = () => piMcp?.list().some(server => server.enabled) ?? false;
  const workspaceOptions = () => ({ fullAccess: store.fullAccessState().enabled, writerRoot });
  function chatDefinitionsFor(policy: Readonly<{ builtinBrowser: boolean; assistantDesktop: boolean; hostControl: boolean }>,
    options?: ChatDefinitionOptions): readonly ToolDefinition[] {
    const browser = policy.builtinBrowser && (engines.browser?.available?.() ?? true),
      desktop = policy.assistantDesktop && (engines.desktop?.available?.() ?? true);
    const host = policy.hostControl && (Boolean(nativeBackend?.available?.()) || (engines.host?.available?.() ?? true));
    const hasMailbox = vault?.hasMailbox() ?? false, hasMcp = enabledMcp(), roleKind = options?.roleKind ?? "executive";
    const front = isFrontLane({ roleKind, targetKind: options?.targetKind ?? "chat", chatLane: options?.chatLane });
    return Object.freeze(allChatDefinitions.filter(d => {
      if (front && FRONT_LANE_BLOCKED_TOOLS.has(d.name)) return false;
      if (isExecutiveManagementTool(d.name)) return roleKind === "executive" && options?.targetKind === "chat" && !options.ephemeral && !options.mission;
      if (d.name === STAGE_PRESENT_TOOL_NAME) return options?.targetKind !== "task";
      if (options?.targetKind === "task") return roleKind === "head" && HEAD_TOOL_NAMES.has(d.name);
      if (PEER_TOOL_NAMES.has(d.name)) return roleKind === "executive" && !(d.name === "pi.peer.ask" && options?.clientId?.startsWith("peer-inbound-"));
      if (RUNTIME_OPS_NAMES.has(d.name)) return roleKind === "executive";
      if (options?.mission || options?.targetKind === "mission") return false;
      if (HEAD_TOOL_NAMES.has(d.name)) return roleKind === "head";
      if (roleKind !== "executive" && !isRoleChatTool(d.name, roleKind)) return false;
      if (MCP_CHAT_NAMES.has(d.name)) return hasMcp;
      if (coordination?.names.has(d.name) && !coordination.visible(d.name, options?.chatLane, roleKind)) return false;
      if (d.name === "pi.attachment.read" && options?.hasAttachments === false) return false;
      if (d.name.startsWith("pi.mail.") && !hasMailbox) return false;
      if (d.name.startsWith("pi.browser.")) return browser;
      if (d.name.startsWith("pi.desktop.")) return desktop;
      if (d.name === hostAppDefinition.name) return host && (process.platform === "darwin" || process.platform === "win32");
      if (d.name.startsWith("pi.host.")) return host;
      return true;
    }).map(d => front && d.name === FRONT_MISSION_CONTROL.name ? FRONT_MISSION_CONTROL : d));
  }
  const specialistHostTools: readonly HostTool[] = Object.freeze([
    { ...PI_TERMINAL_TOOL_DEFINITION,
      authorization: (args: Obj) => isTerminalReadOnlyAction(args) ? "read" as const
        : { kind: "tool" as const, action: summarizeArgs(PI_TERMINAL_TOOL_NAME, args) },
      async execute(ctx: RunContext, args: Obj) {
        try { return await terminals.execute(ctx.runId, resolveSpecialistRoot?.(ctx) ?? ctx.workspaceRoot, args,
          ctx.abortSignal, join(writerRoot, "pi-tmp", ctx.execSessionId), { ...workspaceOptions(), readOnlyRoots: ctx.readOnlyRoots ?? [] }); }
        catch (error) { ctx.abortSignal.throwIfAborted(); return formatCaughtToolError(error); }
      } },
    ...wsTools.map(spec => ({
      name: spec.name, description: spec.description, inputSchema: spec.inputSchema,
      authorization: spec.sideEffect
        ? (args: Readonly<Record<string, unknown>>) => ({ kind: "tool" as const, action: summarizeArgs(spec.name, args) })
        : "read" as const,
      async execute(ctx: RunContext, args: Readonly<Record<string, unknown>>) {
        const tmp = join(writerRoot, "pi-tmp", ctx.execSessionId);
        try {
          return await spec.execute(resolveSpecialistRoot?.(ctx) ?? ctx.workspaceRoot, args, ctx.abortSignal, tmp, { ...workspaceOptions(), readOnlyRoots: ctx.readOnlyRoots ?? [] });
        } catch (error) {
          if (ctx.abortSignal.aborted || (spec.name === "pi.patch" && error instanceof RuntimeError && error.reason === "patch_commit_unconfirmed")) throw error;
          return formatCaughtToolError(error);
        }
      },
    })),
    ...(hostGuard && (engines.host || nativeBackend) ? [
      { name: "host.screen", description: "只读当前经授权的本机窗口。", inputSchema: schema({}), authorization: "read" as const,
        async execute() { throw new ToolError("denied", "guard_required"); } },
      { name: "host.input", description: "经本机护栏和岗位审批后执行一个本机动作。", inputSchema: schema(inputSchema, ["kind"]),
        authorization: (args: Obj) => ({ kind: "computer" as const, action: summarizeArgs("host.input", args) }),
        async execute() { throw new ToolError("denied", "guard_required"); } },
    ] : []),
    ...((process.platform === "darwin" || process.platform === "win32") ? [createSpecialistHostAppTool(() => store.toolsPolicy().hostControl, hostGuard)] : []),
    ...(vault ? createSpecialistVaultTools(vault) : []),
    ...(stageCards ? [{ ...STAGE_PRESENT_TOOL_DEFINITION, authorization: "read" as const,
      async execute(ctx: RunContext, args: Readonly<Obj>) { return stageCards.present(ctx, args); } }] : []),
  ]);
  async function requireApproval(run: Run, tool: string, args: Obj, signal: AbortSignal): Promise<boolean> {
    const { summary, parameters } = tool === MEMORY_FORGET ? memoryForgetApproval(args).action : summarizeArgs(tool, args);
    const res = await approvals.gate({ run, tool, summary, parameters, signal, unsafeForTrust: riskyOriginal(tool, args) });
    return res.approved;
  }
  function executeFastHost(run: Run, signal: AbortSignal, name: "pi.host.screen" | "pi.host.input" | "pi.host.app", args: Obj,
    generation?: string, options?: Readonly<{ userIntent?: string; onOverlay?: GuardedHostOverlay }>) {
    return executeGuardedHost({ name, args }, {
      run, signal, driver: engines.host, nativeBackend, hostGuard, approvals, screenHistory, source: "fast",
      enabled: () => store.toolsPolicy().hostControl,
      ...(generation === undefined ? {} : { expectedGeneration: generation }),
      ...(options?.userIntent === undefined ? {} : { userIntent: options.userIntent }),
      ...(options?.onOverlay === undefined ? {} : { onOverlay: options.onOverlay }),
      assertLive: () => checkAttempt(store, run),
    });
  }
  async function invokeChatTool(ctx: RunContext, run: Run, name: string, args: Obj, fixedProxy: string | null,
    invalidate?: (card: ApprovalCard) => void, assertLive?: () => void): Promise<ToolReply> {
    const live = () => {
      ctx.abortSignal.throwIfAborted();
      if (assertLive) assertLive();
      else checkAttempt(store, run);
    };
    live();
    let reply: ToolReply;
    try {
      reply = await dispatchChatTool(ctx, run, name, args, fixedProxy, invalidate, live);
    } catch (error) {
      live(); // Never turn an abort or stale attempt (including one that ended during approval) into a retry hint.
      const feedback = ctx.target.kind === "chat" ? runtimeToolFeedback(error) : undefined;
      if (!feedback) throw error;
      return { value: name === "pi.runtime.probe" || name === "pi.runtime.account_ops"
        ? { ...feedback, hint: "先用 pi.runtime.status 查看当前渠道和账号；如果需要确认，不要跳过确认。" } : feedback };
    }
    live();
    return reply;
  }
  async function dispatchChatTool(ctx: RunContext, run: Run, name: string, args: Obj, fixedProxy: string | null,
    invalidate: ((card: ApprovalCard) => void) | undefined, assertLive: () => void): Promise<ToolReply> {
    const front = run.target.kind === "chat" && (FRONT_LANE_BLOCKED_TOOLS.has(name) || name === "pi.mission.control") &&
      isFrontLane({ roleKind: ctx.role.kind, targetKind: run.target.kind, chatLane: store.getMessage(run.target.messageId).chatLane });
    if (front && FRONT_LANE_BLOCKED_TOOLS.has(name)) throw new CompanyError("denied", "前台不能执行写入或终端命令");
    if (isExecutiveManagementTool(name)) {
      if (!selfManage) throw new CompanyError("denied", "Management tool unavailable");
      return selfManage.invoke(ctx, run, name, args, assertLive);
    }
    if (name === STAGE_PRESENT_TOOL_NAME && stageCards && (ctx.target.kind === "chat" ||
      (ctx.role.kind === "executive" ? ctx.target.kind === "mission" : ctx.target.kind === "task")))
      return { value: stageCards.present(ctx, args) };
    if (PEER_TOOL_NAMES.has(name)) {
      if (!deps?.peerTools) throw new CompanyError("denied", "Peer tools unavailable");
      return deps.peerTools.invoke(ctx, run, name, args, assertLive);
    }
    if (RUNTIME_OPS_NAMES.has(name)) {
      if (ctx.role.kind !== "executive" || !runtimeOps || (ctx.target.kind !== "chat" && ctx.target.kind !== "mission"))
        throw new CompanyError("denied", "Runtime tools require executive scope");
      return runtimeOps.invoke(name, args, ctx.abortSignal, (summary, parameters) =>
        approvals.gate({ run, tool: name, summary, parameters, signal: ctx.abortSignal, forceConfirm: true }).then(res => res.approved), assertLive);
    }
    if (HEAD_TOOL_NAMES.has(name)) {
      ctx.abortSignal.throwIfAborted();
      return invokeHeadTool(store, ctx, run, name, args, executiveControls?.(), worktrees);
    }
    const missionForget = name === MEMORY_FORGET && ctx.target.kind === "mission" && ctx.role.kind === "executive";
    if (!missionForget && (ctx.target.kind !== "chat" || (ctx.role.kind !== "executive" && !isRoleChatTool(name, ctx.role.kind))))
      throw new CompanyError("denied", "Tool unavailable for this chat role");
    ctx.abortSignal.throwIfAborted();
    if (memoryToolNames.has(name)) return invokeMemoryTool(store, learning, ctx, name, args, invalidate,
      () => requireApproval(run, name, args, ctx.abortSignal));
    if (piMcp && MCP_CHAT_NAMES.has(name)) return invokeMcpBridge(piMcp, name, args, ctx.abortSignal, async action =>
      (await approvals.gate({ ...action, run, tool: name, signal: ctx.abortSignal, unsafeForTrust: riskyOriginal(name, args) })).approved, workspaceOptions());
    if (coordination?.names.has(name)) return await coordination.invoke(ctx, run, name, args);
    if (EXECUTIVE_TOOL_NAMES.has(name)) {
      if (ctx.role.kind !== "executive") throw new CompanyError("denied", "Executive tool requires executive role");
      return invokeExecutiveTool(store, name, args, executiveControls?.(), missionWorkspaces, worktrees, repoQueue, front);
    }

    const wsSpec = wsMap.get(name);
    if (wsSpec || name === PI_TERMINAL_TOOL_NAME) {
      if (wsSpec ? wsSpec.sideEffect : !isTerminalReadOnlyAction(args)) {
        const ok = await requireApproval(run, name, args, ctx.abortSignal);
        if (!ok) return { value: { denied: true, reason: "owner_denied" } };
      }
      const deptDir = ctx.role.kind !== "executive" && missionWorkspaces
        ? (() => { try { return missionWorkspaces.dirForDepartment?.(store.getRole(ctx.roleId).departmentId) ?? null; } catch { return null; } })()
        : null;
      const boundRoot = deptDir ?? workspaceConfig.resolvedDir();
      const tmp = join(writerRoot, "pi-tmp", ctx.execSessionId);
      try {
        assertLive();
        if (!wsSpec) return { value: await terminals.execute(run.id, boundRoot, args, ctx.abortSignal, tmp, workspaceOptions()) };
        const value = await wsSpec.execute(boundRoot, args, ctx.abortSignal, tmp,
          name === "pi.patch" || store.fullAccessState().enabled ? workspaceOptions() : undefined);
        return { value };
      } catch (error) {
        if (ctx.abortSignal.aborted || (name === "pi.patch" && error instanceof RuntimeError && error.reason === "patch_commit_unconfirmed")) throw error;
        return { value: formatCaughtToolError(error) };
      }
    }

    if (name === "pi.attachment.read") {
      if (run.target.kind !== "chat" || !imports) {
        return { value: { ok: false, denied: true, reason: "imports_unavailable" } };
      }
      const rawId = typeof args.id === "string" ? args.id.trim() : "";
      if (!/^[a-f0-9]{32}$/.test(rawId)) {
        return { value: { ok: false, denied: true, reason: "invalid_attachment_id" } };
      }
      const rawOffset = args.offsetChars === undefined ? 0 : args.offsetChars;
      const tightPage = channelKind?.(run.modelSnapshot.provider) === "antigravity";
      const rawMax = args.maxChars === undefined ? (tightPage ? 5_500 : 12_000) : args.maxChars;
      if (typeof rawOffset !== "number" || !Number.isSafeInteger(rawOffset) || rawOffset < 0) {
        return { value: { ok: false, denied: true, reason: "invalid_offset_chars" } };
      }
      if (typeof rawMax !== "number" || !Number.isSafeInteger(rawMax) || rawMax < 1) {
        return { value: { ok: false, denied: true, reason: "invalid_max_chars" } };
      }
      const maxChars = Math.min(rawMax, tightPage ? 8_000 : 24_000);
      try {
        const currentMsg = store.getMessage(run.target.messageId);
        const scopedRefs = new Map<string, ImportedFileRef>();
        if (currentMsg.ephemeral) {
          for (const ref of currentMsg.importedFiles ?? []) scopedRefs.set(ref.id, ref);
        } else {
          const currentRoleId = store.getRoleVersion(currentMsg.executiveRoleVersionId).roleId;
          const roleCache = new Map<string, RoleId>([[currentMsg.executiveRoleVersionId, currentRoleId]]);
          for (const m of store.listSegmentMessages(currentMsg.segmentId, 100)) {
            if (!m.importedFiles?.length) continue;
            if (m.id !== currentMsg.id) {
              if (m.ephemeral) continue;
              let ownerRoleId = roleCache.get(m.executiveRoleVersionId);
              if (!ownerRoleId) {
                ownerRoleId = store.getRoleVersion(m.executiveRoleVersionId).roleId;
                roleCache.set(m.executiveRoleVersionId, ownerRoleId);
              }
              if (ownerRoleId !== currentRoleId) continue;
            }
            for (const ref of m.importedFiles) scopedRefs.set(ref.id, ref);
          }
          for (const ref of currentMsg.importedFiles ?? []) scopedRefs.set(ref.id, ref);
        }
        const ref = scopedRefs.get(rawId);
        if (!ref) {
          return { value: { ok: false, denied: true, reason: "attachment_not_in_conversation" } };
        }
        const checked = imports.reference(ref, 0);
        if (!checked.file.isText) {
          return { value: { ok: false, denied: true, reason: "binary_attachment" } };
        }
        const raw = imports.readRaw(ref);
        const fullText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw.bytes);
        let start = Math.min(Math.max(0, rawOffset), fullText.length);
        if (start > 0 && start < fullText.length) {
          const ch = fullText.charCodeAt(start);
          if (ch >= 0xdc00 && ch <= 0xdfff) start += 1;
        }
        // Count the JSON envelope as well as text; some CLI clients truncate successful tool results.
        const maxChunkJsonBytes = tightPage ? 7_500 : 26_000;
        const page = (end: number) => ({ id: ref.id, name: ref.name, mediaType: ref.mediaType, sizeBytes: ref.sizeBytes,
          totalChars: fullText.length, offsetChars: start, returnedChars: end - start, hasMore: end < fullText.length,
          nextOffsetChars: end < fullText.length ? end : null, content: fullText.slice(start, end) });
        let end = Math.min(fullText.length, start + maxChars);
        for (;;) {
          if (end > start && end < fullText.length && /[\ud800-\udbff]/u.test(fullText.charAt(end - 1)))
            end += end === start + 1 ? 1 : -1;
          const value = page(end), bytes = Buffer.byteLength(JSON.stringify(value), "utf8");
          if (bytes <= maxChunkJsonBytes) return { value };
          if (end <= start + 2) throw new RuntimeError("attachment_page_too_large", "bad_request");
          end = Math.min(end - 1, start + Math.max(1, Math.floor((end - start) * maxChunkJsonBytes / bytes * 0.94)));
        };
      } catch (error) {
        if (ctx.abortSignal.aborted) throw error;
        if (error instanceof RuntimeError || error instanceof ToolError || error instanceof ImportError || error instanceof CompanyError) {
          return { value: { ok: false, denied: true, code: error.code, reason: error.message, error: safeErrorText(error) } };
        }
        return { value: { ok: false, error: safeErrorText(error) } };
      }
    }

    if (name === "pi.browser.open" || name === "pi.browser.snapshot" || name === "pi.browser.act") {
      if (!store.toolsPolicy().builtinBrowser) return { value: { ok: false, denied: true, reason: "browser_disabled" } };
      if (!engines.browser) return { value: { ok: false, denied: true, reason: "browser_unavailable" } };
      let createdHere = false;
      try {
        if (name === "pi.browser.open") {
          const url = asText(args.url, "url", 2048);
          if (!(await requireApproval(run, name, args, ctx.abortSignal))) return { value: { ok: false, denied: true, reason: "owner_denied" } };
          let rec = browsers.get(run.id);
          if (!rec) {
            const dir = join(dirname(ctx.workspaceRoot), "browser");
            rmSync(dir, { recursive: true, force: true });
            mkdirSync(dir, { recursive: true, mode: 0o700 });
            const offline = process.env[product.envPrefix + "OFFLINE"] === "1";
            const port = engines.browser.launch({ dataDir: dir, signal: ctx.abortSignal, fixedProxy, offline });
            rec = { port, revision: null, dir };
            browsers.set(run.id, rec);
            createdHere = true;
          }
          const frame = await rec.port.perform({ kind: "open", url }, null, ctx.abortSignal);
          rec.revision = frame.revision;
          const blocked = challenge(frame);
          if (blocked) return { value: { blocked: true, reason: blocked, title: cleanBrowserText(frame.title) } };
          return { value: sanitizeBrowserFrame(frame) };
        }
        const rec = browsers.get(run.id);
        if (!rec) return { value: { ok: false, denied: true, reason: "no_browser_open" } };
        if (name === "pi.browser.snapshot") {
          const frame = await rec.port.perform({ kind: "snapshot" }, rec.revision, ctx.abortSignal);
          rec.revision = frame.revision;
          const blocked = challenge(frame);
          if (blocked) return { value: { blocked: true, reason: blocked, title: cleanBrowserText(frame.title) } };
          return { value: sanitizeBrowserFrame(frame) };
        }
        if (!(await requireApproval(run, name, args, ctx.abortSignal))) return { value: { ok: false, denied: true, reason: "owner_denied" } };
        const kind = args.kind === "click" || args.kind === "type" ? args.kind : null;
        if (!kind) throw new RuntimeError("invalid_browser_action", "bad_request");
        const ref = asText(args.ref, "ref", 128);
        const action = kind === "click"
          ? { kind: "click" as const, ref }
          : { kind: "type" as const, ref, text: asText(args.text, "text", 2048) };
        const frame = await rec.port.perform(action, rec.revision, ctx.abortSignal);
        rec.revision = frame.revision;
        const blocked = challenge(frame);
        if (blocked) return { value: { blocked: true, reason: blocked, title: cleanBrowserText(frame.title) } };
        return { value: sanitizeBrowserFrame(frame) };
      } catch (error) {
        if (createdHere) {
          const b = browsers.get(run.id);
          if (b) {
            browsers.delete(run.id);
            await b.port.close().catch(() => {});
            rmSync(b.dir, { recursive: true, force: true });
          }
        }
        if (ctx.abortSignal.aborted) throw error;
        if (error instanceof RuntimeError || error instanceof ToolError) {
          return { value: { ok: false, denied: true, code: error.code, reason: error.message, error: safeErrorText(error) } };
        }
        return { value: { ok: false, error: safeErrorText(error) } };
      }
    }

    if (name === "pi.desktop.screen" || name === "pi.desktop.input") {
      if (!store.toolsPolicy().assistantDesktop) return { value: { ok: false, denied: true, reason: "desktop_disabled" } };
      if (!engines.desktop) return { value: { ok: false, denied: true, reason: "desktop_unavailable" } };
      let handle = desktops.get(run.id);
      let approvedThisCall = false;
      try {
        const parsedAction = name === "pi.desktop.input" ? parseDesktopInput(args) : null;
        if (!handle) {
          if (!(await requireApproval(run, name, args, ctx.abortSignal))) return { value: { ok: false, denied: true, reason: "owner_denied" } };
          approvedThisCall = true;
          const identity = Object.freeze({
            name: product.desktopPrefix + createHash("sha256").update(JSON.stringify([store.instanceId, ctx.execSessionId])).digest("hex").slice(0, 32),
            vmName: product.vmName, wslName: product.wslName,
          });
          handle = engines.desktop.create(identity, ctx.abortSignal);
          desktops.set(run.id, handle);
          try { await handle.ready(ctx.abortSignal); } catch (error) {
            desktops.delete(run.id);
            await handle.close().catch(() => {});
            throw error;
          }
        }
        const driver = handle.driver;
        if (driver.refresh) await driver.refresh(ctx.abortSignal, false);
        const focus = driver.inspect();
        if (name === "pi.desktop.screen") {
          checkFocus(focus);
          const screen = await driver.screen(focus.generation, ctx.abortSignal);
          return {
            value: {
              ...(focus.application ? { application: focus.application } : {}),
              ...(focus.title ? { title: focus.title } : {}),
              display: screen.display,
              elements: screen.elements,
            },
          };
        }
        const action = parsedAction!;
        checkFocus(focus, action);
        if (!approvedThisCall && !(await requireApproval(run, name, args, ctx.abortSignal))) {
          return { value: { ok: false, denied: true, reason: "owner_denied" } };
        }
        if (driver.refresh) await driver.refresh(ctx.abortSignal, true);
        const rechecked = driver.inspect();
        checkFocus(rechecked, action);
        if (rechecked.generation !== focus.generation) return { value: { ok: false, denied: true, reason: "focus_changed" } };
        return { value: await driver.input(action, rechecked.generation, ctx.abortSignal) };
      } catch (error) {
        if (ctx.abortSignal.aborted) throw error;
        if (error instanceof RuntimeError || error instanceof ToolError) {
          return { value: { ok: false, denied: true, code: error.code, reason: error.message, error: safeErrorText(error) } };
        }
        return { value: { ok: false, error: safeErrorText(error) } };
      }
    }
    if (name === HOST_HISTORY_TOOL_DEFINITION.name) return invokeHostHistoryTool(screenHistory, args, store.toolsPolicy().hostControl);
    if (name === "pi.host.app" || name === "pi.host.screen" || name === "pi.host.input") return runHost(run.id, ctx.abortSignal, onOverlay => executeGuardedHost({ name, args }, {
      ...(onOverlay ? { onOverlay } : {}), run, signal: ctx.abortSignal, enabled: () => store.toolsPolicy().hostControl, approvals, screenHistory, driver: engines.host, nativeBackend,
      hostGuard, legacyHostFixture, assertLive: () => { checkAttempt(store, run); assertLive?.(); },
    }));
    if (vault && VAULT_TOOL_NAMES.has(name)) {
      return invokeVaultTool(vault, name, args, ctx.abortSignal, async (summary, parameters) => {
        const res = await approvals.gate({ run, tool: name, summary, parameters, signal: ctx.abortSignal, forceConfirm: true });
        return res.approved;
      });
    }
    if (appRestart && name === APP_RESTART_TOOL_NAME) {
      return appRestart.invokeTool(ctx, run, args, async (summary, parameters) => {
        const res = await approvals.gate({ run, tool: name, summary, parameters, signal: ctx.abortSignal });
        return res.approved;
      });
    }

    throw new CompanyError("denied", "Unknown chat tool");
  }

  async function reconcilePolicy(policy: Readonly<{ builtinBrowser: boolean; assistantDesktop: boolean }>) {
    const tasks: Promise<unknown>[] = [];
    if (!policy.builtinBrowser && browsers.size) {
      for (const [id, b] of browsers) {
        browsers.delete(id);
        tasks.push(b.port.close().catch(() => {}).finally(() => rmSync(b.dir, { recursive: true, force: true })));
      }
    }
    if (!policy.assistantDesktop && desktops.size) {
      for (const [id, d] of desktops) {
        desktops.delete(id);
        tasks.push(d.close().catch(() => {}));
      }
    }
    if (tasks.length) await Promise.allSettled(tasks);
  }
  async function finishRun(runId: RunId) {
    await overlay?.finishRun(runId).catch(() => {});
    coordination?.finishRun(runId);
    await terminals.finishRun(runId);
    hostGuard?.guard.finishRun(runId);
    const b = browsers.get(runId);
    if (b) {
      browsers.delete(runId);
      await b.port.close().catch(() => {});
      rmSync(b.dir, { recursive: true, force: true });
    }
    const d = desktops.get(runId);
    if (d) {
      desktops.delete(runId);
      await d.close().catch(() => {});
    }
  }
  async function close() {
    await overlay?.close().catch(() => {});
    approvals.clearAll();
    await terminals.close();
    const ids = new Set<RunId>([...browsers.keys(), ...desktops.keys()]);
    await Promise.allSettled([...ids].map(id => finishRun(id)));
  }

  return Object.freeze({
    guardedAgentHost: (call: GuardedHostCall, context: Parameters<ChatToolsService["guardedAgentHost"]>[1]) => runHost(context.run.id, context.signal, onOverlay => executeGuardedHost(call, {
      ...context, ...(onOverlay ? { onOverlay } : {}), driver: engines.host, nativeBackend, hostGuard, screenHistory, source: "agent",
      enabled: () => store.toolsPolicy().hostControl,
    })),
    screenHistory, guardedHost: executeFastHost, chatDefinitionsFor, get specialistHostTools() {
      return piMcp && enabledMcp() ? [...specialistHostTools, ...createProjectMcpTools(piMcp, workspaceOptions)] : specialistHostTools;
    }, hasChatTool: (name: string) => chatToolNames.has(name),
    invokeChatTool, reconcilePolicy, finishRun, close,
  });
}
