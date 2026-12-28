import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type {
  ChatRoutesView, HostNativeOverlayRequest, ModelPick, ModelRef, VoiceModeReason,
} from "../../packages/contracts/src/index.ts";
import { RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";
import type { ChatToolsService } from "./chat-tools.ts";
import { checkAttempt, createGateway, type ActiveAttempt } from "./gateway.ts";
import type { NativeMacHostBackend } from "./host-native-backend.ts";
import { parseProactiveChatIntent } from "./proactive-nlp.ts";
import type { createStream } from "./stream.ts";
import type { createVoiceMode } from "./voice-mode.ts";
import { classifyDeterministicVoiceIntent, runVoiceMode, VoiceModeFailure, voicePicks, type DeterministicVoiceIntent } from "./voice-mode-runner.ts";

const piosTools = new Set(["pi.missions.list", "pi.mission.inspect", "pi.reminder.manage", "pi.standing.route",
  "department.view", "pi.company.status", "pi.memory_recall", "pi.async_task.list", "pi.host.history"]);
export const voiceDescendantTool = (name: string) => !/^(?:pi\.(?:host|desktop|browser|mcp|mail|vault|runtime)|host\.|desktop\.|browser\.|mcp\.|(?:pi\.)?bash$)/u.test(name);

export function checkVoiceRoute(text: string, runtime: Runtime, getRoute: () => ModelPick | ChatRoutesView,
  controlModel: ModelRef | null = null, allowedModels?: readonly ModelRef[]) {
  const intent = classifyDeterministicVoiceIntent(text);
  if (!intent) {
    const route = getRoute();
    const chatRoutes = "effective" in route ? route : undefined;
    try { voicePicks(runtime, "effective" in route ? route.effective.front : route, { controlModel, allowedModels, chatRoutes }); }
    catch (error) {
      if (error instanceof VoiceModeFailure && error.reason === "route_unavailable" && error.detail)
        throw new CompanyError("route_unavailable", error.detail, { userDetail: error.detail });
      throw error;
    }
  }
  return intent;
}

function frontUnavailable(error: unknown) {
  return error instanceof RuntimeError && (["unavailable", "model_unavailable", "login_required", "unauthorized", "transport_failed",
    "request_timeout", "proxy_unavailable", "rate_limited", "quota_exhausted"].includes(error.code) ||
    ["unknown_channel", "unknown_model", "stale_model", "stale_thinking", "tools_unavailable", "cancellation_unavailable",
      "network_disabled"].includes(error.reason));
}

function summarize(label: string, rows: readonly string[]) {
  return rows.length ? `${label}（${rows.length} 项）：\n${rows.slice(0, 12).join("\n")}${rows.length > 12 ? "\n其余可在主台查看。" : ""}`
    : `${label}：暂无。`;
}

function queryLedger(store: CompanyStore, target: Extract<DeterministicVoiceIntent, { kind: "query" }>["target"]): string {
  if (target === "reminders") {
    return summarize("有效提醒", store.listProactiveItems().map(item => `${item.title}${item.nextFireAt === null ? "（等待触发）"
      : `（${new Date(item.nextFireAt).toLocaleString("zh-CN", { hour12: false })}）`}`));
  }
  if (target === "company") {
    const departments = store.getDepartmentViews().filter(dept => dept.lifecycle !== "archived");
    return summarize("公司团队", departments.map(dept => `${dept.name}（${dept.lifecycle === "closing" ? "收尾中；" : ""}在办任务 ${dept.activeTasks} 项）`));
  }
  const snapshot = store.getConsoleSnapshot();
  if (target === "tasks") {
    const states = { queued: "排队中", running: "运行中", review: "待验收", returned: "已退回", passed: "已通过", failed: "失败", cancelled: "已取消" };
    return summarize("在办项目的任务", snapshot.tasks.map(task => `${task.spec.title}（${states[task.state]}）`));
  }
  const states = { active: "在办", pausing: "暂停中", paused: "已暂停", completed: "已完成", cancelled: "已取消" };
  return summarize("未结束的项目", snapshot.missions.map(project => `${project.title}（${states[project.controlState]}）`));
}

export function voiceNativeHooks(nativeBackend?: NativeMacHostBackend) {
  if (!nativeBackend) return {};
  return {
    overlay(request: HostNativeOverlayRequest) {
      if (!nativeBackend.available?.()) return;
      return nativeBackend.setOverlay(request, AbortSignal.timeout(1_500)).catch(() => {});
    },
    triggerEmergencyStop() {
      if (!nativeBackend.available?.()) return;
      return nativeBackend.emergencyStopState(AbortSignal.timeout(1_500), { stop: true }).then(() => {}, () => {});
    },
  };
}

export async function executeVoiceRun(store: CompanyStore, runtime: Runtime, live: ActiveAttempt,
  mode: ReturnType<typeof createVoiceMode>, chatTools: ChatToolsService, events: ReturnType<typeof createStream>,
  controlModel: ModelRef | null, nativeBackend?: NativeMacHostBackend) {
  const run = live.run;
  if (run.target.kind !== "chat") throw new RuntimeError("voice_run_mismatch");
  const message = store.getMessage(run.target.messageId), role = { ...store.getRoleVersion(run.roleVersionId), modelRoute: run.modelSnapshot };
  const { signal: modeSignal, report, intent: acceptedIntent } = mode.bind(run);
  const signal = AbortSignal.any([modeSignal, live.controller.signal]);
  let answer = "", confirmedPios = false, writing = false;
  const specs = chatTools.chatDefinitionsFor(store.toolsPolicy(), { roleKind: role.kind, chatLane: "front", targetKind: "chat" })
    .filter(d => piosTools.has(d.name) && !(acceptedIntent?.kind === "query" && d.name === "pi.standing.route"));
  let session: ReturnType<Runtime["createRunSession"]> | undefined;
  const gateway = createGateway(store, runtime, live, new Map(), specs, new Map(), undefined, chatTools,
    () => session?.fixedEgress() ?? null);
  const publish = (text: string) => { if (text) events.publish(run, "delta", text, role.title, message.segmentId, "front"); };
  const hooks = voiceNativeHooks(nativeBackend);
  const emergencyStopState = nativeBackend
    ? (active: AbortSignal, opts?: Readonly<{ stop?: true }>) => nativeBackend.available?.()
      ? nativeBackend.emergencyStopState(active, opts)
      : Promise.resolve({ emergencyStop: false, humanTakeover: false, reason: null, humanIdleMs: null })
    : undefined;
  try {
    const result = await runVoiceMode(message.content, runtime, run.modelSnapshot, signal, {
      report,
      recentHistory: () => store.toolsPolicy().hostControl ? chatTools.screenHistory.recentSummary(5) : [],
      ...(hooks.overlay ? { overlay: hooks.overlay } : {}),
      ...(emergencyStopState ? { emergencyStopState } : {}),
      host: (name, args, active, generation, userIntent) => gateway.voiceHost(name, args, active, generation, {
        ...(userIntent !== undefined ? { userIntent } : {}),
        ...(hooks.overlay ? { onOverlay: hooks.overlay } : {}),
      }),
      async pios(text, active, priorConfirmed, intent) {
        let readSucceeded = false;
        active.throwIfAborted(); checkAttempt(store, run);
        const reminder = intent?.kind === "reminder" ? intent.reminder : !intent ? parseProactiveChatIntent(text, Date.now()) : null;
        if (reminder?.kind === "create_once") {
          if (reminder.fireAt <= Date.now()) { answer = "提醒时间已经过去，未设置提醒。"; return false; }
          answer = store.acceptVoiceReminder(run.id, run.attempt, message.id, {
            title: reminder.title, body: reminder.body, fireAt: reminder.fireAt,
          }, reminder.confirmText).content;
          confirmedPios = true;
          return true;
        }
        try {
          session = runtime.createRunSession({ run, companyId: store.getCompany().id, role, tools: specs.map(s => s.name),
            oneShot: false, ephemeral: false, freshSession: true, abortSignal: active, assertLive: () => checkAttempt(store, run) });
          const result = await session.execute({
            system: "你是派司前台。只处理本阶段给你的原话，不操作本机，不外发；仅在用户要求回看时使用 pi.host.history，只参考历史证据。未获工具回执不得声称操作成功；不能借任务派遣操控本机。不明确则询问。",
            prompt: priorConfirmed ? `固定前步结果：本机操作已确认并经复核。用户本阶段原话：\n${text}` : text, tools: specs, onDelta() {},
            async invoke(ctx, name, args) {
              if (!piosTools.has(name) || (name === "pi.reminder.manage" && Object.hasOwn(args, "notifyChannelId")))
                throw new RuntimeError("tool_denied", "denied");
              const writes = name === "pi.standing.route" || (name === "pi.reminder.manage" && !["list", "deliveries", "policy_get"].includes(String(args.action)));
              if (writes && (intent?.kind === "query" || (intent?.kind === "create_task" && name !== "pi.standing.route")))
                throw new RuntimeError("voice_intent_read_or_route_only", "denied");
              if (writes && writing) throw new RuntimeError("voice_step_once", "denied");
              if (writes) writing = true;
              const reply = await gateway.invoke(ctx, name, args);
              const value = reply.value;
              if (value && typeof value === "object" && !("denied" in value && value.denied === true) && !("error" in value)) {
                if (writes && "ok" in value && value.ok === true) confirmedPios = true;
                if (!writes && !("ok" in value && value.ok === false)) readSucceeded = true;
              }
              return reply;
            },
          });
          if (gateway.conclude().type !== "finish") throw new RuntimeError("voice_step_disposition", "denied");
          answer = result.text;
        } catch (error) {
          active.throwIfAborted(); checkAttempt(store, run);
          if (!intent || writing || !frontUnavailable(error)) throw error;
          if (intent.kind === "query") { answer = queryLedger(store, intent.target); return true; }
          answer = "前台模型暂不可用，未创建任务。请在主台手动建单，或等前台模型恢复后重试。";
          return false;
        }
        if (intent?.kind === "create_task") {
          if (confirmedPios) return true;
          answer = "未取得创建任务的成功回执。请核对主台项目列表或补充任务所需信息。";
          return false;
        }
        const answered = !writing && (intent?.kind === "query" ? readSucceeded : true) &&
          Boolean(answer.trim()) && !/^(?:请|能否|可以请|你想|您想|需要.*确认)|[?？]$/u.test(answer.trim());
        if (!answered && intent?.kind === "query") { answer = queryLedger(store, intent.target); return true; }
        return confirmedPios || answered;
      },
    }, acceptedIntent, { controlModel, allowedModels: store.getCompany().allowedModels, chatRoutes: store.chatRoutes() });
    checkAttempt(store, run);
    answer = answer || (result.effect === "confirmed" ? "已完成并复核本机操作。" : "已处理本次语音指令。");
    store.finishVoiceRun(run.id, run.attempt, message.id, answer);
    publish(answer); mode.settled(run);
  } catch (error) {
    const why: VoiceModeReason = error instanceof VoiceModeFailure ? error.reason : signal.aborted ? "user_stopped" : "need_user";
    const hadEffect = confirmedPios || (error instanceof VoiceModeFailure && (error.completed > 0 || error.effect !== "none"));
    const status = why === "unknown_effect" ? "无法确认电脑是否收到最后一个动作。请先核对，不要重试。"
      : `${hadEffect ? "前面的步骤已有结果；" : ""}剩余步骤未继续。${error instanceof VoiceModeFailure && error.detail ? error.detail : why === "need_user" ? "请确认接下来要做什么。" : ""}`;
    if (signal.aborted) { if (hadEffect) publish(status); throw error; }
    checkAttempt(store, run);
    const response = answer && acceptedIntent && !hadEffect ? answer : answer ? `${answer}\n${status}` : status;
    store.finishVoiceRun(run.id, run.attempt, message.id, response);
    report({ effect: error instanceof VoiceModeFailure ? error.effect : "none" });
    publish(response); mode.settled(run, why);
  }
}
