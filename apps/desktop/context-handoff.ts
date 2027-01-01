import { createHash } from "node:crypto";
import { CompanyError, type CompanyStore, type Disposition } from "../../packages/company/src/index.ts";
import type { ContextBudgetSnapshot, ContextDiagnosticSummary, ContextHandoffNote, MissionTree, Run, TaskId } from "../../packages/contracts/src/index.ts";
import { redactToolText, RuntimeError } from "../../packages/runtime/src/index.ts";
import { redactTraceText } from "./tool-trace.ts";
import type { WorkerWorktreesService, WorktreeWip } from "./worker-worktree.ts";

const title = "阶段交接单", mediaType = "application/json";
const controls = /[\p{Cc}\p{Cf}\p{Cs}]/u;
const controlsGlobal = /[\p{Cc}\p{Cf}\p{Cs}]/gu;
const nextFromWip = "先在当前工作树核对已有提交、未提交改动和草稿，再从第一个未完成的验收项继续；不重放副作用。";

export type HostHandoffState = Readonly<{
  text: string;
  budget: ContextBudgetSnapshot;
  toolConclusions: readonly string[];
  successfulBusinessToolCount: number;
}>;

export type HandoffFrameHashInput = Readonly<{
  taskFingerprint: string;
  worktreeHead?: string | null;
  dirtyFiles?: readonly string[];
  draftCount: number;
  originReadCursors?: Readonly<{ source: number; supplements: Readonly<Record<string, number>> }>;
}>;

export const isHandoffCheckpointKind = (kind?: string | null): boolean =>
  kind === "handoff" || kind === "host_handoff";

export function computeHandoffFrameHash(input: HandoffFrameHashInput): string {
  const dirtyFiles = [...(input.dirtyFiles ?? [])].sort();
  const cursors = input.originReadCursors;
  const originHash = createHash("sha256").update(JSON.stringify({
    source: cursors?.source ?? 0,
    supplements: cursors ? Object.keys(cursors.supplements).sort().map(k => [k, cursors.supplements[k]]) : [],
  })).digest("hex");
  return createHash("sha256").update(JSON.stringify({
    taskFingerprint: input.taskFingerprint,
    worktreeHead: input.worktreeHead ?? "none",
    dirtyFiles,
    draftCount: input.draftCount,
    originHash,
  })).digest("hex");
}

export function computeTaskBriefFingerprint(store: CompanyStore, run: Run, tree?: MissionTree): string {
  if (run.target.kind !== "task" || !run.missionId) return "none";
  const taskId = run.target.taskId;
  const resolvedTree = tree ?? store.getMissionTree(run.missionId);
  const task = resolvedTree.tasks.find(t => t.id === taskId);
  const prerequisites = resolvedTree.dependencies
    .filter(d => d.dependent === taskId)
    .map(d => {
      const pre = resolvedTree.tasks.find(t => t.id === d.prerequisite);
      return [d.prerequisite, pre?.state ?? null, pre?.resultArtifactId ?? null];
    })
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const decisions = (resolvedTree.ownerDecisions ?? [])
    .filter(d => d.outcome === "proceed")
    .map(d => [d.id, d.selectedOptionId ?? null, d.resolvedAt ?? null])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return createHash("sha256").update(JSON.stringify({
    missionId: run.missionId,
    epoch: run.missionEpoch,
    taskId,
    taskRev: run.targetRev,
    goal: resolvedTree.root.goal,
    hardConstraints: resolvedTree.root.hardConstraints,
    title: task?.spec.title ?? "",
    instructions: task?.spec.instructions ?? "",
    criteriaIds: task?.criteriaIds ?? [],
    reviewNote: task?.reviewNote ?? null,
    supplementCursor: resolvedTree.supplements?.latestCursor ?? 0,
    prerequisites,
    decisions,
  })).digest("hex");
}

function cleanHostNoteItem(value: string, max: number): string {
  return redactToolText(value).replace(controlsGlobal, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function noteText(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max || controls.test(value) || !value.trim())
    throw new CompanyError("bad_request", "交接单字段必须是非空的短文本，且不能包含控制字符");
  return value.trim();
}
function noteList(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 10) throw new CompanyError("bad_request", "交接单每个列表最多十条");
  return Array.from(value, item => noteText(item, 240));
}
export function parseContextHandoffNote(fields: Readonly<Record<string, unknown>>): ContextHandoffNote {
  const lines = fields.toolConclusions;
  if (lines !== undefined && (!Array.isArray(lines) || lines.length > 16))
    throw new CompanyError("bad_request", "交接单工具结论最多十六条");
  return { ...(Array.isArray(lines) && lines.length ? { toolConclusions: Array.from(lines, item => redactToolText(noteText(item, 220)).slice(0, 220)) } : {}),
    version: 1, summary: noteText(fields.summary, 500), done: noteList(fields.done), tested: noteList(fields.tested),
    remaining: noteList(fields.remaining), nextStep: noteText(fields.nextStep, 500) };
}

