import { useState, type FormEvent } from "react";
import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import {
  extractInitialPairingCode, formatPlatformLabel, guessRemoteDeviceName,
  normalizePairingCodeInput, pairRemoteWebDevice, type RemoteWebInfo,
} from "../api/remote-web-client.ts";
import { BrandIcon } from "./Icons.tsx";

export interface RemotePairingGateProps {
  readonly info: RemoteWebInfo;
  readonly reason?: string | undefined;
  readonly initialCode?: string | undefined;
  readonly initialError?: string | undefined;
  readonly initialLocked?: boolean | undefined;
  readonly onPaired: () => void;
  readonly pairFn?: typeof pairRemoteWebDevice | undefined;
}

export function RemotePairingGate({
  info,
  reason,
  initialCode,
  initialError,
  initialLocked = false,
  onPaired,
  pairFn = pairRemoteWebDevice,
}: RemotePairingGateProps) {
  const [code, setCode] = useState(() => {
    const seeded = initialCode ?? extractInitialPairingCode();
    return seeded ? normalizePairingCodeInput(seeded) : "";
  });
  const [deviceName, setDeviceName] = useState(() => guessRemoteDeviceName());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(() => initialError ?? null);
  const [rateLimited, setRateLimited] = useState(initialLocked);

  const platformLabel = formatPlatformLabel(info.platform);
  const cleanCompact = code.replace(/[^a-z0-9]/gi, "");
  const canSubmit = !submitting && cleanCompact.length === 8;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setErrorMsg(null);
    setRateLimited(false);
    const res = await pairFn({ code, deviceName });
    setSubmitting(false);
    if (res.ok) {
      onPaired();
      return;
    }
    setRateLimited(Boolean(res.rateLimited));
    setErrorMsg(res.message ?? "配对失败，请核对配对码后重试");
  };

  return (
    <section className="gate-shell remote-pair-shell" data-remote-pairing-gate="true">
      <header className="brand" style={{ padding: 0 }}>
        <span className="brand-mark"><BrandIcon /></span>
        <strong className="brand-name">{product.productName}</strong>
        <span style={{ color: "var(--text-tertiary)", fontSize: 13 }}>{product.zhName}</span>
      </header>

      <form className="gate-card remote-pair-card" onSubmit={e => void handleSubmit(e)}>
        <div className="remote-pair-host-row">
          <span className="dot accent" aria-hidden="true" />
          <span className="remote-pair-host-label" data-remote-pair-host="true">
            连接到「{info.nodeName}」上的 {info.productName}
          </span>
          <span className="tag" data-remote-pair-platform="true">{platformLabel}</span>
        </div>

        <h1>手机 / 网页配对登录</h1>
        <p className="remote-pair-lead">
          请在电脑端打开「设置 › 模型与连接 › 远程与互联」，输入 8 位一次性配对码进入工作台。
        </p>

        {reason && (
          <div className="notice-box" role="status" data-remote-pair-reason="true">
            {reason}
          </div>
        )}

        <label className="field-label">
          <span>8 位配对码</span>
          <input
            type="text"
            className="text-input remote-pair-code-input"
            data-remote-pair-code="true"
            inputMode="text"
            autoCapitalize="characters"
            autoComplete="one-time-code"
            spellCheck={false}
            maxLength={9}
            placeholder="ABCD-2345"
            value={code}
            onChange={e => {
              setCode(normalizePairingCodeInput(e.target.value));
              if (errorMsg) setErrorMsg(null);
            }}
          />
        </label>

        <label className="field-label">
          <span>本机设备名称</span>
          <input
            type="text"
            className="text-input"
            data-remote-pair-device="true"
            maxLength={48}
            placeholder="例如：iPhone 浏览器"
            value={deviceName}
            onChange={e => setDeviceName(e.target.value)}
          />
        </label>

        {errorMsg && (
          <div
            className="release-warn-box"
            role="alert"
            data-remote-pair-error="true"
            data-remote-pair-locked={rateLimited ? "true" : undefined}
          >
            {errorMsg}
          </div>
        )}

        <button
          type="submit"
          className="btn btn-primary remote-pair-submit"
          data-remote-pair-submit="true"
          disabled={!canSubmit}
        >
          {submitting ? "正在配对…" : "配对并进入"}
        </button>

        <p className="remote-pair-note">
          仅保存加密会话 Cookie，桌面端可随时一键移除本设备。
        </p>
      </form>

      <footer className="gate-foot">
        <span>远程安全接入 · {platformLabel}</span>
        <span>{product.buildId}</span>
      </footer>
    </section>
  );
}
