import { useState } from "react";
import type { ProxyProfile } from "@pios/contracts";
import { requestProxySetup } from "../state/proxy-shortcut.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";

interface GoToProxyButtonProps {
  readonly label?: string;
  readonly ghost?: boolean;
  readonly scope: string;
}

/** One click: jump to 「设置 › 模型与账号」and focus the fixed-proxy area. */
export function GoToProxyButton({ label = "前往配置固定代理", ghost = false, scope }: GoToProxyButtonProps) {
  return (
    <button
      type="button"
      className={`btn btn-sm ${ghost ? "btn-ghost" : "btn-soft"}`}
      data-goto-proxy={scope}
      onClick={requestProxySetup}
    >
      {label}
    </button>
  );
}

interface NetworkRetryHintProps {
  readonly scope: string;
  readonly proxies: readonly ProxyProfile[];
  readonly disabled?: boolean;
  readonly onRetry: (proxyId: string | null) => Promise<unknown> | void;
}

/** Shown under a failed download: pick a fixed proxy and retry, or go and add one first. */
export function NetworkRetryHint({ scope, proxies, disabled = false, onRetry }: NetworkRetryHintProps) {
  const [picked, setPicked] = useState<string | null>(proxies[0]?.id ?? null);
  const effective = picked !== null && proxies.some(p => p.id === picked) ? picked : null;

  return (
    <div className="net-retry-hint" data-net-retry={scope}>
      <div className="net-retry-copy">
        <strong>配固定代理后重试</strong>
        <span>
          {proxies.length === 0
            ? "访问官方下载站不稳定时，换一条固定代理通常就能装上。你还没有登记固定代理，先去配置一个。"
            : "访问官方下载站不稳定时，换一条固定代理通常就能装上。选一个代理，点右边按钮再试一次。"}
        </span>
      </div>
      <div className="net-retry-actions">
        {proxies.length === 0 ? (
          <GoToProxyButton scope={scope} />
        ) : (
          <>
            <CustomProxyPicker
              compact
              id={`net-retry-proxy-${scope}`}
              proxies={proxies}
              value={effective}
              disabled={disabled}
              onChange={setPicked}
            />
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-net-retry-btn={scope}
              disabled={disabled}
              onClick={() => void onRetry(effective)}
            >
              用这个代理重试
            </button>
            <GoToProxyButton scope={scope} ghost label="管理固定代理" />
          </>
        )}
      </div>
    </div>
  );
}
