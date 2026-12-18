import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import {
  type ApprovalCard, type ApprovalId, type LearningCommand, type BrowserTarget, type FullAccessCover, type FullAccessState,
  type RevisionRequest, type ToolCapabilities, type ToolPolicy, type ToolSwitches, type ApprovalResponse,
  type MessageInput, type MissionId, type Run, type RunId, RUN_LIMITS,
} from "../../packages/contracts/src/index.ts";
import { allowedTools, RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";
import { enabled, ToolError, type ToolKit } from "../../packages/tools/src/index.ts";
import type { PiSkillsAdapter } from "../../packages/pi-adapter/src/index.ts";
import { createLearning } from "./learning.ts";
import { briefing } from "./brief.ts";
import { ready } from "./dispatch.ts";
import { checkAttempt, createGateway, type ActiveAttempt } from "./gateway.ts";
import { createStream } from "./stream.ts";
import { definitions, installedTools, type HostTool } from "./tool-definitions.ts";

function cause(error: unknown) {
  if (error instanceof RuntimeError) return error.reason;
  if (error instanceof ToolError) return "tools." + error.code;
  if (error instanceof CompanyError) return "domain." + error.code;
  return "execution_failed";
}

export function createCompanyOrchestrator(store: CompanyStore, runtime: Runtime, extra: readonly HostTool[] = [],
  kit?: ToolKit, learning = createLearning(store), piSkills?: PiSkillsAdapter) {
  if (extra.some(t => /^(host|desktop|browser|workspace|sandbox|mcp)\./.test(t.name)))
    throw new ToolError("denied", "reserved_tool_namespace");
  installedTools(extra);
  const active = new Map<string, ActiveAttempt>();
  const waiters = new Map<ApprovalId, (card: ApprovalCard) => void>();
  const queue = new Set<RunId>();
  const barriers = new Set<Promise<void>>();
  const events = createStream(store.bootId);
  const stopWatchingRuntime = runtime.onChange(events.runtimeChanged);
  const stopWatchingCli = runtime.cli.onChange(events.cliChanged);
  const stopWatchingDriver = kit?.driverManager?.onChange(events.driverChanged);
  const idle = new Set<() => void>();
  let scheduled = false, closing = false, fault: unknown;

  function pauseMission(missionId: MissionId, expectedEpoch: number) {
    const result = store.pauseMission(missionId, expectedEpoch);
    for (const handle of result.draining) {
      const live = active.get(handle.execSessionId);
      if (live && live.run.id === handle.id && live.run.missionEpoch === handle.missionEpoch &&
        live.run.targetRev === handle.targetRev && live.run.workspace === handle.workspace) live.controller.abort();
    }
    for (const id of queue) if (store.getRun(id).missionId === missionId) queue.delete(id);
    wake();
    return result;
  }

  function scheduleRoot(id: MissionId, afterQuestion = false) {
    if (closing) return;
    const tree = store.getMissionTree(id);
    if (tree.root.controlState !== "active") return;
    // A read-only question may have been the last outstanding blocker. It may not start a
    // dormant pre-runtime project that never handed any work to this scheduler.
    if (afterQuestion && !tree.outputs.some(o => o.messageId === tree.root.sourceMessageId || !o.messageId)) return;
    const requests = ready(tree);
    // The M2 per-attempt breaker also applies; bound the number of successful delegation cycles.
    if (tree.runs.filter(r => r.missionEpoch === tree.root.epoch).length + requests.length > 128) {
      pauseMission(id, tree.root.epoch);
      return;
    }
    try {
      for (const request of requests) queue.add(store.queueRun(request).id);
    } catch (error) {
      pauseMission(id, tree.root.epoch);
      if (!(error instanceof CompanyError)) throw error;
    }
    wake();
  }

  function resumeMission(id: MissionId, epoch: number) {
    const root = store.resumeMission(id, epoch);
    scheduleRoot(id);
    return root;
  }

  function submitMessage(data: MessageInput) {
    if (closing) throw new RuntimeError("closing", "unavailable");
    if (data.importedFiles !== undefined) {
      if (!Array.isArray(data.importedFiles) || data.importedFiles.length > 200) throw new TypeError("Invalid imports");
      const library = kit?.imports;
      if (!library) throw new ToolError("unavailable", "imports_unavailable");
      const ids = new Set<string>();
      const importedFiles = data.importedFiles.map(value => {
        if (ids.has(value.id)) throw new TypeError("Duplicate import");
        ids.add(value.id);
        return library.reference(value).ref;
      });
      data = { ...data, importedFiles };
    }
    const { message, queued } = store.acceptMessage(data);
    if (queued) {
      queue.add(queued.id);
      wake();
    }
    return message;
  }

  function requestRevision(input: RevisionRequest) {
    if (closing) throw new RuntimeError("closing", "unavailable");
    const { message, queued } = store.requestRevision(input);
    if (queued) { queue.add(queued.id); wake(); }
    return message;
  }
  function scenes() {
    const snapshot = store.scenes();
    return { ...snapshot, scenes: snapshot.scenes.map(s => ({
      ...s, screenshotIndex: s.browser && s.browser.state !== "agent_active" ? null : kit?.screenshot(s.runId) ?? null,
    })) };
  }
  function withUnavailable(state: FullAccessState, caps?: ToolCapabilities): FullAccessState {
    if (!state.enabled || !caps) return state;
    const unavailable: FullAccessCover[] = [];
    if (!caps.builtinBrowser.available) unavailable.push("builtinBrowser");
    if (!caps.assistantDesktop.available) unavailable.push("assistantDesktop");
    if (!caps.hostControl.available) unavailable.push("hostControl");
    return Object.freeze({ ...state, unavailable: Object.freeze(unavailable) });
  }
  async function reconcilePolicy(policy: ToolPolicy, invalidated: readonly ApprovalCard[]) {
    for (const card of invalidated) waiters.get(card.id)?.(card);
    const affected = new Map<MissionId, number>();
    for (const s of store.scenes().scenes) {
      if (s.state === "draining") continue;
      if ((s.lastTool?.outcome === "started" && !enabled(s.lastTool.toolName, policy)) ||
        (!policy.builtinBrowser && s.browser && s.browser.state !== "closed") ||
        (!policy.assistantDesktop && kit?.hasDesktop(s.runId))) affected.set(s.missionId, s.missionEpoch);
    }
    for (const [id, epoch] of affected) pauseMission(id, epoch);
    if (!policy.hostControl) await kit?.driverManager?.stop();
  }
  async function setToolsPolicy(rev: number, patch: Partial<ToolSwitches>) {
    const { policy, invalidated } = store.setToolsPolicy(rev, patch);
    await reconcilePolicy(policy, invalidated);
    return policy;
  }
  function getFullAccess(desktopStatus?: () => ToolCapabilities["assistantDesktop"]): FullAccessState {
    return withUnavailable(store.fullAccessState(), kit?.capabilities(desktopStatus));
  }
  async function setFullAccess(expectedRev: number, nextEnabled: boolean,
    desktopStatus?: () => ToolCapabilities["assistantDesktop"]): Promise<FullAccessState> {
    const { state, policy, invalidated } = store.setFullAccess(expectedRev, nextEnabled);
    await reconcilePolicy(policy, invalidated);
    events.permissionsChanged();
    return withUnavailable(state, kit?.capabilities(desktopStatus));
  }
  function controlled(target: BrowserTarget) {
    if (!kit) throw new ToolError("unavailable", "browser_unavailable");
    const r = store.getRun(target.runId);
    if (r.missionId !== target.missionId || r.missionEpoch !== target.expectedEpoch ||
      !["running", "waiting_approval"].includes(r.state) || !active.has(r.execSessionId) ||
      store.getMission(target.missionId).epoch !== target.expectedEpoch)
      throw new ToolError("conflict", "wrong_browser");
    return kit;
  }

  function respondApproval(response: ApprovalResponse) {
    const card = store.respondApproval(response);
    waiters.get(card.id)?.(card);
    return card;
  }

  async function execute(live: ActiveAttempt) {
    const r = live.run;
    events.publish(r, "started");
    try {
      const role = store.getRoleVersion(r.roleVersionId);
      const chat = r.target.kind === "chat" ? store.getMessage(r.target.messageId) : null;
      const caps = runtime.capabilities(r.modelSnapshot);
      const ephemeral = !!chat?.ephemeral;
      if (!caps.supportsTools && (!chat || store.revisionSource(chat.id)))
        throw new RuntimeError("role_requires_tools", "denied");
      const oneShot = ephemeral || !!chat?.targetMissionId || !caps.supportsTools;
      const tools = installedTools(oneShot ? [] : [...extra, ...(kit?.catalog() ?? [])]);
      const names = oneShot ? [] : allowedTools(role, r.target, [...tools.keys()]);
      const specs = definitions(names, tools);
      const gateway = createGateway(store, runtime, live, waiters, specs, tools, piSkills);
      const brief = briefing(store, r, role, names, runtime, [...tools.keys()], kit, learning, piSkills);
      const binding = {
        run: r, companyId: store.getCompany().id, role, tools: names, oneShot, ephemeral,
        abortSignal: live.controller.signal, assertLive: () => checkAttempt(store, r),
      };
      const pick = r.modelSnapshot, provider = pick.provider;
      const triedScopes = new Set<string>(), skippedIds: string[] = [];
      const limit = Math.min(16, runtime.accountCount(provider));
      let emittedDelta = false, invokedTool = false, limited: RuntimeError | undefined;
      // Keep one ledger attempt, brief, gateway and stream. Every transport gets a fresh lease and workspace.
      for (;;) {
        const session = runtime.createRunSession(binding, triedScopes, skippedIds);
        const route = session.context.modelRoute;
        if (kit && role.kind === "specialist") {
          try { kit.attach(session.context, session.fixedEgress()); }
          catch (error) { session.abort(); throw error; }
        }
        try {
          await session.execute({
            ...(kit && role.kind === "specialist" ? { async drain() {
              try { await kit.finish(r.id); }
              catch (error) {
                live.pending.add("tool.cleanup:" + r.execSessionId);
                throw error;
              }
            } } : {}),
            ...brief, tools: specs,
            invoke(ctx, name, args) {
              invokedTool = true;
              return gateway.invoke(ctx, name, args);
            },
            onDelta(text) {
              if (text) emittedDelta = true;
              events.publish(r, "delta", text);
            },
            accept(result) {
              checkAttempt(store, r);
              const decision = gateway.conclude();
              if (chat && !result.text.trim() && decision.type === "finish") throw new RuntimeError("empty_response");
              const output = store.settleModelRun(r.id, result, decision);
              if (output.missionId) scheduleRoot(output.missionId, !!chat?.targetMissionId);
            },
          });
        } catch (error) {
          // execute() has awaited drain and released the lease, even on transport failure.
          const code = error instanceof RuntimeError ? error.code : null;
          const reason = error instanceof RuntimeError ? error.reason : null;
          const isTransient = error instanceof RuntimeError && (reason === "upstream_unavailable" ||
            reason === "transport_failed" || reason === "request_timeout" || reason === "incomplete_stream");
          if (error instanceof RuntimeError && (code === "quota_exhausted" || code === "rate_limited")) {
            runtime.markCooldown(provider, route.accountScope, code, error.retryAfterMs);
            if (limited?.code !== "quota_exhausted") limited = error;
          } else if (isTransient) {
            runtime.markCooldown(provider, route.accountScope, "upstream_unavailable", error.retryAfterMs);
            if (!limited) limited = error;
          }
          if (live.controller.signal.aborted || live.pending.size || store.getRun(r.id).state !== "running") throw error;
          triedScopes.add(route.accountScope);
          if (emittedDelta || invokedTool || triedScopes.size >= limit ||
            !(code === "quota_exhausted" || code === "rate_limited" || code === "login_required" ||
              code === "unauthorized" || isTransient) ||
            !runtime.autoFailover(provider, route.accountGeneration) || !route.accountId ||
            !runtime.hasCandidate(pick, triedScopes, names.length > 0))
            throw limited ?? error;
          skippedIds.push(route.accountId);
          continue;
        }
        runtime.promoteAccount(provider, route.accountScope, route.accountGeneration);
        break;
      }
    } catch (error) {
      const observed = store.getRun(r.id);
      if (observed.state === "succeeded") throw error;
      if (r.target.kind === "chat" && r.missionId && observed.state === "running") {
        // Supplementary turns are tool-free. Their failure need not cancel independent work.
        store.failRun(r.id, cause(error));
        scheduleRoot(r.missionId, true);
      } else if (r.missionId && r.missionEpoch !== null && observed.state !== "draining") {
        // An unfinished ticket or an unknown side effect is never downgraded to a retryable failure.
        if (!live.pending.size && observed.state === "running") store.failRun(r.id, cause(error));
        pauseMission(r.missionId, r.missionEpoch);
      } else if (observed.state === "running") store.failRun(r.id, cause(error));
    } finally {
      if (store.getRun(r.id).state === "draining") store.markRunDrained(r.id, [...live.pending]);
      events.publish(r, "settled");
    }
  }

  function dispatch(r: Run) {
    const live: ActiveAttempt = {
      run: r, controller: new AbortController(), pending: new Set(), ended: Promise.resolve(),
    };
    active.set(r.execSessionId, live);
    live.ended = execute(live).catch(error => { fault = error; }).finally(() => {
      active.delete(r.execSessionId);
      wake();
    });
  }

  function pump() {
    scheduled = false;
    try {
      if (!closing) for (const id of queue) {
        if (active.size >= RUN_LIMITS.concurrent) break;
        const r = store.getRun(id);
        if (r.state !== "queued") { queue.delete(id); continue; }
        // A channel switch seals admission, not the inbox. Keep the durable attempt queued
        // until the switch has committed or rolled back. Other providers keep their lanes.
        const barrier = runtime.switchBarrier(r.modelSnapshot.provider);
        if (barrier) {
          if (!barriers.has(barrier)) {
            barriers.add(barrier);
            void barrier.then(() => { barriers.delete(barrier); wake(); });
          }
          continue;
        }
        // Reserve one admission for an independent owner conversation even with all work lanes waiting.
        if (r.missionId && active.size >= RUN_LIMITS.concurrent - 1) continue;
        if (r.target.kind === "chat") {
          const anchor = store.getMessage(r.target.messageId).replyToId;
          if (anchor && store.getMessageResult(anchor).runs.some(prior =>
            ["running", "waiting_approval", "queued", "draining"].includes(prior.state))) continue;
        }
        try {
          const running = store.dispatchRun(id);
          queue.delete(id);
          dispatch(running);
        } catch (error) {
          if (error instanceof CompanyError && error.code === "busy" && active.size) break;
          queue.delete(id);
          throw error;
        }
      }
    } catch (error) { fault = error; }
    if (!active.size && !scheduled && (!queue.size || fault)) {
      for (const done of idle) done();
      idle.clear();
    }
  }
  function wake() {
    if (scheduled) return;
    scheduled = true;
    setImmediate(pump);
  }
  async function whenIdle() {
    if (scheduled || active.size || queue.size) await new Promise<void>(resolve => idle.add(resolve));
    if (fault) throw fault;
  }
  async function close() {
    closing = true;
    stopWatchingRuntime();
    stopWatchingCli();
    stopWatchingDriver?.();
    const stopCli = runtime.cli.close();
    const roots = new Set<MissionId>();
    for (const id of queue) {
      const r = store.getRun(id);
      if (r.missionId) roots.add(r.missionId);
    }
    for (const { run } of active.values()) if (run.missionId) roots.add(run.missionId);
    for (const id of roots) {
      const root = store.getMission(id);
      if (root.controlState === "active") pauseMission(id, root.epoch);
    }
    queue.clear();
    for (const live of active.values()) live.controller.abort();
    await Promise.all([kit?.driverManager?.close(), ...[...active.values()].map(l => l.ended)]);
    await stopCli;
    await whenIdle();
  }

  return Object.freeze({
    submitMessage, requestRevision, pauseMission, resumeMission, respondApproval, whenIdle, close,
    learn: (command: LearningCommand, signal?: AbortSignal) => learning.execute(command,
      card => waiters.get(card.id)?.(card), signal),
    scenes, setToolsPolicy, getFullAccess, setFullAccess, takeover: (target: BrowserTarget) => controlled(target).takeover(target),
    release: (target: BrowserTarget) => controlled(target).release(target), streamAfter: events.after, onFrame: events.onFrame,
    hindsightChanged: events.hindsightChanged, desktopChanged: events.desktopChanged,
  });
}
export type CompanyOrchestrator = ReturnType<typeof createCompanyOrchestrator>;
