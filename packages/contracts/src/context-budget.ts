import { isCliKind, type ChannelKind, type CliChannelKind, type Usage } from "./runtime.ts";

export const HOST_HANDOFF_RATIO = 0.90;
export type ContextWatermark = "safe" | "warning" | "critical";
export type ContextUsageSource = "usage" | "estimated" | "unknown";
export type ContextBudgetSpec = Readonly<{
  channelKind: ChannelKind; model: string; contextWindowTokens: number; maxOutputTokens: number;
  warningRatio: number; criticalRatio: number; reserveTokens: number; supportsInPlaceCompaction: boolean;
}>;
export type ContextBudgetSnapshot = Readonly<{
  spec: ContextBudgetSpec; usedTokens: number | null; budgetTokens: number; ratio: number | null;
  watermark: ContextWatermark; source: ContextUsageSource; observedCalls: number; estimatedDeltaTokens: number; framedChars: number;
}>;
export type ContextHandoffNote = Readonly<{
  toolConclusions?: readonly string[];
  version: 1; summary: string; done: readonly string[]; tested: readonly string[]; remaining: readonly string[];
  nextStep: string; branch?: string | null; commit?: string | null; changedFiles?: readonly string[]; budget?: ContextBudgetSnapshot;
}>;
export type ContextDiagnosticSummary = Readonly<{
  channelKind: ChannelKind; model: string; usedTokens: number | null; budgetTokens: number; ratio: number | null;
  watermark: ContextWatermark; source: ContextUsageSource; framedChars: number; calls: number;
  lastToolName: string | null; handoffTriggered: boolean; toolConclusions?: readonly string[];
}>;
export type ContextBudgetInput = Readonly<{
  usage?: Usage | null; postObservationBytes?: number; totalTrackedBytes?: number; observedCalls?: number; framedChars?: number;
}>;

const cliWindows: Readonly<Record<CliChannelKind, number>> = Object.freeze({
  antigravity: 160_000, "claude-code": 200_000, codex: 200_000, opencode: 128_000, muse: 200_000,
});
const nonNegative = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const tokenCount = (value: number | null | undefined) => nonNegative(value) ? value : 0;

export function resolveContextBudget(channelKind: ChannelKind, model: string, overrideWindowTokens?: number): ContextBudgetSpec {
  const cli = isCliKind(channelKind);
  const family = model.split("/").at(-1)?.toLowerCase() ?? "";
  const defaultWindow = channelKind === "muse" && /^muse-(?:spark|wonder)(?:[-.]|$)/.test(family) ? 1_000_000
    : cli && channelKind !== "antigravity" ? cliWindows[channelKind]
    : /^gemini(?:-|$)/.test(family) ? 1_000_000
    : /^(?:claude|gpt-[56]|o[134])(?:[-.]|$)/.test(family) ? 200_000
    : channelKind === "antigravity" ? cliWindows.antigravity : 128_000;
  const contextWindowTokens = nonNegative(overrideWindowTokens) && overrideWindowTokens > 0 ? overrideWindowTokens : defaultWindow;
  // Withhold output and closeout headroom even when using a provider's full model window.
  const maxOutputTokens = Math.min(16_384, Math.floor(contextWindowTokens / 8));
  const reserveTokens = Math.min(4_096, Math.floor(contextWindowTokens / 16));
  return Object.freeze({ channelKind, model, contextWindowTokens, maxOutputTokens, reserveTokens,
    warningRatio: 0.70, criticalRatio: 0.85, supportsInPlaceCompaction: !cli });
}

/** Output-only counters do not measure the occupied context. Never sum successive turns. */
export function observedContextTokens(channelKind: ChannelKind, usage?: Usage | null): number | null {
  if (!nonNegative(usage?.inputTokens)) return null;
  const cached = tokenCount(usage.cachedInputTokens), output = tokenCount(usage.outputTokens);
  const used = channelKind === "anthropic" || channelKind === "claude-code" || channelKind === "antigravity" || channelKind === "opencode" || channelKind === "muse"
    ? usage.inputTokens + cached + tokenCount(usage.cacheWriteTokens) + output
    : Math.max(usage.inputTokens, cached) + output;
  return Math.min(Number.MAX_SAFE_INTEGER, used);
}

export function evaluateContextBudget(spec: ContextBudgetSpec, input: ContextBudgetInput): ContextBudgetSnapshot {
  const budgetTokens = Math.max(1, spec.contextWindowTokens - spec.maxOutputTokens - spec.reserveTokens);
  const observed = observedContextTokens(spec.channelKind, input.usage);
  const estimatedDeltaTokens = Math.ceil(tokenCount(observed === null ? input.totalTrackedBytes : input.postObservationBytes) / 3);
  const source = observed !== null ? "usage" : estimatedDeltaTokens > 0 ? "estimated" : "unknown";
  const usedTokens = source === "unknown" ? null : Math.min(Number.MAX_SAFE_INTEGER, (observed ?? 0) + estimatedDeltaTokens);
  const ratio = usedTokens === null ? null : usedTokens / budgetTokens;
  const watermark = ratio !== null && ratio >= spec.criticalRatio ? "critical"
    : ratio !== null && ratio >= spec.warningRatio ? "warning" : "safe";
  return Object.freeze({ spec, usedTokens, budgetTokens, ratio, watermark, source, estimatedDeltaTokens,
    observedCalls: tokenCount(input.observedCalls), framedChars: tokenCount(input.framedChars) });
}
