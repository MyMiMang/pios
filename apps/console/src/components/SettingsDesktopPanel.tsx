import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DesktopStatus, ProxyProfile } from "@pios/contracts";
import { desktopError, desktopText, validRegistryPrefix } from "../api/desktop-format.ts";
import { detectConsolePlatform, type ConsolePlatform } from "../api/platform.ts";
import { formatDriverProgressBytes } from "../api/tools-admin-format.ts";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { DesktopScreen } from "./DesktopScreen.tsx";
import { DockerSetupRow } from "./DockerSetupRow.tsx";
import { GoToProxyButton } from "./NetworkRetryHint.tsx";

const NOOP_RUNTIME_ACTION = async (): Promise<boolean> => false;

interface PanelProps {
  readonly actions: DesktopActions;
  readonly proxies: readonly ProxyProfile[];
  readonly embedded?: boolean;
  readonly platform?: ConsolePlatform | undefined;
}

function Preparation({ actions, proxies }: Pick<PanelProps, "actions" | "proxies">) {
  const [proxyId, setProxy] = useState<string | null>(null);
  const [mirror, setMirror] = useState("");
  const [blocked, setBlocked] = useState(false);
  const [edited, setEdited] = useState(false);
  const status = actions.status;
  const busy = !!actions.pending || !!status?.operation;
  const invalid = blocked || !validRegistryPrefix(mirror);
  const stale = proxyId !== null && !proxies.some(p => p.id === proxyId);
  const downloading = status?.operation === "prepare";
  const progress = status?.progress;
  const known = progress?.totalBytes && progress.totalBytes > 0;
  const phase = progress?.phase === "verifying" ? "正在核对镜像" :
    progress?.phase === "extracting" ? "正在展开镜像" : progress?.phase === "downloading" ? "正在下载" : "正在准备";
  return (
    <section className="set-card">
      <div className="set-card-title">准备助理电脑</div>
      <div className="set-row-desc">只下载并核对桌面镜像，不会开机。下面的选择只用于本次下载。</div>
      {downloading && (
        <div className="cli-progress-box" role="status">
          <div className="ds-row">
            <strong>{phase}</strong><span>{formatDriverProgressBytes(progress ?? null)}</span>
            <button type="button" className="btn btn-sm" disabled={!!actions.pending}
              onClick={() => void actions.run({ kind: "desktop.cancel" })}>取消下载</button>
          </div>
          <progress className="cli-progress-bar" aria-label={phase}
            max={known ? progress.totalBytes! : undefined} value={known ? progress.downloadedBytes : undefined} />
        </div>
      )}
      <div hidden={downloading}>
        <div className="ds-row">
          <strong>固定代理</strong>
          {proxies.length > 0 && (
            <CustomProxyPicker id="desktop-proxy" proxies={proxies} value={proxyId} compact
              label="助理电脑下载代理" placeholder="不设代理（直接下载）" disabled={busy} onChange={setProxy} />
          )}
          <GoToProxyButton scope="desktop" />
        </div>
        {stale && <div role="alert">原代理已移除，请重新选择，或
          <button className="btn btn-sm" type="button" onClick={() => setProxy(null)}>改用直接下载</button>
        </div>}
        <details className="fold-steps ds-more">
          <summary>高级 · 镜像加速{invalid ? "（请检查地址）" : mirror ? "（已填写）" : "（默认使用官方源）"}</summary>
          <div className="field-label">
            <label htmlFor="desktop-registry">镜像仓库的 HTTPS 地址前缀（可留空）</label>
            <input className="text-input" id="desktop-registry" type="text" inputMode="url"
              value={mirror} disabled={busy} autoCorrect="off" autoCapitalize="none" spellCheck={false}
              autoComplete="off" aria-invalid={invalid && edited} aria-describedby="desktop-address-help"
              placeholder="https://mirror.example.com/team"
              onBlur={() => setEdited(true)}
              onPaste={event => {
                if (!validRegistryPrefix(event.clipboardData.getData("text"))) {
                  event.preventDefault(); setBlocked(true); setEdited(true);
                }
              }}
              onChange={event => { setBlocked(false); setMirror(event.currentTarget.value); }} />
            <span id="desktop-address-help" className="field-help">只填可信的镜像仓库，不要填密码、密钥或下载链接。留空走官方来源。</span>
            {edited && invalid && <span role="alert">请填写有效的 HTTPS 前缀，不能有账号、参数或空格，路径请用小写。</span>}
            {(mirror || blocked) && <button type="button" className="btn btn-sm" disabled={busy}
              onClick={() => { setBlocked(false); setMirror(""); }}>恢复官方来源</button>}
          </div>
        </details>
      </div>
      {!downloading && <div className="ds-row">
        <button type="button" className="btn btn-primary" disabled={busy || invalid || stale}
          onClick={() => void actions.run({ kind: "desktop.prepare", ...(proxyId ? { proxyId } : {}),
            ...(mirror ? { mirror } : {}) })}>{status?.error ? "重新下载" : "下载桌面镜像"}</button>
        <span className="field-help">镜像较大，请留出足够的空间。</span>
      </div>}
    </section>
  );
}

