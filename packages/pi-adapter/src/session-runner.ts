import { join } from "node:path";
import {
  createAgentSession, createExtensionRuntime, createMcpExtension, createToolSearchExtension,
  DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
  type AgentSession, type ExtensionFactory, type LoadedMcpConfig, type LoadExtensionsResult,
  type PromptTemplate, type ResourceLoader, type Skill, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore, type ImageContent } from "@earendil-works/pi-ai";
import { RuntimeError, runtimeToolFeedback, type DirectDialogCache, type ModelContext, type Perform } from "../../runtime/src/index.ts";
import type { SessionFileTarget } from "./session-store.ts";
import { createBridgeState, createPiStreamSimple, deferAcceptedDialog } from "./stream-bridge.ts";

export type ActiveSessionControl = Readonly<{
  abort(): Promise<void> | void;
  steer(text: string, images?: ImageContent[]): Promise<void>;
  followUp(text: string, images?: ImageContent[]): Promise<void>;
}>;

export type McpToolGate = (
  ctx: ModelContext,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
) => Promise<Readonly<{ allow: boolean; reason?: string }>>;

export type PiDirectPerformOptions = Readonly<{
  dialogCache?: DirectDialogCache;
  foldCheckpointBytes?: number;
  getSkills?: () => Skill[];
  getPrompts?: () => PromptTemplate[];
  getAgentsFiles?: (ctx: ModelContext) => Array<{ path: string; content: string }>;
  getWorkspaceDir?: (ctx: ModelContext) => string;
  getSessionTarget?: (ctx: ModelContext) => SessionFileTarget | null;
  getMcpConfig?: () => LoadedMcpConfig;
  mcpLogPath?: string;
  onMcpToolCall?: McpToolGate;
  onSessionReady?: (ctx: ModelContext, control: ActiveSessionControl) => () => void;
}>;

const passthroughParams = { type: "object", additionalProperties: true } as unknown as ToolDefinition["parameters"];

function companyToolMessage(error: unknown): string | undefined {
  // The host owns the ledger; keep the adapter independent of it and never echo raw diagnostics.
  if (error instanceof Error && error.name === "CompanyError" && "code" in error) {
    if (error.message === "Independent verification required" && error.code === "conflict")
      return "请先独立核对完整产物内容并记录审查证据，再提交验收。";
    if (error.code === "bad_request") return "工具参数不符合要求，请检查工具说明后修正。";
    if (error.code === "not_found") return "没有找到目标，请重新查询并使用当前编号。";
    if (error.code === "conflict") {
      if ("recoveryKind" in error && error.recoveryKind === "standing_workspace_conflict") return error.message;
      return "当前状态不允许这一步，请查询最新状态和版本，调整操作顺序。";
    }
  }
  return undefined;
}

