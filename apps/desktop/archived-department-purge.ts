import type { DepartmentId } from "../../packages/contracts/src/index.ts";
import type { CompanyStore } from "../../packages/company/src/index.ts";

const MAX_TIMER_MS = 2_147_000_000;
const RETRY_MS = 60_000;
type PurgeStore = Pick<CompanyStore, "onCommit" | "purgeExpiredArchivedDepartments" | "nextArchivedDepartmentPurgeDelay"> &
  Partial<Pick<CompanyStore, "listPurgedDepartmentIds">>;

/** Starts only when the host has finished binding IPC. All work stays local to the single writer. */
export function createArchivedDepartmentPurgeObserver(store: PurgeStore, options?: { onPurged?(id: DepartmentId): void }) {
  let stopActive: (() => void) | undefined;
  function start() {
    if (stopActive) return stopActive;
    let stopped = false, busy = false, retrying = false, recovered = false;
    let checkedDue = false;
    let unsubscribe: (() => void) | undefined;
    let immediate: ReturnType<typeof setImmediate> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timerTarget = Infinity;
    const pendingWorkspaceCleanup = new Set<DepartmentId>();

    function cancelTimer() {
      clearTimeout(timer);
      timer = undefined;
      timerTarget = Infinity;
    }

    function schedule(delay: number | null) {
      if (stopped) return;
      if (delay === null) return cancelTimer();
      const chunk = Math.min(delay, MAX_TIMER_MS);
      const target = performance.now() + chunk;
      // A commit may reveal an earlier deadline, but need not postpone an already scheduled check.
      if (timer && timerTarget <= target + 1) return;
      cancelTimer();
      timerTarget = target;
      timer = setTimeout(() => {
        cancelTimer();
        sweep();
      }, chunk);
      timer.unref();
    }

    function retry() {
      retrying = true;
      cancelTimer();
      schedule(RETRY_MS);
    }

    function defer(work: () => void) {
      if (stopped || immediate) return;
      immediate = setImmediate(() => {
        immediate = undefined;
        if (!stopped) work();
      });
      immediate.unref();
    }

    function onCommit() {
      if (stopped || busy || retrying) return;
      defer(() => {
        if (retrying) return;
        try { schedule(store.nextArchivedDepartmentPurgeDelay()); } catch { retry(); }
      });
    }

    function sweep() {
      if (stopped || busy) return;
      busy = true;
      retrying = false;
      try {
        unsubscribe ??= store.onCommit(onCommit);
        const result = store.purgeExpiredArchivedDepartments();
        for (const id of result.purgedDepartmentIds) pendingWorkspaceCleanup.add(id);
        if (!recovered) {
          // Reconcile commitments made before a crash or a failed workspace-index write on an earlier boot.
          for (const id of store.listPurgedDepartmentIds?.() ?? []) pendingWorkspaceCleanup.add(id);
          recovered = true;
        }
        for (const id of pendingWorkspaceCleanup) {
          try {
            options?.onPurged?.(id);
            pendingWorkspaceCleanup.delete(id);
          } catch { /* Keep this ID for retry; continue with other groups. */ }
        }
        // Recheck the exact 60-day boundary at +1 ms once. If it is still due afterwards,
        // a safety guard (or a stationary clock) is holding it back; do not poll at 1 ms.
        const due = result.nextDueInMs === 1;
        if (pendingWorkspaceCleanup.size || (due && checkedDue)) retry();
        else schedule(result.nextDueInMs);
        checkedDue = due;
      } catch {
        // SQLite contention and peripheral failures must not stop the host.
        retry();
      } finally { busy = false; }
    }

    const stop = () => {
      if (stopped) return;
      stopped = true;
      stopActive = undefined;
      clearImmediate(immediate);
      immediate = undefined;
      cancelTimer();
      unsubscribe?.();
      unsubscribe = undefined;
      pendingWorkspaceCleanup.clear();
    };
    stopActive = stop;
    defer(sweep);
    return stop;
  }
  return Object.freeze({ start });
}