export function executeTaskHandoff(store: CompanyStore, run: Run, args: Readonly<Record<string, unknown>>,
  worktrees?: WorkerWorktreesService, budget?: ContextBudgetSnapshot, toolConclusions?: readonly string[]): Extract<Disposition, { type: "handoff" }> {
  if (run.target.kind !== "task" || !run.missionId || !["head", "specialist"].includes(store.getRoleVersion(run.roleVersionId).kind))
    throw new CompanyError("denied", "仅运行中的组长和专员任务可交接");
  const note = parseContextHandoffNote({ ...args, toolConclusions });
  const entry = worktrees?.forRun(run.id);
  const synced = entry ? worktrees?.syncTaskBranch(run.target.taskId, `pios(handoff): ${run.target.taskId}`) : undefined;
  if (entry && !synced) throw new CompanyError("conflict", "无法保存当前尝试的工作树");
  const artifact = store.submitArtifact(run.id, { title, kind: "draft", mediaType, content: JSON.stringify({ ...note,
    ...(entry && synced ? { branch: entry.branch, commit: synced.commit, changedFiles: synced.changedFiles } : {}), ...(budget ? { budget } : {}),
  } satisfies ContextHandoffNote) });
  store.verifyArtifact(artifact.id, { level: "checked" });
  return { type: "handoff", artifactId: artifact.id, checkpoint: {
    kind: "handoff", artifactId: artifact.id, summary: note.summary, nextStep: note.nextStep,
    branch: entry?.branch ?? "none", commit: synced?.commit ?? "none", ...budgetFields(budget),
  } };
}

export function executeHostHandoff(
  store: CompanyStore,
  run: Run,
  state: HostHandoffState,
  worktrees?: WorkerWorktreesService,
): Extract<Disposition, { type: "handoff" }> {
  if (run.target.kind !== "task" || !run.missionId || run.missionEpoch === null ||
      !["head", "specialist"].includes(store.getRoleVersion(run.roleVersionId).kind)) {
    throw new CompanyError("denied", "仅运行中的组长和专员任务可宿主交棒");
  }
  const taskId = run.target.taskId;
  const entry = worktrees?.forRun(run.id);
  const synced = entry ? worktrees?.syncTaskBranch(taskId, `pios(handoff): ${taskId}`) : undefined;
  if (entry && !synced) throw new CompanyError("conflict", "无法保存当前尝试的工作树");
  const tree = store.getMissionTree(run.missionId);
  const wip = inspectContinuationWip(worktrees, taskId);
  const draftCount = tree.artifacts.filter(a =>
    a.taskId === taskId && !(a.kind === "draft" && a.title === title && a.mediaType === mediaType)).length;
  const originReadCursors = store.missionOriginReadCursors(run.missionId, run.missionEpoch, "task", taskId, run.targetRev);
  const frameHash = computeHandoffFrameHash({
    taskFingerprint: computeTaskBriefFingerprint(store, run, tree),
    worktreeHead: synced?.commit ?? null,
    dirtyFiles: wip?.dirtyFiles ?? [],
    draftCount,
    originReadCursors,
  });
  const percent = Math.round((state.budget.ratio ?? 0) * 100);
  const conclusions = state.toolConclusions.slice(0, 16).map(line => cleanHostNoteItem(line, 220)).filter(Boolean);
  const done = conclusions.slice(0, 10);
  const note = parseContextHandoffNote({
    summary: cleanHostNoteItem(`宿主安全点自动交棒（上下文使用率 ${percent}%，已完成 ${state.successfulBusinessToolCount} 项工具操作，已保存阶段现场）。`, 500),
    done: done.length ? done : ["已完成阶段工具调用并保存当前现场"],
    tested: [],
    remaining: ["核对已保存工作树与阶段交接单，从剩余未完成项继续并完成交付"],
    nextStep: nextFromWip,
    ...(conclusions.length ? { toolConclusions: conclusions } : {}),
  });
  const artifact = store.submitArtifact(run.id, {
    title,
    kind: "draft",
    mediaType,
    content: JSON.stringify({
      ...note,
      ...(entry && synced ? { branch: entry.branch, commit: synced.commit, changedFiles: synced.changedFiles } : {}),
      budget: state.budget,
    } satisfies ContextHandoffNote),
  });
  store.verifyArtifact(artifact.id, { level: "checked" });
  return {
    type: "handoff",
    artifactId: artifact.id,
    trigger: "host_rotate",
    phase: "rotating",
    checkpoint: {
      kind: "host_handoff",
      trigger: "host_rotate",
      phase: "rotating",
      frameHash,
      artifactId: artifact.id,
      summary: note.summary,
      nextStep: note.nextStep,
      branch: entry?.branch ?? "none",
      commit: synced?.commit ?? "none",
      ...budgetFields(state.budget),
    },
  };
}

