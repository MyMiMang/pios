import { useEffect, useRef } from "react";
import type { ChatApprovalCard } from "@pios/contracts";
import { sendNativeDesktopNotification, setNativeAppBadge } from "../api/native-bridge.ts";
import type { ChatItem, ConsoleProjection, StreamDraft } from "../api/types.ts";
import { sanitizePublicAssistantText } from "../api/unified-persona.ts";

export const DESKTOP_ALERT_COOLDOWN_MS = 4000;
export const LONG_REPLY_ALERT_THRESHOLD_MS = 8000;

export interface DesktopAlertPayload {
  readonly id: string; readonly title: string; readonly body: string;
  readonly subtitle?: string | undefined; readonly urgent: boolean;
}
export interface DesktopAlertSnapshot {
  readonly totalPending: number; readonly pendingIds: readonly string[]; readonly pendingSummary: string;
  readonly completedMissions: readonly { readonly id: string; readonly title: string }[];
  readonly latestReply: Readonly<{ id: string; text: string; elapsedMs: number }> | null;
}
export interface DesktopAlertTrackerState {
  readonly initialized: boolean; readonly seenPendingIds: ReadonlySet<string>;
  readonly seenCompletedIds: ReadonlySet<string>; readonly seenReplyIds: ReadonlySet<string>;
  readonly lastSentAt: number;
}

export function formatWindowTitle(totalPending: number): string {
  return totalPending > 0 ? `(${totalPending}) PiOS` : "PiOS";
}
export function createInitialAlertTracker(): DesktopAlertTrackerState {
  return { initialized: false, seenPendingIds: new Set(), seenCompletedIds: new Set(), seenReplyIds: new Set(), lastSentAt: 0 };
}
function clipBody(raw: string, max = 72): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function evaluateDesktopAlerts(
  prev: DesktopAlertTrackerState,
  snap: DesktopAlertSnapshot,
  opts: { readonly now: number; readonly windowInactive: boolean; readonly cooldownMs?: number },
): { readonly next: DesktopAlertTrackerState; readonly alerts: readonly DesktopAlertPayload[] } {
  const nextPending = new Set(prev.seenPendingIds);
  const newPending = snap.pendingIds.filter(id => !prev.seenPendingIds.has(id));
  for (const id of snap.pendingIds) nextPending.add(id);
  const nextCompleted = new Set(prev.seenCompletedIds);
  const newCompleted = snap.completedMissions.filter(m => !prev.seenCompletedIds.has(m.id));
  for (const m of snap.completedMissions) nextCompleted.add(m.id);
  const nextReplies = new Set(prev.seenReplyIds);
  const newLongReply = snap.latestReply && !prev.seenReplyIds.has(snap.latestReply.id)
    && snap.latestReply.elapsedMs >= LONG_REPLY_ALERT_THRESHOLD_MS ? snap.latestReply : null;
  if (snap.latestReply) nextReplies.add(snap.latestReply.id);

  const baseNext: DesktopAlertTrackerState = {
    initialized: true, seenPendingIds: nextPending, seenCompletedIds: nextCompleted,
    seenReplyIds: nextReplies, lastSentAt: prev.lastSentAt,
  };
  const cooldown = opts.cooldownMs ?? DESKTOP_ALERT_COOLDOWN_MS;
  if (!prev.initialized || !opts.windowInactive || (prev.lastSentAt > 0 && opts.now - prev.lastSentAt < cooldown)) {
    return { next: baseNext, alerts: [] };
  }
  if (newPending.length > 0) {
    return { next: { ...baseNext, lastSentAt: opts.now }, alerts: [{ id: `pending:${newPending[0]}`, title: "派司需要你确认", body: clipBody(snap.pendingSummary || `有 ${snap.totalPending} 项事项等待你拍板或放行`), urgent: true }] };
  }
  if (newCompleted.length > 0) {
    const first = newCompleted[0]!;
    return { next: { ...baseNext, lastSentAt: opts.now }, alerts: [{ id: `done:${first.id}`, title: "项目已完成", body: clipBody(`「${first.title}」已完成并交付成品`), urgent: false }] };
  }
  if (newLongReply) {
    const safeReplyBody = sanitizePublicAssistantText(newLongReply.text);
    return { next: { ...baseNext, lastSentAt: opts.now }, alerts: [{ id: `reply:${newLongReply.id}`, title: "派司已回复", body: clipBody(safeReplyBody || "派司已完成本次长回复"), urgent: false }] };
  }
  return { next: baseNext, alerts: [] };
}

