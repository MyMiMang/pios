import { parseSkillBlock, VERSION } from "@earendil-works/pi-coding-agent";

export const PI_SDK_VERSION: string = VERSION;
export { parseSkillBlock };
export {
  createPiDirectPerform, type ActiveSessionControl, type McpToolGate, type PiDirectPerformOptions,
} from "./session-runner.ts";
export {
  createPiSkillsAdapter, type PiSkillDocument, type PiSkillsAdapter, type SkillRegistryPort,
} from "./skills.ts";
export { unpackSkillZip, type ExtractedZipEntry, type UnpackedSkillZip } from "./skills-zip.ts";
export { createPiSessionStore, type PiSessionStore, type SessionFileTarget } from "./session-store.ts";
export { createPiWorkspaceConfig, type AgentsContextFile, type PiWorkspaceConfig } from "./workspace-config.ts";
export { createPiWorkspaceTools, type PiWorkspaceToolName, type PiWorkspaceToolSpec } from "./pi-tools.ts";
export {
  createPiTerminalPool, PI_TERMINAL_TOOL_DEFINITION, PI_TERMINAL_TOOL_NAME, isTerminalReadOnlyAction, type PiTerminalPool,
} from "./pi-terminal.ts";
export { createPiMcpHub, type PiMcpHub } from "./mcp-hub.ts";
export { createPiPromptsStore, type PiPromptsStore } from "./prompts.ts";
export { wrapReadOnlyShell, supportsNativeReadOnlySandbox } from "./pi-tools-guard.ts";
