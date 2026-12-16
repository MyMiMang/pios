import { runAcp } from "./acp.ts";
import { privateLaunch } from "./cli-child.ts";
import type { Perform } from "./protocol.ts";

export const opencode: Perform = async (ctx, _signal, io) => {
  const launch = privateLaunch(io);
  const config = io.attempt.config("opencode.json", JSON.stringify({
    permission: { "*": "deny", ...Object.fromEntries(io.tools.map(t => ["pios_" + t.name, "allow"])) },
    share: "disabled", autoupdate: false, plugin: [], default_agent: "pios",
    agent: { pios: { mode: "primary", prompt: io.system } },
  }));
  Object.assign(launch.env, {
    OPENCODE_CONFIG: config, OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  });
  await runAcp(ctx, io, launch, ["acp", "--cwd", ctx.workspaceRoot], false);
};
