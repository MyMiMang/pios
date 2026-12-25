import type { MissionId, SegmentId, StageCard, StageCardSandboxView } from "@pios/contracts";
import type { CallBusinessFn } from "./host-tools-admin.ts";

export interface StageCardsListQuery {
  readonly segmentId?: SegmentId | undefined;
  readonly missionId?: MissionId | undefined;
  readonly limit?: number | undefined;
}

export interface StageCardsTransport {
  list(query?: StageCardsListQuery): Promise<readonly StageCard[]>;
  remove(cardId: string): Promise<Readonly<{ removed: boolean; cardId: string }>>;
  sandbox(cardId: string, theme?: "dark" | "light"): Promise<StageCardSandboxView>;
}

export function createHostStageCards(callBusiness: CallBusinessFn): StageCardsTransport {
  return {
    list: (query?: StageCardsListQuery) => callBusiness({
      kind: "stage.cards.list",
      ...(query?.segmentId !== undefined ? { segmentId: query.segmentId } : {}),
      ...(query?.missionId !== undefined ? { missionId: query.missionId } : {}),
      ...(query?.limit !== undefined ? { limit: query.limit } : {}),
    }),
    remove: (cardId: string) => callBusiness({ kind: "stage.cards.remove", cardId }),
    sandbox: (cardId: string, theme?: "dark" | "light") => callBusiness({
      kind: "stage.card.sandbox",
      cardId,
      ...(theme !== undefined ? { theme } : {}),
    }),
  };
}
