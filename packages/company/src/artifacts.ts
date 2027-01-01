import type {
  ArtifactCheck, ArtifactId, ArtifactInput, ArtifactSummary, MissionId, RunId, VerifyInput,
} from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import {
  all, change, CompanyError, denyUnless, digest, emit, find, id, input, json, now, one, requireThat, str, write, type Ledger,
} from "./ledger.ts";
import { activeMission, artifactRow, company, run, task } from "./records.ts";
import { shape, text } from "./validate.ts";

export function metadata(l: Ledger, artifactId: ArtifactId) {
  return artifactRow(one(l, "SELECT * FROM artifacts WHERE id=?", artifactId));
}
function tip(l: Ledger, artifactId: ArtifactId) {
  const info = metadata(l, artifactId);
  requireThat(!find(l, "SELECT 1 FROM artifacts WHERE parent_artifact_id=?", info.id), "A newer version exists");
  return info;
}

function store(l: Ledger, runId: RunId, parentId: ArtifactId | null, data: ArtifactInput) {
  shape(data, ["title", "kind", "mediaType", "content"]);
  input(data.kind === "draft" || data.kind === "deliverable");
  const title = text(data.title, 240);
  const mediaType = text(data.mediaType, 160);
  input(/^[\w.+-]+\/[\w.+-]+(?:;[ \t]*charset=[\w-]+)?$/i.test(mediaType), "Invalid media type");
  input(typeof data.content === "string" || data.content instanceof Uint8Array);
  const bytes = typeof data.content === "string" ? Buffer.from(data.content, "utf8") : Buffer.from(data.content);
  input(bytes.byteLength > 0, "Empty artifact");
  const hash = digest(bytes);
  const artifactId = id<"artifact">();
  let undo: (() => void) | undefined;
  try {
    return write(l, () => {
      const actor = currentRun(l, runId);
      denyUnless(actor.root && actor.run.target.kind !== "chat", "Project execution required");
      const rootId = actor.root.id;
      const taskId = actor.task?.id ?? null;
      const parent = parentId === null ? null : tip(l, parentId);
      if (parent) {
        denyUnless(parent.missionId === rootId && parent.taskId === taskId, "Cannot revise another assignment");
        requireThat(parent.kind === "deliverable" && data.kind === "deliverable", "Only deliveries have revision chains");
        exportArtifact(l, parent.id); // never extend a damaged chain silently
      }
      const logicalId = parent?.logicalId ?? id<"asset">();
      const version = (parent?.version ?? 0) + 1;
      // File first, commit last. If the transaction (including COMMIT) fails, remove only our new inode.
      const file = l.storage.put(artifactId, bytes);
      undo = file.rollback;
      change(l, `INSERT INTO artifacts(id,mission_id,task_id,run_id,logical_id,version,parent_artifact_id,title,kind,
        media_type,content_hash,size_bytes,storage_rel_path,checks_json,verification_level,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'[]','unverified',?)`,
      artifactId, rootId, taskId, runId, logicalId, version, parentId, title, data.kind, mediaType, hash,
      bytes.byteLength, file.relative, now(l));
      emit(l, "artifact", artifactId, version, parent ? "artifact.revised" : "artifact.submitted",
        parent ? "新版已保存" : "文件已保存", rootId, { logicalId, parentId, runId });
      return metadata(l, artifactId);
    });
  } catch (error) {
    undo?.();
    throw error;
  }
}

export function submitArtifact(l: Ledger, runId: RunId, data: ArtifactInput) {
  return store(l, runId, null, data);
}
export function reviseDeliverable(l: Ledger, runId: RunId, parentId: ArtifactId, data: ArtifactInput) {
  input(typeof parentId === "string" && parentId.length > 0);
  return store(l, runId, parentId, data);
}

export function exportArtifact(l: Ledger, artifactId: ArtifactId): Uint8Array {
  const row = one(l, "SELECT * FROM artifacts WHERE id=?", artifactId);
  const info = artifactRow(row);
  try {
    return l.storage.read(info.id, str(row, "storage_rel_path"), info.sizeBytes, info.contentHash);
  } catch {
    throw new CompanyError("integrity_error", "Cannot verify stored artifact");
  }
}

export type ArtifactSegment = Readonly<{
  id: ArtifactId; version: number; title: string; mediaType: string; contentHash: string; sizeBytes: number;
  binary: boolean; offsetBytes: number; nextOffsetBytes: number; hasMore: boolean; content: string;
}>;

