import type { ErrorCode } from "./ipc.ts";
import type { InstallProgress } from "./runtime.ts";

export type DesktopState = "runtime_missing" | "unchecked" | "daemon_unavailable" | "image_missing" | "ready" | "running";
export type DesktopStatus = Readonly<{
  state: DesktopState; runtime: string | null; version: string; detail: string;
  operation: "check" | "prepare" | "start" | "stop" | "reset" | "remove" | null;
  progress: InstallProgress | null; error: ErrorCode | null; takenOver: boolean; hasData: boolean;
}>;
export type DesktopView = Readonly<{ url: string; expiresAt: number; takenOver: boolean }>;
export type DesktopCommand = Readonly<
  | { kind: "desktop.status"; check?: boolean }
  | { kind: "desktop.prepare"; proxyId?: string | null; mirror?: string | null }
  | { kind: "desktop.cancel" | "desktop.start" | "desktop.stop" | "desktop.view" }
  | { kind: "desktop.reset" | "desktop.remove"; confirm: true }
  | { kind: "desktop.control"; takenOver: boolean }
>;
export type DesktopReplies = Record<Exclude<DesktopCommand["kind"], "desktop.view">, DesktopStatus> & {
  "desktop.view": DesktopView;
};
export function isDesktopCommandName(name: string) {
  return /^desktop(?:\.|__)(?:status|prepare|cancel|start|stop|reset|remove|view|control)$/i.test(name.normalize("NFKC"));
}
