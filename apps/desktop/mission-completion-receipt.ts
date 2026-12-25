import type { CompanyStore } from "../../packages/company/src/index.ts";
import { missionReceiptPrefix } from "../../packages/company/src/inbox.ts";
import type { InboxMessage, MissionId, RunId } from "../../packages/contracts/src/index.ts";
import { collectMissionDeliveryFacts, formatMissionCompletionReceipt } from "./mission-delivery-facts.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";

export function isMissionCompletionReceipt(message: Pick<InboxMessage, "clientId">) {
  return message.clientId.startsWith(missionReceiptPrefix);
}

export function emitMissionCompletionReceipt(store: CompanyStore, missionId: MissionId, enqueue: (id: RunId) => void,
  workspaces?: MissionWorkspacesService) {
  const root = store.getMission(missionId);
  if (root.controlState !== "completed" || !root.resultArtifactId) return;
  const { source, completionPath, conclusion } = store.missionCompletionReceiptContext(missionId);
  if (source.ephemeral || !completionPath) return;
  const facts = collectMissionDeliveryFacts(store, missionId, root.resultArtifactId, workspaces);
  const artifactTitle = store.getArtifact(root.resultArtifactId).title;
  const formatted = formatMissionCompletionReceipt({ title: root.title, goal: root.goal, conclusion, artifactTitle, completionPath }, facts);
  const { queued } = store.acceptMissionCompletionReceipt({ missionId, ...formatted,
    pushedToOriginMain: facts.pushedToOriginMain, bundleStatus: facts.bundle.status, missingCount: facts.missingItems.length });
  if (queued) enqueue(queued.id);
}

export function recoverPendingCompletionReceipts(store: CompanyStore, enqueue: (id: RunId) => void,
  workspaces: MissionWorkspacesService | undefined, onError: (error: unknown) => void) {
  for (const id of store.pendingMissionCompletionReceipts()) {
    try { emitMissionCompletionReceipt(store, id, enqueue, workspaces); }
    catch (error) { onError(error); }
  }
}