function budgetFields(budget?: Pick<ContextBudgetSnapshot, "usedTokens" | "budgetTokens" | "ratio" | "watermark" | "source">) {
  return { usedTokens: String(budget?.usedTokens ?? "unknown"), budgetTokens: String(budget?.budgetTokens ?? "unknown"),
    ratio: String(budget?.ratio ?? "unknown"), watermark: budget?.watermark ?? "safe", source: budget?.source ?? "unknown" };
}

export function buildHandoffNudge(budget: ContextBudgetSnapshot): string {
  const usage = budget.usedTokens === null ? "未知" : `${budget.usedTokens}/${budget.budgetTokens} tokens`;
  return `【上下文交棒】已达临界水位（${usage}）。立刻停止新探索和长输出。调用 task.handoff：summary 写当前进度，done 写已完成项，tested 写实际验证，remaining 写未完成项，nextStep 写下一次尝试的第一步；列表无内容时传空数组。不要粘贴日志、密钥或工具参数。宿主将保存交接单及绑定分支并正常结束本次尝试。`;
}

export function inspectContinuationWip(worktrees: { inspectWorktreeWip?(id: TaskId): WorktreeWip | null } | undefined, id: TaskId) {
  try { return worktrees?.inspectWorktreeWip?.(id) ?? null; } catch { return null; }
}

function handoffDraft(tree: MissionTree, previous: Run, id?: string) {
  return tree.artifacts.findLast(a => a.runId === previous.id && a.kind === "draft" && a.title === title &&
    a.mediaType === mediaType && a.verificationLevel === "checked" && (id === undefined || a.id === id));
}

function matchingTaskAttempt(candidate: Run, run: Run) {
  return candidate.target.kind === "task" && run.target.kind === "task" && candidate.target.taskId === run.target.taskId &&
    candidate.missionEpoch === run.missionEpoch && candidate.targetRev === run.targetRev && candidate.roleId === run.roleId;
}

function lastDurableHandoff(tree: MissionTree, run: Run, id?: string) {
  // Recover a prior successful handoff if the new attempt overflowed before it could produce a newer note.
  const author = tree.runs.findLast(r => r.attempt < run.attempt && matchingTaskAttempt(r, run) && r.state === "succeeded" &&
    isHandoffCheckpointKind(r.checkpoint?.kind) && r.checkpoint?.artifactId && (!id || r.checkpoint.artifactId === id));
  return author ? handoffDraft(tree, author, author.checkpoint?.artifactId) : undefined;
}

function safeToolName(diagnostics?: ContextDiagnosticSummary) {
  const tool = diagnostics?.lastToolName;
  return tool && tool.length <= 64 && /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/.test(tool) &&
    redactTraceText(tool) === tool ? tool : null;
}
function safeConclusions(diagnostics?: ContextDiagnosticSummary) {
  return diagnostics?.toolConclusions?.slice(0, 16).map(line => redactToolText(line).slice(0, 220))
    .filter(Boolean).join("\n").slice(0, 1800).replace(/[\uD800-\uDBFF]$/, "").trim();
}

export function interruptedContextOptions(run: Run, reason: string, diagnostics?: ContextDiagnosticSummary) {
  if (run.target.kind !== "task" || !["stalled", "timeout", "run_budget_exceeded", "tool_spin", "tool_error_loop"].includes(reason)) return {};
  const toolConclusions = safeConclusions(diagnostics);
  if (!toolConclusions) return {};
  return { fallbackCheckpoint: { kind: "interrupted_context", toolConclusions, lastToolName: safeToolName(diagnostics) ?? "none" } };
}

