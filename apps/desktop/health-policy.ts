import { createHash } from "node:crypto";
import type { CompanyStore } from "../../packages/company/src/index.ts";
import { PRODUCT_MANIFEST, type DefectRecord, type MessageId, type WatchStateRecord } from "../../packages/contracts/src/index.ts";
import { reflectProposals } from "./evolution-reflect.ts";

const hour = 3_600_000, day = 24 * hour;
const budgetScope = "defect_filing_budget", healthScope = "hindsight_health", dailyScope = "daily_rule_reflection";
type Cause = Readonly<{ domain: string; component: string; code: string; phase: string; buildFamily: string }>;
type Observation = Cause & Readonly<{ at: number; evidenceRef: string; detail?: string; deterministic?: boolean; independent?: boolean }>;
type Hooks = { onFileDefect: (defect: DefectRecord, clientId: string) => void };
type Watch = Pick<CompanyStore, "getWatchState" | "upsertWatchState">;
type Ledger = Watch & Pick<CompanyStore, "getDefect" | "upsertDefect" | "listDefects">;

export function computeDefectFingerprint(input: Cause) {
  const fields = [input.domain, input.component, input.code, input.phase, input.buildFamily].map(value => {
    const token = value.trim().normalize("NFKC").toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.+-]{0,95}$/.test(token)) throw Error("invalid_defect_dimension");
    return token;
  });
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}
export function isExcludedDefectCode(code: string, detail = "") {
  return /\b(?:unauthorized|login_required|login_failed|paused|cancelled|canceled|sleep|offline|transport_failed|dns_failed|proxy_unavailable)\b|未登录|登录失败|鉴权失败|主动暂停|已取消|系统睡眠|断网|代理不可用/i.test(`${code.trim()} ${detail}`);
}
function save(store: Watch, scope: string, prior: WatchStateRecord | undefined, data: unknown, nextAt = 0, failures = 0) {
  const rev = prior?.rev ?? 0;
  return store.upsertWatchState({ scope, cursor: JSON.stringify(data), nextAt, failures, leaseUntil: 0, rev: rev + 1 }, rev);
}
function update(store: Ledger, old: DefectRecord, patch: Partial<Pick<DefectRecord, "missionId" | "state" | "nextAt">>) {
  return store.upsertDefect({ ...old, ...patch, rev: old.rev + 1 }, old.rev);
}
export function changeDefectState(store: Ledger, fp: string, state: "verifying" | "closed") {
  const old = store.getDefect(fp);
  if (!old || !(state === "verifying" ? old.state === "filed" : old.state === "verifying")) throw Error("invalid_defect_transition");
  return update(store, old, { state });
}

type Slot = { fp: string; at: number; pending: boolean };
function budget(store: Watch, at: number) {
  const row = store.getWatchState(budgetScope);
  const slots: Slot[] = row ? JSON.parse(row.cursor) : [];
  if (!Array.isArray(slots) || slots.some(s => !Number.isSafeInteger(s.at) || typeof s.fp !== "string")) throw Error("invalid_budget");
  return { row, slots: slots.filter(s => s.pending || at - s.at < day) };
}
// Reserve before delivery. A crash between transactions repeats the same inbox clientId, never a second order.
function deliver(store: Ledger, hooks: Hooks, slot: Slot) {
  let defect = store.getDefect(slot.fp);
  if (!defect) throw Error("missing_defect");
  if (defect.state === "confirmed") defect = update(store, defect, { state: "filed", nextAt: slot.at + day });
  if (defect.state === "filed") hooks.onFileDefect(defect, `defect-${slot.fp}-${slot.at}`);
  const { row, slots } = budget(store, slot.at);
  save(store, budgetScope, row, slots.map(s => s.fp === slot.fp && s.at === slot.at ? { ...s, pending: false } : s));
  return defect;
}
function file(store: Ledger, at: number, item: DefectRecord, hooks: Hooks) {
  const { row, slots } = budget(store, at);
  const recent = slots.filter(s => at - s.at < hour);
  const same = slots.find(s => s.fp === item.fp);
  const due = Math.max(item.nextAt, same ? same.at + day : 0, recent.length >= 2 ? recent[0]!.at + hour : 0);
  if (at < due || same?.pending) return { action: "deferred", defect: item.nextAt === due ? item : update(store, item, { nextAt: due }) };
  const slot = { fp: item.fp, at, pending: true };
  save(store, budgetScope, row, [...slots, slot]);
  return { action: "filed", defect: deliver(store, hooks, slot) };
}
export function observeDefect(store: Ledger, obs: Observation, hooks: Hooks) {
  if (isExcludedDefectCode(obs.code, obs.detail)) return { action: "excluded" };
  const { at, evidenceRef } = obs, fp = computeDefectFingerprint(obs), old = store.getDefect(fp);
  const active = old?.state === "filed" || old?.state === "verifying";
  const corroborated = old?.state === "suspect" && at >= old.lastAt && at - old.lastAt <= 600_000 &&
    (old.evidenceRef !== evidenceRef || obs.independent);
  if (old?.state === "suspect" && old.evidenceRef === evidenceRef && !obs.independent && !obs.deterministic)
    return { action: "suspect", defect: old };
  const confirmed = obs.deterministic || corroborated || old?.state === "confirmed";
  const state = active ? old.state : confirmed ? "confirmed" : "suspect";
  const rev = old?.rev ?? 0;
  const defect = store.upsertDefect({ fp, state, evidenceRef, missionId: old?.missionId ?? null,
    nextAt: old?.nextAt ?? 0, rev: rev + 1 }, rev);
  return state === "confirmed" ? file(store, at, defect, hooks) : { action: state, defect };
}

