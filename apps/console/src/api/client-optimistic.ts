import type { ConsoleSnapshot, InboxMessage, MessageId, MessageInput } from "@pios/contracts";
import { isConsoleApiError, type CommandErrorContext } from "./ipc-errors.ts";
import type { ConsoleProjection } from "./types.ts";

const MAX_PENDING_RECEIPTS = 32;
const MAX_BUSY_RETRIES = 2;
const MAX_RESTART_RETRIES = 3;

/**
 * Locally appends a newly accepted InboxMessage onto the cached ConsoleSnapshot
 * when it belongs to the active segment and has not yet appeared in snapshot.messages.
 */
export function patchSnapshotWithSubmittedMessage(
  snapshot: ConsoleSnapshot,
  receipt: InboxMessage,
): ConsoleSnapshot {
  if (receipt.segmentId !== snapshot.company.segmentId) {
    return snapshot;
  }
  const alreadyPresent = snapshot.messages.some(
    msg => msg.id === receipt.id || (Boolean(receipt.clientId) && msg.clientId === receipt.clientId),
  );
  if (alreadyPresent) {
    return snapshot;
  }
  return {
    ...snapshot,
    messages: [...snapshot.messages, receipt],
  };
}

interface PendingPatchedReceipt {
  readonly receipt: InboxMessage;
  readonly acceptedAtSyncEpoch: number;
}

/**
 * Preserves recently accepted receipts across an older in-flight `console.snapshot`
 * that began before `message.submit` returned, preventing newly confirmed messages
 * from briefly vanishing until the trailing sync finishes.
 */
export function createSubmittedMessagePatcher() {
  let syncEpoch = 0;
  let pending: PendingPatchedReceipt[] = [];

  return {
    beginSync(): number {
      syncEpoch += 1;
      return syncEpoch;
    },
    recordReceipt(receipt: InboxMessage): void {
      pending = pending.filter(
        item => item.receipt.id !== receipt.id && (!receipt.clientId || item.receipt.clientId !== receipt.clientId),
      );
      pending.push({ receipt, acceptedAtSyncEpoch: syncEpoch });
      if (pending.length > MAX_PENDING_RECEIPTS) {
        pending = pending.slice(-MAX_PENDING_RECEIPTS);
      }
    },
    applyToSnapshot(snapshot: ConsoleSnapshot, completedSyncEpoch: number): ConsoleSnapshot {
      if (pending.length === 0) return snapshot;
      const presentIds = new Set(snapshot.messages.map(m => m.id));
      const presentClientIds = new Set(snapshot.messages.map(m => m.clientId).filter(Boolean));
      const kept: PendingPatchedReceipt[] = [];
      let next = snapshot;
      for (const item of pending) {
        const alreadyInServer = presentIds.has(item.receipt.id)
          || (Boolean(item.receipt.clientId) && presentClientIds.has(item.receipt.clientId));
        if (alreadyInServer || completedSyncEpoch > item.acceptedAtSyncEpoch) {
          continue;
        }
        kept.push(item);
        next = patchSnapshotWithSubmittedMessage(next, item.receipt);
      }
      pending = kept;
      return next;
    },
    clear(): void {
      pending = [];
    },
  };
}

export function createFastMessageSubmitter(deps: {
  readonly submitBusiness: (message: MessageInput, ctx: CommandErrorContext) => Promise<InboxMessage>;
  readonly getSnapshot: () => ConsoleSnapshot;
  readonly setSnapshot: (next: ConsoleSnapshot) => void;
  readonly buildProjection: () => ConsoleProjection;
  readonly triggerBackgroundSync: () => Promise<unknown>;
  readonly onReceiptAccepted?: (receipt: InboxMessage) => void;
}) {
  return async function submitMessageFast(
    message: MessageInput,
  ): Promise<{ readonly projection: ConsoleProjection; readonly receipt: InboxMessage }> {
    const ctx: CommandErrorContext = message.targetMissionId ? "message_submit_mission" : "general";
    const receipt = await deps.submitBusiness(message, ctx);
    deps.onReceiptAccepted?.(receipt);
    deps.setSnapshot(patchSnapshotWithSubmittedMessage(deps.getSnapshot(), receipt));
    const projection = deps.buildProjection();
    void deps.triggerBackgroundSync().catch(() => {});
    return { projection, receipt };
  };
}

