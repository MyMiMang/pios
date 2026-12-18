import { runAcp } from "./acp.ts";
import { privateLaunch } from "./cli-child.ts";
import { ensure } from "./guard.ts";
import { type Perform } from "./protocol.ts";

/** Existing official Google login inside this isolated profile, or a hard login failure. */
export const antigravity: Perform = async (ctx, _signal, io) => {
  ensure(io.account.entry.profile.auth === "google_official", "private_login_required", "denied");
  const launch = privateLaunch(io);
  launch.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
  await runAcp(ctx, io, launch, ["acp"], true);
};