function ManageFiles({ actions }: { readonly actions: DesktopActions }) {
  const [choice, setChoice] = useState<"reset" | "remove" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const reset = choice === "reset";
  const busy = !!actions.pending || !!actions.status?.operation;
  useLayoutEffect(() => {
    const current = dialog.current;
    if (!current || !choice) return;
    current.showModal();
    cancel.current?.focus();
    return () => current.close();
  }, [choice]);
  return (
    <section className="set-card">
      <div className="set-card-title">电脑里的数据</div>
      <div className="set-row-desc">仅影响这台助理电脑。需要的文件请先另存，重置或删除后无法找回。</div>
      <div className="ds-row">
        <button type="button" className="btn" disabled={busy} onClick={() => setChoice("reset")}>重置电脑</button>
        <button type="button" className="btn btn-danger-ghost" disabled={busy} onClick={() => setChoice("remove")}>删除电脑</button>
      </div>
      <dialog ref={dialog} aria-labelledby="ds-confirm-title" aria-describedby="ds-confirm-body"
        onCancel={() => setChoice(null)}>
        <div className="ds-confirm scroller">
          <strong id="ds-confirm-title">{reset ? "重置这台助理电脑？" : "删除这台助理电脑？"}</strong>
          <p id="ds-confirm-body">
            {reset ? "会清空文件、登录信息和设置，重新建一台空白电脑。" : "会删除这台电脑及其全部文件、登录信息和设置。"}
            数据无法恢复。共用的桌面镜像会保留，不影响其他电脑。
          </p>
          <div className="ds-row">
            <button ref={cancel} type="button" className="btn" onClick={() => setChoice(null)}>取消</button>
            <button type="button" className="btn btn-danger" disabled={busy || !choice} onClick={() => {
              setChoice(null);
              void actions.run({ kind: reset ? "desktop.reset" : "desktop.remove", confirm: true });
            }}>{reset ? "确认重置" : "确认删除"}</button>
          </div>
        </div>
      </dialog>
    </section>
  );
}

function Machine({
  actions, status, proxies, platform,
}: {
  readonly actions: DesktopActions;
  readonly status: DesktopStatus;
  readonly proxies: readonly ProxyProfile[];
  readonly platform: ConsolePlatform;
}) {
  const { badge, help } = desktopText(status, platform);
  const busy = !!actions.pending || !!status.operation;
  const running = status.state === "running";
  const readyOrRunning = running || status.state === "ready";
  const runtime = ["Docker", "Docker Desktop", "OrbStack", "Podman", "Lima"].find(
    name => name.toLowerCase() === status.runtime?.toLowerCase());
  const runtimeSetup = actions.runtimeSetup ?? null;
  const showDockerSetup = Boolean(
    (status.state === "runtime_missing" || status.state === "daemon_unavailable") && runtimeSetup,
  );
  const hasLaunchedRecheck = showDockerSetup
    && status.state === "runtime_missing"
    && runtimeSetup?.state === "not_installed"
    && runtimeSetup.installPhase === "launched";
  const handleRecheck = async () => {
    await actions.run({ kind: "desktop.status", check: true });
    await actions.refreshRuntimeSetup?.();
  };
  return (
    <section className="set-card">
      <div className="set-card-title">
        <span>电脑状态{runtime && " · " + runtime}</span>
        <span className={'tag' + (readyOrRunning ? ' tag-ok' : ' tag-accent')} role="status">{badge}</span>
      </div>
      <div className="set-row-desc">{help}</div>
      {!actions.error && status.error && <div className="notice-box" role="status">{desktopError(status.error)}</div>}
      {showDockerSetup && runtimeSetup && (
        <DockerSetupRow
          desktopState={status.state}
          runtimeSetup={runtimeSetup}
          proxies={proxies}
          platform={platform}
          runtimeBusy={actions.runtimeBusy}
          desktopBusy={busy}
          runtimeError={actions.runtimeError}
          onInstall={actions.installRuntime ?? NOOP_RUNTIME_ACTION}
          onCancel={actions.cancelRuntimeInstall ?? NOOP_RUNTIME_ACTION}
          onOpenApp={actions.openRuntimeApp ?? NOOP_RUNTIME_ACTION}
          onRecheck={handleRecheck}
        />
      )}
      <div className="ds-row">
        {status.state === "ready" && <button type="button" className="btn btn-soft" disabled={busy}
          onClick={() => void actions.run({ kind: "desktop.start" })}>手动开机</button>}
        {running && <button type="button" className="btn" disabled={busy}
          onClick={() => void actions.run({ kind: "desktop.stop" })}>关机</button>}
        {!hasLaunchedRecheck && <button type="button" className="btn btn-soft"
          disabled={busy} onClick={() => void handleRecheck()}>
          {actions.pending === "desktop.status" ? "正在检查…" : "重新检查"}
        </button>}
      </div>
    </section>
  );
}

