import { useCallback, useEffect, useState } from "react";
import {
  openMacosPrivacyPane, probeMacosPermissions, type MacosPermissionsStatus, type MacosPrivacyPane,
} from "../api/macos-perms.ts";
import { detectConsolePlatform, type ConsolePlatform } from "../api/platform.ts";

interface MacosPermissionsCardProps {
  readonly isDemo: boolean;
  readonly platformOverride?: ConsolePlatform | undefined;
  readonly initialStatus?: MacosPermissionsStatus | null | undefined;
}

export function MacosPermissionsCard({
  isDemo,
  platformOverride,
  initialStatus = null,
}: MacosPermissionsCardProps) {
  const [status, setStatus] = useState<MacosPermissionsStatus | null>(initialStatus);
  const [checking, setChecking] = useState(false);
  const [openingPane, setOpeningPane] = useState<MacosPrivacyPane | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setChecking(true);
    try {
      const next = await probeMacosPermissions(isDemo);
      setStatus(next);
    } finally {
      setChecking(false);
    }
  }, [isDemo]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (isDemo) return;
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [isDemo, refresh]);

  const handleOpen = async (pane: MacosPrivacyPane) => {
    setOpeningPane(pane);
    setNotice(null);
    try {
      const res = await openMacosPrivacyPane(pane, isDemo);
      if (res.ok) {
        setNotice("已为你打开 macOS 系统设置，勾选 PiOS 后回到这里会自动刷新状态。");
      } else if (res.message) {
        setNotice(res.message);
      }
    } finally {
      setOpeningPane(null);
    }
  };

  const allGranted = Boolean(status?.supported && status.accessibility && status.screenRecording);
  const detectedPlatform: ConsolePlatform | null = platformOverride
    ?? (status ? detectConsolePlatform({ permsPlatform: status.platform }) : null);
  const isWindowsMode = !status?.supported && (
    platformOverride === "windows"
    || (status !== null && (status.platform === "windows" || status.platform === "win32" || detectedPlatform === "windows"))
  );

  if (isWindowsMode) {
    return (
      <section className="set-card" id="macos-permissions-card" data-win-perms="true">
        <div className="set-card-title">
          <span>Windows 系统安全与权限说明</span>
          <div className="skill-toolbar-actions">
            <span className="tag tag-ok">无需额外授权</span>
            <button type="button" className="btn btn-sm" disabled={checking} onClick={() => void refresh()}>
              {checking ? "检测中…" : "重新检测"}
            </button>
          </div>
        </div>
        <div className="set-row" data-win-perm="desktop">
          <div>
            <div className="set-row-name">普通桌面窗口 · 开箱可用</div>
            <div className="set-row-desc">Windows 无需手动勾选辅助功能或屏幕录制授权，开启下方本机操控总开关后即可使用。</div>
          </div>
        </div>
        <div className="set-row" data-win-perm="guardrail">
          <div>
            <div className="set-row-name">高危与系统界面 · 自动护栏保护</div>
            <div className="set-row-desc">锁屏、UAC 授权框、管理员提权窗口、密码输入框、任务管理器与注册表编辑器一律自动硬拦截；随时按 Esc 或移动键鼠即可秒停让权。</div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="set-card" id="macos-permissions-card" data-macos-perms="true">
      <div className="set-card-title">
        <span>macOS 系统权限</span>
        <div className="skill-toolbar-actions">
          {status?.supported && (
            <span className={`tag${allGranted ? " tag-ok" : " tag-warn"}`}>
              {allGranted ? "已全部授权" : "待补充授权"}
            </span>
          )}
          <button
            type="button"
            className="btn btn-sm"
            disabled={checking}
            onClick={() => void refresh()}
          >
            {checking ? "检测中…" : "重新检测"}
          </button>
        </div>
      </div>

      {!status ? (
        <div className="set-row-desc">正在检查 macOS 辅助功能与屏幕录制权限…</div>
      ) : !status.supported ? (
        <div className="set-row-desc">
          当前环境无需配置 macOS 辅助功能与屏幕录制权限（或当前不在 macOS 桌面应用中）。
        </div>
      ) : (
        <>
          <div className="set-row" data-macos-perm="accessibility">
            <div>
              <div className="set-row-name">
                辅助功能
                <span className={`tag ${status.accessibility ? "tag-ok" : "tag-warn"}`} style={{ marginLeft: 8 }}>
                  {status.accessibility ? "已授权" : "未授权"}
                </span>
              </div>
              <div className="set-row-desc">
                用于在经你确认后执行本机鼠标点击、窗口切换与键盘输入。
              </div>
            </div>
            <button
              type="button"
              className={`btn btn-sm${status.accessibility ? "" : " btn-soft"}`}
              disabled={openingPane !== null}
              onClick={() => void handleOpen("accessibility")}
            >
              {openingPane === "accessibility" ? "正在打开…" : "前往系统设置"}
            </button>
          </div>

          <div className="set-row" data-macos-perm="screen_recording">
            <div>
              <div className="set-row-name">
                屏幕录制
                <span className={`tag ${status.screenRecording ? "tag-ok" : "tag-warn"}`} style={{ marginLeft: 8 }}>
                  {status.screenRecording ? "已授权" : "未授权"}
                </span>
              </div>
              <div className="set-row-desc">
                用于在操作本机窗口前识别当前屏幕画面与按钮位置；画面仅在本机使用。
              </div>
            </div>
            <button
              type="button"
              className={`btn btn-sm${status.screenRecording ? "" : " btn-soft"}`}
              disabled={openingPane !== null}
              onClick={() => void handleOpen("screen_recording")}
            >
              {openingPane === "screen_recording" ? "正在打开…" : "前往系统设置"}
            </button>
          </div>

          {status.isDemo && (
            <div className="field-help">
              演示模式显示默认未授权状态；实际运行 macOS 桌面端时会实时读取系统授权。
            </div>
          )}
          {notice && <div className="notice-box" role="status">{notice}</div>}
        </>
      )}
    </section>
  );
}