export function failureContextOptions(store: CompanyStore, run: Run, error: unknown,
  diagnostics?: ContextDiagnosticSummary, worktrees?: WorkerWorktreesService) {
  if (!(error instanceof RuntimeError)) return {};
  return error.reason === "context_too_long" ? contextFailureOptions(store, run, error, diagnostics, worktrees)
    : interruptedContextOptions(run, error.reason, diagnostics);
}

export function buildContextDiagnosticsDetail(diagnostics: ContextDiagnosticSummary | undefined, worktreeWip: WorktreeWip | null,
  draftCount: number, handoffArtifactId?: string) {
  // Project explicitly from host-observed telemetry; never include model text, branch or paths, raw errors or tool inputs.
  const lastToolName = safeToolName(diagnostics);
  const contextDiagnostics = { usedTokens: diagnostics?.usedTokens ?? null, budgetTokens: diagnostics?.budgetTokens ?? null,
    ratio: diagnostics?.ratio ?? null, watermark: diagnostics?.watermark ?? null, source: diagnostics?.source ?? "unknown", lastToolName,
    aheadCommits: worktreeWip?.aheadCommits ?? null, dirtyCount: worktreeWip?.dirtyFiles.length ?? null, draftCount,
    hasHandoff: !!handoffArtifactId };
  const reason = `上下文已满。消耗 ${contextDiagnostics.usedTokens ?? "未知"}/${contextDiagnostics.budgetTokens ?? "未知"} tokens；` +
    `最后调用：${lastToolName ?? "无"}；草稿 ${draftCount} 份${worktreeWip ? `，已有 ${worktreeWip.aheadCommits} 个提交、${worktreeWip.dirtyFiles.length} 处未提交改动` : ""}；` +
    `${handoffArtifactId ? "已有交接单" : "未找到交接单"}。`;
  // The existing checkpoint column accepts only flat, non-empty strings.
  const conclusions = safeConclusions(diagnostics);
  return { detail: { reason, contextDiagnostics }, fallbackCheckpoint: { kind: "context_overflow", ...budgetFields(diagnostics),
    summary: reason, nextStep: nextFromWip, lastToolName: lastToolName ?? "none", draftCount: String(draftCount),
    aheadCommits: String(contextDiagnostics.aheadCommits ?? "unknown"), dirtyCount: String(contextDiagnostics.dirtyCount ?? "unknown"),
    ...(conclusions ? { toolConclusions: conclusions } : {}),
    ...(handoffArtifactId ? { artifactId: handoffArtifactId } : {}),
  } };
}

export function contextFailureOptions(store: CompanyStore, run: Run, error: unknown,
  diagnostics?: ContextDiagnosticSummary, worktrees?: WorkerWorktreesService) {
  if (!(error instanceof RuntimeError) || error.reason !== "context_too_long" || !run.missionId) return {};
  const tree = store.getMissionTree(run.missionId);
  const wip = run.target.kind === "task" ? inspectContinuationWip(worktrees, run.target.taskId) : null;
  const { detail, fallbackCheckpoint } = buildContextDiagnosticsDetail(diagnostics, wip,
    tree.artifacts.filter(a => a.runId === run.id && a.kind === "draft").length,
    (handoffDraft(tree, run) ?? lastDurableHandoff(tree, run))?.id);
  return { contextDiagnostics: detail, fallbackCheckpoint };
}

function recordedHandoff(store: CompanyStore, prior: Run, tree: MissionTree, taskId: TaskId) {
  // Compatibility with the ledger contract: it always writes a checkpoint, but older callers could omit its kind.
  let cursor = 0;
  while (cursor < tree.cursor) {
    const page = store.getEventsAfter(cursor, 500);
    const event = page.events.find(e => e.seq <= tree.cursor && e.kind === "task.handoff" && e.entityId === taskId &&
      e.missionId === prior.missionId && e.entityRev === prior.targetRev && e.payload.runId === prior.id && e.payload.epoch === prior.missionEpoch);
    if (event) return event;
    if (!page.hasMore || page.nextCursor <= cursor) break;
    cursor = page.nextCursor;
  }
  return undefined;
}

