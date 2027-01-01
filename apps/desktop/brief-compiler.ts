import { createHash } from "node:crypto";
import { resolveContextBudget, type ChannelKind } from "../../packages/contracts/src/index.ts";
import { AGY_MAX_CHARS, RuntimeError, toolSchemaChars, wireName, type PriorDialogTurn, type ToolDefinition } from "../../packages/runtime/src/index.ts";

export type OriginReadCursors = Readonly<{ source: number; supplements: Readonly<Record<string, number>> }>;
export type BriefCapabilities = Readonly<{
  canReadOrigin?: boolean;
  canReadArtifact?: (artifactId: string) => boolean;
  canReadAttachment?: boolean;
  originReadCursors?: OriginReadCursors;
}>;
export type CompileBriefInput = Readonly<{
  system: string;
  payload: Readonly<Record<string, unknown>>;
  channelKind?: ChannelKind;
  model?: string;
  contextWindowTokens?: number;
  tools?: readonly ToolDefinition[];
  imagesCount?: number;
  priorTurns?: readonly PriorDialogTurn[];
  capabilities?: BriefCapabilities;
}>;
type BudgetStats = Readonly<{
  appliedTiers: readonly (6 | 5 | 4)[];
  chars: number; tokens: number;
  hardChars: number; hardTokens: number; softChars: number; softTokens: number;
}>;
export type CompileBriefResult = Readonly<
  | ({ status: "fit"; serialized: string } & BudgetStats)
  | ({ status: "invalidConfig"; reason: "context_budget_exceeded" } & BudgetStats)
>;

type JsonRecord = Record<string, unknown>;
type CompactOrgOptions = Readonly<{ canReadArtifact?: (id: string) => boolean; withPointer?: boolean }>;

const AGY_TRIM_SUFFIX = "\n...[内容已按单轮上下文上限裁剪，可调用 pi.attachment.read 按 id 分段读取剩余全文]";
const GENERIC_TRIM_SUFFIX = "\n...[内容已按上下文预算裁剪]";
const MATERIAL_TRIM_SUFFIX = "\n...[材料预览已按上下文预算裁剪]";
const ATTACHMENT_READ_HINT = "请调用 pi.attachment.read 按 id、offsetChars、maxChars 分段读取完整全文。";
const ORIGIN_READ_HINT = "请调用 mission.origin_read 按 offsetChars/maxChars 分段读取完整原件。";

const isRecord = (v: unknown): v is JsonRecord => typeof v === "object" && v !== null && !Array.isArray(v);
const encodedSize = (payload: JsonRecord) => JSON.stringify(payload).length;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export function estimateUtf8Tokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 3);
}
export function prefix(value: string, chars: number): string {
  let end = Math.max(0, Math.min(value.length, Math.floor(chars)));
  if (end > 0 && end < value.length && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) end -= 1;
  return value.slice(0, end);
}
export function suffix(value: string, chars: number): string {
  let start = Math.max(0, Math.min(value.length, value.length - Math.floor(chars)));
  if (start > 0 && start < value.length && value.charCodeAt(start) >= 0xdc00 && value.charCodeAt(start) <= 0xdfff) start += 1;
  return value.slice(start);
}

function pick(obj: JsonRecord, keys: readonly string[], kind: "string" | "number" | "array"): JsonRecord {
  const out: JsonRecord = {};
  for (const key of keys) {
    const v = obj[key];
    if ((kind === "string" && typeof v === "string") || (kind === "number" && typeof v === "number") ||
        (kind === "array" && Array.isArray(v))) out[key] = v;
  }
  return out;
}

function compactRootObject(root: JsonRecord): JsonRecord {
  return { ...pick(root, ["id", "title", "goal", "controlState"], "string"), ...pick(root, ["rev"], "number") };
}

