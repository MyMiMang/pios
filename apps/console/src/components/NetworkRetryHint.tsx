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
  readonly selectedProxy?: string | null | undefined;
  readonly onSelectProxy?: (id: string | null) => void;
  readonly onRetry: (proxyId: string | null) => Promise<unknown> | void;
}

/** Shown under a failed download: pick a fixed proxy and retry, or go and add one first. */
export function NetworkRetryHint({
  scope, proxies, disabled = false, selectedProxy, onSelectProxy, onRetry,
}: NetworkRetryHintProps) {
  const [suggestion, setSuggestion] = useState<string | null>(proxies[0]?.id ?? null);
  const picked = selectedProxy === undefined ? suggestion : selectedProxy;
  const effective = picked !== null && proxies.some(p => p.id === picked) ? picked : null;

  return (
    <div className="net-retry-hint" data-net-retry={scope}>
      <div className="net-retry-copy">
        <strong>配固定代理后重试</strong>
        <span>
          {proxies.length === 0
            ? "下载不稳定时可以试试固定代理。你还没添加代理，请先配置一个。"
            : "下载不稳定时，可以选一个固定代理再试。"}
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
              onChange={onSelectProxy ?? setSuggestion}
            />
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-net-retry-btn={scope}
              disabled={disabled || (picked !== null && effective === null)}
              onClick={() => void onRetry(effective)}
            >
              {effective ? "用这个代理重试" : "不设代理，重新下载"}
            </button>
            <GoToProxyButton scope={scope} ghost label="管理固定代理" />
          </>
        )}
      </div>
    </div>
  );
}
