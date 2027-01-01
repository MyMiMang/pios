import { isAbsolute, relative, resolve, sep } from "node:path";
import { classifyToolEffectTier, type ToolEffectTier } from "../../packages/company/src/index.ts";
import { isGitRepo, localWriteSnapshot } from "../../packages/platform/src/git-collab.ts";
import { entry, verifyChain } from "../../packages/platform/src/index.ts";
import type { ActiveAttempt } from "./gateway.ts";
import { redactTraceText } from "./tool-trace.ts";
import type { WorktreeEntry } from "./worker-worktree.ts";

type Checkout = Parameters<typeof localWriteSnapshot>[0];
export type PendingEffect = Readonly<{ token: string; tool: string; tier: ToolEffectTier; checkout?: Checkout }>;
export type LocalScope = () => WorktreeEntry | string | null;
export const reconciledKey = "local_write_timeout_reconciled";

function contained(root: string, raw: unknown) {
  if (typeof raw !== "string" || !raw.trim() || raw.startsWith("~")) return false;
  const path = resolve(root, raw), rel = relative(root, path);
  if (isAbsolute(rel) || rel.split(sep).some(p => p === ".." || /^\.git$/i.test(p))) return false;
  verifyChain(path);
  const st = entry(path);
  return !st || st.isDirectory() || st.nlink === 1;
}

export function pendingEffect(token: string, tool: string, args: Readonly<Record<string, unknown>>, scope?: LocalScope): PendingEffect {
  const tier = classifyToolEffectTier(tool, { hasWorktree: true, args });
  if (tier !== "B") return { token, tool, tier };
  const uncertain = { token, tool, tier: "C" } as const;
  try {
    const dir = scope?.();
    if (!dir || (typeof dir !== "string" && dir.merged)) return uncertain;
    const root = typeof dir === "string" ? dir : dir.worktreePath;
    if (typeof dir === "string" && (!entry(resolve(root, ".git")) || !isGitRepo(root))) return uncertain;
    const inside = (path: unknown) => contained(root, path);
    if (tool === "pi.patch") {
      const ops = args.operations;
      if (!Array.isArray(ops) || !ops.length || !ops.every((op: unknown) => op && typeof op === "object" &&
        "path" in op && inside(op.path) && (!("toPath" in op) || inside(op.toPath)))) return uncertain;
    } else if (tool === "pi.edit" || tool === "pi.write") {
      if (!inside(args.path)) return uncertain;
    } else if (args.cwd !== undefined && !inside(args.cwd)) return uncertain;
    return { token, tool, tier, checkout: typeof dir === "string" ? { repoRoot: dir, worktreePath: dir } : dir };
  } catch { return uncertain; }
}

export function reconcileLocalWriteViaGit(live: ActiveAttempt) {
  const effects = [...live.pending].map(token => live.effects?.get(token));
  const checkout = effects[0]?.checkout;
  if (!checkout || live.run.target.kind !== "task" || effects.some(e => e?.tier !== "B" ||
      e.checkout?.worktreePath !== checkout.worktreePath || e.checkout.branch !== checkout.branch)) return null;
  try {
    const { branch, dirtyFiles, diffStat } = localWriteSnapshot(checkout);
    return { kind: "local_write_reconciled", branch: redactTraceText(branch).slice(0, 240),
      dirtyFiles: JSON.stringify(dirtyFiles.slice(0, 20).map(p => redactTraceText(p).slice(0, 120))),
      diffStat: redactTraceText(diffStat).slice(0, 1800) || "无已跟踪文件差异，请核对新增文件。",
      reconciledTools: JSON.stringify(effects.map(e => e?.tool)),
      nextStep: "先核对分支与现有差异，保留已完成的修改，只补未完成部分，再执行验证。" };
  } catch { return null; } // Never clear a ticket when checkout identity or Git evidence is unavailable.
}