function compactChildrenArray(children: readonly unknown[], options?: CompactOrgOptions): JsonRecord[] {
  return children.filter(isRecord).map(child => {
    let resultField: JsonRecord | undefined;
    if (isRecord(child.result) && typeof child.result.id === "string") {
      const id = child.result.id;
      const level = typeof child.result.level === "string" ? { level: child.result.level } : {};
      resultField = options?.withPointer && child.result.preview !== undefined
        ? { id, ...level, truncated: true, ...(options.canReadArtifact?.(id) ? { pointer: { tool: "artifact.read", id, offsetBytes: 0 } } : {}) }
        : { id, ...level };
    }
    return {
      ...pick(child, ["id", "title", "state", "departmentId"], "string"),
      ...pick(child, ["rev"], "number"),
      ...(isRecord(child.owner) && typeof child.owner.id === "string" ? { owner: { id: child.owner.id } } : {}),
      ...(resultField ? { result: resultField } : {}),
    };
  });
}

function compactDependenciesArray(dependencies: readonly unknown[]): JsonRecord[] {
  return dependencies.filter(isRecord).map(edge => pick(edge, ["prerequisite", "dependent"], "string"));
}

function compactOrganization(next: JsonRecord, options?: CompactOrgOptions): boolean {
  let touched = false;
  if (isRecord(next.project)) {
    touched = true;
    next.project = {
      ...pick(next.project, ["id", "title", "goal", "controlState"], "string"),
      ...pick(next.project, ["hardConstraints", "acceptance"], "array"),
      ...pick(next.project, ["epoch", "rev"], "number"),
    };
  }
  if (Array.isArray(next.team)) {
    touched = true;
    next.team = next.team.filter(isRecord).map(item => ({
      ...pick(item, ["id", "name", "kind", "workspaceDir"], "string"),
      ...(isRecord(item.head) && typeof item.head.id === "string" ? { head: { id: item.head.id, title: item.head.title } } : {}),
      ...(Array.isArray(item.employees) ? { employees: item.employees.filter(isRecord).map(p => ({
        roleId: p.roleId ?? p.id, title: p.title, status: p.status,
      })) } : {}),
    }));
  }
  if (isRecord(next.progress)) {
    touched = true;
    const progress = next.progress;
    next.progress = {
      ...(isRecord(progress.root) ? { root: compactRootObject(progress.root) } : {}),
      ...(Array.isArray(progress.unassignedCriteriaIds) ? { unassignedCriteriaIds: progress.unassignedCriteriaIds } : {}),
      ...(Array.isArray(progress.children) ? { children: compactChildrenArray(progress.children, options) } : {}),
      ...(Array.isArray(progress.dependencies) ? { dependencies: compactDependenciesArray(progress.dependencies) } : {}),
    };
  }
  // Task briefs spread `...progress` directly onto the top level (`root`/`children`/`dependencies`).
  if (isRecord(next.root)) { touched = true; next.root = compactRootObject(next.root); }
  if (Array.isArray(next.children)) { touched = true; next.children = compactChildrenArray(next.children, options); }
  if (Array.isArray(next.dependencies)) { touched = true; next.dependencies = compactDependenciesArray(next.dependencies); }
  if (Array.isArray(next.segmentAttachments)) {
    touched = true;
    next.segmentAttachments = next.segmentAttachments.filter(isRecord).map(item => ({
      ...pick(item, ["id", "name", "mediaType"], "string"), ...pick(item, ["sizeBytes"], "number"),
    }));
  }
  if (typeof next.segmentAttachmentsNotice === "string") { touched = true; delete next.segmentAttachmentsNotice; }
  return touched;
}

function compactLegacyImportedFiles(next: JsonRecord, maxChars: number): boolean {
  if (!Array.isArray(next.importedFiles)) return encodedSize(next) <= maxChars;
  const files: JsonRecord[] = next.importedFiles.map(v => isRecord(v) ? { ...v } : { name: String(v), truncated: true });
  next.importedFiles = files;
  for (let round = 0; round < 96; round += 1) {
    const size = encodedSize(next);
    if (size <= maxChars) return true;
    const active = files.filter(item => typeof item.content === "string" && item.content.length > 0);
    if (!active.length) break;
    const share = Math.max(1, Math.ceil((size - maxChars) / active.length) + 8);
    for (const item of active) {
      const content = item.content as string;
      const keep = Math.max(0, content.length - share);
      item.content = keep <= AGY_TRIM_SUFFIX.length + 8 ? "" : prefix(content, keep - AGY_TRIM_SUFFIX.length) + AGY_TRIM_SUFFIX;
      item.truncated = true;
    }
  }
  next.importedFiles = files.map(item => typeof item.content === "string" ? { ...item, content: "", truncated: true } : item);
  if (encodedSize(next) <= maxChars) return true;
  next.importedFiles = files.map(item => ({ ...pick(item, ["videoNotice", "id", "name"], "string"), truncated: true }));
  return encodedSize(next) <= maxChars;
}

