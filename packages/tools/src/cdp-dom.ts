import { browserPrompts, type BrowserAction, type BrowserFrame } from "./browser.ts";
import { guard, object, string } from "./core.ts";

type Interaction = Extract<BrowserAction, { kind: "click" | "type" }>;
/** Executed only in the top frame's isolated JS world. A page can copy data-* attributes,
 * never the private object identity, action signature or revision held here. No editable values are read. */
const prompts = JSON.stringify(Object.entries(browserPrompts).map(([name, re]) => [name, re.source, re.flags]));
const program = String.raw`(input => {
  const prompts = Object.fromEntries(${prompts}.map(([name, source, flags]) => [name, new RegExp(source, flags)]));
  const fields = 'input,textarea,select,[role="textbox"],[role="searchbox"],[role="combobox"],[role="spinbutton"],[contenteditable]:not([contenteditable="false"])';
  const selector = 'a, button, [role="button"], [role="link"], ' + fields;
  const visible = el => {
    if (!el.isConnected || el.hidden || el.disabled || el.closest('[inert],[aria-hidden="true"]')) return false;
    const css = getComputedStyle(el);
    return css.display !== 'none' && css.visibility !== 'hidden' && css.visibility !== 'collapse' &&
      css.opacity !== '0' && el.getClientRects().length > 0;
  };
  const short = (s, n) => s.slice(0, n).replace(/[\ud800-\udbff]$/, '').replace(/\0/g, ' ');
  const attr = (el, name) => short(el.getAttribute(name) || '', 256);
  const label = el => short((attr(el, 'aria-label') || attr(el, 'title') || attr(el, 'placeholder') ||
    (el.tagName === 'INPUT' && /^(?:button|submit|reset)$/i.test(el.type) ? attr(el, 'value') : '') ||
    (el.matches('a,button,[role="button"],[role="link"]') && !el.isContentEditable ? el.innerText : '') || '')
    .trim().replace(/\s+/g, ' '), 160);
  const authText = s => s.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/[\p{Cc}_\s]+/gu, ' ').trim();
  const fieldInfo = el => authText([attr(el, 'autocomplete'), attr(el, 'name'), attr(el, 'id'),
    /^(email|password)$/i.test(el.type) ? el.type : '', label(el),
    ...Array.from(el.labels || [], item => short(item.innerText || '', 160))].join(' '))
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
  const otp = el => prompts.otpField.test(fieldInfo(el));
  const sensitive = el => el.matches(fields) && !/^(?:button|submit|reset|image)$/i.test(el.type) &&
    (/^(password|file)$/i.test(el.type) || otp(el) || prompts.captchaField.test(fieldInfo(el)) || prompts.sensitive.test(fieldInfo(el)));
  const challenge = () => {
    let path = prompts.httpPath.exec(location.href)?.[1] || '';
    try {
      for (let n = 0; n < 3 && path.includes('%'); n++) path = decodeURIComponent(path);
      path = path.normalize('NFKC');
    } catch { /* malformed escapes are not authentication routes */ }
    for (const frame of document.querySelectorAll('iframe')) {
      if (!visible(frame)) continue;
      const src = attr(frame, 'src').split(/[?#]/, 1)[0];
      const hints = ['title', 'name', 'id'].map(key => authText(attr(frame, key)));
      if (/(?:^|[/.])(?:(?:re|h)?captcha|turnstile)(?=[/.]|$)/i.test(src) ||
          hints.some(s => prompts.captcha.test(s) || /^(?:re|h)?captcha (?:widget|checkbox|security challenge)$/i.test(s))) return 'captcha';
      if (/(?:^|[/.])(?:challenge|verify[-.]human|arkose)(?=[/.]|$)/i.test(src) ||
          hints.some(s => prompts.challenge.test(s) || /^(?:security |browser )?challenge$/i.test(s))) return 'challenge';
    }
    const text = [authText(short(document.title, 512))];
    for (const el of document.querySelectorAll('h1,h2,[role="heading"],[role="alert"],[role="alertdialog"],[role="dialog"],[role="status"]')) {
      if (visible(el)) text.push(authText(label(el) || short(el.innerText || '', 256)));
    }
    if (text.some(s => prompts.captcha.test(s))) return 'captcha';
    if (text.some(s => prompts.challenge.test(s))) return 'challenge';
    if (text.some(s => prompts.mfa.test(s))) return 'mfa';
    let protectedField = false, loginField = false, loginForm = false, otpField = false;
    for (const el of document.querySelectorAll(fields)) {
      if (!visible(el) || /^(?:hidden|file|button|submit|reset|image)$/i.test(el.type)) continue;
      if (prompts.captchaField.test(fieldInfo(el))) return 'captcha';
      if (otp(el)) otpField = true;
      if (sensitive(el)) protectedField = true;
      if (prompts.loginField.test(fieldInfo(el))) {
        loginField = true;
        if (!loginForm && el.form && Array.from(el.form.elements).some(control =>
          control.type === 'submit' && visible(control) && prompts.loginControl.test(authText(label(control))))) loginForm = true;
      }
    }
    if (otpField || prompts.mfaPath.test(path)) return 'mfa';
    if (prompts.loginPath.test(path) || protectedField || loginForm || text.some(s => prompts.login.test(s))) return 'login';
    if (text.some(s => prompts.loginTitle.test(s)) && (loginField ||
        Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]')).some(el =>
          visible(el) && prompts.federatedLogin.test(authText(label(el)))))) return 'login';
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
    const role = /^(button|link|textbox|searchbox|combobox|spinbutton)$/.test(declared) ? declared :
      tag === 'a' ? 'link' : tag === 'textarea' || el.isContentEditable ? 'textbox' :
      tag === 'input' && /^(?:button|submit|reset|image)$/.test(el.type) ? 'button' : tag;
    const locked = sensitive(el);
    if (locked && el.type === 'file') continue; // File selectors never become actionable, but do not lock public pages.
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