function isTextArtifact(mediaType: string) {
  return /^(?:text\/|application\/json)/i.test(mediaType);
}

function alignedStart(bytes: Uint8Array, offset: number) {
  let start = Math.min(offset, bytes.byteLength);
  while (start < bytes.byteLength && (bytes[start]! & 0xc0) === 0x80) start += 1;
  return start;
}

function alignedEnd(bytes: Uint8Array, start: number, offset: number) {
  let end = Math.min(bytes.byteLength, start + offset);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  while (end > start) {
    try {
      decoder.decode(bytes.subarray(start, end), { stream: false });
      return end;
    } catch { end -= 1; }
  }
  return start;
}

function isAuthorizedArtifactReader(l: Ledger, actor: ReturnType<typeof currentRun>, info: ArtifactSummary): boolean {
  if (actor.root?.id !== info.missionId || actor.run.target.kind === "chat") return false;
  const source = info.taskId ? task(l, info.taskId) : null;
  const author = run(l, info.runId);
  return author.roleId === actor.owner.id ||
    (actor.owner.kind === "executive" && actor.run.target.kind === "mission") ||
    (actor.owner.kind === "head" && !!actor.task && !!source &&
      (source.parentTaskId === actor.task.id || source.id === actor.task.id)) ||
    (actor.owner.kind === "specialist" && actor.task?.depth === 2 && source?.depth === 2 &&
      actor.task.parentTaskId === source.parentTaskId && actor.owner.departmentId === source.departmentId);
}

export function canReadArtifact(l: Ledger, actorRunId: RunId, artifactId: ArtifactId): boolean {
  try {
    const info = metadata(l, artifactId);
    const actor = currentRun(l, actorRunId);
    return isAuthorizedArtifactReader(l, actor, info);
  } catch (error) {
    if (error instanceof CompanyError && ["not_found", "conflict", "denied", "bad_request"].includes(error.code)) return false;
    throw error;
  }
}

export function readArtifactSegment(l: Ledger, actorRunId: RunId, artifactId: ArtifactId,
  offsetBytes = 0, maxBytes = 16_384): ArtifactSegment {
  input(Number.isSafeInteger(offsetBytes) && offsetBytes >= 0, "Invalid artifact offset");
  input(Number.isSafeInteger(maxBytes) && maxBytes >= 256 && maxBytes <= 65_536, "Invalid artifact page size");
  const info = metadata(l, artifactId);
  const actor = currentRun(l, actorRunId);
  denyUnless(isAuthorizedArtifactReader(l, actor, info), "Artifact outside scope");
  const bytes = exportArtifact(l, info.id);
  if (!isTextArtifact(info.mediaType)) {
    return { id: info.id, version: info.version, title: info.title, mediaType: info.mediaType,
      contentHash: info.contentHash, sizeBytes: info.sizeBytes, binary: true, offsetBytes: 0,
      nextOffsetBytes: 0, hasMore: false, content: "" };
  }
  const start = alignedStart(bytes, offsetBytes);
  const end = alignedEnd(bytes, start, maxBytes);
  const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start, end));
  return { id: info.id, version: info.version, title: info.title, mediaType: info.mediaType,
    contentHash: info.contentHash, sizeBytes: info.sizeBytes, binary: false, offsetBytes: start,
    nextOffsetBytes: end, hasMore: end < bytes.byteLength, content };
}

/** Verification adds evidence, never rewrites content. Only the service computes a deterministic check. */
function evidence(l: Ledger, info: ArtifactSummary, request: VerifyInput): ArtifactCheck {
  const level = request.level;
  const at = now(l);
  if (level === "checked") {
    shape(request, ["level"]);
    requireThat(info.verificationLevel === "unverified", "Already checked");
    return { level, actor: "system", reviewerRunId: null, note: "SHA-256 与字节数一致", at };
  }
  requireThat(info.verificationLevel === "checked" || info.verificationLevel === "peer_reviewed", "Check the file first");
  const note = text(request.note);
  if (level === "owner_accepted") {
    shape(request, ["level", "note"]);
    return { level, actor: company(l).ownerPrincipal, reviewerRunId: null, note, at };
  }
  input(level === "peer_reviewed");
  shape(request, ["level", "note", "reviewerRunId"]);
  requireThat(info.verificationLevel === "checked", "Already reviewed");
  const reviewer = currentRun(l, request.reviewerRunId);
  const author = run(l, info.runId);
  denyUnless(reviewer.root?.id === info.missionId && author.roleId !== reviewer.owner.id &&
    reviewer.run.target.kind !== "chat", "Independent reviewer on the same project required");
  const source = info.taskId && task(l, info.taskId);
  denyUnless(source && (source.depth === 1 ? reviewer.run.target.kind === "mission" :
    reviewer.task && (reviewer.task.id === source.parentTaskId || reviewer.task.parentTaskId === source.parentTaskId)),
  "Review outside the assigned branch");
  return { level, actor: reviewer.owner.id, reviewerRunId: reviewer.run.id, note, at };
}