function compactLegacyMaterials(next: JsonRecord, maxChars: number): boolean {
  if (!Array.isArray(next.materials)) return encodedSize(next) <= maxChars;
  const materials: JsonRecord[] = next.materials.map(v => isRecord(v) ? { ...v } : { title: String(v) });
  next.materials = materials.map(item => typeof item.preview === "string" && item.preview.length > 256
    ? { ...item, preview: prefix(item.preview, Math.max(0, 256 - AGY_TRIM_SUFFIX.length)) + AGY_TRIM_SUFFIX, truncated: true }
    : item);
  for (let round = 0; round < 64; round += 1) {
    if (encodedSize(next) <= maxChars) return true;
    const active = materials.filter(item => typeof item.preview === "string" && item.preview.length > 0);
    if (!active.length) break;
    const share = Math.max(1, Math.ceil((encodedSize(next) - maxChars) / active.length) + 4);
    for (const item of active) {
      const preview = item.preview as string;
      item.preview = prefix(preview, Math.max(0, preview.length - share));
      item.truncated = true;
    }
  }
  next.materials = materials.map(item => { const { preview: _p, ...rest } = item; return { ...rest, truncated: true }; });
  return encodedSize(next) <= maxChars;
}

function compactOwnerContext(next: JsonRecord, fits: (serialized: string) => boolean): void {
  if (fits(JSON.stringify(next))) return;
  if (Array.isArray(next.ownerDecisions)) {
    const compacted = next.ownerDecisions.filter(isRecord).map(d => ({
      id: d.id, taskId: d.taskId, question: d.question, selectedOptionId: d.selectedOptionId,
      options: Array.isArray(d.options) ? d.options.filter(isRecord).filter(o => o.id === d.selectedOptionId) : [],
      ownerAnswer: d.ownerAnswer, nextStep: d.nextStep, proposedPlan: d.proposedPlan,
    }));
    next.ownerDecisions = compacted;
    while (compacted.length > 1 && !fits(JSON.stringify({ ...next, ownerOriginalRequest: undefined }))) {
      compacted.shift();
    }
  }
  const original = next.ownerOriginalRequest;
  if (typeof original !== "string" || fits(JSON.stringify(next))) return;
  let low = Math.min(128, original.length), high = original.length;
  const clipped = (n: number) => prefix(original, Math.ceil(n / 2)) + "\n…[原话中段已裁剪]…\n" + suffix(original, Math.floor(n / 2));
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    next.ownerOriginalRequest = clipped(mid);
    if (fits(JSON.stringify(next))) low = mid;
    else high = mid - 1;
  }
  if (low < original.length) next.ownerOriginalRequest = clipped(low);
}

/** Legacy hard-limit compatibility wrapper for Antigravity chat/head prompts. */
export function trimAgyChatPrompt(system: string, payload: Record<string, unknown>, tools: readonly ToolDefinition[] = []): string {
  const ownerContext = payload.ownerOriginalRequest !== undefined || payload.ownerDecisions !== undefined;
  const budget = ownerContext ? Math.min(42_000, 60_000 - toolSchemaChars(tools)) : AGY_MAX_CHARS - toolSchemaChars(tools);
  const maxPromptChars = budget - system.length - 1;
  if (maxPromptChars < 0) throw new RuntimeError("context_budget_exceeded", "bad_request");
  const next: JsonRecord = { ...payload };
  let serialized = JSON.stringify(next);
  if (serialized.length <= maxPromptChars) return serialized;
  if (next.recalledMemories !== undefined) {
    delete next.recalledMemories;
    delete next.recalledMemoriesNotice;
    serialized = JSON.stringify(next);
    if (serialized.length <= maxPromptChars) return serialized;
  }
  for (let round = 0; round < 64 && typeof next.conversationHistory === "string"; round += 1) {
    if (serialized.length <= maxPromptChars) return serialized;
    const history = next.conversationHistory as string;
    const keep = history.length - Math.max(1, serialized.length - maxPromptChars) - 16;
    if (keep <= 64) delete next.conversationHistory;
    else next.conversationHistory = "...[历史已裁剪]\n" + suffix(history, keep);
    serialized = JSON.stringify(next);
  }
  if (serialized.length <= maxPromptChars) return serialized;
  if (next.otherLaneContext !== undefined) {
    delete next.otherLaneContext;
    serialized = JSON.stringify(next);
    if (serialized.length <= maxPromptChars) return serialized;
  }
  if (compactLegacyImportedFiles(next, maxPromptChars)) return JSON.stringify(next);
  if (compactLegacyMaterials(next, maxPromptChars)) return JSON.stringify(next);
  compactOrganization(next);
  if (ownerContext) compactOwnerContext(next, s => s.length <= maxPromptChars);
  serialized = JSON.stringify(next);
  if (serialized.length > maxPromptChars) throw new RuntimeError("context_budget_exceeded", "bad_request");
  return serialized;
}

