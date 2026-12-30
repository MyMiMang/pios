import type { HindsightPatch, HindsightStatus, ProxyProfile } from "@pios/contracts";
import { MIRROR_CHOICES, hindsightIsBusy } from "../api/hindsight-format.ts";
import type { ConsolePlatform } from "../api/platform.ts";
import type { HindsightActions } from "../state/useHindsightActions.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { GoToProxyButton } from "./NetworkRetryHint.tsx";

interface HindsightInstallPanelProps {
  readonly status: HindsightStatus;
  readonly actions: HindsightActions;
  readonly proxies: readonly ProxyProfile[];
  /** "retry" is shown after a failed install and nudges towards a mirror or a fixed proxy. */
  readonly variant: "first" | "retry";
  readonly showInstallButton?: boolean;
  readonly platform?: ConsolePlatform | undefined;
}

/** Where to download from, through which fixed proxy, and optionally the install button. */
export function HindsightInstallPanel({
  status, actions, proxies, variant, showInstallButton = true, platform,
}: HindsightInstallPanelProps) {
  const cfg = status.config;
  const busy = actions.busyKey !== null || hindsightIsBusy(status);
  const localProxyUnsupported = platform === "windows" && cfg.mode === "local";
  const picked = MIRROR_CHOICES.find(c => c.value === cfg.mirror);
  const save = (patch: HindsightPatch) => { void actions.configure(patch); };

  return (
    <div className="hs-install" data-hs-install={variant}>
      {showInstallButton && (
        <div className="hs-install-copy">
          <strong>
            {variant === "retry"
              ? localProxyUnsupported ? "换个镜像来源，再试一次" : "换个来源或配代理，再试一次"
              : "一键安装到这台电脑"}
          </strong>
          <span>
            {variant === "retry"
              ? localProxyUnsupported
                ? "常见原因是访问官方下载站不稳定。请切换到「国内镜像」或「自动选择」后重新安装。"
                : "常见原因是访问官方下载站不稳定。选「国内镜像」，或配一个固定代理，然后重新安装。"
              : "需要联网下载运行环境和语义模型，体积较大，只有你点下面的按钮才会开始下载。"}
          </span>
        </div>
      )}

      <div className="field-label">
        <span>安装来源</span>
        <div className="seg-group" role="group" aria-label="安装来源" style={{ flexWrap: "wrap" }}>
          {MIRROR_CHOICES.map(c => (
            <button
              key={c.value}
              type="button"
              className="seg-btn"
              data-hs-mirror={c.value}
              aria-pressed={cfg.mirror === c.value}
              disabled={busy}
              onClick={() => { if (!busy && cfg.mirror !== c.value) save({ mirror: c.value }); }}
            >
              {c.label}
            </button>
          ))}
        </div>
        {picked && <span className="field-help">{picked.help}</span>}
      </div>

      <div className="field-label">
        <span>固定出口代理（可选）</span>
        {localProxyUnsupported ? (
          <div className="hs-no-proxy" data-hs-win-proxy-unsupported="true">
            <span className="field-help">Windows 本地语义引擎暂不支持绑定固定代理，请使用上方「国内镜像」或「自动选择」。</span>
            {cfg.proxyId !== null && (
              <button
                type="button"
                className="btn btn-sm"
                id="btn-hs-clear-proxy"
                disabled={busy}
                onClick={() => { if (!busy) save({ proxyId: null }); }}
              >
                清除已绑定的固定代理
              </button>
            )}
          </div>
        ) : proxies.length > 0 ? (
          <CustomProxyPicker
            compact
            id="hs-install-proxy"
            proxies={proxies}
            value={cfg.proxyId}
            disabled={busy}
            placeholder="不设代理（直接下载）"
            onChange={proxyId => { if (!busy && proxyId !== cfg.proxyId) save({ proxyId }); }}
          />
        ) : (
          <div className="hs-no-proxy">
            <span className="field-help">还没有登记固定代理。</span>
            <GoToProxyButton scope="hindsight" />
          </div>
        )}
      </div>

      {showInstallButton && (
        <div className="hs-install-actions">
          <button
            type="button"
            className="btn btn-primary"
            id="btn-hs-install"
            disabled={busy}
            onClick={() => void actions.install()}
          >
            {actions.busyKey === "install" ? "正在受理…" : variant === "retry" ? "用当前设置重新安装" : "一键安装"}
          </button>
        </div>
      )}
    </div>
  );
}
