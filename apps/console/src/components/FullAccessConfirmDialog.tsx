import { useId, useLayoutEffect, useRef, type RefObject } from "react";
import type { FullAccessState } from "@pios/contracts";
import { ASK_TEXT, COVER_TEXT, GUARD_TEXT } from "../api/permissions-format.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import { closeDialogSmoothly, isDialogClosing, openDialogSmoothly } from "../utils/motion-exit.ts";
import { CloseIcon } from "./Icons.tsx";

interface FullAccessConfirmDialogProps {
  readonly open: boolean;
  readonly state: FullAccessState;
  readonly actions: PermissionsActions;
  readonly onClose: () => void;
}

export function PermissionFeedback({ actions, focusTarget }: {
  readonly actions: PermissionsActions;
  readonly focusTarget: RefObject<HTMLButtonElement | null>;
}) {
  const { error, unconfirmed, reading, refresh, full } = actions;
  if (!error) return null;
  return (
    <div className="notice-box warn fa-feedback" data-fa-error="true">
      <span role="alert">{error}{unconfirmed && full && `上次确认时${full.enabled ? "已开" : "未开"}。`}</span>
      {unconfirmed && (
        <button
          type="button" className="btn btn-sm" disabled={reading}
          onClick={() => {
            // This button can disappear after the read. Keep focus on a stable safe action.
            focusTarget.current?.focus();
            void refresh();
          }}
        >
          {reading ? "正在读取…" : "重试读取"}
        </button>
      )}
    </div>
  );
}

export function FullAccessConfirmDialog({ open, state, actions, onClose }: FullAccessConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const title = useId();
  const summary = useId();
  const { busy, unconfirmed, setFull } = actions;

  useLayoutEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open && cancel.current) cancel.current.autofocus = true;
      openDialogSmoothly(dlg);
    } else if (dlg.open) {
      void closeDialogSmoothly(dlg);
    }
  }, [open]);

  const requestDismiss = () => {
    if (ref.current?.open) void closeDialogSmoothly(ref.current);
    else onClose();
  };

  return (
    <dialog
      ref={ref} id="dlg-full-access" className="dlg-wide" aria-labelledby={title} aria-describedby={summary}
      onCancel={event => {
        event.preventDefault();
        requestDismiss();
      }}
      onClose={event => {
        event.currentTarget.removeAttribute("data-closing");
        event.currentTarget.inert = false;
        if (!event.currentTarget.open) onClose();
      }}
    >
      <div className="dlg-head">
        <h1 id={title}>要打开「完全权限」吗？</h1>
        <button
          type="button" className="pios-icon-close" aria-label="关闭" title="关闭"
          onClick={requestDismiss}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="dlg-body scroller" tabIndex={0} role="region" aria-label="权限范围与限制">
        <div id={summary} className="notice-box warn">
          打开后，派司和各小组成员可直接读写本机任意项目与目录、只读查看本机其他软件目录与数据库、复用本机 Git/SSH 登录态并操作本机应用，不再逐项弹窗打扰；锁屏/密码框、明文密钥、软件自身核心数据与运行中数据库防写红线依然严格守住。你随时能在任何页面一键关回，关回后各项开关恢复到开启前的样子。
        </div>
        <section className="fa-group" data-fa-group="covers">
          <h2>会自动放行的</h2>
          <ul role="list">
            {state.covers.map(c => (
              <li key={c}><strong>{COVER_TEXT[c].name}</strong><span>{COVER_TEXT[c].help}</span></li>
            ))}
          </ul>
        </section>
        <section className="fa-group" data-fa-group="asks">
          <h2>仍然要你确认的两件事</h2>
          <ul role="list">
            {state.stillAsks.map(a => (
              <li key={a}><strong>{ASK_TEXT[a].name}</strong><span>{ASK_TEXT[a].help}</span></li>
            ))}
          </ul>
        </section>
        <section className="fa-group is-guard" data-fa-group="guards">
          <h2>永远拦住的底线（打开也一样）</h2>
          <ul role="list">
            {state.guards.map(g => (
              <li key={g}><strong>{GUARD_TEXT[g].name}</strong><span>{GUARD_TEXT[g].help}</span></li>
            ))}
          </ul>
        </section>
      </div>
      {open && <PermissionFeedback actions={actions} focusTarget={cancel} />}
      {open && busy && <div className="fa-progress" role="status">正在打开，关闭窗口不会取消这次操作。</div>}
      <div className="dlg-foot">
        <button ref={cancel} type="button" className="btn" id="btn-full-access-cancel" onClick={requestDismiss}>
          {busy || unconfirmed ? "关闭窗口" : "先不打开"}
        </button>
        <button
          type="button" className="btn btn-primary" id="btn-full-access-confirm"
          disabled={!open}
          aria-disabled={busy || unconfirmed}
          onClick={() => {
            if (open && ref.current?.open && !isDialogClosing(ref.current) && !busy && !unconfirmed) {
              void setFull(true);
            }
          }}
        >
          {busy ? "正在打开…" : "我清楚了，打开"}
        </button>
      </div>
    </dialog>
  );
}