function binaryTrimField(
  next: JsonRecord, fits: (serialized: string) => boolean, maxLen: number, minLen: number, apply: (len: number) => void,
): boolean {
  let lo = Math.min(minLen, maxLen), hi = maxLen;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    apply(mid);
    if (fits(JSON.stringify(next))) lo = mid;
    else hi = mid - 1;
  }
  apply(lo);
  return fits(JSON.stringify(next));
}

function compactArtifactExcerpt(item: JsonRecord, canRead: ((id: string) => boolean) | undefined, dropPreview: boolean): JsonRecord {
  const { preview, pointer: _ignored, ...rest } = item;
  if (typeof item.id === "string" && canRead?.(item.id) === true) {
    return { ...rest, id: item.id, truncated: true, pointer: { tool: "artifact.read", id: item.id, offsetBytes: 0 } };
  }
  if (typeof preview !== "string") return { ...rest };
  if (dropPreview) return { ...rest, truncated: true };
  if (preview.length > 256) {
    return { ...rest, preview: prefix(preview, Math.max(0, 256 - GENERIC_TRIM_SUFFIX.length)) + GENERIC_TRIM_SUFFIX, truncated: true };
  }
  return { ...rest, preview };
}

function buildOriginPointer(raw: string, target: "source" | "supplement", previewChars: number, readCursor: number, supplementCursor?: number): JsonRecord {
  return {
    truncated: true, totalChars: raw.length, contentHash: sha256(raw), readCursor,
    ...(previewChars > 0 ? { preview: prefix(raw, previewChars) } : {}),
    pointer: { tool: "mission.origin_read", target, ...(supplementCursor !== undefined ? { supplementCursor } : {}), offsetChars: readCursor, maxChars: 8_000 },
    readHint: ORIGIN_READ_HINT,
  };
}

