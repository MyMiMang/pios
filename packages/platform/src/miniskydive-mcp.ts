import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { PRODUCT_MANIFEST as product, type MiniSkydiveOperation } from "../../contracts/src/index.ts";
import { miniSkydiveRuntime, verifyMiniSkydiveManifest, type MiniSkydiveInstaller } from "./miniskydive-install.ts";
import { stopGroup } from "./process-group.ts";
import pins from "./miniskydive-releases.json" with { type: "json" };

export type MiniSkydiveCommand = Readonly<
  | { verb: "click"; x: number; y: number }
  | { verb: "type"; text: string }
  | { verb: "hotkey"; keys: readonly string[] }
  | { verb: "scroll"; x: number; y: number; dx: number; dy: number }
>;
export type MiniSkydiveArgs = Readonly<Record<string, unknown>>;
export type MiniSkydiveFrame = Readonly<{ mimeType: "image/jpeg"; data: string; width: number; height: number }>;
export const miniSkydiveBatchLimit = 8;
const maxMessage = 16 * 1024 * 1024;
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" &&
  Object.getPrototypeOf(v) === Object.prototype;
const exact = (v: Record<string, unknown>, allowed: readonly string[]) => Reflect.ownKeys(v).every(k => {
  const descriptor = Object.getOwnPropertyDescriptor(v, k);
  return typeof k === "string" && allowed.includes(k) && descriptor && "value" in descriptor;
});
const int = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
function requireValue(ok: unknown, reason = "disallowed_tool"): asserts ok { if (!ok) throw Error(reason); }

function command(v: unknown): MiniSkydiveCommand {
  requireValue(plain(v));
  requireValue(exact(v, ["verb", "x", "y", "dx", "dy", "text", "keys"]));
  const { verb, x, y, dx, dy, text, keys } = v;
  if (verb === "click" || verb === "scroll") {
    requireValue(exact(v, verb === "click" ? ["verb", "x", "y"] : ["verb", "x", "y", "dx", "dy"]) &&
      int(x, 0, 131071) && int(y, 0, 131071));
    if (verb === "click") return { verb, x, y };
    requireValue(int(dx, -20, 20) && int(dy, -20, 20) && (dx !== 0 || dy !== 0) && (dx === 0 || dy === 0));
    return { verb, x, y, dx, dy };
  }
  if (verb === "type") {
    // At this pin, multiline, non-ASCII or >48 characters trigger an upstream clipboard fallback.
    requireValue(exact(v, ["verb", "text"]) && typeof text === "string" && /^[\x20-\x7e]{1,48}$/.test(text) &&
      !/[\r\n]/.test(text));
    return { verb, text };
  }
  requireValue(verb === "hotkey" && exact(v, ["verb", "keys"]) && Array.isArray(keys) && keys.length >= 1 && keys.length <= 4);
  const list: unknown[] = [...keys];
  const named = /^(?:[a-z0-9]|cmd|ctrl|alt|shift|enter|esc|tab|space|backspace|delete|up|down|left|right|home|end|pageup|pagedown)$/;
  requireValue(list.every((k): k is string => typeof k === "string" && named.test(k)) && new Set(list).size === list.length);
  return { verb, keys: list };
}