function createStaticResourceLoader(
  systemPrompt: string,
  skills: Skill[],
  prompts: PromptTemplate[],
  agentsFiles: Array<{ path: string; content: string }>,
): ResourceLoader {
  const extensionsResult: LoadExtensionsResult = { extensions: [], errors: [], runtime: createExtensionRuntime() };
  return {
    getExtensions: () => extensionsResult,
    getSkills: () => ({ skills, diagnostics: [] }),
    getPrompts: () => ({ prompts, diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles }),
    getSystemPrompt: () => systemPrompt,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}

const GUARDED_MCP_TOOLS = new Set([
  "read_mcp_resource", "list_mcp_resources", "list_mcp_resource_templates",
]);

function createMcpGuardExtension(ctx: ModelContext, signal: AbortSignal, gate?: McpToolGate): ExtensionFactory {
  return pi => {
    pi.on("tool_call", async event => {
      if (!event.toolName.startsWith("mcp__") && !GUARDED_MCP_TOOLS.has(event.toolName)) return;
      if (!gate) return { block: true, reason: "mcp_gate_unavailable" };
      const input = event.input && typeof event.input === "object"
        ? (event.input as Readonly<Record<string, unknown>>) : {};
      const decision = await gate(ctx, event.toolName, input, signal);
      if (!decision.allow) return { block: true, reason: decision.reason ?? "denied" };
      return undefined;
    });
  };
}

/**
 * Drives direct API runs through unmodified official Pi SDK AgentSession.
 * Strictly isolated: never touches ~/.pi, ~/.agents/skills, or Pi built-in unguarded tools.
 */
export function createPiDirectPerform(options: PiDirectPerformOptions = {}): Perform {
  return async (ctx, signal, io) => {
    io.assertLive();
    signal.throwIfAborted();
    const state = createBridgeState();
    const providerId = "pios-" + io.account.channel.id;
    const modelId = ctx.modelRoute.sent.model;
    const boundCwd = options.getWorkspaceDir?.(ctx) ?? ctx.workspaceRoot;

    const modelRuntime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
      signal,
    });
    modelRuntime.registerProvider(providerId, {
      name: io.account.channel.title ?? io.account.channel.id,
      baseUrl: "http://127.0.0.1",
      apiKey: "pios-managed",
      api: "openai-completions",
      streamSimple: createPiStreamSimple(ctx, signal, io, state, options),
      models: [{
        id: modelId,
        name: modelId,
        reasoning: false,
        input: io.account.capabilities.supportsImageInput ? ["text", "image"] : ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 200_000,
        maxTokens: 16_384,
      }],
    });
    const model = modelRuntime.getModel(providerId, modelId);
    if (!model) throw new RuntimeError("model_unavailable", "unavailable");

    let activeSession: AgentSession | undefined;
    const customTools: ToolDefinition[] = io.tools.map(tool => ({
      name: tool.name,
      label: tool.name,
      description: tool.description,
      parameters: passthroughParams,
      executionMode: "sequential",
      async execute(toolCallId, params) {
        if (state.terminated || state.fatalError !== undefined) {
          return { content: [{ type: "text", text: "" }], details: undefined, terminate: true };
        }
        try {
          const reply = await io.tool(toolCallId, tool.name, params);
          const serialized = JSON.stringify(reply.value) ?? "null";
          if (reply.terminal) {
            state.terminated = true;
            void activeSession?.abort();
            return { content: [{ type: "text", text: serialized }], details: undefined, terminate: true };
          }
          return { content: [{ type: "text", text: serialized }], details: undefined };
        } catch (error) {
          let failure = error;
          try {
            // Never recover from a fuse trip, cancelled turn or invalidated lease/attempt.
            io.assertLive();
            signal.throwIfAborted();
            const message = companyToolMessage(error);
            const runtimeFeedback = ctx.target?.kind === "chat" || (error instanceof RuntimeError &&
              ["invalid_argument", "invalid_object", "tool_arguments_too_deep"].includes(error.reason)) ? runtimeToolFeedback(error) : undefined;
            const feedback = message ? { ok: false, recoverable: true, error: message } : runtimeFeedback;
            if (feedback) return { content: [{ type: "text", text: JSON.stringify(feedback) }], details: undefined, isError: true };
          } catch (ended) { failure = ended; }
          state.fatalError ??= failure;
          void activeSession?.abort();
          return { content: [{ type: "text", text: "" }], details: undefined, isError: true, terminate: true };
        }
      },
    }));

    const skills = ctx.oneShot ? [] : (options.getSkills?.() ?? []);
    const prompts = ctx.oneShot ? [] : (options.getPrompts?.() ?? []);
    const agentsFiles = ctx.oneShot ? [] : (options.getAgentsFiles?.(ctx) ?? []);
    const agentDir = join(io.attempt.tmp, "pi-agent");
    const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });

    const mcpConfig = !ctx.oneShot && ctx.role && ctx.target ? options.getMcpConfig?.() : undefined;
    const hasMcp = Boolean(mcpConfig && mcpConfig.servers.some(s => s.config.enabled !== false));

    let resourceLoader: ResourceLoader;
    if (hasMcp && mcpConfig) {
      const loader = new DefaultResourceLoader({
        cwd: boundCwd,
        agentDir,
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        extensionFactories: [
          createMcpExtension({
            loadConfig: () => mcpConfig,
            ...(options.mcpLogPath ? { logPath: options.mcpLogPath } : {}),
            startupWaitMs: 8_000,
          }),
          createToolSearchExtension(),
          createMcpGuardExtension(ctx, signal, options.onMcpToolCall),
        ],
        skillsOverride: () => ({ skills, diagnostics: [] }),
        promptsOverride: () => ({ prompts, diagnostics: [] }),
        agentsFilesOverride: () => ({ agentsFiles }),
        systemPromptOverride: () => io.system,
        appendSystemPromptOverride: () => [],
      });
      await loader.reload();
      resourceLoader = loader;
    } else {
      resourceLoader = createStaticResourceLoader(io.system, skills, prompts, agentsFiles);
    }

    // Keep Pi SDK sessions in memory; session-store.ts writes compact turn summaries to <segmentId>.jsonl
    // so large attachment JSON or base64 images never overflow the 8 MiB session file cap.
    const sessionManager = SessionManager.inMemory(boundCwd);

    const { session } = await createAgentSession({
      cwd: boundCwd,
      agentDir,
      modelRuntime,
      model,
      thinkingLevel: "off",
      noTools: "builtin",
      customTools,
      resourceLoader,
      sessionManager,
      settingsManager,
    });
    activeSession = session;

    if (hasMcp) {
      await session.bindExtensions({});
    }

    const unregister = options.onSessionReady?.(ctx, {
      abort: () => session.abort(),
      steer: async (text, images) => { await session.steer(text, images); },
      followUp: async (text, images) => { await session.followUp(text, images); },
    });

    const onAbort = () => { void session.abort(); };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const images: ImageContent[] = io.images.map(img => ({
        type: "image", data: img.base64, mimeType: img.mediaType,
      }));
      await session.prompt(io.prompt, { expandPromptTemplates: false, ...(images.length ? { images } : {}) });
      while (!state.terminated && state.fatalError === undefined && !signal.aborted && !io.terminal()) {
        const nudge = await io.beforeFinish?.();
        if (!nudge) break;
        await session.prompt(nudge, { expandPromptTemplates: false });
      }
    } finally {
      unregister?.();
      signal.removeEventListener("abort", onAbort);
      if (hasMcp) {
        try { await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" }); } catch { /* ignore shutdown errors */ }
      }
      session.dispose();
    }

    if (state.fatalError !== undefined) throw state.fatalError;
    signal.throwIfAborted();
    deferAcceptedDialog(state, io);
  };
}