/** Dual-budget (char + token) brief compiler: 75% soft target across Tiers 6 -> 5 -> 4, 100% hard limit verdict. */
export function compileBrief(input: CompileBriefInput): CompileBriefResult {
  const channelKind: ChannelKind = input.channelKind ?? "openai";
  const spec = resolveContextBudget(channelKind, input.model ?? "", input.contextWindowTokens);
  const budgetTokens = Math.max(1, spec.contextWindowTokens - spec.maxOutputTokens - spec.reserveTokens);
  const tools = input.tools ?? [];
  const toolChars = toolSchemaChars(tools);
  const toolsJson = tools.length
    ? JSON.stringify(tools.map(({ name, description, inputSchema }) => ({ name: wireName(name), description, inputSchema }))) : "";
  const priorTurns = input.priorTurns ?? [];
  const imageCount = Math.max(0, input.imagesCount ?? 0) + priorTurns.reduce((sum, turn) => sum + (turn.images?.length ?? 0), 0);
  const imageTokens = imageCount * 1600;
  const priorTurnTokens = priorTurns.reduce((sum, turn) => sum + estimateUtf8Tokens(turn.text), 0);
  const priorTurnChars = priorTurns.reduce((sum, turn) => sum + turn.text.length, 0);
  const fixedTokens = estimateUtf8Tokens(input.system) + (toolsJson ? estimateUtf8Tokens(toolsJson) : 0) + imageTokens + priorTurnTokens;
  const hardTokens = budgetTokens - fixedTokens;
  const hardChars = channelKind === "antigravity"
    ? AGY_MAX_CHARS - toolChars - input.system.length - 1
    : budgetTokens * 3 - (input.system.length + 1 + toolChars + priorTurnChars + imageTokens * 3);
  const softChars = Math.max(0, Math.floor(hardChars * 0.75));
  const softTokens = Math.max(0, Math.floor(hardTokens * 0.75));

  const fitsSoft = (s: string) => s.length <= softChars && estimateUtf8Tokens(s) <= softTokens;
  const fitsHard = (s: string) => s.length <= hardChars && estimateUtf8Tokens(s) <= hardTokens;
  const initial = JSON.stringify(input.payload);
  const appliedTiers: (6 | 5 | 4)[] = [];
  const markTier = (tier: 6 | 5 | 4) => { if (!appliedTiers.includes(tier)) appliedTiers.push(tier); };
  const finish = (status: "fit" | "invalidConfig", serialized: string): CompileBriefResult => {
    const stats: BudgetStats = { appliedTiers, chars: serialized.length, tokens: estimateUtf8Tokens(serialized), hardChars, hardTokens, softChars, softTokens };
    return status === "fit" ? { status, serialized, ...stats } : { status, reason: "context_budget_exceeded", ...stats };
  };

  if (hardChars < 0 || hardTokens < 0) return finish("invalidConfig", initial);
  if (fitsSoft(initial)) return finish("fit", initial);

  const next: JsonRecord = { ...input.payload };
  const caps = input.capabilities;
  const trySoft = (): CompileBriefResult | null => { const s = JSON.stringify(next); return fitsSoft(s) ? finish("fit", s) : null; };

  // Tier 6: recalled memories, cross-lane context, attachment notice, conversationHistory, non-hard-constraint learning.
  if (next.recalledMemories !== undefined || next.recalledMemoriesNotice !== undefined) {
    markTier(6); delete next.recalledMemories; delete next.recalledMemoriesNotice;
    const ok = trySoft(); if (ok) return ok;
  }
  if (next.otherLaneContext !== undefined) {
    markTier(6); delete next.otherLaneContext;
    const ok = trySoft(); if (ok) return ok;
  }
  if (next.segmentAttachmentsNotice !== undefined) {
    markTier(6); delete next.segmentAttachmentsNotice;
    const ok = trySoft(); if (ok) return ok;
  }
  if (typeof next.conversationHistory === "string" && next.conversationHistory.length > 0) {
    markTier(6);
    const history = next.conversationHistory;
    if (binaryTrimField(next, fitsSoft, history.length, 0, len => {
      if (len <= 64) delete next.conversationHistory;
      else next.conversationHistory = "...[历史已裁剪]\n" + suffix(history, len);
    })) return finish("fit", JSON.stringify(next));
  }
  if (isRecord(next.contextBaseline)) {
    const cb: JsonRecord = { ...next.contextBaseline };
    if (isRecord(cb.learning)) {
      markTier(6);
      const learning: JsonRecord = { ...cb.learning };
      delete learning.improvements; delete learning.private; delete learning.published;
      if (Array.isArray(learning.company)) learning.company = learning.company.filter(item => isRecord(item) && item.kind === "rule");
      cb.learning = learning; next.contextBaseline = cb;
      let ok = trySoft(); if (ok) return ok;
      if (Array.isArray(learning.company)) {
        learning.company = learning.company.filter(isRecord).map(item => ({
          ...pick(item, ["title", "kind"], "string"),
          ...(typeof item.content === "string" ? { content: prefix(item.content, 160) } : {}),
        }));
        cb.learning = learning; next.contextBaseline = cb;
        ok = trySoft(); if (ok) return ok;
      }
      delete cb.learning; next.contextBaseline = cb;
      ok = trySoft(); if (ok) return ok;
    }
    if (Array.isArray(cb.standingTeams)) {
      markTier(6);
      cb.standingTeams = cb.standingTeams.filter(isRecord).map(team => pick(team, ["id", "name", "workspaceDir"], "string"));
      next.contextBaseline = cb;
      const ok = trySoft(); if (ok) return ok;
    }
  }

  // Tier 5: organization/progress trees, selfHealContext, unansweredPrior, non-latest ownerDecisions, activeIncidents.
  const orgOpts: CompactOrgOptions = { ...(caps?.canReadArtifact ? { canReadArtifact: caps.canReadArtifact } : {}), withPointer: true };
  if (compactOrganization(next, orgOpts)) { markTier(5); const ok = trySoft(); if (ok) return ok; }
  if (typeof next.selfHealContext === "string" && next.selfHealContext.length > 256) {
    markTier(5);
    const raw = next.selfHealContext;
    if (binaryTrimField(next, fitsSoft, raw.length, 128, len => {
      next.selfHealContext = len >= raw.length ? raw : prefix(raw, len) + "…[已精简]";
    })) return finish("fit", JSON.stringify(next));
  }
  if (isRecord(next.unansweredPrior) && typeof next.unansweredPrior.content === "string") {
    markTier(5);
    const basePrior = { ...next.unansweredPrior }, raw = basePrior.content as string;
    if (binaryTrimField(next, fitsSoft, raw.length, 0, len => {
      if (len <= 0) { const { content: _c, ...rest } = basePrior; next.unansweredPrior = { ...rest, truncated: true }; }
      else next.unansweredPrior = { ...basePrior, content: len >= raw.length ? raw : prefix(raw, len) + "…[已精简]", truncated: len < raw.length };
    })) return finish("fit", JSON.stringify(next));
  }
  if (Array.isArray(next.ownerDecisions) && next.ownerDecisions.length > 0) {
    markTier(5);
    const decisions = next.ownerDecisions.filter(isRecord);
    next.ownerDecisions = decisions.map((d, idx) => ({
      id: d.id, taskId: d.taskId, question: d.question, selectedOptionId: d.selectedOptionId,
      options: Array.isArray(d.options) ? d.options.filter(isRecord).filter(o => o.id === d.selectedOptionId) : [],
      ownerAnswer: d.ownerAnswer, nextStep: d.nextStep,
      ...(idx === decisions.length - 1 && d.proposedPlan !== undefined ? { proposedPlan: d.proposedPlan } : {}),
    }));
    let ok = trySoft(); if (ok) return ok;
    const list = next.ownerDecisions as JsonRecord[];
    while (list.length > 1) { list.shift(); ok = trySoft(); if (ok) return ok; }
    if (list.length === 1 && typeof list[0]!.proposedPlan === "string" && (list[0]!.proposedPlan as string).length > 256) {
      list[0] = { ...list[0]!, proposedPlan: prefix(list[0]!.proposedPlan as string, 256) + "…[已精简]" };
      ok = trySoft(); if (ok) return ok;
    }
  }
  if (Array.isArray(next.activeIncidents) && next.activeIncidents.length > 0) {
    markTier(5);
    next.activeIncidents = next.activeIncidents.filter(isRecord).map(inc => pick(inc, ["id", "kind", "taskId", "failureKey", "state", "severity"], "string"));
    const ok = trySoft(); if (ok) return ok;
  }

  // Tier 4: capability-aware zero-escalation pointerization.
  const hasArtifacts = (Array.isArray(next.prerequisites) && next.prerequisites.some(p => isRecord(p) && isRecord(p.result))) ||
    (isRecord(next.assignment) && Array.isArray(next.assignment.prior) && next.assignment.prior.length > 0) || isRecord(next.original);
  if (hasArtifacts) {
    markTier(4);
    for (const dropPreview of [false, true]) {
      if (Array.isArray(next.prerequisites)) {
        next.prerequisites = next.prerequisites.map(item => isRecord(item) && isRecord(item.result)
          ? { ...item, result: compactArtifactExcerpt(item.result, caps?.canReadArtifact, dropPreview) } : item);
      }
      if (isRecord(next.assignment) && Array.isArray(next.assignment.prior)) {
        next.assignment = { ...next.assignment, prior: next.assignment.prior.map(item =>
          isRecord(item) ? compactArtifactExcerpt(item, caps?.canReadArtifact, dropPreview) : item) };
      }
      if (isRecord(next.original)) next.original = compactArtifactExcerpt(next.original, caps?.canReadArtifact, dropPreview);
      const ok = trySoft(); if (ok) return ok;
    }
  }
  if (Array.isArray(next.importedFiles) && next.importedFiles.length > 0) {
    markTier(4);
    const files: JsonRecord[] = next.importedFiles.map(v => isRecord(v) ? { ...v } : { name: String(v), truncated: true });
    if (caps?.canReadAttachment === true) {
      for (const previewChars of [256, 0]) {
        next.importedFiles = files.map(item => {
          if (item.binary || typeof item.id !== "string" || typeof item.content !== "string") return item;
          const { content, ...rest } = item;
          return { ...rest, truncated: true, ...(previewChars > 0 ? { preview: prefix(content, previewChars) } : {}),
            pointer: { tool: "pi.attachment.read", id: item.id, offsetChars: 0, maxChars: 8_000 }, readHint: ATTACHMENT_READ_HINT };
        });
        const ok = trySoft(); if (ok) return ok;
      }
    } else {
      next.importedFiles = files.map(item => typeof item.content === "string" && item.content.length > 256
        ? { ...item, content: prefix(item.content, Math.max(0, 256 - GENERIC_TRIM_SUFFIX.length)) + GENERIC_TRIM_SUFFIX, truncated: true } : item);
      let ok = trySoft(); if (ok) return ok;
      next.importedFiles = files.map(item => { const { content: _c, ...rest } = item; return rest.binary ? rest : { ...rest, truncated: true }; });
      ok = trySoft(); if (ok) return ok;
    }
  }
  if (Array.isArray(next.materials) && next.materials.length > 0) {
    markTier(4);
    const materials: JsonRecord[] = next.materials.map(v => isRecord(v) ? { ...v } : { title: String(v) });
    next.materials = materials.map(item => typeof item.preview === "string" && item.preview.length > 256
      ? { ...item, preview: prefix(item.preview, Math.max(0, 256 - MATERIAL_TRIM_SUFFIX.length)) + MATERIAL_TRIM_SUFFIX, truncated: true } : item);
    let ok = trySoft(); if (ok) return ok;
    next.materials = materials.map(item => { const { preview: _p, ...rest } = item; return { ...rest, truncated: true }; });
    ok = trySoft(); if (ok) return ok;
  }

  const rawOwner = typeof next.ownerOriginalRequest === "string" ? next.ownerOriginalRequest : null;
  const rawExec = typeof next.executiveRequest === "string" ? next.executiveRequest : null;
  const rawSups = Array.isArray(next.missionSupplements) ? next.missionSupplements.map(item => isRecord(item) ? { ...item } : item) : null;
  if (caps?.canReadOrigin === true && (rawOwner !== null || rawExec !== null || rawSups !== null)) {
    markTier(4);
    const cursors = caps.originReadCursors;
    for (const previewChars of [1024, 256, 0]) {
      const threshold = previewChars > 0 ? previewChars : 256;
      if (rawOwner !== null && rawOwner.length > threshold) next.ownerOriginalRequest = buildOriginPointer(rawOwner, "source", previewChars, cursors?.source ?? 0);
      if (rawExec !== null && rawExec.length > threshold) next.executiveRequest = buildOriginPointer(rawExec, "source", previewChars, cursors?.source ?? 0);
      if (rawSups !== null) {
        next.missionSupplements = rawSups.map(item => {
          if (!isRecord(item) || typeof item.request !== "string" || typeof item.cursor !== "number" || item.request.length <= threshold) return item;
          return { ...item, request: buildOriginPointer(item.request, "supplement", previewChars, cursors?.supplements?.[String(item.cursor)] ?? 0, item.cursor) };
        });
      }
      const ok = trySoft(); if (ok) return ok;
    }
  } else if (rawOwner !== null) {
    markTier(4);
    compactOwnerContext(next, fitsSoft);
    const ok = trySoft(); if (ok) return ok;
  }

  const finalSerialized = JSON.stringify(next);
  return finish(fitsHard(finalSerialized) ? "fit" : "invalidConfig", finalSerialized);
}
