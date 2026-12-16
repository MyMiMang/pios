import { useEffect, useRef, useState } from "react";
import type { Identity } from "@pios/contracts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleTransport, StreamDraft } from "../api/types.ts";

interface HostLiveSyncParams {
  readonly transport: ConsoleTransport | null;
  readonly identity: Identity | null;
  readonly initialized: boolean;
  readonly initialCursor: number;
  readonly onReconcile: () => Promise<number>;
}

const LONG_POLL_MS = 4000;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => { window.setTimeout(resolve, ms); });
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
  const cursorRef = useRef(initialCursor);
  if (initialCursor > cursorRef.current) cursorRef.current = initialCursor;

  useEffect(() => {
    if (!transport || transport.mode !== "host" || !initialized) {
      setStreams([]);
      return;
    }
    const eventsAfter = transport.eventsAfter;
    const streamAfter = transport.streamAfter;
    if (!eventsAfter || !streamAfter) return;

    let cancelled = false;
    cursorRef.current = initialCursor;

    async function runEventLoop() {
      while (!cancelled) {
        try {
          let page = await eventsAfter!(cursorRef.current, LONG_POLL_MS);
          if (cancelled) return;
          let gotEvents = page.events.length > 0;
          cursorRef.current = page.nextCursor;
          while (page.hasMore && !cancelled) {
            page = await eventsAfter!(cursorRef.current, 0);
            if (cancelled) return;
            cursorRef.current = page.nextCursor;
            if (page.events.length > 0) gotEvents = true;
          }
          if (gotEvents && !cancelled) {
            const syncedCursor = await reconcileRef.current();
            if (syncedCursor > cursorRef.current) cursorRef.current = syncedCursor;
          }
        } catch (err) {
          if (cancelled) return;
          if (isConsoleApiError(err) && err.code === "cursor_expired") {
            try {
              cursorRef.current = await reconcileRef.current();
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
              const syncedCursor = await reconcileRef.current();
              if (syncedCursor > cursorRef.current) cursorRef.current = syncedCursor;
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
              const syncedCursor = await reconcileRef.current();
              if (syncedCursor > cursorRef.current) cursorRef.current = syncedCursor;
            } catch {
              // Next event loop will also reconcile.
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
