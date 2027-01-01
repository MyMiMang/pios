import { createHash } from "node:crypto";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { ApprovalCard, ApprovalId } from "../../packages/contracts/src/index.ts";
import { assertTool, type RunContext, type ToolReply } from "../../packages/runtime/src/index.ts";
import { enabled, ToolError, type Operation } from "../../packages/tools/src/index.ts";
import { classifyMissionToolTrustCategory, riskyOriginal, type ApprovalTrustStore } from "./approval-trust.ts";
import type { ChatToolsService } from "./chat-tools.ts";
import { pendingEffect, type LocalScope } from "./local-write-reconcile.ts";
import type { ActiveAttempt } from "./gateway.ts";
import { HostActionUnconfirmed } from "./host-witness-bridge.ts";
import { hasSpecialistHostAppGate, hostErrorGuide, prepareSpecialistHostApp } from "./host-app-tools.ts";
import { memoryToolNames } from "./memory-tools.ts";
import { STAGE_PRESENT_TOOL_NAME } from "./stage-cards.ts";
import type { HostTool } from "./tool-definitions.ts";

function normalized(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalized);
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => [key, normalized(child)]));
  return value;
}
function planFor(tool: HostTool, ctx: RunContext, args: Readonly<Record<string, unknown>>): Operation {
  if ("prepare" in tool) return tool.prepare(ctx, args);
  return {
    authorization: tool.authorization === "read" ? "read" : tool.authorization(args),
    dispatch: () => tool.execute(ctx, args),
  };
}

