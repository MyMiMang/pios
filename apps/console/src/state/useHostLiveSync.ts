import { useEffect, useRef, useState } from "react";
import type { CompanyEventEnvelope, Identity } from "@pios/contracts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleTransport, StreamDraft } from "../api/types.ts";

interface HostLiveSyncParams {
  readonly transport: ConsoleTransport | null;
  readonly identity: Identity | null;
  readonly initialized: boolean;
  readonly initialCursor: number;
  readonly onReconcile: (events?: readonly CompanyEventEnvelope[]) => Promise<number>;
}

const LONG_POLL_MS = 4000;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => { window.setTimeout(resolve, ms); });
}

export function isSceneTriggerEvent(kind: string): boolean {
  return kind.startsWith("tool.")
    || kind.startsWith("browser.")
    || kind === "tools.policy.changed"
    || kind === "artifact.revision_requested";
}

export function isLearningTriggerEvent(ev: CompanyEventEnvelope): boolean {
  return ev.entityType === "memory"
    || ev.entityType === "proposal"
    || ev.kind === "approval.cancelled"
    || ev.kind.startsWith("rule.")
    || ev.kind.startsWith("memory.")
    || ev.kind.startsWith("evolution.");
}

export function useHostLiveSync({
  transport,
  identity,
  initialized,
  initialCursor,
  onReconcile,
}: HostLiveSyncParams): readonly StreamDraft[] {
  const [streams, setStreams] = useState<readonly StreamDraft[]>([]);
  const reconcileRef = useRef(onReconcile);
  reconcileRef.current = onReconcile;
  const initCursorRef = useRef(initialCursor);
  initCursorRef.current = initialCursor;

  useEffect(() => {
    if (!transport || transport.mode !== "host" || !initialized) {
      setStreams([]);
      return;
    }
    const eventsAfter = transport.eventsAfter;
    const streamAfter = transport.streamAfter;
    if (!eventsAfter || !streamAfter) return;

    let cancelled = false;
    // Keep events.after cursor strictly independent; never jump over unconsumed events with scene watermarks.
    let eventCursor = initCursorRef.current;

    async function runEventLoop() {
      while (!cancelled) {
        try {
          let page = await eventsAfter!(eventCursor, LONG_POLL_MS);
          if (cancelled) return;
          const batch: CompanyEventEnvelope[] = [...page.events];
          eventCursor = page.nextCursor;
          while (page.hasMore && !cancelled) {
            page = await eventsAfter!(eventCursor, 0);
            if (cancelled) return;
            eventCursor = page.nextCursor;
            batch.push(...page.events);
          }
          if (batch.length > 0 && !cancelled) {
            await reconcileRef.current(batch);
          }
        } catch (err) {
          if (cancelled) return;
          if (isConsoleApiError(err) && err.code === "cursor_expired") {
            try {
              eventCursor = await reconcileRef.current();
            } catch {
              await sleep(1000);
            }
          } else {
            await sleep(900);
          }
        }
      }
    }

    async function runStreamLoop() {
      let bootId = identity?.bootId;
      let streamCursor = 0;
      const drafts = new Map<string, StreamDraft>();

      const flush = () => {
        if (!cancelled) setStreams([...drafts.values()]);
      };

      while (!cancelled) {
        try {
          const page = await streamAfter!(streamCursor, bootId, LONG_POLL_MS);
          if (cancelled) return;
          const bootChanged = Boolean(bootId && page.bootId !== bootId);
          if (page.gap || bootChanged) {
            drafts.clear();
            flush();
            bootId = page.bootId;
            streamCursor = page.nextCursor;
            try {
              await reconcileRef.current();
            } catch {
              // Retry on next cycle.
            }
            continue;
          }

          bootId = page.bootId;
          streamCursor = page.nextCursor;
          let sawSettled = false;

          for (const frame of page.frames) {
            const key = `${frame.runId}:${frame.attempt}`;
            if (frame.kind === "started") {
              drafts.set(key, {
                key,
                runId: frame.runId,
                attempt: frame.attempt,
                messageId: frame.messageId,
                missionId: frame.missionId,
                text: "",
              });
            } else if (frame.kind === "delta") {
              const prev = drafts.get(key);
              drafts.set(key, {
                key,
                runId: frame.runId,
                attempt: frame.attempt,
                messageId: frame.messageId ?? prev?.messageId ?? null,
                missionId: frame.missionId ?? prev?.missionId ?? null,
                text: (prev?.text ?? "") + frame.text,
              });
            } else if (frame.kind === "settled") {
              drafts.delete(key);
              sawSettled = true;
            }
          }

          if (page.frames.length > 0) flush();
          if (sawSettled && !cancelled) {
            try {
              await reconcileRef.current();
            } catch {
              // Event loop will also reconcile.
            }
          }
        } catch {
          if (cancelled) return;
          await sleep(900);
        }
      }
    }

    void runEventLoop();
    void runStreamLoop();

    return () => {
      cancelled = true;
      setStreams([]);
    };
  }, [transport, identity, initialized]);

  return streams;
}
