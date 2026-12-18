export interface MacosPermissionsStatus {
  readonly supported: boolean;
  readonly platform: string;
  readonly accessibility: boolean;
  readonly screenRecording: boolean;
  readonly isDemo?: boolean;
}

export type MacosPrivacyPane = "accessibility" | "screen_recording";

type TauriInvokeFn = (command: string, args?: Readonly<Record<string, unknown>>) => Promise<unknown>;

interface TauriWindow extends Window {
  __TAURI_INTERNALS__?: { readonly invoke?: TauriInvokeFn };
}

function getTauriInvoke(): TauriInvokeFn | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as TauriWindow;
  const core = w.__TAURI__?.core?.invoke as TauriInvokeFn | undefined;
  if (typeof core === "function") return core;
  const internals = w.__TAURI_INTERNALS__?.invoke;
  return typeof internals === "function" ? internals : undefined;
}

function parseStatus(raw: unknown): MacosPermissionsStatus | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (
    typeof rec.supported !== "boolean"
    || typeof rec.platform !== "string"
    || typeof rec.accessibility !== "boolean"
    || typeof rec.screenRecording !== "boolean"
  ) {
    return null;
  }
  return {
    supported: rec.supported,
    platform: rec.platform,
    accessibility: rec.accessibility,
    screenRecording: rec.screenRecording,
  };
}

export async function probeMacosPermissions(isDemo: boolean): Promise<MacosPermissionsStatus> {
  if (isDemo) {
    return {
      supported: true,
      platform: "macos",
      accessibility: false,
      screenRecording: false,
      isDemo: true,
    };
  }
  const invoke = getTauriInvoke();
  if (!invoke) {
    return { supported: false, platform: "browser", accessibility: false, screenRecording: false };
  }
  try {
    const raw = await invoke("host_macos_permissions");
    const parsed = parseStatus(raw);
    if (parsed) return parsed;
  } catch {
    // Gracefully degrade when running in a shell build that does not expose macOS TCC probes.
  }
  return { supported: false, platform: "unknown", accessibility: false, screenRecording: false };
}

export async function openMacosPrivacyPane(
  pane: MacosPrivacyPane,
  isDemo: boolean,
): Promise<{ readonly ok: boolean; readonly message?: string }> {
  if (isDemo) {
    return {
      ok: false,
      message: "演示模式不打开系统设置；在桌面端点击可一键直达 macOS「隐私与安全性」对应页面。",
    };
  }
  const invoke = getTauriInvoke();
  if (!invoke) {
    return { ok: false, message: "当前在网页预览环境，请在 macOS 桌面应用中打开系统设置。" };
  }
  try {
    await invoke("open_macos_privacy_pane", { pane });
    return { ok: true };
  } catch (err) {
    const raw = typeof err === "string" ? err : (err instanceof Error ? err.message : "");
    if (raw === "unsupported_platform") {
      return { ok: false, message: "当前系统不是 macOS，无需配置这两项系统授权。" };
    }
    return { ok: false, message: "未能自动打开系统设置，请手动前往「系统设置 › 隐私与安全性」勾选 PiOS。" };
  }
}
