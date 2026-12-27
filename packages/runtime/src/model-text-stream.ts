import { requestBody, startDialog } from "./api-request.ts";
import { readTurn } from "./api-response.ts";
import { receive } from "./transport.ts";
import { randomUUID } from "node:crypto";
import type { ChannelKind, ModelPick, VoiceControlModelIssue } from "../../contracts/src/index.ts";
import { ensure, RuntimeError, text } from "./guard.ts";
import type { AdapterIO, Perform } from "./protocol.ts";
import { hash, type createAccounts, type RuntimeFiles } from "./settings.ts";

export type ModelTextBudget = Readonly<{ firstMs: number; idleMs: number; totalMs: number; maxBytes: number }>;
export type ModelTextImage = Readonly<{ mediaType: string; base64: string }>;
const unavailable = () => new RuntimeError("route_unavailable", "unavailable");
const apiKinds = new Set<ChannelKind>(["openai", "openai-responses", "openai-compatible", "anthropic", "gemini"]);
type VoiceKind = "fast" | "slow";
type VoiceIssue = Exclude<VoiceControlModelIssue, "not_in_allowed_models">;
type Account = ReturnType<ReturnType<typeof createAccounts>["acquire"]>;

function firstLevel(levels: readonly string[], preferred: readonly string[]): string | null {
  return preferred.find(level => levels.includes(level)) ?? levels[0] ?? null;
}

export function resolveVoiceThinkingLevel(capabilities: Readonly<{ exactThinkingLevels: readonly string[] }>,
  kind: VoiceKind, preferred?: string | null): string | null {
  const levels = capabilities.exactThinkingLevels;
  if (preferred && levels.includes(preferred)) return preferred;
  if (kind === "fast") return firstLevel(levels, ["off", "minimal", "none", "low"]);
  return firstLevel(levels, ["medium", "low", "high"]);
}

export function streamModelText(accounts: ReturnType<typeof createAccounts>, files: RuntimeFiles, instanceId: string,
  fixturePerform?: Perform, implementations?: Readonly<Record<ChannelKind, Perform>>) {
  function admit(selection: ModelPick, kind: VoiceKind, vision: boolean): { account: Account } | { issue: VoiceIssue } {
    const channel = accounts.view().channels.find(c => c.id === selection.provider);
    if (channel && !implementations?.[channel.kind] && !apiKinds.has(channel.kind) && !fixturePerform)
      return { issue: "unsupported_transport" };
    try {
      const model = accounts.lookup(selection);
      const capability = model.capabilities;
      if (vision && !capability.supportsImageInput) return { issue: "no_image_input" };
      if (!capability.supportsAbort) return { issue: "no_abort" };
      if (!capability.supportsStreaming) return { issue: "no_streaming" };
      const fixed = Object.entries(model.family?.variants ?? {}).find(([, id]) => id === selection.model)?.[0];
      const thinking = fixed ?? resolveVoiceThinkingLevel(capability, kind, selection.thinking);
      const account = accounts.acquire({ ...selection, thinking, fast: kind === "fast" && selection.fast && capability.supportsFast });
      return { account };
    } catch (error) {
      if (!(error instanceof RuntimeError)) throw error;
      return { issue: error.reason === "cancellation_unavailable" ? "no_abort" : "channel_unavailable" };
    }
  }
  function acquire(selection: ModelPick, kind: VoiceKind, vision = false): Account {
    const result = admit(selection, kind, vision);
    if ("issue" in result) throw unavailable();
    return result.account;
  }
  function diagnose(selection: ModelPick, kind: VoiceKind, vision = false): Readonly<
    { ok: true; thinking?: string | null; fast?: boolean } | { ok: false; issue: VoiceIssue }> {
    const result = admit(selection, kind, vision);
    if ("issue" in result) return { ok: false, issue: result.issue };
    try { return { ok: true, thinking: result.account.sent.thinking, fast: result.account.sent.fast }; }
    finally { result.account.release(); }
  }
  const run = async (pick: ModelPick, kind: VoiceKind, system: string, prompt: string, parent: AbortSignal,
    budget: ModelTextBudget, onDelta: (chunk: string) => void, images: readonly ModelTextImage[] = []) => {
    parent.throwIfAborted();
    ensure(images.length <= 4 && images.every(image => /^image\/(png|jpeg|webp|gif)$/u.test(image.mediaType) &&
      image.base64.length <= Math.ceil(4_194_304 / 3) * 4 && /^[A-Za-z0-9+/]+=*$/u.test(image.base64)), "invalid_images");
    const account = acquire(pick, kind, images.length > 0);
    try {
      const attempt = files.attempt(hash([instanceId, "model-text-stream", randomUUID()]));
      const stop = new AbortController(), timeout = () => stop.abort(new RuntimeError("model_text_deadline", "unavailable"));
      const signal = AbortSignal.any([parent, account.signal, stop.signal]);
      let output = "", bytes = 0, idle = setTimeout(timeout, budget.firstMs);
      const total = setTimeout(timeout, budget.totalMs);
      const check = () => { signal.throwIfAborted(); account.assertCurrent(); };
      try {
        const io: AdapterIO = {
          account, files, attempt, tools: [], images, timeoutMs: budget.totalMs,
          system: text(system), prompt: text(prompt), assertLive: check, terminal: () => false, toolWaitMs: () => 0,
          disconnect() {}, dispatched: check, observed: check,
          async tool() { throw new RuntimeError("tool_denied", "denied"); },
          delta(chunk) {
            check();
            if (!chunk) return;
            ensure((bytes += Buffer.byteLength(chunk)) <= budget.maxBytes, "response_too_large");
            output += chunk;
            clearTimeout(idle); idle = setTimeout(timeout, budget.idleMs);
            onDelta(chunk);
          },
        };
        const transport = account.channel.kind;
        const ctx = { modelRoute: { sent: account.sent, transport }, oneShot: true, workspaceRoot: attempt.cwd, abortSignal: signal };
        const perform = fixturePerform ?? (apiKinds.has(transport) ? undefined : implementations?.[transport]);
        if (perform) await perform(ctx, signal, io);
        else {
          ensure(apiKinds.has(transport), "unsupported_transport", "unavailable");
          const { url, headers, body } = requestBody(ctx, io, startDialog(io));
          const reader = readTurn(io, 0);
          for await (const frame of receive(url, account.proxy, headers, body, signal, budget.totalMs)) {
            check(); reader.push(frame.event, frame.data);
            if (frame.event === "done") break;
          }
          const result = reader.finish();
          ensure(!result.calls.length, "tool_denied", "denied");
          ensure(!result.truncated, "incomplete_model_text", "unavailable");
        }
        check();
        return text(output);
      } finally { clearTimeout(idle); clearTimeout(total); stop.abort(); attempt.dispose(); }
    } finally { account.release(); }
  };
  return Object.assign(run, { diagnose, available(selection: ModelPick, kind: VoiceKind) { acquire(selection, kind).release(); } });
}
