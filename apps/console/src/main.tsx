import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { PRODUCT_MANIFEST as product, type Identity } from "@pios/contracts";
import { connect } from "./handshake.ts";
import "./style.css";

type Status = { state: "checking" | "external" | "blocked" } | { state: "ready"; id: Identity };
function Startup() {
  const [status, update] = useState<Status>({ state: "checking" });
  const verify = async () => {
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) { update({ state: "external" }); return; }
    update({ state: "checking" });
    try { update({ state: "ready", id: await connect(invoke) }); }
    catch { update({ state: "blocked" }); }
  };
  useEffect(() => { void verify(); }, []);
  const titles = {
    checking: "正在核验本机服务", ready: "本机服务身份已核验",
    blocked: "未能确认服务身份", external: "请从桌面应用打开",
  };
  const hints = {
    checking: "正在检查当前实例、版本和私有连接。",
    ready: "独立数据目录和公司账本已打开。此版本仅提供启动检查。",
    blocked: "连接已停止。请检查是否有另一份应用正在使用同一数据目录，或检查本机运行组件。",
    external: "浏览器预览不会寻找或连接本机服务。请在桌面应用中验证连接。",
  };
  return <section className="shell" data-state={status.state}>
    <header><span className="mark" aria-hidden="true">π</span>
      <strong>{product.productName}</strong><span>{product.zhName}</span>
    </header>
    <div className="status" role="status" aria-live="polite">
      <div className="eyebrow"><i /> 启动检查</div>
      <h1>{titles[status.state]}</h1>
      <p>{hints[status.state]}</p>
      {status.state === "ready" && <dl>
        <div><dt>实例</dt><dd>{status.id.instanceId.slice(0, 10)}</dd></div>
        <div><dt>协议</dt><dd>v{status.id.protocolVersion}</dd></div>
      </dl>}
      {status.state !== "external" && <button onClick={() => void verify()} disabled={status.state === "checking"}>
        {status.state === "ready" ? "重新核验" : status.state === "checking" ? "核验中…" : "重试"}
      </button>}
    </div>
    <footer>本机专用 <span>{product.buildId}</span></footer>
  </section>;
}

const container = document.getElementById("root");
if (container) createRoot(container).render(<Startup />);