/** Model input never carries a principal, approval kind, reusable token, trusted file path or adapter. */
export function toolDispatcher(store: CompanyStore, active: ActiveAttempt, check: (ctx: RunContext) => void,
  wait: (ctx: RunContext, card: ApprovalCard) => Promise<ApprovalCard>, chatTools?: ChatToolsService, trustStore?: ApprovalTrustStore, scope?: LocalScope) {
  return async (ctx: RunContext, tool: HostTool, args: Record<string, unknown>): Promise<ToolReply> => {
    const { name } = tool, run = active.run, actor = run.id;
    if (run.target.kind !== "task" || ctx.target.kind !== "task" || ctx.target.taskId !== run.target.taskId ||
      ctx.runId !== actor || ctx.roleId !== run.roleId || ctx.role.roleId !== run.roleId ||
      ctx.roleVersionId !== run.roleVersionId || ctx.role.id !== run.roleVersionId)
      throw new CompanyError("denied", "Wrong project session");
    const kind = store.getRoleVersion(run.roleVersionId).kind;
    if (ctx.role.kind !== kind || !((ctx.depth === 2 && kind === "specialist") ||
      (ctx.depth === 1 && kind === "head")) || !(memoryToolNames.has(name) || name === STAGE_PRESENT_TOOL_NAME || ctx.role.toolCaps.includes(name)))
      throw new CompanyError("denied", "Not a granted project capability");
    check(ctx);
    assertTool(ctx, name);
    const action = Object.freeze(structuredClone(args));
    const policy = store.toolsPolicy();
    const host = name === "host.input" ? "pi.host.input" : name === "host.screen" ? "pi.host.screen" : name === "pi.host.app" ? name : null;
    let ticket: ApprovalId | null = null, token: string | null = null, started = false;
    let release: (() => void) | undefined;
    try {
      if ((host && !policy.hostControl) || !enabled(name, policy)) throw new ToolError("denied", "tool_disabled");
      const lease = "preflight" in tool && tool.preflight ? tool.preflight(ctx, action) : null;
      if (lease) {
        release = lease.release;
        await lease.refresh(false);
        check(ctx);
      }
      const plan = planFor(tool, ctx, action);
      const auth = plan.authorization;
      const hash = createHash("sha256").update(JSON.stringify([name, normalized(action)])).digest("hex");
      const details = auth === "read" ? null : {
        kind: auth.kind, action: { summary: auth.action.summary, parameters: {
          ...auth.action.parameters, operation: name, inputs: hash, policyRev: String(policy.rev),
        } },
      };
      async function approve(options?: Readonly<{ forceConfirm?: boolean }>) {
        if (!details) return false as const;
        const cat = run.missionId && trustStore && !riskyOriginal(name, action) ? classifyMissionToolTrustCategory(name, details.kind,
          { ...details.action.parameters, summary: [details.action.summary, auth !== "read" && auth.action.parameters.summary].join("\n") }, options?.forceConfirm) : null;
        const trusted = cat && run.missionId && trustStore?.hasMissionGrant(run.missionId, run.missionEpoch ?? 0, cat, policy.rev);
        const card = store.askTool(actor, name, policy.rev, details, trusted ? {
          sessionTrustNote: `auto:session_trust:cat=${cat}:epoch=${run.missionEpoch}:policy=${policy.rev}`,
        } : options);
        if (cat && card.state === "pending" && run.missionId)
          trustStore?.rememberPendingMissionCard(card.id, run.missionId, card.missionEpoch, cat, card.expiresAt);
        ticket = card.id;
        const manual = card.state !== "approved";
        let decision: ApprovalCard;
        try { decision = manual ? await wait(ctx, card) : card; }
        finally { trustStore?.forgetPendingMissionCard(card.id); }
        return decision.id === ticket && decision.state === "approved"
          ? { manual, id: decision.id, expiresAt: decision.expiresAt } : false as const;
      }
      function begin() {
        check(ctx);
        assertTool(ctx, name);
        plan.validate?.();
        // No await here: ticket redemption and the start audit share a single transaction.
        const effect = ticket ? pendingEffect(name + ":" + ticket, name, action, scope) : null;
        store.beginTool(actor, name, policy.rev, details && ticket ? { ...details, id: ticket } : null,
          effect && effect.tier !== "A" ? effect.tier : undefined);
        started = true;
        if (effect) {
          token = effect.token;
          active.pending.add(token);
          (active.effects ??= new Map()).set(token, effect);
        }
      }
      let value: unknown;
      if (host && chatTools && !("prepare" in tool)) {
        value = (await chatTools.guardedAgentHost({ name: host, args: action }, {
          run, signal: ctx.abortSignal, authorize: approve, begin, assertLive: () => check(ctx),
        })).value;
        if (!started) { store.endTool(actor, name, ticket, "denied"); return { value }; }
      } else if (hasSpecialistHostAppGate(tool) && action.action !== "list") {
        value = (await tool[prepareSpecialistHostApp](ctx, run, action, () => check(ctx), approve, begin)).value;
        if (!started) {
          store.endTool(actor, name, ticket, "denied");
          return { value };
        }
      } else {
        if (details) {
          if (!(await approve())) {
            store.endTool(actor, name, ticket, "denied");
            return { value: { denied: true } };
          }
          if (lease) await lease.refresh(true);
        }
        begin();
        value = await plan.dispatch();
      }
      check(ctx);
      const rejectedPatch = name === "pi.patch" && value && typeof value === "object" && "ok" in value && value.ok === false;
      store.endTool(actor, name, ticket, rejectedPatch ? "failed" : "succeeded");
      if (token) { active.pending.delete(token); active.effects?.delete(token); }
      return { value };
    } catch (error) {
      // A patch commit interrupted after a write is not a proven failure without effects.
      const safeLocalFailure = token && active.effects?.get(token)?.tier === "B" && !ctx.abortSignal.aborted &&
        error instanceof ToolError && (error.code === "bad_request" || error.code === "denied");
      if (safeLocalFailure && token) { active.pending.delete(token); active.effects?.delete(token); }
      // A redeemed ticket without a confirmed terminal result stays outstanding until owner reconciliation.
      store.endTool(actor, name, ticket, started ? (token && !safeLocalFailure ? "unknown" : "failed") : "denied");
      if (error instanceof HostActionUnconfirmed && !ctx.abortSignal.aborted)
        return { value: { ok: false, outcome: "unknown", reason: error.reason, hint: "派司已停止；请先核对电脑是否已收到动作，不要重试。" } };
      if ((!token || safeLocalFailure) && !ctx.abortSignal.aborted && error instanceof ToolError)
        return { value: { denied: true, code: error.code, reason: error.message, ...hostErrorGuide(error.message) } };
      throw error;
    } finally { release?.(); }
  };
}
