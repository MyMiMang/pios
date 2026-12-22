import { PRODUCT_MANIFEST as product, validPort, type BrowserLiveFrame, type BrowserSessionView, type BrowserState,
  type BrowserTarget, type PageSummary, type RunId, type TakeoverReason } from "../../contracts/src/index.ts";
import { approval, digest, driverCall, guard, safe, spec, string, textSchema, type Attempt, type Specification, ToolError } from "./core.ts";

const MAX_SCREENSHOT_BASE64 = 2_800_000;

export type BrowserFrame = Omit<PageSummary, "elements"> & Readonly<{
  revision: string; challenge?: Exclude<TakeoverReason, "owner">; screenshotIndex?: number;
  screenshotBase64?: string;
  elements: readonly Readonly<{ ref: string; role: string; label: string; sensitive?: boolean }>[];
}>;
export type BrowserAction = Readonly<
  | { kind: "open"; url: string }
  | { kind: "snapshot" }
  | { kind: "click"; ref: string }
  | { kind: "type"; ref: string; text: string }
>;
export interface BrowserPort {
  /** A lost driver must unblock a suspended challenge, even if no further tool call is made. */
  readonly disconnected?: AbortSignal;
  /** Driver must atomically compare revision, refuse challenges/sensitive fields, and not retry input. */
  perform(action: BrowserAction, expectedRevision: string | null, signal: AbortSignal): Promise<BrowserFrame>;
  handToOwner(signal: AbortSignal): Promise<void>;
  /** A challenged frame leaves the owner in control. No automatic submission or solver. */
  returnToAgent(signal: AbortSignal): Promise<BrowserFrame>;
  close(): Promise<void>;
}
export interface BrowserEngine {
  available?(): boolean;
  /** A fresh profile only. No default user-data path, external debugger or inherited login. */
  launch(options: Readonly<{ dataDir: string; signal: AbortSignal; fixedProxy: string | null; offline: boolean }>): BrowserPort;
}
export type SaveBrowser = (target: BrowserTarget, expected: BrowserState | null,
  next: Pick<BrowserSessionView, "state" | "currentUrl" | "title" | "takeoverReason">) => BrowserSessionView;

