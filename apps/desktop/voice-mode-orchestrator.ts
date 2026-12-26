import type { CompanyStore } from "../../packages/company/src/index.ts";
import type { VoiceModeReason } from "../../packages/contracts/src/index.ts";
import { RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";
import type { ChatToolsService } from "./chat-tools.ts";
import { checkAttempt, createGateway, type ActiveAttempt } from "./gateway.ts";
import { parseProactiveChatIntent } from "./proactive-nlp.ts";
import type { createStream } from "./stream.ts";
import type { createVoiceMode } from "./voice-mode.ts";
import { runVoiceMode, VoiceModeFailure } from "./voice-mode-runner.ts";

const piosTools = new Set(["pi.missions.list", "pi.mission.inspect", "pi.reminder.manage", "pi.standing.route",
  "department.view", "pi.company.status", "pi.memory_recall", "pi.async_task.list"]);
export const voiceDescendantTool = (name: string) => !/^(?:pi\.(?:host|desktop|browser|mcp|mail|vault|runtime)|host\.|desktop\.|browser\.|mcp\.|(?:pi\.)?bash$)/u.test(name);

export async function executeVoiceRun(store: CompanyStore, runtime: Runtime, live: ActiveAttempt,
  mode: ReturnType<typeof createVoiceMode>, chatTools: ChatToolsService, events: ReturnType<typeof createStream>) {
  const run = live.run;
  if (run.target.kind !== "chat") throw new RuntimeError("voice_run_mismatch");
  const message = store.getMessage(run.target.messageId), role = store.getRoleVersion(run.roleVersionId);
  const { signal: modeSignal, report } = mode.bind(run);
  const signal = AbortSignal.any([modeSignal, live.controller.signal]);
  let answer = "", confirmedPios = false, writing = false;
  const publish = (text: string) => { if (text) events.publish(run, "delta", text, role.title, message.segmentId, "front"); };
  try {
    const result = await runVoiceMode(message.content, runtime, run.modelSnapshot, signal, {
      report,
      host: (name, args, active, generation) => chatTools.guardedHost(run, active, name, args, generation),
      async pios(text, active, priorConfirmed) {
        active.throwIfAborted(); checkAttempt(store, run);
        const reminder = parseProactiveChatIntent(text, Date.now());
        if (reminder?.kind === "create_once") {
          answer = store.acceptVoiceReminder(run.id, run.attempt, message.id, {
            title: reminder.title, body: reminder.body, fireAt: reminder.fireAt,
          }, reminder.confirmText).content;
          confirmedPios = true;
          return true;
        }
        const specs = chatTools.chatDefinitionsFor(store.toolsPolicy(), { roleKind: role.kind, chatLane: "front", targetKind: "chat" })
          .filter(d => piosTools.has(d.name));
        let session: ReturnType<Runtime["createRunSession"]> | undefined;
        const gateway = createGateway(store, runtime, live, new Map(), specs, new Map(), undefined, chatTools,
          () => session?.fixedEgress() ?? null);
        session = runtime.createRunSession({ run, companyId: store.getCompany().id, role, tools: specs.map(s => s.name),
          oneShot: false, ephemeral: false, freshSession: true, abortSignal: active, assertLive: () => checkAttempt(store, run) });
        const result = await session.execute({
          system: "你是派司前台。只处理本阶段给你的原话，不操作本机，不外发；未获工具成功回执不得声称创建、修改或确认成功。不能借任务派遣执行本机动作；不明确则询问。",
          prompt: priorConfirmed ? `固定前步结果：本机操作已确认并经复核。用户本阶段原话：\n${text}` : text, tools: specs, onDelta() {},
          async invoke(ctx, name, args) {
            if (!piosTools.has(name)) throw new RuntimeError("tool_denied", "denied");
            const writes = name === "pi.standing.route" || (name === "pi.reminder.manage" && !["list", "deliveries", "policy_get"].includes(String(args.action)));
            if (writes && writing) throw new RuntimeError("voice_step_once", "denied");
            if (writes) writing = true;
            const reply = await gateway.invoke(ctx, name, args);
            if (writes && reply.value && typeof reply.value === "object" && "ok" in reply.value && reply.value.ok === true) confirmedPios = true;
            return reply;
          },
        });
        if (gateway.conclude().type !== "finish") throw new RuntimeError("voice_step_disposition", "denied");
        answer = result.text;
        return confirmedPios || (!writing && !/任务|提醒/u.test(text) && Boolean(answer.trim()));
      },
    });
    checkAttempt(store, run);
    answer = answer || (result.effect === "confirmed" ? "已完成并复核本机操作。" : "已处理本次语音指令。");
    store.finishVoiceRun(run.id, run.attempt, message.id, answer);
    publish(answer); mode.settled(run);
  } catch (error) {
    const why: VoiceModeReason = error instanceof VoiceModeFailure ? error.reason : signal.aborted ? "user_stopped" : "need_user";
    const hadEffect = confirmedPios || (error instanceof VoiceModeFailure && (error.completed > 0 || error.effect !== "none"));
    const status = why === "unknown_effect" ? "无法确认电脑是否收到最后一个动作。请先核对，不要重试。"
      : `${hadEffect ? "前面的步骤已有结果；" : ""}剩余步骤未继续。${why === "need_user" ? "请确认接下来要做什么。" : ""}`;
    if (signal.aborted) { if (hadEffect) publish(status); throw error; }
    checkAttempt(store, run);
    const response = answer ? `${answer}\n${status}` : status;
    store.finishVoiceRun(run.id, run.attempt, message.id, response);
    report({ effect: error instanceof VoiceModeFailure ? error.effect : "none" });
    publish(response); mode.settled(run, why);
  }
}

export { voicePicks } from "./voice-mode-runner.ts";