export function verifyArtifact(l: Ledger, artifactId: ArtifactId, request: VerifyInput) {
  const info = tip(l, artifactId);
  const author = run(l, info.runId);
  requireThat(author.missionEpoch !== null && (author.state === "running" || author.state === "succeeded"),
    "Attempt no longer eligible");
  const source = info.taskId ? task(l, info.taskId) : null;
  let epoch = author.missionEpoch;
  // A pause fences actions, not immutable work already handed in for review. Only a currently
  // running direct superior can attest that exact, still-pending submission in a new epoch.
  if (request.level === "peer_reviewed" && author.state === "succeeded" && source?.depth === 2 &&
      source.state === "review" && source.resultArtifactId === info.id && info.kind === "deliverable") {
    const reviewer = currentRun(l, request.reviewerRunId);
    if (reviewer.task?.id === source.parentTaskId && reviewer.root?.id === info.missionId)
      epoch = reviewer.root.epoch;
  }
  const root = activeMission(l, info.missionId, epoch);
  requireThat((source?.rev ?? root.rev) === author.targetRev, "Target changed");
  const check = evidence(l, info, request);
  exportArtifact(l, info.id);
  change(l, "UPDATE artifacts SET checks_json=?,verification_level=? WHERE id=? AND verification_level=?",
    json([...info.checks, check]), check.level, artifactId, info.verificationLevel);
  emit(l, "artifact", info.id, info.version, "artifact.verified", "已追加核验记录", root.id, { level: check.level });
  return metadata(l, info.id);
}

export function checkedResult(l: Ledger, missionId: MissionId, artifactId: ArtifactId,
  checkScope?: (info: ArtifactSummary) => void) {
  const info = tip(l, artifactId);
  requireThat(info.missionId === missionId && info.verificationLevel !== "unverified", "No verified result");
  checkScope?.(info);
  exportArtifact(l, info.id);
  return info;
}

type DeliveryScope = Readonly<{
  missionId: MissionId; runId: RunId; passedResults: readonly ArtifactId[]; ownerAcceptanceRequired?: boolean;
}>;

export function requireDeliveryResult(l: Ledger, scope: DeliveryScope, resultId: ArtifactId) {
  input(typeof resultId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(resultId), "Invalid artifact id");
  return checkedResult(l, scope.missionId, resultId, info => {
    requireThat(info.kind === "deliverable", "A draft is not a final result");
    if (scope.ownerAcceptanceRequired) {
      requireThat(info.runId === scope.runId && info.verificationLevel === "owner_accepted",
        "Direct delivery needs owner acceptance");
    } else {
      requireThat(info.runId === scope.runId || scope.passedResults.includes(info.id),
        "Use a result from this attempt or a passed direct child");
    }
  });
}

/** Use the same validation for the proposed ID and every suggested alternative; never expose foreign IDs or contents. */
export function inspectDeliveryResult(l: Ledger, scope: DeliveryScope, result: unknown) {
  const usable = (id: ArtifactId) => {
    try { requireDeliveryResult(l, scope, id); return true; }
    catch (error) {
      if (error instanceof CompanyError && ["bad_request", "not_found", "conflict", "integrity_error"].includes(error.code)) return false;
      throw error;
    }
  };
  if (typeof result === "string" && usable(result as ArtifactId)) return { ok: true as const, result: result as ArtifactId };
  const own = all(l, `SELECT id FROM artifacts WHERE mission_id=? AND run_id=? AND kind='deliverable'
    AND verification_level!='unverified' ORDER BY rowid DESC`, scope.missionId, scope.runId);
  const availableResultArtifactIds: ArtifactId[] = [];
  for (const id of new Set([...scope.passedResults, ...own.map(row => str<ArtifactId>(row, "id"))])) {
    if (id !== result && usable(id)) availableResultArtifactIds.push(id);
    if (availableResultArtifactIds.length === 24) break;
  }
  return { ok: false as const, reason: "invalid_result_artifact_id" as const, availableResultArtifactIds };
}
