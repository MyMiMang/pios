import type { ErrorCode } from "./ipc.ts";
import type { InstallProgress } from "./runtime.ts";

export type DesktopState = "runtime_missing" | "unchecked" | "daemon_unavailable" | "image_missing" | "ready" | "running";
export type DesktopStatus = Readonly<{
  state: DesktopState; runtime: string | null; version: string; detail: string;
  operation: "check" | "prepare" | "start" | "stop" | "reset" | "remove" | null;
  progress: InstallProgress | null; error: ErrorCode | null; takenOver: boolean; hasData: boolean;
}>;
export type DesktopView = Readonly<{ url: string; expiresAt: number; takenOver: boolean }>;

export type DesktopExchangeLocation = "desktop" | "staged";
export type DesktopExchangeFile = Readonly<{
  name: string; sizeBytes: number; updatedAt: number; location: DesktopExchangeLocation;
}>;
export type DesktopFileList = Readonly<{
  running: boolean; exchangeDir: "/home/kasm-user/Desktop/PiOS-Exchange";
  files: readonly DesktopExchangeFile[];
}>;
export type DesktopFilePull = Readonly<{
  name: string; sizeBytes: number; mediaType: string; dataBase64: string;
  isText: boolean; content: string | null; truncated: boolean;
  readonly imageDataUrl?: string;
}>;
export type DesktopFileRemove = Readonly<{ name: string; removed: true }>;

export type DesktopCommand = Readonly<
  | { kind: "desktop.status"; check?: boolean }
  | { kind: "desktop.prepare"; proxyId?: string | null; mirror?: string | null }
  | { kind: "desktop.cancel" | "desktop.start" | "desktop.stop" | "desktop.view" }
  | { kind: "desktop.reset" | "desktop.remove"; confirm: true }
  | { kind: "desktop.control"; takenOver: boolean }
>;
export type DesktopPrefsCommand = Readonly<
  | { kind: "desktop.autostart.get" }
  | { kind: "desktop.autostart.set"; enabled: boolean }
>;
export type DesktopFilesCommand = Readonly<
  | { kind: "desktop.files.list" }
  | { kind: "desktop.files.push"; name: string; dataBase64: string }
  | { kind: "desktop.files.pull"; name: string }
  | { kind: "desktop.files.remove"; name: string }
>;
export type AnyDesktopCommand = DesktopCommand | DesktopFilesCommand;
export type DesktopReplies = {
  "desktop.status": DesktopStatus;
  "desktop.prepare": DesktopStatus;
  "desktop.cancel": DesktopStatus;
  "desktop.start": DesktopStatus;
  "desktop.stop": DesktopStatus;
  "desktop.reset": DesktopStatus;
  "desktop.remove": DesktopStatus;
  "desktop.control": DesktopStatus;
  "desktop.view": DesktopView;
};
export type DesktopPrefsReplies = {
  "desktop.autostart.get": Readonly<{ enabled: boolean }>;
  "desktop.autostart.set": Readonly<{ enabled: boolean }>;
};
export type DesktopFilesReplies = {
  "desktop.files.list": DesktopFileList;
  "desktop.files.push": DesktopExchangeFile;
  "desktop.files.pull": DesktopFilePull;
  "desktop.files.remove": DesktopFileRemove;
};
export type AnyDesktopReplies = DesktopReplies & DesktopFilesReplies;
export function isDesktopCommandName(name: string) {
  return /^desktop(?:\.|__)(?:status|prepare|cancel|start|stop|reset|remove|view|control|autostart(?:\.|__)(?:get|set)|files(?:\.|__)(?:list|push|pull|remove))$/i
    .test(name.normalize("NFKC"));
}
