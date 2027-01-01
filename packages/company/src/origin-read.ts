import type { MissionId, RunId } from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { resolveOwnerSourceMessage } from "./inbox.ts";
import { all, CompanyError, decode, denyUnless, digest, emit, find, input, type Ledger } from "./ledger.ts";
import { messageRow } from "./records.ts";
import { shape } from "./validate.ts";

export type MissionOriginReadInput = Readonly<{
  target?: "source" | "supplement";
  supplementCursor?: number;
  offsetChars?: number;
  maxChars?: number;
}>;

export type MissionOriginSegment = Readonly<{
  target: "source" | "supplement";
  supplementCursor: number | null;
  totalChars: number;
  offsetChars: number;
  nextOffsetChars: number;
  hasMore: boolean;
  content: string;
  contentHash: string;
}>;

export type MissionOriginReadCursors = Readonly<{
  source: number;
  supplements: Readonly<Record<string, number>>;
}>;

const DEFAULT_MAX_CHARS = 8_000;
const MIN_MAX_CHARS = 256;
const MAX_MAX_CHARS = 24_000;

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

function safeSliceUtf16(fullText: string, offsetChars: number, maxChars: number) {
  const totalChars = fullText.length;
  let start = Math.min(offsetChars, totalChars);
  if (start > 0 && start < totalChars && isLowSurrogate(fullText.charCodeAt(start)) && isHighSurrogate(fullText.charCodeAt(start - 1))) {
    start += 1;
  }
  let end = Math.min(totalChars, start + maxChars);
  if (end > start && end < totalChars && isHighSurrogate(fullText.charCodeAt(end - 1)) && isLowSurrogate(fullText.charCodeAt(end))) {
    end -= 1;
  }
  return { start, end, content: fullText.slice(start, end) };
}

/** Strict project-bound read-only pager for owner source message or mission supplements; never accepts arbitrary messageId. */
export function readMissionOriginSegment(
  l: Ledger,
  actorRunId: RunId,
  rawInput: MissionOriginReadInput = {},
): MissionOriginSegment {
  shape(rawInput, ["target", "supplementCursor", "offsetChars", "maxChars"]);
  const target = rawInput.target ?? "source";
  input(target === "source" || target === "supplement", "Invalid origin read target");
  const offsetChars = rawInput.offsetChars ?? 0;
  const maxChars = rawInput.maxChars ?? DEFAULT_MAX_CHARS;
  input(Number.isSafeInteger(offsetChars) && offsetChars >= 0, "Invalid origin offsetChars");
  input(Number.isSafeInteger(maxChars) && maxChars >= MIN_MAX_CHARS && maxChars <= MAX_MAX_CHARS, "Invalid origin maxChars");
  const supplementCursor = rawInput.supplementCursor;
  if (target === "source") {
    input(supplementCursor === undefined, "supplementCursor is only valid for supplement target");
  } else {
    input(typeof supplementCursor === "number" && Number.isSafeInteger(supplementCursor) && supplementCursor > 0,
      "Invalid supplementCursor");
  }

  const actor = currentRun(l, actorRunId);
  const authorized = Boolean(actor.root) && (
    (actor.run.target.kind === "mission" && actor.owner.kind === "executive") ||
    (actor.run.target.kind === "task" && actor.owner.kind === "head" && actor.task?.depth === 1)
  );
  denyUnless(authorized, "Project executive or department head required");
  const root = actor.root!;

  let fullText: string;
  if (target === "source") {
    fullText = resolveOwnerSourceMessage(l, root.sourceMessageId).content;
  } else {
    const row = find(l, `SELECT m.*, c.lane FROM events e
      JOIN inbox_messages m ON m.id=e.entity_id
      LEFT JOIN chat_lanes c ON c.message_id=m.id
      WHERE e.seq=? AND e.kind='mission.supplement' AND e.entity_type='message'
        AND e.mission_id=? AND m.target_mission_id=e.mission_id AND m.target_epoch=?
        AND json_extract(e.payload_json,'$.revision')=?`,
    supplementCursor!, root.id, root.epoch, root.rev);
    if (!row) throw new CompanyError("not_found", "Project supplement not found");
    fullText = messageRow(row).content;
  }

  const { start, end, content } = safeSliceUtf16(fullText, offsetChars, maxChars);
  const totalChars = fullText.length;
  const contentHash = digest(fullText);
  emit(l, "run", actor.run.id, actor.run.attempt, "mission.origin_read", "已分段读取项目原件", root.id, {
    target,
    ...(target === "supplement" ? { supplementCursor: supplementCursor! } : {}),
    offsetChars: start,
    nextOffsetChars: end,
    totalChars,
    complete: end >= totalChars,
  });
  return {
    target,
    supplementCursor: target === "supplement" ? supplementCursor! : null,
    totalChars,
    offsetChars: start,
    nextOffsetChars: end,
    hasMore: end < totalChars,
    content,
    contentHash,
  };
}

export function missionOriginReadCursors(
  l: Ledger,
  missionId: MissionId,
  epoch: number,
  targetKind: "mission" | "task",
  targetId: string,
  targetRev: number,
): MissionOriginReadCursors {
  input(targetKind === "mission" || targetKind === "task", "Invalid target kind");
  input(Number.isSafeInteger(epoch) && epoch >= 1, "Invalid mission epoch");
  input(Number.isSafeInteger(targetRev) && targetRev >= 1, "Invalid target rev");
  const rows = all(l, `SELECT e.payload_json FROM events e
    JOIN runs r ON r.id=e.entity_id
    WHERE e.kind='mission.origin_read' AND e.entity_type='run'
      AND e.mission_id=? AND r.mission_epoch=? AND r.target_kind=? AND r.target_id=? AND r.target_rev=?
      AND r.state!='cancelled'
    ORDER BY e.seq`, missionId, epoch, targetKind, targetId, targetRev);
  let source = 0;
  const supplements: Record<string, number> = {};
  for (const row of rows) {
    const payload = decode<Record<string, unknown>>(row, "payload_json");
    const nextOffset = typeof payload.nextOffsetChars === "number" && Number.isSafeInteger(payload.nextOffsetChars) && payload.nextOffsetChars >= 0
      ? payload.nextOffsetChars : 0;
    if (payload.target === "source") {
      if (nextOffset > source) source = nextOffset;
    } else if (payload.target === "supplement" && typeof payload.supplementCursor === "number" && Number.isSafeInteger(payload.supplementCursor)) {
      const key = String(payload.supplementCursor);
      if (nextOffset > (supplements[key] ?? 0)) supplements[key] = nextOffset;
    }
  }
  return { source, supplements };
}
