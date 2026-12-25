import { isCliKind } from "../../contracts/src/index.ts";
import {
  buildDialogCacheKey, canonicalToolParameters, dialogBytes, sha256Hex, startDialog, userDialogMessage,
  type AdapterIO, type DirectDialogCache, type ModelContext, type Obj,
} from "../../runtime/src/index.ts";

export type DialogPrefix = { dialog: Obj[]; length: number; publish?: ReturnType<DirectDialogCache["begin"]>["commit"] };

export function dialogLayoutHash(io: Pick<AdapterIO, "system" | "tools">) {
  return { systemHash: sha256Hex(io.system), toolsHash: sha256Hex(JSON.stringify(canonicalToolParameters(io.tools))) };
}

export function beginDialogPrefix(ctx: ModelContext, io: AdapterIO, cache?: DirectDialogCache): DialogPrefix {
  const { channel, entry, generation } = io.account;
  const { companyId, roleId, threadKey } = ctx;
  const cold = () => ({ dialog: startDialog(io), length: 0 });
  // Project runs each receive a fresh ledger snapshot, even when a provider cache key is shared.
  if (ctx.target?.kind !== "chat" || !cache || !io.deferDialogCommit || !companyId || !roleId || !threadKey ||
      ctx.ephemeral || ctx.oneShot || isCliKind(channel.kind) || typeof io.contextFingerprint !== "string") return cold();

  const { model, thinking, fast } = ctx.modelRoute.sent;
  const key = buildDialogCacheKey({ companyId, roleId, threadKey, channelId: channel.id, model,
    accountScope: JSON.stringify([entry.scope, generation, channel.kind, channel.endpoint, thinking, fast]), ...dialogLayoutHash(io) });
  const { entry: saved, commit: publish } = cache.begin(key, io.turnPrompt !== undefined);
  if (saved && io.turnPrompt !== undefined) {
    const changed = saved.contextFingerprint !== io.contextFingerprint;
    if (!changed || io.contextBaseline !== undefined) {
      const prompt = changed ? `[上下文更新]\n${io.contextBaseline}\n\n${io.turnPrompt}` : io.turnPrompt;
      const message = userDialogMessage(channel.kind, prompt, io.images);
      if (saved.approxBytes + dialogBytes([message]) - 1 <= cache.maxDialogBytes) {
        const length = saved.dialog.length;
        saved.dialog.push(message);
        return { dialog: saved.dialog, length, publish };
      }
    }
  }
  return { ...cold(), publish };
}
