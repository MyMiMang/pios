import { evaluateContextBudget, observedContextTokens, type ContextBudgetSpec, type ContextDiagnosticSummary,
  type ContextWatermark, type Usage } from "../../contracts/src/index.ts";

export const CONTEXT_HANDOFF_NUDGE = "上下文已达临界水位。请停止探索并立即收尾：在本次任务的工作树保存已完成变更（遵循现有权限、验证与提交规则），然后立即调用 task.handoff，填写 summary、done、tested、remaining、nextStep。未测或未完成的内容如实注明；不要提交正式成品，也不要自行开启新会话。";

/** One attempt's disposable accounting. No prompt, tool payload, native session ID or path is retained. */
export function createContextBudgetTracker(spec: ContextBudgetSpec) {
  let totalTrackedBytes = 0, postObservationBytes = 0, framedChars = 0, observedCalls = 0, calls = 0;
  let usage: Usage | undefined, lastToolName: string | null = null;
  let warningSent = false, criticalSent = false, handoffRequired = false;
  function track(text: string) {
    const bytes = Buffer.byteLength(text);
    totalTrackedBytes += bytes;
    if (usage) postObservationBytes += bytes;
    framedChars += text.length;
  }
  function observe(counts: Usage | undefined, completed = false) {
    if (completed) observedCalls++;
    if (counts && observedContextTokens(spec.channelKind, counts) !== null) {
      usage = { ...counts };
      postObservationBytes = 0;
    }
  }
  function snapshot(extraBytes = 0) {
    return evaluateContextBudget(spec, { ...(usage ? { usage } : {}), totalTrackedBytes: totalTrackedBytes + extraBytes,
      postObservationBytes: postObservationBytes + extraBytes, framedChars, observedCalls });
  }
  function advisory(watermark: ContextWatermark = snapshot().watermark): Exclude<ContextWatermark, "safe"> | null {
    if (watermark === "critical" && !criticalSent) { criticalSent = true; warningSent = true; return "critical"; }
    if (watermark === "warning" && !warningSent) { warningSent = true; return "warning"; }
    return null;
  }
  return Object.freeze({
    track, observe, snapshot, advisory,
    dispatched() { calls++; },
    tool(name: string) {
      if (name.length <= 64 && /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/.test(name) && !name.includes("__")) lastToolName = name;
    },
    requireHandoff() { handoffRequired = true; },
    handoffRequired: () => handoffRequired,
    diagnostics(): ContextDiagnosticSummary {
      const { spec: { channelKind, model }, usedTokens, budgetTokens, ratio, watermark, source, framedChars } = snapshot();
      return Object.freeze({ channelKind, model, usedTokens, budgetTokens, ratio, watermark, source, framedChars, calls,
        lastToolName, handoffTriggered: handoffRequired });
    },
  });
}
