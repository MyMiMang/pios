import { useEffect, useState } from "react";
import type { HostDriverStatus, ProxyProfile } from "@pios/contracts";
import { formatHostDriverInlineError, isNetworkFailureCode } from "../api/ipc-errors.ts";
import { formatDriverPhaseLabel, formatDriverProgressBytes, isSafeServiceAddress } from "../api/tools-admin-format.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { GoToProxyButton, NetworkRetryHint } from "./NetworkRetryHint.tsx";

interface SettingsHostDriverCardProps {
  readonly status: HostDriverStatus | null;
  readonly proxies: readonly ProxyProfile[];
  readonly busyKey: string | null;
  readonly onInstall: (proxyId: string | null, mirror?: string) => Promise<boolean>;
  readonly onCancel: () => Promise<boolean>;
  readonly onUninstall: () => Promise<boolean>;
}

const FALLBACK_PERMISSIONS_GUIDE = "安装完成后，请在本机「系统设置 › 隐私与安全性」里手动勾选允许 PiOS 独立的 CuaDriver 使用辅助功能与屏幕录制；PiOS 不会自动替你修改系统权限。";
const NATIVE_MACOS_PERMISSIONS_GUIDE = "macOS 已内置原生视觉操控引擎，无需下载安装外部驱动。请打开「系统设置 › 隐私与安全性」，为 PiOS 手动勾选「辅助功能」与「屏幕录制」权限；授权后开启本机操控总开关即可使用。";
const NATIVE_WINDOWS_PERMISSIONS_GUIDE = "Windows 无需像 macOS 手动勾选辅助功能或录屏权限；但遇到锁屏、UAC 授权、管理员提权窗口、密码框或任务管理器时会自动硬拦截，按 Esc 或动键鼠立即让权停手。";

