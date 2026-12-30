import { spawnSync, type ChildProcess } from "node:child_process";
import { win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { windowsSystemRoot } from "./hindsight-store.ts";

const windows = process.platform === "win32";
/** A detached leader exiting does not mean all its descendants have exited. */
export async function stopGroup(child: ChildProcess, grace: boolean) {
  const pid = child.pid;
  if (!pid || pid <= 1) return;
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  function alive() {
    if (windows) return !ended();
    try { return process.kill(-pid!, 0); }
    catch (e) { return (e as NodeJS.ErrnoException).code !== "ESRCH"; }
  }
  async function wait(ms: number) {
    const until = performance.now() + ms;
    while (alive() && performance.now() < until) await delay(12);
    return !alive();
  }
  if (grace && await wait(600)) return;
  if (!alive()) return;
  if (windows) {
    const root = windowsSystemRoot();
    const result = spawnSync(win32.join(root, "System32", "taskkill.exe"), ["/pid", String(pid), "/T", "/F"], {
      shell: false, stdio: "ignore", windowsHide: true, env: { SystemRoot: root, WINDIR: root }, timeout: 5000,
    });
    if (result.status !== 0 && !ended()) throw Error("Child tree stop unconfirmed");
  } else {
    const signal = (sig: NodeJS.Signals) => {
      try { process.kill(-pid, sig); }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // On Darwin the leader can exit between the liveness check and the signal.
        // EPERM during reaping is not confirmation: wait() below must still observe ESRCH.
        if (code !== "ESRCH" && code !== "EPERM") throw error;
      }
    };
    signal("SIGTERM");
    if (await wait(500)) return;
    signal("SIGKILL");
  }
  if (!await wait(1000)) throw Error("Child tree stop unconfirmed");
}
