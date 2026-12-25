import type { ConsoleSnapshot, InboxMessage, MessageInput } from "@pios/contracts";
import type { CommandErrorContext } from "./ipc-errors.ts";
import type { ConsoleProjection } from "./types.ts";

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

export function createFastMessageSubmitter(deps: {
  readonly submitBusiness: (message: MessageInput, ctx: CommandErrorContext) => Promise<InboxMessage>;
  readonly getSnapshot: () => ConsoleSnapshot;
  readonly setSnapshot: (next: ConsoleSnapshot) => void;
  readonly buildProjection: () => ConsoleProjection;
  readonly triggerBackgroundSync: () => Promise<unknown>;
}) {
  return async function submitMessageFast(
    message: MessageInput,
  ): Promise<{ readonly projection: ConsoleProjection; readonly receipt: InboxMessage }> {
    const ctx: CommandErrorContext = message.targetMissionId ? "message_submit_mission" : "general";
    const receipt = await deps.submitBusiness(message, ctx);
    deps.setSnapshot(patchSnapshotWithSubmittedMessage(deps.getSnapshot(), receipt));
    const projection = deps.buildProjection();
    void deps.triggerBackgroundSync().catch(() => {});
    return { projection, receipt };
  };
}
