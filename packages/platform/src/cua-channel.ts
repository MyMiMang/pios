import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";

export type CuaRecord = Readonly<Record<string, unknown>>;
function record(v: unknown): v is CuaRecord {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export const observed = ["list_apps", "list_windows", "get_screen_size", "get_window_state"] as const;
export const effects = ["click", "scroll", "type_text", "hotkey", "press_key", "clipboard_write"] as const;
export type CuaMethod = typeof observed[number] | typeof effects[number] | "check_permissions";
const protocol = "2025-06-18";
const maxFrame = 2 * 1024 * 1024;

/** One MCP stdio proxy attached exclusively to the private socket. Never expose driver
 * discovery, requests for roots, arbitrary tools, approval callbacks, or native error text. */
export function openChannel(child: ChildProcessWithoutNullStreams, closed: AbortSignal, fail: () => void) {
  let counter = 0, buffer = Buffer.alloc(0);
  let awaiting: { id: number; reply: PromiseWithResolvers<CuaRecord> } | undefined;
  const invalid = () => new Error("invalid_driver_response");
  const abort = () => { awaiting?.reply.reject(invalid()); };
  closed.addEventListener("abort", abort, { once: true });
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  child.stdout.on("end", fail);
  child.stdout.on("data", (chunk: Buffer) => {
    if (closed.aborted) return;
    try {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const at = buffer.indexOf(10);
        if (at > maxFrame || (at < 0 && buffer.length > maxFrame)) throw invalid();
        if (at < 0) return;
        const row: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, at)));
        buffer = buffer.subarray(at + 1);
        if (!record(row) || row.jsonrpc !== "2.0") throw invalid();
        if (!("id" in row) && typeof row.method === "string" && row.method.startsWith("notifications/")) continue;
        if (!awaiting || row.id !== awaiting.id || !record(row.result) || "method" in row || "error" in row) throw invalid();
        awaiting.reply.resolve(row.result);
        awaiting = undefined;
      }
    } catch { fail(); }
  });

  function send(message: CuaRecord) {
    closed.throwIfAborted();
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
  async function request(method: string, params: CuaRecord, signal: AbortSignal) {
    const active = AbortSignal.any([closed, signal, AbortSignal.timeout(5000)]);
    active.throwIfAborted();
    if (awaiting) throw Error("busy");
    const id = ++counter;
    const reply = Promise.withResolvers<CuaRecord>();
    awaiting = { id, reply };
    active.addEventListener("abort", abort, { once: true });
    try {
      send({ id, method, params });
      const result = await reply.promise;
      active.throwIfAborted();
      if (result.isError === true) throw invalid();
      return result;
    } finally {
      if (awaiting?.id === id) awaiting = undefined;
      active.removeEventListener("abort", abort);
    }
  }
  async function initialize(signal: AbortSignal) {
    const result = await request("initialize", { protocolVersion: protocol, capabilities: {},
      clientInfo: { name: product.productId, version: product.buildId } }, signal);
    if (result.protocolVersion !== protocol || !record(result.capabilities) || !record(result.capabilities.tools))
      throw invalid();
    send({ method: "notifications/initialized", params: {} });
  }
  async function call(name: CuaMethod, args: CuaRecord, signal: AbortSignal) {
    const result = await request("tools/call", { name, arguments: args }, signal);
    if (record(result.structuredContent)) return result.structuredContent;
    // Some platform-only tools serialize their single object as MCP text.
    const content: unknown = Array.isArray(result.content) && result.content.length === 1 ? result.content[0] : null;
    if (record(content) && content.type === "text" && typeof content.text === "string") {
      const value: unknown = JSON.parse(content.text);
      if (record(value)) return value;
    }
    throw invalid();
  }
  return { initialize, call };
}
