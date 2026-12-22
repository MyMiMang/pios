import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { chromiumLauncher, type ChromiumChild, type ChromiumFixture } from "../../platform/src/index.ts";
import { challenge, type BrowserEngine, type BrowserFrame, type BrowserPort } from "./browser.ts";
import { connectPage, pageUrl, pause, type PageClient } from "./cdp-client.ts";
import { actionExpression, captureExpression, unpackFrame } from "./cdp-dom.ts";
import { guard, object, string, ToolError } from "./core.ts";

type Options = Parameters<BrowserEngine["launch"]>[0];
type Start = (visible: boolean) => ChromiumChild;
type Running = { child: ChromiumChild; page?: PageClient; visible: boolean; closing?: Promise<void> };
type Snapshot = { frame: BrowserFrame; context: number; generation: number };
const unavailable = () => new ToolError("unavailable", "browser_unavailable");

/** This port owns exactly one attempt. Neither a page URL nor a debugger URL is ever persisted here. */
function port(start: Start, options: Options): BrowserPort {
  const lifetime = new AbortController();
  const disconnected = new AbortController();
  let active: Running | undefined, current: Snapshot | undefined, closing: Promise<void> | undefined;
  let owner = false, busy = false, sequence = 0, seed = 0;

  function dispose(instance: Running, preserve: boolean) {
    if (instance.closing) return instance.closing;
    current = undefined;
    instance.closing = Promise.resolve().then(async () => {
      const { child, page } = instance;
      // Browser.close flushes the profile. Escalate if the main process or a renderer refuses to leave.
      if (preserve && page && !page.closed.aborted) await page.shutdown(AbortSignal.timeout(450)).catch(() => {});
      page?.close();
      await child.stop(preserve);
      if (active === instance) active = undefined;
    });
    return instance.closing;
  }
  function close() {
    if (closing) return closing;
    options.signal.removeEventListener("abort", cancel);
    lifetime.abort();
    closing = active ? dispose(active, false) : Promise.resolve();
    return closing;
  }
  const cancel = () => { void close().catch(() => {}); };
  options.signal.addEventListener("abort", cancel, { once: true });
  function lost() {
    if (!lifetime.signal.aborted && !options.signal.aborted) disconnected.abort();
    cancel();
  }

  async function launch(visible: boolean, signal: AbortSignal) {
    signal.throwIfAborted();
    guard(!active, "browser_still_running", "busy");
    const instance: Running = { child: start(visible), visible };
    active = instance;
    const { child } = instance;
    const life = AbortSignal.any([lifetime.signal, child.exited]);
    const stop = () => { void dispose(instance, false).catch(() => {}); };
    signal.addEventListener("abort", stop, { once: true });
    try {
      const endpoint = await child.ready;
      signal.throwIfAborted();
      const page = await connectPage(endpoint, options.offline, life, signal);
      instance.page = page;
      if (signal.aborted || page.closed.aborted || instance.closing) { page.close(); throw unavailable(); }
      page.closed.addEventListener("abort", () => {
        if (!lifetime.signal.aborted && !instance.closing && active === instance) lost();
      }, { once: true });
      return page;
    } catch (error) {
      await dispose(instance, false);
      throw error;
    } finally { signal.removeEventListener("abort", stop); }
  }

  async function capture(page: PageClient, signal: AbortSignal, blocked?: NonNullable<BrowserFrame["challenge"]>) {
    const generation = page.generation();
    const context = await page.isolated(signal);
    const revision = String(++sequence);
    const data = await page.evaluate(captureExpression(revision, seed), context, signal);
    const { frame, next } = unpackFrame(data, revision, sequence);
    pageUrl(frame.url, options.offline, page.port);
    guard(generation === page.generation() && active?.page === page && !active.closing &&
      !page.closed.aborted && next >= seed, "page_changed", "conflict");
    signal.throwIfAborted();
    // DOM rechecks may detect a transient prompt that vanishes by the next CDP round trip.
    let finalFrame = blocked ? Object.freeze({ ...frame, challenge: blocked }) : frame;
    if (!challenge(finalFrame)) {
      const screenshotBase64 = await page.captureScreenshot(signal);
      guard(!page.closed.aborted && active?.page === page && !active.closing, "browser_disconnected", "unavailable");
      guard(generation === page.generation(), "page_changed", "conflict");
      signal.throwIfAborted();
      if (screenshotBase64) finalFrame = Object.freeze({ ...frame, screenshotBase64 });
    }
    seed = next;
    current = { frame: finalFrame, context, generation };
    return finalFrame;
  }
  async function transfer(visible: boolean, signal: AbortSignal) {
    const previous = active;
    guard(previous?.page && previous.visible !== visible && !previous.closing, "browser_not_ready", "conflict");
    const oldPage = previous.page;
    const raw = await oldPage.evaluate("location.href", await oldPage.isolated(signal), signal);
    const address = pageUrl(raw, options.offline, oldPage.port);
    await dispose(previous, true);
    const page = await launch(visible, signal);
    await page.navigate(address, signal);
    return page;
  }

  async function exclusive<T>(signal: AbortSignal, fn: (stop: AbortSignal) => Promise<T>) {
    guard(!lifetime.signal.aborted && !options.signal.aborted, "browser_closed", "conflict");
    guard(!busy, "browser_busy", "busy");
    busy = true;
    const stop = AbortSignal.any([signal, lifetime.signal, options.signal]);
    try {
      stop.throwIfAborted();
      const result = await fn(stop);
      stop.throwIfAborted();
      return result;
    } catch (error) {
      if (stop.aborted || !(error instanceof ToolError) || error.code === "unavailable") {
        lost();
        await close();
        throw unavailable();
      }
      throw error;
    } finally { busy = false; }
  }
  return {
    disconnected: disconnected.signal,
    perform(action, expectedRevision, signal) {
      return exclusive(signal, async stop => {
        guard(!owner && !active?.visible, "human_control", "busy");
        if (action.kind === "open") {
          const address = pageUrl(action.url, options.offline, active?.page?.port);
          const page = active?.page ?? await launch(false, stop);
          current = undefined;
          await page.navigate(address, stop);
          return capture(page, stop);
        }
        const page = active?.page;
        guard(page && !active?.closing, "browser_not_open", "conflict");
        if (action.kind === "snapshot") return capture(page, stop);
        const before = current;
        guard(before && before.frame.revision === expectedRevision && before.generation === page.generation(),
          "stale_revision", "conflict");
        const target = before.frame.elements.find(item => item.ref === action.ref);
        guard(target, "stale_element", "conflict");
        guard(!challenge(before.frame) && !target.sensitive, "protected_input");
        if (action.kind === "type") string(action.text, 8192);
        // Consume the revision first. Only the DOM in this exact execution context may perform the action.
        current = undefined;
        const result = await page.evaluate(actionExpression(expectedRevision, action), before.context, stop, true);
        guard(object(result) && !result.stale, "stale_element", "conflict");
        if (result.blocked) {
          const reason = result.blocked;
          guard(reason === "login" || reason === "mfa" || reason === "captcha" || reason === "challenge",
            "invalid_page_challenge", "unavailable");
          return capture(page, stop, reason);
        }
        guard(result.acted === true, "protected_input");
        await pause(120, stop);
        return capture(page, stop);
      });
    },
    handToOwner(signal) {
      return exclusive(signal, async stop => {
        guard(!owner, "already_handed_off", "conflict");
        await transfer(true, stop);
        owner = true;
      });
    },
    returnToAgent(signal) {
      return exclusive(signal, async stop => {
        guard(owner, "not_in_control", "conflict");
        const frame = await capture(await transfer(false, stop), stop);
        if (challenge(frame)) {
          // The outer state machine keeps human_control. Leave the human an actual visible window too.
          await transfer(true, stop);
        } else owner = false;
        return frame;
      });
    },
    close,
  };
}

/** Test-only Node fixtures cannot be configured by a preference, an environment path or a model. */
export function createCdpBrowserEngine(fixture?: ChromiumFixture): BrowserEngine {
  const launcher = chromiumLauncher(fixture);
  return Object.freeze({
    available: launcher.available,
    launch(options: Options) {
      options.signal.throwIfAborted();
      guard(launcher.available(), "browser_not_found", "unavailable");
      const offline = options.offline || process.env[product.envPrefix + "OFFLINE"] === "1";
      const config = Object.freeze({ ...options, offline });
      try { return port(launcher.bind(config), config); }
      catch { throw new ToolError("denied", "unsafe_browser_profile_or_proxy"); }
    },
  });
}