export function resolveContinuationContext(store: CompanyStore, run: Run,
  worktrees?: { inspectWorktreeWip?(id: TaskId): WorktreeWip | null }, tree?: MissionTree) {
  if (run.target.kind !== "task" || !run.missionId || run.attempt <= 1) return null;
  const { taskId } = run.target;
  tree ??= store.getMissionTree(run.missionId);
  const prior = tree.runs.findLast(r => r.target.kind === "task" && r.target.taskId === taskId && r.attempt < run.attempt);
  if (!prior || !matchingTaskAttempt(prior, run)) return null;
  const overflow = prior.state === "failed" && prior.failureKey === "context_too_long";
  const checkpoint = prior.checkpoint;
  if (prior.state === "succeeded" && checkpoint?.kind === "owner_decision") {
    const d = tree.ownerDecisions?.find(x => x.id === checkpoint.decisionId && x.runId === prior.id && x.outcome === "proceed");
    if (!d) throw new CompanyError("conflict", "尚未收到有效拍板");
    const draft: { toolConclusions?: string[] } = JSON.parse(new TextDecoder().decode(store.exportArtifact(d.artifactId)));
    return { isContinuation: true as const, freshSession: true as const, worktreeWip: null, handoffNote: undefined,
      ownerDecisionResolution: { id: d.id, summary: d.summary, question: d.question, proposedPlan: d.proposedPlan,
        selectedOption: d.options.find(o => o.id === d.selectedOptionId), ownerAnswer: d.ownerAnswer, nextStep: d.nextStep,
        toolConclusions: draft.toolConclusions, instruction: "以老板最新拍板结论为准，不得盲目重放已被推翻的旧步骤；不授予工具权限。" } };
  }
  const event = prior.state === "succeeded" && checkpoint && !isHandoffCheckpointKind(checkpoint.kind) ? recordedHandoff(store, prior, tree, taskId) : undefined;
  const handoff = prior.state === "succeeded" && (isHandoffCheckpointKind(checkpoint?.kind) || !!event);
  if (!overflow && !handoff) return null;
  const artifactId = checkpoint?.artifactId ?? (typeof event?.payload.artifactId === "string" ? event.payload.artifactId : undefined);
  const artifact = overflow
    ? (handoffDraft(tree, prior, artifactId) ?? lastDurableHandoff(tree, prior, artifactId) ?? handoffDraft(tree, prior))
    : artifactId ? handoffDraft(tree, prior, artifactId) : undefined;
  let handoffNote: ContextHandoffNote | undefined;
  if (artifact && artifact.sizeBytes <= 64_000) {
    try {
      const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(store.exportArtifact(artifact.id)));
      if (parsed && typeof parsed === "object" && "version" in parsed && parsed.version === 1)
        handoffNote = parseContextHandoffNote(parsed);
    }
    catch { /* No transcript fallback when the draft is absent or corrupt. */ }
  }
  const wip = inspectContinuationWip(worktrees, taskId);
  const worktreeWip = wip ? { branch: wip.branch, aheadCommits: wip.aheadCommits,
    dirtyFiles: wip.dirtyFiles.slice(0, 20).filter(path => !controls.test(path)).map(path => path.slice(0, 240)) } : null;
  const saved = handoff || checkpoint?.kind === "context_overflow" ? checkpoint : null;
  const progress = saved?.toolConclusions?.slice(0, 1800).split("\n").slice(0, 16)
    .map(line => redactToolText(line).slice(0, 220)).filter(Boolean);
  if (handoffNote && progress?.length) handoffNote = { ...handoffNote,
    toolConclusions: [...new Set([...progress, ...handoffNote.toolConclusions ?? []])].slice(0, 16) };
  const fallbackCheckpoint = { kind: handoff ? "handoff" : "context_overflow", artifactId: artifact?.id,
    ...(progress?.length ? { toolConclusions: progress.join("\n").slice(0, 1800) } : {}),
    summary: saved?.summary ?? (handoff ? "上次已交棒，但交接单正文不可读。" : "上次尝试上下文已满，未找到结构化交接单。"),
    nextStep: saved?.nextStep ?? nextFromWip, usedTokens: saved?.usedTokens, budgetTokens: saved?.budgetTokens,
    ratio: saved?.ratio, watermark: saved?.watermark, source: saved?.source, lastToolName: saved?.lastToolName,
    draftCount: saved?.draftCount, aheadCommits: saved?.aheadCommits, dirtyCount: saved?.dirtyCount,
    ...(handoff ? { branch: saved?.branch, commit: saved?.commit } : {}) };
  return { isContinuation: true as const, freshSession: true as const, worktreeWip,
    ...(handoffNote ? { handoffNote: { ...handoffNote, ...(handoff ? { branch: checkpoint?.branch, commit: checkpoint?.commit } : {}) } }
      : { fallbackCheckpoint }) };
}
