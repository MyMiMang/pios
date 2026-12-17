import { useEffect, useRef, useState } from "react";
import type { RuntimeView } from "@pios/contracts";
import { consumeProxySetupRequest, subscribeProxySetup } from "../state/proxy-shortcut.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";

interface SettingsProxiesCardProps {
  readonly runtimeView: RuntimeView;
  readonly actions: ModelWorkbenchActions;
  readonly collapsible?: boolean;
}

export function SettingsProxiesCard({ runtimeView, actions, collapsible = false }: SettingsProxiesCardProps) {
  const [showAdd, setShowAdd] = useState(false);
  const [proxyId, setProxyId] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const cardRef = useRef<HTMLElement | null>(null);

  // "前往配置固定代理" shortcuts: open the add form, scroll here and focus the first field.
  useEffect(() => {
    const timers: number[] = [];
    const focusHere = () => {
      consumeProxySetupRequest();
      setShowAdd(true);
      if (cardRef.current instanceof HTMLDetailsElement) cardRef.current.open = true;
      setFlash(true);
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      timers.push(window.setTimeout(() => {
        cardRef.current?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
        document.getElementById("input-proxy-id")?.focus({ preventScroll: true });
      }, 80));
      timers.push(window.setTimeout(() => setFlash(false), 2200));
    };
    if (consumeProxySetupRequest()) focusHere();
    const off = subscribeProxySetup(focusHere);
    return () => {
      off();
      timers.forEach(t => window.clearTimeout(t));
    };
  }, []);

  const submitAdd = async () => {
    setError(null);
    const cleanId = proxyId.trim();
    const cleanUrl = proxyUrl.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(cleanId)) {
      setError("代理名称请用英文字母或数字开头，例如 sg-node 或 jp-proxy。");
      return;
    }
    if (!/^https?:\/\//i.test(cleanUrl)) {
      setError("请填写完整的代理地址，例如 http://127.0.0.1:7890。");
      return;
    }
    setBusy(true);
    try {
      const res = await actions.changeSettings(
        { kind: "proxy.put", expectedRevision: runtimeView.revision, proxy: { id: cleanId, url: cleanUrl } },
        `已添加固定代理「${cleanId}」`,
      );
      if (res) {
        setProxyId("");
        setProxyUrl("");
        setShowAdd(false);
      }
    } finally {
      setBusy(false);
    }
  };

  const removeProxy = async (id: string) => {
    setBusy(true);
    try {
      await actions.changeSettings(
        { kind: "proxy.remove", expectedRevision: runtimeView.revision, proxyId: id },
        `已移除固定代理「${id}」`,
      );
    } finally {
      setBusy(false);
    }
  };

  const content = (
    <>
      {runtimeView.proxies.length === 0 ? (
        <div className="notice-box">
          暂未登记固定代理。需要让特定账号或组件固定走指定节点时，点右上角即可新增；代理断线会自动拦截，绝不偷偷直连。
        </div>
      ) : (
        runtimeView.proxies.map(px => {
          const bound = runtimeView.accounts.some(a => a.proxyId === px.id);
          return (
            <div key={px.id} className="set-row" data-proxy-row={px.id}>
              <div>
                <div className="set-row-name">
                  {px.id}
                  {bound && <span className="tag tag-accent" style={{ marginLeft: 6 }}>已绑定账号</span>}
                </div>
                <div className="set-row-desc">{px.url}</div>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-danger-ghost"
                data-remove-proxy={px.id}
                disabled={bound || busy}
                title={bound ? "请先解绑使用此代理的账号后再移除" : undefined}
                onClick={() => void removeProxy(px.id)}
              >
                {bound ? "先解绑再移除" : "移除"}
              </button>
            </div>
          );
        })
      )}

      {showAdd && (
        <div className="inline-form-box">
          <div className="form-grid-2">
            <label className="field-label">
              <span>代理名称</span>
              <input
                id="input-proxy-id"
                type="text"
                className="text-input"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={proxyId}
                onChange={e => setProxyId(e.target.value)}
                placeholder="例如 sg-node"
              />
            </label>
            <label className="field-label">
              <span>HTTP 代理地址</span>
              <input
                id="input-proxy-url"
                type="url"
                className="text-input"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={proxyUrl}
                onChange={e => setProxyUrl(e.target.value)}
                placeholder="http://127.0.0.1:7890"
              />
            </label>
          </div>
          {error && <div className="notice-box warn" role="alert">{error}</div>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowAdd(false)}>取消</button>
            <button type="button" id="btn-save-proxy" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void submitAdd()}>
              保存固定代理
            </button>
          </div>
        </div>
      )}
    </>
  );

  if (collapsible) {
    return (
      <details ref={el => { cardRef.current = el; }} className="fold-steps" id="onboard-proxies-fold">
        <summary>
          固定出口代理（已登记 {runtimeView.proxies.length} 个 · 可选，供 API 连接或官方组件下载/独立账号绑定）
        </summary>
        <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="button" className="btn btn-sm btn-soft" onClick={() => setShowAdd(v => !v)}>
              {showAdd ? "收起表单" : "+ 新增固定代理"}
            </button>
          </div>
          {content}
        </div>
      </details>
    );
  }

  return (
    <section ref={cardRef} className={`set-card${flash ? " is-flash" : ""}`} id="settings-proxies-card">
      <div className="set-card-title">
        <span>固定出口代理</span>
        <button type="button" id="btn-add-proxy" className="btn btn-sm btn-soft" onClick={() => setShowAdd(v => !v)}>
          {showAdd ? "收起" : "+ 新增固定代理"}
        </button>
      </div>
      {content}
    </section>
  );
}
