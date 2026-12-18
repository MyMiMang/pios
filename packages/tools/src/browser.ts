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

const protectedLabel = /pass(word|code)|secret|token|verification code|credential|密码|验证码|密钥|口令|凭据|助记词/i;
function clean(text: string) {
  const value = text.normalize("NFKC").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  if (protectedLabel.test(value) || /[\w.+-]+@[\w.-]+|\b\d{6,}\b|[a-z0-9_-]{28,}|https?:\/\//i.test(value)) return "（已隐藏）";
  return value.slice(0, 160);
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
  const sample = [frame.title, frame.url.split(/[?#]/)[0], ...frame.elements.map(e => e.role + " " + e.label)]
    .join(" ").normalize("NFKC");
  if (/captcha|人机验证|验证码图片|滑块验证/i.test(sample)) return "captcha";
  if (/验证你是人类|人机挑战|verify (?:you are|that you are) human|checking your browser|unusual traffic/i.test(sample))
    return "challenge";
  if (/\b(mfa|2fa|otp)\b|动态口令|二次验证|二步验证|双重认证|验证码|one.time (?:password|code)/i.test(sample)) return "mfa";
  if (frame.elements.some(e => e.sensitive) || /登录|登陆|密码|sign[ _-]?in|log[ _-]?in|password/i.test(sample)) return "login";
  return null;
}
function sanitize(frame: BrowserFrame): PageSummary {
  const location = url(frame.url);
  const refs = new Set<string>(), duplicates = new Set<string>();
  for (const e of frame.elements) {
    if (refs.has(e.ref)) duplicates.add(e.ref);
    refs.add(e.ref);
  }
  const elements = frame.elements.slice(0, 128).flatMap(e => {
    if (e.sensitive || protectedLabel.test((e.role + " " + e.label).normalize("NFKC")) ||
        !/^[\w-]{1,40}$/.test(e.ref) || !/^[a-z-]{1,32}$/i.test(e.role) || duplicates.has(e.ref)) return [];
    return [{ ref: e.ref, role: e.role, label: clean(e.label) }];
  });
  // Never persist query strings, fragments or path-borne session identifiers.
  return { url: location.origin + "/", title: clean(frame.title), elements };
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
    page = sanitize(frame);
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
        const local = destination?.hostname === product.host;
        const verb = { open: "打开网页", click: "点击网页元素", type: "填写网页内容", snapshot: "读取网页" }[kind];
        return {
          authorization: kind === "snapshot" ? "read" : approval(local ? "tool" : "outbound",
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
