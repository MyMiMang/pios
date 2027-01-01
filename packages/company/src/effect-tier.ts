import { isParallelReadOnlyTool } from "../../contracts/src/index.ts";

export type ToolEffectTier = "A" | "B" | "C";
type Context = Readonly<{
  hasWorktree?: boolean; hasGitWorkspace?: boolean; readOnly?: boolean;
  command?: string; action?: string; args?: Readonly<Record<string, unknown>>;
}>;
const reads = new Set(["pi.mail.list", "pi.mail.read", "browser.snapshot", "host.screen", "desktop.screen"]);
const edits = new Set(["pi.write", "pi.edit", "pi.patch"]);

// Deliberately accept only a single local build/check invocation. Never classify a shell fragment by prefix alone.
function localCheck(command: unknown) {
  if (typeof command !== "string" || !/^[a-zA-Z0-9_./= @-]+$/.test(command) ||
    /(?:^|[ =])(?:\/|\.\.(?:\/|$))|\b(?:push|gh|curl|wget|publish|ssh|scp|rsync|rm|sudo|deploy|release-it|exec|upload|post|send)\b|--(?:exec|eval|require|prefix|script-shell|config|cwd|output|outDir)/i.test(command)) return false;
  return /^(?:(?:npm|pnpm|yarn) (?:run )?(?:build|test|check|typecheck|lint)|cargo (?:build|test|check|clippy)|node --test|tsc --noEmit|go (?:build|test|vet)|make (?:build|test|check)|pytest)(?: |$)/.test(command.trim());
}

export function classifyToolEffectTier(toolName: string, options: Context = {}): ToolEffectTier {
  const { args } = options, action = args?.action ?? options.action;
  if (toolName === "workspace.read" && args && Object.hasOwn(args, "selection")) return "C";
  if (isParallelReadOnlyTool(toolName) || reads.has(toolName) ||
    (toolName === "pi.terminal" && (action === "read" || action === "list" || (action === undefined && options.readOnly)))) return "A";
  if (!options.hasWorktree && !options.hasGitWorkspace) return "C";
  if (edits.has(toolName)) return "B";
  if ((toolName === "pi.bash" || (toolName === "pi.terminal" && (action === "start" || action === undefined))) &&
      localCheck(args?.command ?? options.command)) return "B";
  return "C";
}

export function formatTierCUnknownEffectHint(tools: readonly string[]): string {
  const what = new Set(tools.map(tool => tool === "pi.mail.send" ? "邮件是否已发出" : tool === "pi.peer.ask" ? "消息是否已送达" :
    /(?:host|desktop|browser)\./.test(tool) ? "界面操作是否生效" : "上次操作是否已完成"));
  return `为避免重复操作，项目已暂停。请先核对${[...what].join("、") || "上次操作是否已完成"}，确认后再继续。`;
}