/** Local IPC errors guaranteed to occur before the sidecar business handler executes. */
export function isUnsentTransientSendError(err: unknown): boolean {
  return isConsoleApiError(err) && (err.code === "ipc_busy" || err.code === "ipc_restarting");
}

/** Local IPC errors where the request may already have persisted on the sidecar. */
export function isAmbiguousSendError(err: unknown): boolean {
  return isConsoleApiError(err)
    && (err.code === "ipc_timeout" || err.code === "unavailable" || err.code === "transport_error");
}

export type ResilientSendOutcome<T> =
  | { readonly kind: "sent"; readonly value: T }
  | { readonly kind: "recovered_local"; readonly messageId: MessageId | null }
  | { readonly kind: "recovered_remote"; readonly projection: ConsoleProjection; readonly messageId: MessageId };

export interface RunResilientSendOptions<T> {
  readonly send: () => Promise<T>;
  readonly findLocallyDelivered?: () => MessageId | null | undefined;
  readonly reconcileFromServer?: () => Promise<{ readonly projection: ConsoleProjection; readonly messageId: MessageId } | null>;
  readonly waitUntilConnected?: () => Promise<boolean>;
  readonly delayMs?: (ms: number) => Promise<void>;
  readonly maxBusyRetries?: number;
  readonly maxRestartRetries?: number;
}

const defaultDelayMs = (ms: number): Promise<void> =>
  new Promise(resolve => { globalThis.setTimeout(resolve, ms); });

function waitWithReconnectWake(
  ms: number,
  delayFn: (ms: number) => Promise<void>,
  waitUntilConnected?: () => Promise<boolean>,
): Promise<void> {
  const timer = delayFn(ms);
  if (!waitUntilConnected) return timer;
  return Promise.race([timer, waitUntilConnected().then(() => undefined, () => undefined)]);
}

/**
 * Wraps idempotent chat send/control calls (`clientId`-keyed) so transient unsent
 * `ipc_busy`/`ipc_restarting` glitches retry automatically instead of bouncing drafts,
 * and ambiguous delivery failures (`ipc_timeout`/`unavailable`/`transport_error`)
 * reconcile against server state before ever rolling back an already-persisted message.
 */
export async function runResilientSend<T>(
  opts: RunResilientSendOptions<T>,
): Promise<ResilientSendOutcome<T>> {
  const delayFn = opts.delayMs ?? defaultDelayMs;
  const maxBusy = opts.maxBusyRetries ?? MAX_BUSY_RETRIES;
  const maxRestart = opts.maxRestartRetries ?? MAX_RESTART_RETRIES;
  let busyAttempts = 0;
  let restartAttempts = 0;

  while (true) {
    try {
      const value = await opts.send();
      return { kind: "sent", value };
    } catch (err) {
      if (isUnsentTransientSendError(err) && isConsoleApiError(err)) {
        if (err.code === "ipc_busy" && busyAttempts < maxBusy) {
          busyAttempts += 1;
          const waitMs = Math.min(Math.max(err.retryAfterMs ?? 350 * busyAttempts, 150), 2000);
          await delayFn(waitMs);
          continue;
        }
        if (err.code === "ipc_restarting" && restartAttempts < maxRestart) {
          restartAttempts += 1;
          const waitMs = Math.min(Math.max(err.retryAfterMs ?? 900 * restartAttempts, 300), 3000);
          await waitWithReconnectWake(waitMs, delayFn, opts.waitUntilConnected);
          continue;
        }
      }

      if (isAmbiguousSendError(err)) {
        const localHit = opts.findLocallyDelivered?.();
        if (localHit !== undefined && localHit !== null) {
          return { kind: "recovered_local", messageId: localHit };
        }
        if (opts.reconcileFromServer) {
          try {
            const remoteHit = await opts.reconcileFromServer();
            if (remoteHit) {
              return { kind: "recovered_remote", projection: remoteHit.projection, messageId: remoteHit.messageId };
            }
          } catch {
            // Fall through to surface the original delivery error.
          }
        }
      }

      throw err;
    }
  }
}
