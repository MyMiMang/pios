import { runAcp } from "./acp.ts";
import { privateLaunch } from "./cli-child.ts";
import { ensure } from "./guard.ts";
import { type Perform } from "./protocol.ts";

/** Existing official Google login inside this isolated profile, or a hard login failure. */
export const antigravity: Perform = async (ctx, _signal, io) => {
  ensure(io.account.entry.profile.auth === "google_official", "private_login_required", "denied");
  await runAcp(ctx, io, privateLaunch(io), ["acp"], true);
};