export function SettingsHostDriverCard({
  status,
  proxies,
  busyKey,
  onInstall,
  onCancel,
  onUninstall,
}: SettingsHostDriverCardProps) {
  const [proxyId, setProxyId] = useState<string | null>();
  const [mirror, setMirror] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [showIssue, setShowIssue] = useState(false);
  const [blockedPaste, setBlockedPaste] = useState(false);
  const [confirmUninstall, setConfirmUninstall] = useState(false);

  const isNativeMacos = status?.engineKind === "native_macos" && status?.nativeReady === true;
  const isNativeWindows = status?.engineKind === "native_windows" && status?.nativeReady === true;
  const isNativeReady = isNativeMacos || isNativeWindows;
  const isWorking = status?.operation === "install" || status?.operation === "uninstall";
  const isInstalling = status?.operation === "install";
  const isInstalled = Boolean(status?.installed);
  const nativeVersionTag = isNativeWindows ? "native-windows" : "native-macos";
  const hasLegacyDriverInstalled = isNativeReady && isInstalled && Boolean(status?.version && status.version !== nativeVersionTag);
  const availableVersion = status?.availableVersion ?? null;
  const hasIntegrityError = status?.error === "integrity_error" || status?.error === "integrity_mismatch";
  const blockedByIntegrity = hasIntegrityError && (!availableVersion || status?.error === "integrity_error");
  const actionBusy = busyKey === "driver-install" || busyKey === "driver-cancel" || busyKey === "driver-uninstall";
  const errorText = status?.error ? formatHostDriverInlineError(status.error) : null;
  const isCancelledError = status?.error === "cancelled";

  const invalid = blockedPaste || (mirror !== "" && !isSafeServiceAddress(mirror, "driver"));
  const proxyMissing = proxyId != null && !proxies.some(p => p.id === proxyId);
  const canInstall = Boolean(availableVersion) && !blockedByIntegrity && !isWorking && !actionBusy && !isInstalled && !invalid;
  const install = (selected: string | null) => {
    if (!canInstall || (selected !== null && !proxies.some(p => p.id === selected))) return;
    if (selected !== null || proxyId !== undefined) setProxyId(selected);
    return onInstall(selected, mirror || undefined);
  };
  useEffect(() => {
    if (isInstalled) {
      setMirror("");
      setAdvanced(false);
      setBlockedPaste(false);
    } else if (errorText && !isCancelledError) {
      setAdvanced(true);
    }
  }, [isInstalled, errorText, isCancelledError]);

  const progress = status?.progress ?? null;
  const hasKnownTotal = Boolean(progress && progress.totalBytes !== null && progress.totalBytes > 0);
  const phaseLabel = formatDriverPhaseLabel(status?.operation ?? null, progress?.phase ?? null);
  const bytesLabel = formatDriverProgressBytes(progress);
  const guideText = status?.permissionsGuide?.trim()
    || (isNativeWindows
      ? NATIVE_WINDOWS_PERMISSIONS_GUIDE
      : isNativeMacos
        ? NATIVE_MACOS_PERMISSIONS_GUIDE
        : FALLBACK_PERMISSIONS_GUIDE);

  if (isNativeReady) {
    const nativeEngine = isNativeWindows ? "native_windows" : "native_macos";
    const nativeCopy = isNativeWindows
      ? {
          title: "Windows 原生视觉操控引擎 · 内置就绪",
          desc: "PiOS 已内置 Windows 原生截屏缩放、多屏 DPI 精准映射、键鼠注入、防误操作悬浮条与外置原生安全护栏，无需下载安装外部 CuaDriver；开启下方「允许本机操控」总开关即可在普通桌面应用中使用。",
          guideTitle: "系统安全边界说明（无需额外系统授权）",
          guideNote: "提醒：引擎内置就绪 ≠ 开启本机操控总开关；遇锁屏、UAC 授权、管理员提权窗口、密码框或你动键鼠会自动拦截让权。",
          legacySummary: "高级兼容 · 外部 CuaDriver（Windows 无需安装）",
          legacyDesc: "当前 Windows 已由内置原生视觉引擎接管，无需下载或运行外部 CuaDriver。",
        }
      : {
          title: "macOS 原生视觉操控引擎 · 内置就绪",
          desc: "PiOS 已内置 macOS 原生截屏缩放、Retina 精准映射、键鼠注入与外置原生安全护栏，无需下载安装外部 CuaDriver；仅需在系统设置授予辅助功能与屏幕录制权限即可使用。",
          guideTitle: "系统权限说明（仅需系统授权与开启总开关）",
          guideNote: "提醒：引擎内置就绪 ≠ 已授权系统权限，也 ≠ 开启本机操控总开关；遇锁屏、密码框、支付外发或你动键鼠会自动拦截让权。",
          legacySummary: "高级兼容 · 外部 CuaDriver（macOS 无需安装）",
          legacyDesc: "当前 macOS 已由内置原生视觉引擎接管，无需下载或运行外部 CuaDriver。",
        };
    return (
      <div
        className="driver-panel"
        id="host-driver-panel"
        data-driver-state="native_ready"
        data-native-engine={nativeEngine}
      >
        <div className="driver-panel-head">
          <div className="driver-title-group">
            <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
              <strong>{nativeCopy.title}</strong>
              <span className="tag tag-ok" data-native-ready-badge="true">内置就绪</span>
              <span className="tag">免安装外部驱动</span>
            </div>
            <div className="set-row-desc">{nativeCopy.desc}</div>
          </div>
        </div>

        <div className="driver-guide-box" data-driver-permissions-guide="true">
          <div className="driver-guide-title">{nativeCopy.guideTitle}</div>
          <div className="driver-guide-text">{guideText}</div>
          <div className="driver-guide-note">{nativeCopy.guideNote}</div>
        </div>

        <details className="fold-steps driver-advanced" data-legacy-cua-compat="true">
          <summary>{nativeCopy.legacySummary}</summary>
          <div className="set-row-desc" style={{ marginTop: 8 }}>{nativeCopy.legacyDesc}</div>
          {hasLegacyDriverInstalled && (
            <div className="admin-item-actions" style={{ marginTop: 10 }}>
              {confirmUninstall ? (
                <>
                  <button
                    type="button"
                    id="btn-driver-uninstall-confirm"
                    className="btn btn-sm btn-danger"
                    disabled={actionBusy}
                    onClick={() => {
                      void onUninstall().then(ok => {
                        if (ok) setConfirmUninstall(false);
                      });
                    }}
                  >
                    {busyKey === "driver-uninstall" ? "卸载中…" : "确认清理旧驱动"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={actionBusy}
                    onClick={() => setConfirmUninstall(false)}
                  >
                    取消
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  id="btn-driver-uninstall"
                  className="btn btn-sm btn-danger-ghost"
                  disabled={actionBusy}
                  onClick={() => setConfirmUninstall(true)}
                >
                  清理历史外部驱动（v{status?.version}）
                </button>
              )}
            </div>
          )}
        </details>
      </div>
    );
  }

  return (
    <div className="driver-panel" id="host-driver-panel" data-driver-state={isWorking ? status.operation : (isInstalled ? "installed" : "not_installed")}>
      <div className="driver-panel-head">
        <div className="driver-title-group">
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
            <strong>本机操控独立驱动（CuaDriver）</strong>
            {isWorking ? (
              <span className="tag tag-accent">{isInstalling ? "安装中" : "卸载中"}</span>
            ) : isInstalled ? (
              <>
                <span className="tag tag-ok">已安装 · v{status?.version ?? availableVersion ?? "已校验"}</span>
                <span className={`tag${status?.daemonRunning ? " tag-accent" : ""}`}>
                  {status?.daemonRunning ? "运行中" : "按需待命中"}
                </span>
              </>
            ) : blockedByIntegrity ? (
              <span className="tag tag-danger">驱动状态异常</span>
            ) : availableVersion ? (
              <>
                <span className="tag">未安装独立驱动</span>
                <span className="tag">可安装官方版 v{availableVersion}</span>
              </>
            ) : (
              <span className="tag">当前系统平台暂不支持</span>
            )}
          </div>
          <div className="set-row-desc">
            {isInstalled
              ? "独立驱动仅保存在 PiOS 私有目录，平时不常驻后台；只在获准员工执行本机操作时按需启动，关闭总开关或退出软件立即停机。"
              : "仅下载到 PiOS 自己独立的私有目录并严格核对官方校验值，绝不改动或影响电脑上其它软件。"}
          </div>
        </div>

        {isInstalled && !isWorking && (
          <div className="admin-item-actions">
            {confirmUninstall ? (
              <>
                <button
                  type="button"
                  id="btn-driver-uninstall-confirm"
                  className="btn btn-sm btn-danger"
                  disabled={actionBusy}
                  onClick={() => {
                    void onUninstall().then(ok => {
                      if (ok) setConfirmUninstall(false);
                    });
                  }}
                >
                  {busyKey === "driver-uninstall" ? "卸载中…" : "确认卸载"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={actionBusy}
                  onClick={() => setConfirmUninstall(false)}
                >
                  取消
                </button>
              </>
            ) : (
              <button
                type="button"
                id="btn-driver-uninstall"
                className="btn btn-sm btn-danger-ghost"
                disabled={actionBusy}
                onClick={() => setConfirmUninstall(true)}
              >
                卸载独立驱动
              </button>
            )}
          </div>
        )}
      </div>

      {isWorking && (
        <div className="cli-progress-box" data-driver-progress="true" role="status">
          <div className="cli-progress-head">
            <strong style={{ color: "var(--accent)" }}>{phaseLabel}</strong>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              {bytesLabel && <span className="cli-progress-bytes tabular">{bytesLabel}</span>}
              {isInstalling && (
                <button
                  type="button"
                  id="btn-driver-cancel"
                  className="btn btn-sm"
                  disabled={actionBusy}
                  onClick={() => void onCancel()}
                >
                  {busyKey === "driver-cancel" ? "取消中…" : "取消安装"}
                </button>
              )}
            </div>
          </div>
          {hasKnownTotal && progress && progress.totalBytes !== null ? (
            <progress
              className="cli-progress-bar"
              value={progress.downloadedBytes}
              max={progress.totalBytes}
              aria-label={phaseLabel}
            />
          ) : (
            <progress className="cli-progress-bar" aria-label={phaseLabel} />
          )}
        </div>
      )}

      {errorText && !isWorking && (
        <div
          className={isCancelledError ? "notice-box" : "release-warn-box"}
          role={isCancelledError ? "status" : "alert"} data-driver-error={isCancelledError ? "cancelled" : "true"}
        >{errorText}</div>
      )}

      {availableVersion && !blockedByIntegrity && !isInstalled && !isWorking && (
        <details
          className="fold-steps driver-advanced"
          open={advanced} onToggle={event => setAdvanced(event.currentTarget.open)}
        >
          <summary>
            高级 · 下载加速{invalid ? "（请检查前缀）" : mirror ? "（已选自定义前缀）" : "（默认用官方地址）"}
          </summary>
          <div className="field-label">
            <label htmlFor="driver-mirror">HTTPS 加速前缀（可留空）</label>
            <input
              id="driver-mirror" className="text-input" inputMode="url" autoComplete="off"
              autoCorrect="off" autoCapitalize="none" spellCheck={false} placeholder="https://mirror.example.com/"
              disabled={actionBusy} value={mirror}
              aria-invalid={invalid && showIssue} aria-describedby="driver-mirror-help driver-mirror-error"
              onBlur={() => setShowIssue(true)}
              onPaste={event => {
                if (!isSafeServiceAddress(event.clipboardData.getData("text"), "driver")) {
                  event.preventDefault();
                  setBlockedPaste(true);
                  setShowIssue(true);
                }
              }}
              onChange={event => { setBlockedPaste(false); setMirror(event.currentTarget.value); }}
            />
            <span id="driver-mirror-help" className="field-help">
              只填你信任的加速服务前缀，别填安装包链接或密钥。系统会在后面拼上官方下载地址。
              网络不通时可能改从官方下载，仍用所选代理。无论从哪里下载，都会核对官方发布的校验值。
            </span>
            <span id="driver-mirror-error" role="alert">
              {invalid && showIssue && "请填有效的 HTTPS 加速前缀，不能带账号密码、空格、参数或 #。也可以恢复官方下载。"}
            </span>
            {(mirror || blockedPaste) && (
              <button
                type="button" className="btn btn-sm" disabled={actionBusy}
                onClick={() => { setMirror(""); setBlockedPaste(false); setShowIssue(false); }}
              >恢复官方下载</button>
            )}
          </div>
        </details>
      )}

      {!isInstalled && !isWorking && (
        <div className="driver-install-bar" data-driver-install-controls="true">
          <div className="driver-proxy-slot">
            {proxies.length > 0 ? (
              <CustomProxyPicker
                id="picker-driver-proxy"
                label="下载用的固定代理（可选）"
                proxies={proxies}
                value={proxyId ?? null}
                disabled={!availableVersion || blockedByIntegrity || actionBusy}
                placeholder="不设代理（直接下载）"
                compact
                onChange={setProxyId}
              />
            ) : (
              <GoToProxyButton scope="driver" />
            )}
          </div>
          <button
            type="button"
            id="btn-driver-install"
            className="btn btn-sm btn-primary"
            disabled={!canInstall || proxyMissing}
            onClick={() => void install(proxyId ?? null)}
          >
            {busyKey === "driver-install"
              ? "正在受理…"
              : blockedByIntegrity
                ? "驱动状态异常"
                : availableVersion
                  ? `安装独立驱动（v${availableVersion}）`
                  : "当前平台暂不支持"}
          </button>
        </div>
      )}

      {proxyMissing && !isWorking && !isInstalled && (
        <div className="notice-box warn" role="alert">
          原来的代理已不可用，请重新选择。
          <button type="button" className="btn btn-sm" onClick={() => setProxyId(null)}>改为不设代理</button>
        </div>
      )}

      {errorText && !isWorking && !isInstalled && isNetworkFailureCode(status?.error ?? null) && (
        <NetworkRetryHint
          scope="driver"
          proxies={proxies}
          selectedProxy={proxyId}
          onSelectProxy={setProxyId}
          disabled={!canInstall}
          onRetry={install}
        />
      )}

      <div className="driver-guide-box" data-driver-permissions-guide="true">
        <div className="driver-guide-title">系统权限说明（与安装、总开关相互独立）</div>
        <div className="driver-guide-text">{guideText}</div>
        <div className="driver-guide-note">
          提醒：装好驱动 ≠ 已授权系统权限，也 ≠ 开启下方操控总开关；每次操控动作前仍会单独弹卡等你点头。
        </div>
      </div>
    </div>
  );
}
