import type { DesktopStatus, EngineCapability } from "@pios/contracts";
import { createDemoDesktopFiles } from "./demo-desktop-extras.ts";
import { demoNetworkFailureActive } from "./demo-flags.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import type { DesktopTransport } from "./types.ts";

/** Preview only. No network, background process, ticket or simulated credentials. */
export function createDemoDesktop(onCapability: (cap: EngineCapability) => void): DesktopTransport {
  let current: DesktopStatus = {
    state: "unchecked", runtime: "OrbStack", version: "示例", detail: "",
    operation: null, progress: null, error: null, takenOver: false, hasData: false,
  };
  let startedAt = 0;
  let fail = false;
  let autoStart = false;
  function update(patch: Partial<DesktopStatus>) {
    const before = current.state;
    current = { ...current, error: null, ...patch };
    if (before !== current.state) {
      const available = current.state === "ready" || current.state === "running";
      onCapability({ available, detail: "", reason: available ? null : "desktop_image_not_configured" });
    }
    return current;
  }
  function advance() {
    const elapsed = Date.now() - startedAt;
    if (current.operation === "start" && elapsed >= 800) {
      update({ state: "running", operation: null, hasData: true });
    } else if (current.operation === "prepare") {
      if (fail && elapsed >= 1700) {
        update({ progress: null, operation: null, error: "transport_failed" });
      } else if (elapsed >= 5600) {
        update({ progress: null, operation: null, state: "ready" });
      } else {
        update({ progress: {
          phase: elapsed >= 5000 ? "verifying" : "downloading",
          downloadedBytes: Math.min(5000, elapsed) * 240000, totalBytes: elapsed < 1800 ? null : 1200000000,
        } });
      }
    }
  }
  const exchange = createDemoDesktopFiles(() => current.state === "running");
  return {
    async execute(command) {
      advance();
      const running = current.state === "running";
      if (command.kind === "desktop.status") {
        if (command.check && !current.operation && !running && current.state !== "ready") {
          return update({ state: "image_missing" });
        }
        return current;
      }
      if (command.kind === "desktop.cancel" && current.operation === "prepare") {
        return update({ operation: null, progress: null, error: "cancelled" });
      }
      if (current.operation) throw new ConsoleApiError("busy");
      if (command.kind === "desktop.prepare" && current.state === "image_missing") {
        fail = demoNetworkFailureActive() && !command.proxyId && !command.mirror;
        startedAt = Date.now();
        return update({ operation: "prepare" });
      }
      if (command.kind === "desktop.start" && current.state === "ready") {
        startedAt = Date.now();
        return update({ operation: "start" });
      }
      if (command.kind === "desktop.stop" && running) return update({ state: "ready", takenOver: false });
      if (command.kind === "desktop.control" && running) return update({ takenOver: command.takenOver });
      if (!running && current.hasData && (command.kind === "desktop.reset" || command.kind === "desktop.remove")
        && command.confirm) return update({ hasData: command.kind === "desktop.reset" });
      throw new ConsoleApiError("conflict");
    },
    async view() { throw new ConsoleApiError("unavailable"); },
    listFiles: exchange.listFiles,
    pushFile: exchange.pushFile,
    pullFile: exchange.pullFile,
    removeFile: exchange.removeFile,
    async getAutoStart() { return { enabled: autoStart }; },
    async setAutoStart(enabled: boolean) { autoStart = Boolean(enabled); return { enabled: autoStart }; },
  };
}
