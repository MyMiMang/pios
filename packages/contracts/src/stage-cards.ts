import type { MessageId, MissionId, RoleId, RunId, SegmentId, UtcMillis } from "./organization.ts";

export type StageCardKind = "comparison" | "chart" | "interactive" | "prototype";
export type StageCardTone = "neutral" | "good" | "warn" | "bad" | "accent";
export type StageComparisonColumn = Readonly<{
  key: string; label: string; align?: "left" | "center" | "right"; emphasis?: boolean;
}>;
export type StageComparisonCell = Readonly<{ text: string; note?: string; tone?: StageCardTone; sortValue?: number }>;
export type StageComparisonRow = Readonly<{
  id: string; label: string; group?: string; cells: Readonly<Record<string, StageComparisonCell | string>>;
}>;
export type StageComparisonSpec = Readonly<{
  columns: readonly StageComparisonColumn[]; rows: readonly StageComparisonRow[]; recommendedColumn?: string; verdict?: string;
}>;
export type StageChartType = "bar" | "line" | "donut" | "metric";
export type StageChartSeries = Readonly<{
  id: string; label: string; unit?: string; tone?: StageCardTone; values: readonly (number | null)[];
}>;
export type StageChartMetricItem = Readonly<{ label: string; value: string; delta?: string; tone?: StageCardTone; note?: string }>;
export type StageChartSpec = Readonly<{
  chartType: StageChartType; categories?: readonly string[]; series?: readonly StageChartSeries[];
  metrics?: readonly StageChartMetricItem[]; unit?: string; orientation?: "vertical" | "horizontal"; note?: string;
}>;
export type StageInteractiveControl = Readonly<
  { id: string; label: string; description?: string } & (
    | { kind: "toggle"; defaultValue: boolean }
    | { kind: "segment"; options: readonly Readonly<{ value: string; label: string }>[]; defaultValue: string }
    | { kind: "slider"; min: number; max: number; step?: number; unit?: string; defaultValue: number }
    | { kind: "number"; min?: number; max?: number; step?: number; unit?: string; defaultValue: number }
    | { kind: "checklist"; items: readonly Readonly<{ id: string; label: string; note?: string; checked?: boolean }>[] }
  )
>;
export type StageInteractiveOutput = Readonly<{
  id: string; label: string; formula?: string; unit?: string; precision?: number; tone?: StageCardTone; staticValue?: string; note?: string;
}>;
export type StageInteractiveSpec = Readonly<{
  summary?: string; controls: readonly StageInteractiveControl[]; outputs?: readonly StageInteractiveOutput[]; submitLabel?: string;
}>;
export type StagePrototypeViewport = "auto" | "mobile" | "desktop";
export type StagePrototypeSpec = Readonly<{ html: string; css?: string; js?: string; viewport?: StagePrototypeViewport; summary?: string }>;
export type StageCardPayload = Readonly<
  | { kind: "comparison"; spec: StageComparisonSpec }
  | { kind: "chart"; spec: StageChartSpec }
  | { kind: "interactive"; spec: StageInteractiveSpec }
  | { kind: "prototype"; spec: StagePrototypeSpec }
>;
export type StageCard = StageCardPayload & Readonly<{
  id: string; title: string; subtitle?: string; segmentId: SegmentId | null; missionId: MissionId | null;
  messageId: MessageId | null; roleId: RoleId; roleTitle: string; revision: number; createdAt: UtcMillis;
  updatedAt: UtcMillis; focus: boolean; ephemeral?: boolean;
}>;
export type StageCardSandboxView = Readonly<{ cardId: string; revision: number; url: string; expiresAt: UtcMillis }>;
export type StageCardCommand = Readonly<
  | { kind: "stage.cards.list"; segmentId?: SegmentId; missionId?: MissionId; limit?: number }
  | { kind: "stage.cards.remove"; cardId: string }
  | { kind: "stage.card.sandbox"; cardId: string; theme?: "dark" | "light" }
>;
export type StageCardReplies = {
  "stage.cards.list": readonly StageCard[];
  "stage.cards.remove": Readonly<{ removed: boolean; cardId: string }>;
  "stage.card.sandbox": StageCardSandboxView;
};
export type StageCardFrame = Readonly<{
  seq: number; kind: "stage.card"; card: StageCard; runId: RunId | null; attempt: number;
  missionId: MissionId | null; messageId: MessageId | null; segmentId: SegmentId | null; text: "";
}>;

export function isStageCardCommandName(name: string): boolean {
  return /^stage\.(?:cards?|card)(?:\.|__)/i.test(name.normalize("NFKC").replaceAll("__", "."));
}
