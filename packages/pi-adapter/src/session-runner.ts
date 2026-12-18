import { join } from "node:path";
import {
  createAgentSession, createExtensionRuntime, ModelRuntime, SessionManager, SettingsManager,
  type AgentSession, type LoadExtensionsResult, type ResourceLoader, type Skill, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore, type ImageContent } from "@earendil-works/pi-ai";
import { RuntimeError, type Perform } from "../../runtime/src/index.ts";
import { createBridgeState, createPiStreamSimple } from "./stream-bridge.ts";

export type PiDirectPerformOptions = Readonly<{
  getSkills?: () => Skill[];
}>;

const passthroughParams = { type: "object", additionalProperties: true } as unknown as ToolDefinition["parameters"];

function createStaticResourceLoader(systemPrompt: string, skills: Skill[]): ResourceLoader {
  const extensionsResult: LoadExtensionsResult = { extensions: [], errors: [], runtime: createExtensionRuntime() };
  return {
    getExtensions: () => extensionsResult,
    getSkills: () => ({ skills, diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => systemPrompt,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}

/**
 * Drives direct API runs through unmodified official Pi SDK AgentSession.
 * Strictly isolated in memory: never touches ~/.pi, ~/.agents/skills, or Pi built-in tools.
 */
export function createPiDirectPerform(options: PiDirectPerformOptions = {}): Perform {
  return async (ctx, signal, io) => {
    io.assertLive();
    signal.throwIfAborted();
    const state = createBridgeState();
    const providerId = "pios-" + io.account.channel.id;
    const modelId = ctx.modelRoute.sent.model;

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
      streamSimple: createPiStreamSimple(ctx, signal, io, state),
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
          state.fatalError ??= error;
          void activeSession?.abort();
          return { content: [{ type: "text", text: "" }], details: undefined, isError: true, terminate: true };
        }
      },
    }));

    const skills = ctx.oneShot ? [] : (options.getSkills?.() ?? []);
    const resourceLoader = createStaticResourceLoader(io.system, skills);
    const agentDir = join(io.attempt.tmp, "pi-agent");
    const { session } = await createAgentSession({
      cwd: ctx.workspaceRoot,
      agentDir,
      modelRuntime,
      model,
      thinkingLevel: "off",
      noTools: "builtin",
      customTools,
      resourceLoader,
      sessionManager: SessionManager.inMemory(ctx.workspaceRoot),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: true }, retry: { enabled: false } }),
    });
    activeSession = session;

    const onAbort = () => { void session.abort(); };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const images: ImageContent[] = io.images.map(img => ({
        type: "image",
        data: img.base64,
        mimeType: img.mediaType,
      }));
      await session.prompt(io.prompt, {
        expandPromptTemplates: false,
        ...(images.length ? { images } : {}),
      });
    } finally {
      signal.removeEventListener("abort", onAbort);
      session.dispose();
    }

    if (state.fatalError !== undefined) throw state.fatalError;
    signal.throwIfAborted();
  };
}
