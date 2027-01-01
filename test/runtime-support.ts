import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openCompanyWithWriter } from "@pios/company";
import { PRODUCT_MANIFEST as product, validPort, type ChannelDefinition, type ChannelKind, type ModelDefinition,
  type ModelPick, type RuntimePlatform, type ChannelCapabilities, type IpcResult } from "@pios/contracts";
import { acquireWriter, runtimeFiles } from "@pios/platform";
import { createRuntime, type Runtime, type RuntimeFiles, type RuntimeOptions, type RunInput } from "@pios/runtime";
import { fixture } from "./support.ts";
import { profile } from "./company-support.ts";

export type Json = Record<string, unknown>;
export function obj(value: unknown) {
  assert(value && typeof value === "object" && !Array.isArray(value));
  return value as Json;
}
export function array(value: unknown): unknown[] {
  assert(Array.isArray(value));
  return value;
}
export function ok<T>(reply: IpcResult<T>): T {
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return reply.value;
}
export async function until(check: () => boolean, ms = 4500) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() >= end) assert.fail("Timed out waiting for condition");
    await delay(8);
  }
}
export function model(id = "chat", caps: Partial<ChannelCapabilities> = {}): ModelDefinition {
  return {
    id, platform: process.platform as RuntimePlatform,
    capabilities: { supportsTools: true, supportsStreaming: true, supportsAbort: true, nativeExecution: false,
      supportsFast: false, requiresIsolatedHome: false, supportsImageInput: false, history: "ephemeral",
      exactThinkingLevels: [], ...caps },
  };
}
export function selection(patch: Partial<ModelPick> = {}): ModelPick {
  return { provider: "loop", model: "chat", thinking: null, fast: false, ...patch };
}
function isReceiptRelay(body: Json) {
  // Unrelated provider fixtures need not implement the new tool-free system turn.
  if (!Array.isArray(body.messages) || (Array.isArray(body.tools) && body.tools.length)) return false;
  const messages = body.messages.filter((message: unknown): message is Json =>
    typeof message === "object" && message !== null && !Array.isArray(message));
  const request = messages.findLast(message => message.role === "user")?.content;
  return typeof request === "string" && request.includes('"request":"【项目结项回执】') && messages.some(message =>
    message.role === "system" && typeof message.content === "string" &&
    message.content.includes("本轮是系统已经写入原话题的项目结项回执。"));
}

export async function server(t: TestContext,
  handle: (body: Json, res: ServerResponse, req: IncomingMessage) => void | Promise<void>,
  { handleReceipt = false } = {}) {
  const errors: unknown[] = [];
  const h = createServer(async (req, res) => {
    try {
      const parts: Buffer[] = [];
      for await (const p of req) { assert(Buffer.isBuffer(p)); parts.push(p); }
      const data = Buffer.concat(parts).toString();
      const body = data ? obj(JSON.parse(data)) : {};
      if (!handleReceipt && isReceiptRelay(body)) return chatReply(res, "已转达结项回执。");
      await handle(body, res, req);
    } catch (error) { errors.push(error); res.destroy(); }
  });
  for (;;) {
    h.listen(0, product.host);
    await once(h, "listening");
    const address = h.address();
    assert(address && typeof address !== "string");
    if (validPort(address.port)) {
      t.after(() => { h.closeAllConnections(); h.close(); assert.deepEqual(errors, []); });
      return { url: "http://" + product.host + ":" + address.port, h };
    }
    h.close();
    await once(h, "close");
  }
}
export const event = (res: ServerResponse, value: unknown) => res.write("data: " + JSON.stringify(value) + "\n\n");
export function chatReply(res: ServerResponse, text: string, extra: Json = {}) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  event(res, { model: "echo", ...extra, choices: [{ delta: { content: text }, finish_reason: "stop" }] });
  res.end("data: [DONE]\n\n");
}
export function callTool(res: ServerResponse, name: string, args: Json, id = "call1") {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const json = JSON.stringify(args);
  for (const [i, value] of [json.slice(0, 5), json.slice(5)].entries()) event(res, { model: "echo",
    choices: [{ delta: { tool_calls: [{ index: 0, ...(i ? {} : { id }),
      function: { ...(i ? {} : { name: name.replaceAll(".", "__") }), arguments: value } }] },
      finish_reason: i ? "tool_calls" : null }] });
  res.end("data: [DONE]\n\n");
}

// Mock CLIs do not perform vendor login. Opt in only when the fixture represents signed-in profiles.
export function signedInCli<T extends RuntimeFiles>(files: T, credentials: (scope: string) => boolean = () => true) {
  return { ...files, managed: { ...files.managed, credentials } };
}
export function environment(t: TestContext, options: { signedInCli?: boolean; program?: RuntimeFiles["program"]; timeout?: number; runtime?: RuntimeOptions } = {}) {
  let close = () => {};
  t.after(() => close());
  const f = fixture(t);
  const writer = acquireWriter(f);
  const storage = runtimeFiles(writer);
  const files = options.signedInCli ? signedInCli(storage) : storage;
  const store = openCompanyWithWriter(writer);
  close = store.close;
  const runtime = createRuntime(store.instanceId, options.program ? { ...files, program: options.program } : files,
    options.timeout, undefined, options.runtime);
  return { store, f, runtime, files, writer };
}
export async function configure(runtime: Runtime, channel: ChannelDefinition, proxyId: string | null = null) {
  const put = await runtime.change({ kind: "channel.put", channel, expectedRevision: runtime.view().revision });
  const native = !channel.endpoint;
  return runtime.change({ kind: "account.put", expectedRevision: put.revision,
    account: { channel: channel.id, id: "one", proxyId,
      auth: native ? channel.kind === "antigravity" ? "google_official" : "managed" : "api_key" },
    ...(native ? {} : { secret: "local-only" }) });
}
export function api(url: string, kind: ChannelKind = "openai", models = [model()]): ChannelDefinition {
  return { id: "loop", kind, models, endpoint: url };
}
export function turn(h: ReturnType<typeof environment>, pick = selection(), names: string[] = [],
  controller = new AbortController(), ephemeral = false, chatLane?: "brain") {
  const { store: s } = h;
  if (!s.getEventsAfter(0).watermark)
    s.initializeCompany({ executive: profile("总经理", pick), allowedModels: [{ provider: pick.provider, model: pick.model }] });
  const m = s.submitMessage({ clientId: crypto.randomUUID(), content: "test", ephemeral, ...(chatLane ? { chatLane } : {}) });
  const run = s.startRun({ kind: "chat", messageId: m.id });
  const session = h.runtime.createRunSession({ companyId: s.getCompany().id, run, role: s.getRoleVersion(run.roleVersionId),
    tools: names, abortSignal: controller.signal, oneShot: !names.length, ephemeral, assertLive() {
      assert.equal(s.getRun(run.id).state, "running");
    } });
  const input: RunInput = {
    system: "派司", prompt: "你好", tools: names.map(name => ({ name, description: "query", inputSchema: { type: "object" } })),
    async invoke() { return { value: { ok: true } }; }, onDelta() {},
  };
  return { session, input, controller, run };
}
