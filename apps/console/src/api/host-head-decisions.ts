import type { HeadDecisionOutcome, HeadDecisionRecord, MissionId } from "@pios/contracts";
import type { CallBusinessFn } from "./host-tools-admin.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import type { ConsoleProjection } from "./types.ts";

export interface RespondHeadDecisionInput {
  readonly id: string;
  readonly expectedEpoch: number;
  readonly targetRev: number;
  readonly action: HeadDecisionOutcome | "defer";
  readonly optionId?: string | undefined;
  readonly answer?: string | undefined;
}

export interface RespondHeadDecisionResult {
  readonly decision: HeadDecisionRecord;
  readonly missionCancelled?: boolean | undefined;
  readonly projection: ConsoleProjection;
}

export interface HeadDecisionsTransport {
  list(): Promise<readonly HeadDecisionRecord[]>;
  respond(input: RespondHeadDecisionInput): Promise<RespondHeadDecisionResult>;
}

export function createHostHeadDecisions(deps: {
  readonly callBusiness: CallBusinessFn;
  readonly syncAll: () => Promise<ConsoleProjection>;
  readonly buildProjection: () => ConsoleProjection;
}): HeadDecisionsTransport {
  return {
    async list() {
      const res = await deps.callBusiness({ kind: "head.decision.list" }, "head_decision");
      return res.decisions;
    },
    async respond(input) {
      const res = await deps.callBusiness(
        {
          kind: "head.decision.respond",
          id: input.id,
          expectedEpoch: input.expectedEpoch,
          targetRev: input.targetRev,
          action: input.action,
          ...(input.optionId !== undefined ? { optionId: input.optionId } : {}),
          ...(input.answer !== undefined ? { answer: input.answer } : {}),
        },
        "head_decision",
      );
      const projection = input.action === "defer" ? deps.buildProjection() : await deps.syncAll();
      return { ...res, projection };
    },
  };
}

export function createDemoHeadDecisions(deps: {
  readonly get: () => ConsoleProjection;
  readonly set: (next: ConsoleProjection) => void;
}): HeadDecisionsTransport {
  return {
    async list() {
      return [...(deps.get().snapshot.pendingHeadDecisions ?? [])];
    },
    async respond(input) {
      const state = deps.get();
      const list = state.snapshot.pendingHeadDecisions ?? [];
      const target = list.find(d => d.id === input.id);
      if (!target || target.state !== "pending" || target.missionEpoch !== input.expectedEpoch || target.targetRev !== input.targetRev) {
        throw new ConsoleApiError("conflict", "head_decision", undefined, "这张决策卡已处理或项目状态已变更，请刷新后查看最新进度。");
      }
      if (input.action === "defer") {
        return { decision: target, projection: state };
      }
      const cleanAnswer = input.answer?.trim() || null;
      if (input.action === "proceed" && !input.optionId && !cleanAnswer) {
        throw new ConsoleApiError("bad_request", "head_decision", undefined, "请选择方案或填写答复");
      }
      const cancelled = input.action === "cancel_mission";
      const resolved: HeadDecisionRecord = {
        ...target,
        state: cancelled ? "cancelled" : "answered",
        outcome: input.action,
        selectedOptionId: input.optionId ?? null,
        ownerAnswer: cleanAnswer,
        resolvedAt: Date.now(),
      };
      const nextPending = list.filter(d => d.id !== target.id);
      const nextMissions = cancelled
        ? state.snapshot.missions.map(m =>
          m.id === target.missionId ? { ...m, controlState: "cancelled" as const, epoch: m.epoch + 1 } : m)
        : state.snapshot.missions;
      const next: ConsoleProjection = {
        ...state,
        snapshot: {
          ...state.snapshot,
          missions: nextMissions,
          pendingHeadDecisions: nextPending,
        },
      };
      deps.set(next);
      return { decision: resolved, ...(cancelled ? { missionCancelled: true } : {}), projection: next };
    },
  };
}

export function selectTopicHeadDecisions(
  data: Pick<ConsoleProjection, "snapshot" | "chat">,
): readonly HeadDecisionRecord[] {
  const pending = (data.snapshot.pendingHeadDecisions ?? []).filter(d => d.state === "pending");
  if (pending.length === 0) return [];
  const chatMissionIds = new Set(
    data.chat.map(item => item.missionId).filter((id): id is MissionId => Boolean(id)),
  );
  const segmentMsgIds = new Set(data.snapshot.messages.map(m => m.id));
  const missionById = new Map(data.snapshot.missions.map(m => [m.id, m]));
  return pending.filter(d => {
    if (chatMissionIds.has(d.missionId)) return true;
    const mission = missionById.get(d.missionId);
    return Boolean(mission && segmentMsgIds.has(mission.sourceMessageId));
  });
}
