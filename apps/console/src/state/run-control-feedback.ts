import {
  isCliKind,
  type InTurnMessageReceipt, type ModelPick, type Run, type RunId,
} from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";

export {
  dispatchRunTextControl, formatRunControlActionToast,
  type RunControlMode, type RunControlTarget, type RunTextControlExtra,
} from "./run-control-toast.ts";

export interface RunControlHintCopy {
  readonly hint: string;
  readonly steerTitle: string;
  readonly followUpTitle: string;
}

export function resolveActiveRunIsCli(params: {
  readonly activeRunId: RunId | null;
  readonly running: readonly Run[];
  readonly fallbackRoute?: ModelPick | null | undefined;
  readonly channels?: readonly Pick<ChannelOption, "id" | "kind">[] | undefined;
}): boolean {
  const activeRun = params.activeRunId
    ? params.running.find(r => r.id === params.activeRunId)
    : undefined;
  const channelId = activeRun?.modelSnapshot.provider ?? params.fallbackRoute?.provider;
  if (!channelId) return false;
  const matched = params.channels?.find(c => c.id === channelId);
  return isCliKind(matched?.kind ?? channelId);
}

export function resolveRunControlHint(isCli: boolean): RunControlHintCopy {
  return isCli
    ? {
        hint: "回复中：当前通道不支持中途插入；点「插话」会停下本轮按新要求重答，点「排队」会等本轮完成。",
        steerTitle: "当前通道不支持中途插入，点击后会停下本轮并按新要求重新回答",
        followUpTitle: "加入排队，等当前这条回复完成后自动接着处理",
      }
    : {
        hint: "回复中：回车可插话调整，或点「排队」等本轮完成。",
        steerTitle: "在当前回复中立即插话调整",
        followUpTitle: "加入本轮末尾，当前步骤完成后紧接着处理",
      };
}

export function formatInTurnModeLabel(mode: InTurnMessageReceipt["mode"]): string {
  return mode === "follow_up" ? "本轮追加" : "已插话";
}
