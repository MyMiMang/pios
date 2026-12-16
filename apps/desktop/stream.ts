import type { Run, StreamFrame, StreamPage } from "../../packages/contracts/src/index.ts";
import { RuntimeError } from "../../packages/runtime/src/index.ts";

export function createStream(bootId: string) {
  const listeners = new Set<() => void>();
  function onFrame(ready: () => void) {
    listeners.add(ready);
    return () => { listeners.delete(ready); };
  }
  const frames: StreamFrame[] = [];
  let seq = 0, size = 0;
  function publish(run: Run, kind: StreamFrame["kind"], text = "") {
    const frame: StreamFrame = Object.freeze({
      seq: ++seq, runId: run.id, attempt: run.attempt, missionId: run.missionId, kind, text,
      messageId: run.target.kind === "chat" ? run.target.messageId : null,
    });
    frames.push(frame);
    size += text.length;
    while (size > 524_288 || frames.length > 2048) size -= frames.shift()!.text.length;
    for (const ready of listeners) queueMicrotask(ready);
  }
  function after(cursor: number, limit = 100, previousBoot = bootId): StreamPage {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500)
      throw new RuntimeError("invalid_cursor");
    const gap = previousBoot !== bootId || cursor > seq || cursor < (frames[0]?.seq ?? 1) - 1;
    const page = frames.filter(f => f.seq > (gap ? 0 : cursor)).slice(0, limit);
    return { bootId, frames: page, nextCursor: page.at(-1)?.seq ?? seq, watermark: seq, gap };
  }
  return Object.freeze({ publish, after, onFrame });
}
