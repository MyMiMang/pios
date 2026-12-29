import { useId, useLayoutEffect, useRef, useState } from "react";
import type { FullAccessState } from "@pios/contracts";
import {
  ASK_TEXT, COVER_TEXT, GUARD_TEXT, describeUnavailable, type JumpTarget,
} from "../api/permissions-format.ts";
import { consumeFullAccessFocus, subscribeFullAccessFocus } from "../state/full-access-focus.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import { FullAccessConfirmDialog, PermissionFeedback } from "./FullAccessConfirmDialog.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

interface SettingsFullAccessCardProps {
  readonly actions: PermissionsActions;
  readonly onNavigateTools?: (target: JumpTarget) => void;
}

function jumpTo(target: JumpTarget): void {
  const el = target === "driver"
    ? document.getElementById("host-driver-panel")
    : document.querySelector("[data-engine-capabilities]");
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" });
}

function Lists({ state }: { readonly state: FullAccessState }) {
  return (
    <details className="fold-steps fa-fold" data-fa-details="true">
      <summary>放开哪些、仍要确认哪些、永远拦住哪些</summary>
      <div className="fa-fold-body">
        <div><strong>会自动放行：</strong>{state.covers.map(c => COVER_TEXT[c].name).join("、")}</div>
        <div><strong>仍要你确认：</strong>{state.stillAsks.map(a => ASK_TEXT[a].name).join("、")}</div>
        <div><strong>永远拦住：</strong>{state.guards.map(g => GUARD_TEXT[g].name).join("、")}</div>
      </div>
    </details>
  );
}

/** Opening requires confirmation. Closing sends a single request without a prompt. */
export function SettingsFullAccessCard({ actions, onNavigateTools }: SettingsFullAccessCardProps) {
  const { full, busy, unconfirmed, setFull } = actions;
  const on = full?.enabled === true;
  const label = useId();
  const status = useId();
  const switchRef = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);
  const [flash, setFlash] = useState(false);
  const cardRef = useRef<HTMLElement | null>(null);

  // The top-bar badge sends people here; scroll to the card and flash it once.
  useLayoutEffect(() => {
    const timers: number[] = [];
    const focusHere = () => {
      consumeFullAccessFocus();
      setFlash(true);
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      switchRef.current?.focus({ preventScroll: true });
      cardRef.current?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
      timers.push(window.setTimeout(() => setFlash(false), 2200));
    };
    if (consumeFullAccessFocus()) focusHere();
    const off = subscribeFullAccessFocus(focusHere);
    return () => { off(); timers.forEach(t => window.clearTimeout(t)); };
  }, []);

  // Also close on an independently confirmed opening, or when the instance changes.
  useLayoutEffect(() => { setAsking(false); }, [on, setFull]);

  const onClick = () => {
    if (!full || busy || unconfirmed) return;
    if (on) void setFull(false);
    else setAsking(true);
  };
  const prompt = asking && !on;
  const statusText = unconfirmed ? "未确认" : busy ? (on ? "关回中…" : "打开中…") : on ? "已开启" : "未开启";

  return (
    <section
      ref={cardRef}
      className={`set-card fa-card${on ? " is-on" : ""}${flash ? " is-flash" : ""}`}
      id="settings-full-access-card"
      data-fa-state={unconfirmed ? "unknown" : full ? (on ? "on" : "off") : "loading"}
    >
      <div className="fa-head">
        <div className="fa-head-copy">
          <div className="fa-title">
            <h2 id={label}>完整访问权限（一键完全权限）</h2>
            <SettingHelpTip
              label="完整访问权限详细说明"
              text="打开后，派司与成员可直接读写本机任意项目与目录、只读查看本机其他软件目录与数据库、复用本机 Git/SSH 登录态并操作本机应用，浏览器、助理电脑与常规确认均自动放行，随时可以一键关回。锁屏与密码框、明文密钥、软件自身核心数据与运行中数据库防写以及网站登录/验证码四条红线始终拦住。"
            />
            {full && <span className={`tag${on ? " tag-warn" : ""}`} data-fa-badge="true">{unconfirmed ? "未确认" : on ? "已开" : "未开"}</span>}
          </div>
          <p className="fa-desc">读写本机项目、操作本机应用并放行常规确认</p>
        </div>
        {full && (
          <button
            ref={switchRef}
            type="button"
            id="switch-full-access"
            className="fa-switch"
            role="switch"
            aria-checked={on}
            aria-labelledby={label}
            aria-describedby={busy || unconfirmed ? status : undefined}
            aria-disabled={busy || unconfirmed}
            onClick={onClick}
          >
            <span className="fa-switch-label" id={status}>{statusText}</span>
          </button>
        )}
      </div>

      {!full && !unconfirmed && <div className="notice-box" data-fa-loading="true">正在读取完全权限的状态…</div>}
      {!prompt && <PermissionFeedback actions={actions} focusTarget={switchRef} />}

      {full && on && !unconfirmed && (
        <>
          <div className="notice-box ok" data-fa-still-asks="true">
            已开启：{full.stillAsks.map(a => ASK_TEXT[a].name).join("、")}仍会先问你；锁屏与密码框、明文密钥、软件自身核心数据与运行中数据库防写及登录/验证码红线照旧拦着。
          </div>
          {full.unavailable.length > 0 && (
            <div className="fa-unavail" data-fa-unavailable="true">
              <strong>这些已放开，但现在还用不了：</strong>
              <ul role="list">
                {full.unavailable.map(c => {
                  const info = describeUnavailable(c);
                  return (
                    <li key={c} data-fa-unavailable-item={c}>
                      <span>{info.text}</span>
                      {info.target && info.actionLabel && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => (onNavigateTools ? onNavigateTools(info.target!) : jumpTo(info.target!))}
                        >
                          {info.actionLabel}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </>
      )}

      {full && !on && !unconfirmed && (
        <div className="set-row-desc" data-fa-off-hint="true">
          未开启，按各项独立开关与确认规则执行。
        </div>
      )}

      {full && <Lists state={full} />}

      {full && (
        <FullAccessConfirmDialog
          open={prompt}
          state={full}
          actions={actions}
          onClose={() => setAsking(false)}
        />
      )}
    </section>
  );
}
