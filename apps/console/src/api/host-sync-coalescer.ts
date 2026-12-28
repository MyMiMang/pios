import {
  PROACTIVE_ACK_PREFIX, PROACTIVE_REMINDER_PREFIX,
  type InboxMessage, type MessageId, type MessageResult,
} from "@pios/contracts";

export const LOW_FREQ_ADMIN_TTL_MS = 15_000;
const VOICE_CLIENT_PREFIX = "voice-mode:";

export interface SyncOptions {
  readonly full?: boolean;
}

export function isTerminalMessageResult(res: MessageResult | undefined): boolean {
  if (!res) return false;
  if (res.outputs.length > 0 || res.supplementReceipt !== undefined) return true;
  if (res.runs.length === 0) return false;
  return res.runs.every(
    r => r.state === "succeeded" || r.state === "failed" || r.state === "cancelled",
  );
}

export function selectMessagesNeedingResult(
  messages: readonly InboxMessage[],
  repliedIds: ReadonlySet<MessageId>,
  liveMsgIds: ReadonlySet<MessageId>,
  messageResults: Readonly<Record<string, MessageResult | undefined>>,
  full: boolean,
): readonly InboxMessage[] {
  const voiceAckedIds = new Set<MessageId>();
  for (const msg of messages) {
    if (!msg.clientId.startsWith(PROACTIVE_ACK_PREFIX)) continue;
    if (msg.replyToId) voiceAckedIds.add(msg.replyToId);
    const rawSuffix = msg.clientId.slice(PROACTIVE_ACK_PREFIX.length);
    const baseId = rawSuffix.endsWith("-voice-result")
      ? rawSuffix.slice(0, -"-voice-result".length)
      : rawSuffix;
    if (baseId) voiceAckedIds.add(baseId as MessageId);
  }
  return messages
    .filter(msg => {
      if (
        msg.clientId.startsWith(PROACTIVE_ACK_PREFIX)
        || msg.clientId.startsWith(PROACTIVE_REMINDER_PREFIX)
      ) {
        return false;
      }
      if (msg.clientId.startsWith(VOICE_CLIENT_PREFIX) && voiceAckedIds.has(msg.id)) {
        return false;
      }
      return !repliedIds.has(msg.id) && !liveMsgIds.has(msg.id);
    })
    .slice(-20)
    .filter(msg => full || !isTerminalMessageResult(messageResults[msg.id]));
}

interface TrailingSlot<T> {
  full: boolean;
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

/**
 * Single-flight coalescer: at most one sync runs at a time, and any number of concurrent
 * callers arriving mid-flight share a single trailing rerun (promoting `full: true` if any requested it).
 */
export function createSyncCoalescer<T>(
  execute: (opts: { readonly full: boolean }) => Promise<T>,
) {
  let inFlight: Promise<T> | null = null;
  let inFlightFull = false;
  let trailing: TrailingSlot<T> | null = null;

  function launch(full: boolean): Promise<T> {
    inFlightFull = full;
    const current = execute({ full }).finally(() => {
      if (inFlight === current) {
        inFlight = null;
        inFlightFull = false;
      }
      const next = trailing;
      if (next) {
        trailing = null;
        launch(next.full).then(next.resolve, next.reject);
      }
    });
    inFlight = current;
    return current;
  }

  function run(opts?: SyncOptions): Promise<T> {
    const wantFull = Boolean(opts?.full);
    if (!inFlight) return launch(wantFull);

    // If an in-flight sync already covers the requested mode and no trailing rerun is queued,
    // schedule a single coalesced trailing run so post-mutation callers never observe stale data.
    if (!trailing) {
      let resolve!: (value: T) => void;
      let reject!: (err: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      trailing = { full: wantFull, promise, resolve, reject };
    } else if (wantFull) {
      trailing.full = true;
    }
    return trailing.promise;
  }

  return {
    run,
    isRunning: () => inFlight !== null,
    isRunningFull: () => inFlight !== null && inFlightFull,
  };
}
