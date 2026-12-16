import { PRODUCT_MANIFEST as product, validPort } from "../../contracts/src/index.ts";
import { approval, digest, flag, flagSchema, guard, integer, numberSchema, safe, spec, string, textSchema, ToolError } from "./core.ts";
import { nativeSandbox, supervise, type SandboxLaunch, type SandboxRunner } from "./sandbox-runner.ts";

export function sandboxTool(runner: SandboxRunner | undefined = nativeSandbox()) {
  return spec("sandbox.exec", "隔离运行 Node 代码或仅检查语法。默认只读、断网；写入或固定出口必须明确申请。",
    { command: { type: "string", enum: ["node", "node-check"] }, code: textSchema, writable: flagSchema,
      network: flagSchema, timeoutMs: numberSchema }, ["command", "code"], (a, args) => {
      guard(runner && process.platform !== "win32", "sandbox_unavailable", "unavailable");
      const command = args.command;
      guard(command === "node" || command === "node-check", "unsupported_command", "bad_request");
      const code = string(args.code, 256 * 1024);
      const writable = flag(args.writable, false), network = flag(args.network, false);
      guard(command !== "node-check" || (!writable && !network), "invalid_check", "bad_request");
      const timeout = args.timeoutMs === undefined ? 30_000 : integer(args.timeoutMs, 1, 300_000);
      guard(!network || (a.fixedProxy && runner.proxyOnly), "proxy_isolation_unavailable");
      const proxy = network ? a.fixedProxy : null;
      if (proxy) {
        const url = safe(() => new URL(proxy), "invalid_proxy");
        guard(!url.username && !url.password && url.protocol === "http:" && !url.hash && !url.search &&
          url.pathname === "/" && validPort(Number(url.port || 80)) && url.hostname === product.host,
        "unsupported_fixed_egress");
      }
      const scratch = safe(a.paths.scratch);
      const stamp = writable ? safe(a.paths.mountDigest) : null;
      const launch: SandboxLaunch = Object.freeze({
        work: scratch.work, tmp: scratch.tmp, command, writable, proxy, name: scratch.name,
      });
      const hash = digest(code);
      return {
        authorization: command === "node-check" ? "read" : approval("tool",
          "隔离执行 Node（" + (writable ? "先备份、可写草稿" : "只读草稿") + (proxy ? "，固定出口" : "，无网络") +
          "，" + timeout + " 毫秒，代码摘要 " + hash.slice(0, 12) + "）",
          { code: hash, mount: stamp ?? "readonly", egress: proxy ? digest(proxy) : "offline" }),
        validate() {
          safe(scratch.validate);
          safe(a.paths.verifyMounts);
          if (stamp) guard(safe(a.paths.mountDigest) === stamp, "mount_changed", "conflict");
        },
        dispatch() {
          a.check();
          if (stamp) safe(() => a.paths.snapshotMount(stamp));
          const program = proxy ? runner.proxyOnly!({ ...launch, proxy }) : runner.offline(launch);
          const release = safe(scratch.create);
          return supervise(program, launch, code, timeout, a.context.abortSignal).then(
            outcome => { release(); return outcome; },
            (error: unknown) => {
              if (!(error instanceof ToolError && error.message === "sandbox_stop_unconfirmed")) release();
              throw error;
            },
          );
        },
      };
    });
}
