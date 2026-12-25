import {
  isCliKind,
  type InTurnMessageReceipt, type ModelPick, type Run, type RunControlAction, type RunId, type RunTextControlInput,
} from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";

export type RunControlMode = "steer" | "followUp";

export interface RunControlTarget {
  readonly runId: RunId;
  readonly mode: RunControlMode;
}

export type RunTextControlExtra = Omit<RunTextControlInput, "runId" | "text">;

export interface RunControlHintCopy {
  readonly hint: string;
  readonly steerTitle: string;
  readonly followUpTitle: string;
}

export function formatRunControlActionToast(
  action: RunControlAction,
  fallbackMode: RunControlMode = "steer",
): string {
  switch (action) {
    case "steered":
      return "已插话，派司会在下一步按新要求调整";
    case "followed_up":
      return "已加入本轮末尾，当前步骤完成后会紧接着处理";
    case "restarted":
      return "当前通道不支持中途插入，已停下上一条回复并按新要求重新回答";
    case "queued":
      return "已加入排队，等当前这条回复完成后会自动接着处理";
    case "submitted":
      return "上一条刚回复完，已把这条消息直接发给派司";
    case "aborted":
      return "已发送停止指令";
    case "idle":
      return "当前没有正在运行的回复";
    default:
      return fallbackMode === "followUp"
        ? "已加入排队，等当前这条回复完成后会自动接着处理"
        : "已插话，派司会在下一步按新要求调整";
  }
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