// Prompt text is matched as a prompt, not searched in arbitrary prose, URLs or navigation labels.
export const browserPrompts = Object.freeze({
  captcha: /^(?:(?:(?:please )?(?:complete|solve|enter) (?:the )?)?(?:(?:re|h)?captcha|turnstile)(?: (?:verification|challenge|to continue))?|(?:请(?:完成|通过))?人机验证|(?:请输入)?(?:图形|图片|滑块|点选)验证码|验证码图片|滑块验证)[.!:。！：]?$/i,
  mfa: /^(?:(?:mfa|2fa|otp)(?: (?:verification|challenge|code))?|(?:multi|two)[ -]factor (?:authentication|verification)|two[ -]step verification|(?:enter (?:your |the )?)?(?:one[ -]time (?:password|code)|(?:authentication|verification) code)|enter the code we sent(?: you)?|(?:请输入|输入)?(?:短信|手机|邮件|邮箱)?验证码|动态口令|二[次步]验证|双重认证|多因素认证)(?:\s+[|–—-]\s+.+)?[.!:。！：]?$/i,
  httpPath: /^https?:\/\/[^/?#]+([^?#]*)/i,
  loginPath: /^\/(?:(?:auth|account|accounts|users|session|sessions)\/)?(?:log[-_]?in|sign[-_]?in|(?:oauth2?|oidc|sso)(?:\/(?:v\d+(?:\.\d+)?\/)?(?:authorize|login|signin))?)\/?$/i,
  mfaPath: /^\/(?:(?:auth|account|accounts|login|signin|security)\/)?(?:mfa|2fa|otp|(?:multi|two)[-_]factor(?:[-_]authentication)?|two[-_]step[-_]verification)(?:\/(?:verify|challenge))?\/?$/i,
  challenge: /^(?:(?:please )?(?:verify|confirm)(?: that)? (?:you are|you['’]re) (?:a )?human(?: to continue)?|verifying (?:that )?you are human(?:\. this may take a few seconds)?|checking (?:your|the) browser(?: before accessing .+)?|(?:please )?wait while we verify your browser|(?:detected )?unusual traffic(?: from .+)?|(?:请)?验证你(?:是人类|不是机器人)|人机挑战)[.!。！…]*$/i,
  login: /^(?:(?:please |you must )(?:sign|log)[ -]?in(?: to .+)?|(?:sign|log)[ -]?in (?:required|to continue)|(?:请(?:先)?|必须|需要)(?:登录|登陆|登入)(?:您的?(?:账号|账户))?(?:后继续)?)[.!:。！：]?$/i,
  loginTitle: /^(?:(?:sign|log)[ -]?in(?: to .+)?|登录|登陆|登入)(?:\s+[|–—-]\s+.+)?$/i,
  loginControl: /^(?:(?:sign|log)[ -]?in|登录|登陆|登入)$/i,
  federatedLogin: /^(?:(?:(?:sign|log)[ -]?in|continue) with [^.!?]{1,60}|(?:使用|通过).{1,40}(?:登录|登陆|登入))$/i,
  captchaField: /\b(?:captcha|recaptcha|hcaptcha|turnstile)\b|图形验证码|图片验证码|验证码图片|滑块验证码|点选验证码/i,
  otpField: /\b(?:one[ _-]?time[ _-]?(?:code|password)|otp|2fa|mfa|verification[ _-]?code|auth(?:entication)?[ _-]?code)\b|验证码|动态口令/i,
  loginField: /\b(?:user[ _-]?name|email(?: address)?|account|identifier)\b|账号|帐号|用户名|邮箱/i,
  sensitive: /\b(?:password|passwd|passphrase|passcode|pwd|secret|token|credentials?|(?:api|private|access)[ _-]?key|recovery[ _-]?(?:code|phrase)|seed[ _-]?phrase|mnemonic|webauthn|cvv|cvc|ssn|social[ _-]?security|card[ _-]?number)\b|\bcc-(?:name|given-name|additional-name|family-name|number|csc|type|exp(?:-(?:month|year))?)\b|密码|密钥|口令|凭据|助记词|银行卡号|身份证号|安全码/i,
});
const browserInput = /^(?:input|textbox|textarea|select|combobox|spinbutton|searchbox)$/i;
const browserPromptRole = /^(?:alert|alertdialog|dialog|heading|status)$/i;
const hidden = "（已隐藏）";
const maskedSegment = "[redacted]";
const keyShape = /(?:\b(?:sk-|rk-|AIza|ya29\.|gh[pousr]_|github_pat_|AKIA)[\w-]{8,}|\beyJ[\w-]+\.[\w-]+|\bBearer\s+\S+|-----BEGIN [A-Z ]*KEY-----)/i;
const credentialPath = /^(?:session|sid|signature|verification|reset[ _-]?code|recovery[ _-]?code)$/i;
const normalize = (text: string) => text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\p{Cc}/gu, " ").trim();
const authText = (text: string) => normalize(text).replace(/[_\s]+/g, " ");
const fieldText = (text: string) => authText(text).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2");
const sensitiveText = (text: string) => {
  const value = fieldText(text);
  return browserPrompts.sensitive.test(value) || browserPrompts.otpField.test(value) || browserPrompts.captchaField.test(value);
};
const clip = (text: string, max: number) => text.slice(0, max).replace(/[\ud800-\udbff]$/, "");

function highEntropyToken(value: string) {
  if (/^\d+$/.test(value)) return false;
  if (/^[a-f0-9]{20,}$/i.test(value) || /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) return true;
  if (/^[a-z]{2,}(?:-[a-z]{2,}|-\d+){2,}$/.test(value)) return false; // public prose slugs
  const counts = new Map<string, number>();
  for (const c of value) counts.set(c, (counts.get(c) ?? 0) + 1);
  const entropy = [...counts.values()].reduce((n, count) => {
    const p = count / value.length;
    return n - p * Math.log2(p);
  }, 0);
  return entropy >= (/\d/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value)) ? 3.5 : 4.0);
}
function containsSecret(text: string) {
  return sensitiveText(text) || keyShape.test(text) ||
    /[\w.+-]+@[\w.-]+/.test(text) || (text.match(/[\w-]{20,}/g) ?? []).some(highEntropyToken);
}
function decodedSegment(segment: string) {
  try {
    for (let n = 0; n < 3 && segment.includes("%"); n++) {
      const decoded = decodeURIComponent(segment);
      if (decoded === segment) break;
      segment = decoded;
    }
    return segment.normalize("NFKC");
  } catch { return segment; }
}
export function sanitizeBrowserUrl(raw: string): string {
  try {
    const address = new URL(raw);
    if (address.protocol !== "https:" && address.protocol !== "http:") return "";
    let redactNext = false;
    const path = address.pathname.split("/").map(segment => {
      if (!segment) return segment;
      const decoded = decodedSegment(segment);
      const sensitive = containsSecret(decoded);
      const key = sensitiveText(decoded) || credentialPath.test(decoded);
      const redact = redactNext || key || sensitive || /[@#?%/\\\p{Cc}\p{Cf}]/u.test(decoded);
      redactNext = key;
      return redact ? maskedSegment : segment;
    }).join("/");
    return address.origin + path;
  } catch { return ""; }
}
export function cleanBrowserText(text: string): string {
  const addresses: string[] = [];
  const value = normalize(text).replace(/https?:\/\/[^\s<>"“”]+/gi, raw => {
    addresses.push(sanitizeBrowserUrl(raw) || hidden);
    return "\u0000";
  });
  if (containsSecret(value)) return hidden;
  let i = 0;
  return clip(value.replace(/\u0000/g, () => addresses[i++] ?? hidden), 160);
}
function url(raw: string) {
  const result = safe(() => new URL(string(raw, 2048)), "invalid_browser_url");
  guard((result.protocol === "https:" || (result.protocol === "http:" && result.hostname === product.host)) &&
    !result.username && !result.password && validPort(Number(result.port || (result.protocol === "https:" ? 443 : 80))),
  "invalid_browser_url");
  guard(process.env[product.envPrefix + "OFFLINE"] !== "1" || result.hostname === product.host, "offline_only");
  return result;
}
export function challenge(frame: BrowserFrame): TakeoverReason | null {
  if (frame.challenge) return frame.challenge;
  if (frame.elements.length > 2048) return "challenge";
  const prompts = [authText(frame.title)];
  const path = decodedSegment(browserPrompts.httpPath.exec(frame.url)?.[1] ?? "");
  const fields: string[] = [];
  let sensitive = false, federatedLogin = false;
  for (const { role, label, sensitive: locked } of frame.elements) {
    const text = authText(label);
    if (browserPromptRole.test(role)) prompts.push(text);
    if (browserInput.test(role)) fields.push(fieldText(label));
    if (/^(?:button|link)$/i.test(role) && browserPrompts.federatedLogin.test(text)) federatedLogin = true;
    if (locked) sensitive = true;
  }
  if (prompts.some(text => browserPrompts.captcha.test(text)) || fields.some(text => browserPrompts.captchaField.test(text))) return "captcha";
  if (prompts.some(text => browserPrompts.challenge.test(text))) return "challenge";
  if (browserPrompts.mfaPath.test(path) || prompts.some(text => browserPrompts.mfa.test(text)) ||
      fields.some(text => browserPrompts.otpField.test(text))) return "mfa";
  if (browserPrompts.loginPath.test(path) || sensitive || fields.some(text => browserPrompts.sensitive.test(text)) ||
      prompts.some(text => browserPrompts.login.test(text)) ||
      (prompts.some(text => browserPrompts.loginTitle.test(text)) &&
        (federatedLogin || fields.some(text => browserPrompts.loginField.test(text))))) return "login";
  return null;
}
export function sanitizeBrowserFrame(frame: BrowserFrame, limit = 128): PageSummary {
  const refs = new Set<string>(), duplicates = new Set<string>();
  for (const e of frame.elements) {
    if (refs.has(e.ref)) duplicates.add(e.ref);
    refs.add(e.ref);
  }
  const elements = frame.elements.slice(0, limit).flatMap(e => {
    if (e.sensitive || (browserInput.test(e.role) && sensitiveText(e.label)) || !/^[\w-]{1,40}$/.test(e.ref) ||
        !/^[a-z-]{1,32}$/i.test(e.role) || duplicates.has(e.ref) || containsSecret(e.ref) || containsSecret(e.role)) return [];
    return [{ ref: e.ref, role: e.role, label: cleanBrowserText(e.label) }];
  });
  return { url: sanitizeBrowserUrl(frame.url), title: cleanBrowserText(frame.title), elements };
}

function session(a: Attempt, engine: BrowserEngine, save: SaveBrowser) {
  const { target, context: { abortSignal: signal } } = a;
  const profile = safe(a.paths.browserProfile);
  let port: BrowserPort;
  let view: BrowserSessionView;
  const blank = { currentUrl: "", title: "", takeoverReason: null };
  try {
    view = save(target, null, { ...blank, state: "idle" });
    port = engine.launch({ dataDir: profile.path, fixedProxy: a.fixedProxy, signal,
      offline: process.env[product.envPrefix + "OFFLINE"] === "1" });
  } catch (error) {
    try { save(target, "idle", { ...blank, state: "closed" }); } finally { profile.close(); }
    throw error;
  }
  let page: PageSummary | null = null, revision: string | null = null, generation = 0;
  let screenshot: number | null = null;
  let liveFrame: BrowserLiveFrame | null = null;
  let current: Promise<BrowserFrame> | undefined, moving = false, sealed = false;
  let waiter: ReturnType<typeof Promise.withResolvers<PageSummary>> | undefined;
  let closing: Promise<void> | undefined;
  const ensureLive = () => {
    a.check();
    guard(!sealed && a.policy().builtinBrowser, "browser_closed", "conflict");
  };
  function change(state: BrowserState, takeoverReason: TakeoverReason | null = null) {
    if (state !== "closed") ensureLive();
    if (state !== "agent_active") liveFrame = null;
    view = save(target, view.state, state === "closed" ? { state, ...blank } :
      { state, takeoverReason, currentUrl: page?.url ?? "", title: page?.title ?? "" });
    generation++;
  }
  function setFrame(frame: BrowserFrame) {
    revision = string(frame.revision, 256);
    page = sanitizeBrowserFrame({ ...frame, url: url(frame.url).href });
    const n = frame.screenshotIndex;
    screenshot = n !== undefined && Number.isSafeInteger(n) && n > 0 ? n : null;
    const data = frame.screenshotBase64;
    liveFrame = screenshot !== null && !challenge(frame) &&
      typeof data === "string" && data.length > 0 && data.length <= MAX_SCREENSHOT_BASE64 &&
      /^[A-Za-z0-9+/]+=*$/.test(data)
      ? Object.freeze({ screenshotIndex: screenshot, mediaType: "image/jpeg" as const, dataBase64: data })
      : null;
    return page;
  }
  function checkOwner(command: BrowserTarget) {
    guard(command.runId === target.runId && command.missionId === target.missionId &&
      command.expectedEpoch === target.expectedEpoch, "wrong_browser", "conflict");
    ensureLive();
  }
  function checkAgent(expected = generation) {
    ensureLive();
    guard(view.state === "agent_active" && generation === expected && !moving && !current, "browser_not_owned", "busy");
  }
  function request(reason: TakeoverReason) {
    change("takeover_requested", reason);
    waiter = Promise.withResolvers<PageSummary>();
    void waiter.promise.catch(() => {}); // a manual takeover need not have a suspended step
    return waiter.promise;
  }
  async function takeover(command: BrowserTarget) {
    checkOwner(command);
    guard(!moving && (view.state === "agent_active" || view.state === "takeover_requested"), "browser_not_available", "conflict");
    if (view.state === "agent_active") request("owner"); // synchronously seal before draining a dispatched action
    moving = true;
    try {
      if (current) await current;
      ensureLive();
      await driverCall(signal, stop => port.handToOwner(stop));
      change("human_control", view.takeoverReason);
      return view;
    } finally { moving = false; }
  }
  async function release(command: BrowserTarget) {
    checkOwner(command);
    guard(!moving && view.state === "human_control", "not_in_control", "conflict");
    moving = true;
    change("returning", view.takeoverReason);
    try {
      const frame = await driverCall(signal, stop => port.returnToAgent(stop));
      ensureLive();
      const remaining = challenge(frame);
      if (remaining) {
        change("human_control", remaining);
        throw new ToolError("conflict", "challenge_pending");
      }
      const summary = setFrame(frame);
      change("agent_active");
      waiter?.resolve(summary);
      waiter = undefined;
      return summary;
    } catch (error) {
      if (!sealed && (view as BrowserSessionView).state === "returning") change("human_control", view.takeoverReason);
      throw error;
    } finally { moving = false; }
  }
  async function perform(action: BrowserAction) {
    checkAgent();
    const transfer = driverCall(signal, stop => port.perform(action, revision, stop));
    current = transfer;
    let frame: BrowserFrame;
    try { frame = await transfer; } finally { current = undefined; }
    ensureLive();
    if (waiter) return waiter.promise; // user took control while the page was changing
    const reason = challenge(frame);
    if (reason) {
      page = { url: url(frame.url).origin + "/", title: "需要本人验证", elements: [] };
      screenshot = null;
      liveFrame = null;
      return request(reason);
    }
    const result = setFrame(frame);
    change("agent_active");
    return result;
  }
  function close() {
    if (closing) return closing;
    sealed = true;
    port.disconnected?.removeEventListener("abort", lost);
    waiter?.reject(port.disconnected?.aborted ? new ToolError("unavailable", "browser_disconnected") :
      new ToolError("paused", "browser_closed"));
    screenshot = null;
    liveFrame = null;
    closing = (async () => {
      try { change("closed"); }
      finally {
        // A driver that did not acknowledge close may still hold files. Quarantine, never sweep.
        await driverCall(undefined, () => port.close(), 5000);
        profile.close();
      }
    })();
    return closing;
  }
  function lost() { void close().catch(() => {}); } // finish() will still observe any cleanup failure.
  try { change("agent_active"); }
  catch (error) { void close().catch(() => {}); throw error; }
  port.disconnected?.addEventListener("abort", lost, { once: true });
  if (port.disconnected?.aborted) lost();
  function frame(command: BrowserTarget): BrowserLiveFrame | null {
    guard(command.runId === target.runId && command.missionId === target.missionId &&
      command.expectedEpoch === target.expectedEpoch, "wrong_browser", "conflict");
    if (sealed || !a.policy().builtinBrowser || view.state !== "agent_active") return null;
    return liveFrame;
  }
  return { takeover, release, close, perform, checkAgent, frame,
    revision: () => revision, generation: () => generation, page: () => page, screenshot: () => screenshot };
}

export function browsers(engine: BrowserEngine | undefined, save: SaveBrowser) {
  const live = new Map<RunId, ReturnType<typeof session>>();
  function requirePage(runId: RunId) {
    const item = live.get(runId);
    guard(item, "browser_missing", "conflict");
    return item;
  }
  const tools: Specification[] = (["open", "snapshot", "click", "type"] as const).map(kind => {
    const properties = kind === "open" ? { url: textSchema } :
      kind === "click" ? { ref: textSchema } : kind === "type" ? { ref: textSchema, text: textSchema } : {};
    return spec("browser." + kind, "操作本次独立网页。仅使用最新页面元素标记；登录与验证必须交给本人。",
      properties, Object.keys(properties), (a, args) => {
        guard(engine, "browser_unavailable", "unavailable");
        const id = a.target.runId;
        const before = live.get(id);
        guard(kind === "open" || before, "browser_not_open", "conflict");
        const gen = before?.generation();
        const validate = () => {
          guard(a.policy().builtinBrowser && live.get(id) === before, "browser_changed", "conflict");
          // Missing at preparation or removed during the confirmation wait: do not claim a ticket.
          if (!before && engine.available) guard(engine.available(), "browser_not_found", "unavailable");
          before?.checkAgent(gen);
        };
        validate();
        const frame = before?.page();
        let action: BrowserAction;
        if (kind === "open") action = { kind, url: url(string(args.url, 2048)).href };
        else if (kind === "snapshot") action = { kind };
        else {
          const ref = string(args.ref, 40);
          guard(frame?.elements.some(e => e.ref === ref), "stale_element", "conflict");
          action = kind === "click" ? { kind, ref } : { kind, ref, text: string(args.text, 8192) };
        }
        const destination = action.kind === "open" ? url(action.url) : frame ? url(frame.url) : null;
        const verb = { open: "打开网页", click: "点击网页元素", type: "填写网页内容", snapshot: "读取网页" }[kind];
        return {
          authorization: kind === "snapshot" ? "read" : approval("tool",
            verb + "：" + (destination?.origin ?? "").slice(0, 180) + ("ref" in action ? " / " + action.ref : ""),
            { revision: digest(before?.revision() ?? "new") }),
          validate,
          dispatch() {
            validate();
            const active = before ?? session(a, engine, save);
            live.set(id, active);
            return active.perform(action);
          },
        };
      });
  });
  return {
    tools, takeover: (target: BrowserTarget) => requirePage(target.runId).takeover(target),
    release: (target: BrowserTarget) => requirePage(target.runId).release(target),
    frame: (target: BrowserTarget) => live.get(target.runId)?.frame(target) ?? null,
    screenshot: (id: RunId) => live.get(id)?.screenshot() ?? null,
    close(id: RunId) { const page = live.get(id); live.delete(id); return page?.close(); },
  };
}
