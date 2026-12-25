import type {
  ArtifactId, ImportedFileRef, RunControlAction, RunControlResult, RunId, RunTextControlInput,
} from "@pios/contracts";
import { ConsoleApiError } from "../api/ipc-errors.ts";
import type { PiExtrasTransport } from "../api/pi-extras-types.ts";

export type RunControlMode = "steer" | "followUp";

export interface RunControlTarget {
  readonly runId: RunId;
  readonly mode: RunControlMode;
}

export type RunTextControlExtra = Omit<RunTextControlInput, "runId" | "text">;

export async function dispatchRunTextControl(
  pi: PiExtrasTransport | undefined,
  runControl: RunControlTarget,
  text: string,
  clientId: string,
  artifactIds?: readonly ArtifactId[],
  importedFiles?: readonly ImportedFileRef[],
): Promise<RunControlResult> {
  if (!pi) throw new ConsoleApiError("unavailable", "run_control");
  const extra: RunTextControlExtra = {
    clientId,
    ...(artifactIds?.length ? { attachments: artifactIds } : {}),
    ...(importedFiles?.length ? { importedFiles } : {}),
  };
  return runControl.mode === "steer"
    ? pi.steerRun(runControl.runId, text, extra)
    : pi.followUpRun(runControl.runId, text, extra);
}

const ACTION_TOAST: Readonly<Record<RunControlAction, string>> = {
  steered: "已插话，派司会在下一步按新要求调整",
  followed_up: "已加入本轮末尾，当前步骤完成后会紧接着处理",
  restarted: "当前通道不支持中途插入，已停下上一条回复并按新要求重新回答",
  queued: "已加入排队，等当前这条回复完成后会自动接着处理",
  submitted: "上一条刚回复完，已把这条消息直接发给派司",
  aborted: "已发送停止指令",
  idle: "当前没有正在运行的回复",
};

export function formatRunControlActionToast(
  action: RunControlAction,
  fallbackMode: RunControlMode = "steer",
): string {
  return ACTION_TOAST[action] ?? ACTION_TOAST[fallbackMode === "followUp" ? "queued" : "steered"];
}

export function formatSendErrorToast(
  errMsg: string,
  restored: boolean,
  isApiError: boolean,
  dropMissionRetry = false,
): string {
  if (restored) {
    const suffix = "已为你保留原话和附件，可直接重试";
    return dropMissionRetry || isApiError ? `${errMsg} ${suffix}` : `发送失败，${suffix}`;
  }
  if (dropMissionRetry) return `${errMsg} 可在失败消息处点「放回输入框」修改后重发`;
  const suffix = "可在失败消息处点「重试」或「放回输入框」";
  return isApiError ? `${errMsg} ${suffix}` : `发送失败，${suffix}`;
}