export function resolveLatestReply(chat: readonly ChatItem[], starts: Map<string, number>, now: number): DesktopAlertSnapshot["latestReply"] {
  for (let i = chat.length - 1; i >= 0; i -= 1) {
    const it = chat[i];
    if (!it || it.role !== "gm" || it.isPending || it.isSystemNotice || it.isError || it.approvalId) continue;
    const cleanText = sanitizePublicAssistantText(it.text);
    if (!cleanText.trim()) continue;
    const id = it.messageId ?? it.id;
    let startedAt = starts.get(id);
    if (startedAt === undefined && it.createdAt) {
      for (let j = i - 1; j >= 0; j -= 1) {
        if (chat[j]?.role === "user" && chat[j]?.createdAt) { startedAt = chat[j]!.createdAt; break; }
      }
    }
    const endTs = it.createdAt && startedAt && it.createdAt >= startedAt ? it.createdAt : now;
    return { id, text: cleanText, elapsedMs: startedAt ? Math.max(0, endTs - startedAt) : 0 };
  }
  return null;
}

export function useDesktopAlerts(params: {
  readonly enabled: boolean; readonly data: ConsoleProjection | null;
  readonly chatApprovals: readonly ChatApprovalCard[];
  readonly activeStreams: readonly StreamDraft[]; readonly totalPending: number;
}): void {
  const trackerRef = useRef<DesktopAlertTrackerState>(createInitialAlertTracker());
  const streamStartRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    for (const st of params.activeStreams) {
      if (st.messageId && !streamStartRef.current.has(st.messageId)) streamStartRef.current.set(st.messageId, Date.now());
    }
  }, [params.activeStreams]);
  useEffect(() => {
    if (!params.enabled) return;
    if (typeof document !== "undefined") document.title = formatWindowTitle(params.totalPending);
    void setNativeAppBadge(params.totalPending);
  }, [params.enabled, params.totalPending]);
  useEffect(() => {
    if (!params.enabled || !params.data) return;
    const { data, chatApprovals, totalPending } = params;
    const pendingIds: string[] = [];
    let pendingSummary = "";
    const pushPending = (id: string, text: string) => { pendingIds.push(id); if (!pendingSummary) pendingSummary = text; };
    for (const d of data.snapshot.pendingHeadDecisions ?? []) if (d.state === "pending") pushPending(`hd:${d.id}`, `${d.headTitle}请你拍板：${d.question || d.summary}`);
    for (const a of chatApprovals) if (a.state === "pending") pushPending(`ca:${a.id}`, a.summary);
    for (const a of data.approvals) if (a.state === "pending") pushPending(`ap:${a.id}`, `${a.who}：${a.what}`);
    for (const [k, sc] of Object.entries(data.scenes)) if (sc?.awaitingTakeover) pushPending(`tk:${sc.roleId || k}`, "网页正等待你亲自登录或验证");
    for (const tree of Object.values(data.missionTrees)) {
      for (const inc of tree.incidents ?? []) if (inc.state === "escalated" && inc.escalatedTo === "owner") pushPending(`inc:${inc.id}`, inc.resolutionNote || "有任务异常升级等待你决定");
    }
    const completedMissions = [...data.snapshot.missions, ...(data.snapshot.completedMissions ?? [])]
      .filter(m => m.controlState === "completed").map(m => ({ id: m.id, title: m.title }));
    const now = Date.now();
    const windowInactive = typeof document !== "undefined" && (document.hidden || (typeof document.hasFocus === "function" && !document.hasFocus()));
    const { next, alerts } = evaluateDesktopAlerts(
      trackerRef.current,
      { totalPending, pendingIds, pendingSummary, completedMissions, latestReply: resolveLatestReply(data.chat, streamStartRef.current, now) },
      { now, windowInactive },
    );
    trackerRef.current = next;
    for (const alert of alerts) void sendNativeDesktopNotification(alert);
  }, [params.enabled, params.data, params.chatApprovals, params.totalPending]);
}
