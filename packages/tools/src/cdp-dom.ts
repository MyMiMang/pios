import type { BrowserAction, BrowserFrame } from "./browser.ts";
import { guard, object, string } from "./core.ts";

type Interaction = Extract<BrowserAction, { kind: "click" | "type" }>;
/** Executed only in the top frame's isolated JS world. A page can copy data-* attributes,
 * never the private object identity, action signature or revision held here. No field values are read. */
const program = String.raw`(input => {
  const selector = 'a, button, input, textarea, select, [role="button"], [role="link"], [role="textbox"]';
  const visible = el => {
    if (!el.isConnected || el.hidden || el.disabled || el.closest('[inert],[aria-hidden="true"]')) return false;
    const css = getComputedStyle(el);
    return css.display !== 'none' && css.visibility !== 'hidden' && css.visibility !== 'collapse' &&
      css.opacity !== '0' && el.getClientRects().length > 0;
  };
  const short = (s, n) => s.slice(0, n).replace(/[\ud800-\udbff]$/, '').replace(/\0/g, ' ');
  const attr = (el, name) => short(el.getAttribute(name) || '', 256);
  const label = el => short((attr(el, 'aria-label') || attr(el, 'title') || attr(el, 'placeholder') ||
    (el.matches('a,button,[role="button"],[role="link"]') && !el.isContentEditable ? el.innerText : '') || '')
    .trim().replace(/\s+/g, ' '), 160);
  const otp = el => /one-time-code|\botp\b|verification.code|验证码/i.test(
    [attr(el, 'autocomplete'), attr(el, 'name'), attr(el, 'id'), label(el)].join(' '));
  const sensitive = el => /^(password|file)$/i.test(el.type) || otp(el) ||
    /password|passcode|current-password|new-password|webauthn|cc-|secret|auth.token|api.key|凭据|口令|密码|密钥/i
      .test([attr(el, 'autocomplete'), attr(el, 'name'), attr(el, 'id'), label(el)].join(' '));
  const challenge = () => {
    for (const frame of document.querySelectorAll('iframe')) {
      const info = ['src', 'title', 'name', 'id'].map(key => attr(frame, key)).join(' ');
      if (/captcha|turnstile/i.test(info)) return 'captcha';
      if (/challenge|verify.human|arkose/i.test(info)) return 'challenge';
    }
    for (const el of document.querySelectorAll('input,textarea,[role="textbox"]')) {
      if (!visible(el)) continue;
      if (otp(el)) return 'mfa';
      if (el.type !== 'file' && sensitive(el)) return 'login';
    }
    return null;
  };
  const signature = el => JSON.stringify([el.tagName, el.type, el.href, attr(el, 'role'), label(el),
    attr(el, 'name'), attr(el, 'formaction'), el.form && el.form.action]);
  const page = globalThis.__piosPage;
  const reason = challenge();
  if (input.action) {
    const { kind, ref, text } = input.action;
    if (reason) return { blocked: reason };
    if (!page || page.revision !== input.revision || page.url !== location.href) return { stale: true };
    const hit = page.current.get(ref);
    if (!hit) return { stale: true };
    const el = hit.element;
    const ready = () => visible(el) && !sensitive(el) && el.dataset.piosRef === ref && el.matches(selector) &&
      signature(el) === hit.signature && el.ownerDocument === document && attr(el, 'aria-disabled') !== 'true';
    if (!ready()) return { stale: true };
    page.current.clear(); // Never issue an input twice, even if the acknowledgement is lost.
    el.focus({ preventScroll: true });
    const prompted = challenge();
    if (prompted) return { blocked: prompted };
    if (!ready() || page.url !== location.href) return { stale: true };
    if (kind === 'click') {
      if (el.href && !/^https?:\/\//i.test(el.href)) return { denied: true };
      el.click();
    } else {
      if (el.readOnly || document.activeElement !== el) return { denied: true };
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (el instanceof HTMLInputElement && !/^(text|email|tel|url|search|number)$/i.test(el.type)) return { denied: true };
        const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
      } else if (el.isContentEditable) el.textContent = text;
      else return { denied: true };
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { acted: true };
  }
  const state = globalThis.__piosPage = { url: location.href, revision: input.revision,
    refs: page ? page.refs : new WeakMap(), current: new Map() };
  const elements = [];
  let next = input.seed;
  for (const el of document.querySelectorAll(selector)) {
    if (!visible(el)) continue;
    const tag = el.tagName.toLowerCase();
    const declared = attr(el, 'role').toLowerCase();
    const role = /^(button|link|textbox)$/.test(declared) ? declared :
      tag === 'a' ? 'link' : tag === 'textarea' ? 'textbox' : tag;
    const locked = sensitive(el);
    let ref = state.refs.get(el);
    if (!ref) { ref = 'el-' + (++next); state.refs.set(el, ref); }
    if (!locked) {
      if (el.dataset.piosRef !== ref) el.dataset.piosRef = ref;
      state.current.set(ref, { element: el, signature: signature(el) });
    }
    elements.push({ ref, role, label: locked ? '' : label(el), sensitive: locked });
    if (elements.length === 128) break;
  }
  return { url: location.href, title: short(document.title, 512), elements, challenge: reason, next };
})`;

export function captureExpression(revision: string, seed: number) {
  return program + "(" + JSON.stringify({ revision, seed }) + ")";
}
export function actionExpression(revision: string, action: Interaction) {
  return program + "(" + JSON.stringify({ revision, action }) + ")";
}

export function unpackFrame(result: unknown, revision: string, screenshotIndex: number) {
  guard(object(result) && Array.isArray(result.elements) && result.elements.length <= 128 &&
    typeof result.next === "number" && Number.isSafeInteger(result.next) && result.next >= 0,
  "invalid_page_frame", "unavailable");
  const reason = result.challenge;
  guard(reason === null || reason === undefined || reason === "login" || reason === "mfa" || reason === "captcha" || reason === "challenge",
    "invalid_page_challenge");
  const refs = new Set<string>();
  const elements = result.elements.map((raw: unknown) => {
    guard(object(raw) && typeof raw.sensitive === "boolean", "invalid_element");
    const ref = string(raw.ref, 40), role = string(raw.role, 32);
    guard(/^el-[1-9]\d*$/.test(ref) && !refs.has(ref) && /^[a-z-]+$/.test(role), "invalid_element");
    refs.add(ref);
    return Object.freeze({ ref, role, label: raw.sensitive ? "" : string(raw.label, 160, true), sensitive: raw.sensitive });
  });
  const frame: BrowserFrame = Object.freeze({ revision, screenshotIndex, title: string(result.title, 512, true),
    url: string(result.url, 2048), ...(reason ? { challenge: reason } : {}), elements: Object.freeze(elements) });
  return { frame, next: result.next };
}
