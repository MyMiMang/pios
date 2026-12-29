import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import type { RemoteWebInfo } from "../api/remote-web-client.ts";
import { BrandIcon } from "./Icons.tsx";
import { RemotePairingGate } from "./RemotePairingGate.tsx";

interface StartupGateProps {
  readonly state: "checking" | "external" | "blocked" | "remote_pair";
  readonly remoteInfo?: RemoteWebInfo | undefined;
  readonly reason?: string | undefined;
  readonly onRetry: () => void;
}

export function StartupGate({ state, remoteInfo, reason, onRetry }: StartupGateProps) {
  if (state === "remote_pair" && remoteInfo) {
    return <RemotePairingGate info={remoteInfo} reason={reason} onPaired={onRetry} />;
  }
  const safeState = state === "remote_pair" ? "checking" : state;
  const titles = {
    checking: "正在核验本机服务",
    external: "请从桌面应用打开",
    blocked: "未能确认服务身份",
  };
  const hints = {
    checking: "正在检查当前实例、版本和本机私有连接，请稍候。",
    external: "浏览器直接打开不会寻找或连接本机服务。请从安装好的 PiOS 桌面应用中启动。",
    blocked: "连接已停止。请检查是否有另一份应用正在使用同一数据目录，或重启桌面应用后重试。",
  };

  return (
    <section className="gate-shell" data-state={safeState}>
      <header className="brand" style={{ padding: 0 }}>
        <span className="brand-mark"><BrandIcon /></span>
        <strong className="brand-name">{product.productName}</strong>
        <span style={{ color: "var(--text-tertiary)", fontSize: 13 }}>{product.zhName}</span>
      </header>
      <div className="gate-card" role="status" aria-live="polite">
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--text-secondary)" }}>
          <span className={safeState === "blocked" ? "dot warn" : "dot accent"} />
          <span>安全启动检查</span>
        </div>
        <h1>{titles[safeState]}</h1>
        <p>{hints[safeState]}</p>
        {safeState !== "external" && (
          <div>
            <button type="button" className="btn btn-primary" onClick={onRetry} disabled={safeState === "checking"}>
              {safeState === "checking" ? "核验中…" : "重试连接"}
            </button>
          </div>
        )}
      </div>
      <footer className="gate-foot">
        <span>本机独立运行</span>
        <span>{product.buildId}</span>
      </footer>
    </section>
  );
}
