import type { CallBusinessFn } from "./host-tools-admin.ts";
import type { DesktopTransport } from "./types.ts";

/** Host desktop lifecycle, exchange files, autostart preferences, and container runtime setup commands. */
export function createHostDesktop(callBusiness: CallBusinessFn): DesktopTransport {
  return {
    execute: command => callBusiness(command),
    view: () => callBusiness({ kind: "desktop.view" }),
    listFiles: () => callBusiness({ kind: "desktop.files.list" }),
    pushFile: (name, dataBase64) => callBusiness({ kind: "desktop.files.push", name, dataBase64 }),
    pullFile: name => callBusiness({ kind: "desktop.files.pull", name }),
    removeFile: name => callBusiness({ kind: "desktop.files.remove", name }),
    getAutoStart: () => callBusiness({ kind: "desktop.autostart.get" }),
    setAutoStart: enabled => callBusiness({ kind: "desktop.autostart.set", enabled }),
    runtimeStatus: () => callBusiness({ kind: "desktop.runtime.status" }, "general"),
    runtimeInstall: proxyId => callBusiness(
      {
        kind: "desktop.runtime.install",
        ...(proxyId !== undefined ? { proxyId } : {}),
      },
      "general",
    ),
    runtimeCancel: () => callBusiness({ kind: "desktop.runtime.cancel" }, "general"),
    runtimeOpen: () => callBusiness({ kind: "desktop.runtime.open" }, "general"),
  };
}