// Both the engine's own retry timer and the slower patrol use this one durable rolling window.
type Health = { restarts: number[]; pending: number; tripped?: boolean };
function health(store: Watch, at: number) {
  const row = store.getWatchState(healthScope);
  const data: Health = row ? JSON.parse(row.cursor) : { restarts: [], pending: 0 };
  if (!Array.isArray(data.restarts) || !data.restarts.every(Number.isSafeInteger)) throw Error("invalid_health_window");
  data.restarts = data.restarts.filter(t => at - t < hour);
  return { row, data };
}
export function recentRestarts(store: Watch, at: number) { return health(store, at).data.restarts.length; }
export function reserveRestart(store: Watch, at: number) {
  const { row, data } = health(store, at);
  if (data.restarts.length >= 2) return false;
  data.restarts.push(at);
  save(store, healthScope, row, { ...data, tripped: false }, at + 2_000 * data.restarts.length);
  return true;
}
type Engine = {
  healthSnapshot(): { enabled: boolean; state: string; pendingCount: number; lastError: string | null;
    recentRestarts: number; local?: boolean; retryPending?: boolean };
  restartOwned(): void; degradeLocal(): void;
};
type Learning = Parameters<typeof reflectProposals>[0];
export function createRoutineHealthGuard(deps: Hooks & { store: Ledger; hindsight: Engine; local: Learning }) {
  const { store, hindsight, local } = deps;
  let nextCheck = -1, nextFiling = 0;
  function inspect(at: number) {
    const snapshot = hindsight.healthSnapshot();
    if (!snapshot.enabled) return;
    const { state, pendingCount, lastError } = snapshot;
    const { row, data } = health(store, at);
    if (snapshot.retryPending || (row && at < row.nextAt)) return;
    const stuck = state === "ready" && pendingCount > 0 && pendingCount >= data.pending && !!lastError;
    if (!stuck && state !== "down" && state !== "error") {
      if (row?.failures || data.tripped || data.pending !== pendingCount)
        save(store, healthScope, row, { ...data, pending: pendingCount, tripped: false });
      return;
    }
    if (isExcludedDefectCode(lastError ?? "") || lastError === "denied" || snapshot.local === false) {
      if (row?.failures) save(store, healthScope, row, data);
      return;
    }
    const failures = (row?.failures ?? 0) + 1;
    data.pending = pendingCount;
    if (failures < 3) { save(store, healthScope, row, data, 0, failures); return; }
    if (reserveRestart(store, at)) { hindsight.restartOwned(); return; }
    hindsight.degradeLocal();
    observeDefect(store, { domain: "memory", component: "hindsight", code: "restart_budget_exhausted",
      phase: stuck ? "sync" : "health", buildFamily: PRODUCT_MANIFEST.buildId, at,
      evidenceRef: `hindsight:${at}`, deterministic: true }, deps);
    save(store, healthScope, row, { ...data, tripped: true }, data.restarts[0]! + hour);
  }
  function daily(at: number) {
    if (at < nextCheck) return;
    const first = nextCheck === -1;
    const row = store.getWatchState(dailyScope);
    nextCheck = row && row.nextAt > at ? row.nextAt : at + 300_000;
    if (first || (row && row.nextAt > at)) return;
    const seen = new Set<string>(row ? JSON.parse(row.cursor) : []);
    const { evidence, proposals } = local.proposals();
    const covered = new Set(proposals.filter(p => p.status !== "dismissed" && p.status !== "reverted").flatMap(p => p.evidence));
    if (!evidence.some(e => !covered.has(e.id) && !seen.has(e.id))) return;
    reflectProposals(local);
    save(store, dailyScope, row, evidence.map(e => e.id), at + day);
    nextCheck = at + day;
  }
  function retry(at: number) {
    if (at < nextFiling) return;
    nextFiling = at + 60_000;
    for (const slot of budget(store, at).slots) if (slot.pending) deliver(store, deps, slot);
    for (const d of store.listDefects()) if (d.state === "confirmed" && d.nextAt <= at) file(store, at, d, deps);
  }
  return {
    tick(at: number) {
      for (const step of [retry, inspect, daily]) {
        try { step(at); } catch { /* A maintenance failure never interrupts scheduling or the other checks. */ }
      }
    },
    link(fp: string, messageId: MessageId, source: Pick<CompanyStore, "getMessageResult">) {
      const id = source.getMessageResult(messageId).outputs.find(o => o.missionId)?.missionId;
      const defect = store.getDefect(fp);
      if (id && defect?.state === "filed" && id !== defect.missionId) update(store, defect, { missionId: id });
    },
  };
}
