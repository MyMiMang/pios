import { runAcp } from "./acp.ts";
import { privateLaunch } from "./cli-child.ts";
import type { Perform } from "./protocol.ts";

export const MUSE_ACP_ARGS = ["acp", "--provider", "meta", "--disable-sandbox", "--disable-write", "--disable-shell",
  "--disable-request-user-input"] as const;

export const muse: Perform = async (ctx, _signal, io) => {
  const launch = privateLaunch(io);
  Object.assign(launch.env, { MUSE_NO_AUTO_UPDATE: "1", MUSE_LOGIN: "0" });
  await runAcp(ctx, io, launch, [...MUSE_ACP_ARGS], true);
};