export function miniSkydiveHttpUrl(value: unknown) {
  requireValue(typeof value === "string" && value.length <= 2048 &&
    !/[\s\u0000-\u001f\u007f-\u009f"'\\<>`]/u.test(value), "disallowed_protocol");
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  requireValue(authority && !authority.includes("@"), "disallowed_protocol");
  let url: URL;
  try { url = new URL(value); } catch { throw Error("disallowed_protocol"); }
  requireValue((url.protocol === "http:" || url.protocol === "https:") && !!url.hostname && !url.username && !url.password,
    "disallowed_protocol");
  return url.href;
}
export function miniSkydiveAppName(value: unknown) {
  requireValue(typeof value === "string" && /^[a-z0-9](?:[a-z0-9 .-]{0,78}[a-z0-9])?$/i.test(value) &&
    !value.includes("..") && !/^(?:terminal|console|powershell|cmd|shell|script editor|automator|shortcuts|regedit|task manager)$/i.test(value));
  return value;
}

/** A fresh object is constructed; no passthrough of raw commands, target switches, or filesystem paths. */
export function miniSkydiveRequest(tool: unknown, args: unknown): Readonly<{ tool: MiniSkydiveOperation; args: MiniSkydiveArgs }> {
  requireValue(plain(args));
  requireValue(!Object.hasOwn(args, "save_path"), "unsafe_path");
  if (tool === "screenshot") {
    requireValue(exact(args, []));
    return { tool, args: {} };
  }
  if (tool === "open_app") {
    requireValue(exact(args, ["app"]));
    return { tool, args: { app: miniSkydiveAppName(args.app) } };
  }
  if (tool === "open_url") {
    requireValue(exact(args, ["url"]));
    return { tool, args: { url: miniSkydiveHttpUrl(args.url) } };
  }
  requireValue(tool === "batch_actions" || tool === "execute_actions");
  requireValue(exact(args, ["actions"]) && Array.isArray(args.actions) && args.actions.length >= 1 && args.actions.length <= miniSkydiveBatchLimit);
  return { tool: "batch_actions", args: { actions: [...args.actions].map(command) } };
}

/** Transport is host-owned, never model-supplied. close resolves only when the peer can no longer dispatch. */
export interface MiniSkydiveTransport {
  request(message: MiniSkydiveArgs, signal: AbortSignal): Promise<unknown>;
  notify(message: MiniSkydiveArgs): Promise<void>;
  close(): Promise<void>;
}
export class MiniSkydiveStopError extends Error {
  constructor() { super("mcp_stop_unconfirmed"); }
}
export interface MiniSkydiveMcpClient {
  use<T>(signal: AbortSignal, perform: (invoke: (tool: unknown, args: unknown, signal?: AbortSignal) =>
    Promise<MiniSkydiveFrame | { confirmed: true }>) => Promise<T>): Promise<T>;
}

function frameOf(content: unknown[]): MiniSkydiveFrame {
  const [header, image] = content;
  requireValue(content.length === 2 && plain(header) && header.type === "text" && typeof header.text === "string" &&
    plain(image) && image.type === "image" && image.mimeType === "image/jpeg" && typeof image.data === "string" &&
    image.data.length <= maxMessage && image.data.length > 0 && image.data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(image.data),
  "mcp_unconfirmed");
  const dims = /^Screenshot seq=\d+ resolution=(\d{1,5})x(\d{1,5}) px /.exec(header.text);
  const width = Number(dims?.[1]), height = Number(dims?.[2]);
  requireValue(int(width, 1, 8192) && int(height, 1, 8192) && image.data.startsWith("/9j/"), "mcp_unconfirmed");
  return { mimeType: "image/jpeg", data: image.data, width, height };
}

export function createMiniSkydiveMcpClient(source: MiniSkydiveInstaller | (() => MiniSkydiveTransport)): MiniSkydiveMcpClient {
  return Object.freeze<MiniSkydiveMcpClient>({
    async use(signal, perform) {
      verifyMiniSkydiveManifest();
      const session = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      session.throwIfAborted();
      const { protocolVersion: protocol, serverName, serverVersion, tools } = { ...pins.mcp, tools: { ...pins.mcp.tools } };
      const wire = typeof source === "function" ? source() : stdio(source);
      let id = 0, ended = false, invoking = false;
      async function request(method: string, params: MiniSkydiveArgs, cancel: AbortSignal) {
        cancel.throwIfAborted();
        const seq = ++id;
        let reply: unknown;
        try { reply = await wire.request({ jsonrpc: "2.0", id: seq, method, params }, cancel); }
        catch { throw Error("mcp_unconfirmed"); }
        cancel.throwIfAborted();
        requireValue(plain(reply) && reply.jsonrpc === "2.0" && reply.id === seq && !Object.hasOwn(reply, "error") &&
          plain(reply.result), "mcp_unconfirmed");
        return reply.result;
      }
      try {
        const hello = await request("initialize", { protocolVersion: protocol, capabilities: {},
          clientInfo: { name: product.productId, version: "1.0.0" } }, session);
        requireValue(hello.protocolVersion === protocol && plain(hello.serverInfo) && hello.serverInfo.name === serverName &&
          hello.serverInfo.version === serverVersion && plain(hello.capabilities) && plain(hello.capabilities.tools), "mcp_unconfirmed");
        await wire.notify({ jsonrpc: "2.0", method: "notifications/initialized" });
        return await perform(async (tool, args, signal) => {
          requireValue(!ended && !invoking, "mcp_unconfirmed");
          const valid = miniSkydiveRequest(tool, args);
          const cancel = signal ? AbortSignal.any([signal, session]) : session;
          const name = tools[valid.tool];
          let parameters: MiniSkydiveArgs;
          if (valid.tool === "screenshot") parameters = { max_edge: 4096 };
          else if (valid.tool === "batch_actions") {
            const actions = valid.args.actions as MiniSkydiveCommand[];
            parameters = { commands: actions.map(action => JSON.stringify(action)), return_screenshot: false, settle_ms: 0 };
          } else parameters = { ...valid.args, return_screenshot: false, settle_ms: 0 };
          invoking = true;
          try {
            const response = await request("tools/call", { name, arguments: parameters }, cancel);
            requireValue(response.isError === false && Array.isArray(response.content), "mcp_unconfirmed");
            if (valid.tool === "screenshot") return frameOf(response.content);
            // The pinned upstream echoes command text, including typed text. Never return or log it.
            return { confirmed: true };
          } finally { invoking = false; }
        });
      } finally {
        ended = true;
        try { await wire.close(); } catch { throw new MiniSkydiveStopError(); }
      }
    },
  });
}

function stdio(installer: MiniSkydiveInstaller): MiniSkydiveTransport {
  requireValue(process.platform !== "win32", "unsupported_platform");
  const runtime = miniSkydiveRuntime(installer);
  let child: ChildProcessByStdio<Writable, Readable, null>;
  try {
    child = spawn(runtime.file, [...runtime.args], { shell: false, cwd: runtime.cwd, windowsHide: true,
      detached: true, stdio: ["pipe", "pipe", "ignore"],
      env: { HOME: runtime.cwd, USERPROFILE: runtime.cwd, TMPDIR: runtime.cwd, TMP: runtime.cwd, TEMP: runtime.cwd,
        XDG_CONFIG_HOME: runtime.cwd, XDG_DATA_HOME: runtime.cwd, XDG_CACHE_HOME: runtime.cwd, PYTHONNOUSERSITE: "1",
        PYTHONDONTWRITEBYTECODE: "1", PATH: "/usr/bin:/bin", LANG: "C.UTF-8" } });
  } catch { runtime.cleanup(); throw Error("mcp_unconfirmed"); }
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  let pending: { ok(value: unknown): void; fail(): void } | undefined;
  let complete = false, stopping: Promise<void> | undefined, data = "";
  const fail = () => { complete = true; pending?.fail(); };
  child.once("error", fail);
  child.once("exit", fail);
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    if (complete) return;
    data += chunk;
    if (Buffer.byteLength(data) > maxMessage) return fail();
    const newline = data.indexOf("\n");
    if (newline < 0) return;
    if (!pending || data.slice(newline + 1).trim()) return fail();
    try { pending.ok(JSON.parse(data.slice(0, newline))); } catch { fail(); }
    data = "";
  });
  function write(value: MiniSkydiveArgs) {
    const line = JSON.stringify(value) + "\n";
    requireValue(!complete && Buffer.byteLength(line) <= 32 * 1024, "mcp_unconfirmed");
    child.stdin.write(line);
  }
  return {
    request(message, signal) {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        requireValue(!pending && !complete, "mcp_unconfirmed");
        const end = () => { signal.removeEventListener("abort", fail); pending = undefined; };
        pending = { ok: value => { end(); resolve(value); }, fail: () => { end(); reject(Error("mcp_unconfirmed")); } };
        signal.addEventListener("abort", fail, { once: true });
        try { write(message); } catch { fail(); }
      });
    },
    async notify(message) { write(message); },
    close() {
      stopping ??= (async () => {
        fail(); child.stdin.destroy(); child.stdout.destroy();
        await stopGroup(child, false);
        await closed;
        runtime.cleanup();
      })();
      return stopping;
    },
  };
}