function AutoStartCard({ actions }: { readonly actions: DesktopActions }) {
  const on = Boolean(actions.autoStart);
  const busy = Boolean(actions.autoStartBusy);
  return (
    <section className="set-card" data-desktop-autostart-card="true">
      <div className="set-row" style={{ padding: 0, borderBottom: "none" }}>
        <div style={{ minWidth: 0 }}>
          <div className="set-row-label">随 PiOS 启动自动常驻开机</div>
          <div className="set-row-desc">
            默认关闭（省内存，需要用到桌面时 10–15 秒自动按需开机）；开启后每次打开 PiOS 会自动在后台启动助理电脑（待机约占 400–500 MB 内存），供所有小组随时秒开使用。
          </div>
        </div>
        <button
          type="button"
          role="switch"
          className="switch-btn"
          data-desktop-autostart-switch="true"
          aria-label="随 PiOS 启动自动常驻开机"
          aria-checked={on}
          disabled={busy || !actions.setAutoStart}
          onClick={() => void actions.setAutoStart?.(!on)}
        />
      </div>
    </section>
  );
}

export function SettingsDesktopPanel({ actions, proxies, embedded = false, platform }: PanelProps) {
  const { status, uncertain, error, demo, refresh } = actions;
  const resolvedPlatform = platform ?? detectConsolePlatform();
  const running = status?.state === "running";
  const [hidden, setHidden] = useState(false);
  useEffect(() => { if (!running) setHidden(false); }, [running]);
  return (
    <div className="ds-page">
      {!embedded && (
        <div>
          <h1>助理电脑</h1>
          <p className="settings-sub">
            独立的桌面和文件，不会借用你的电脑操作；镜像就绪后，派司需要用到桌面时可按需自动开机。
            {demo && " 这是演示，不会真实下载或开机。"}
          </p>
        </div>
      )}
      {embedded && (
        <p className="settings-sub" style={{ marginTop: 0 }}>
          独立的虚拟桌面，镜像就绪后派司按需自动开机，绝不借用你的本机操作。
          {demo && "（演示模式，不会真实下载或开机）"}
        </p>
      )}
      {error && <div className="notice-box ds-row" role="alert">
        <span>{error}</span>
        {uncertain && <button type="button" className="btn btn-sm" onClick={() => void refresh()}>重新读取</button>}
      </div>}
      {!status && !error && <div role="status">正在读取电脑状态…</div>}
      {status && !uncertain && <>
        <Machine status={status} actions={actions} proxies={proxies} platform={resolvedPlatform} />
        <AutoStartCard actions={actions} />
        {(status.state === "image_missing" || status.operation === "prepare") &&
          <Preparation actions={actions} proxies={proxies} />}
        {running && !status.operation && <section className="set-card">
          {!hidden && <DesktopScreen key={actions.screen} actions={actions} />}
          <div className="ds-row">
            <button type="button" className="btn btn-sm" aria-expanded={!hidden}
              onClick={() => setHidden(!hidden)}>{hidden ? "查看实时画面" : "关闭画面"}</button>
            {hidden && status.takenOver && <button type="button" className="btn btn-sm btn-soft"
              disabled={!!actions.pending} onClick={() => void actions.run({ kind: "desktop.control", takenOver: false })}>
              交回控制
            </button>}
          </div>
        </section>}
        {status.hasData && !running && <ManageFiles actions={actions} />}
      </>}
    </div>
  );
}
