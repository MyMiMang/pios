import { PRODUCT_MANIFEST as product, type Usage } from "../../contracts/src/index.ts";
import { privateLaunch, runChild, type CliClient } from "./cli-child.ts";
import { count, ensure, isObj, object, text, type Obj } from "./guard.ts";
import type { Perform, RunContext } from "./protocol.ts";

/** Validate the selected profile's live catalog before starting any thread or paid turn. */
async function confirmModel(client: CliClient, ctx: RunContext, image: boolean) {
  const pick = ctx.modelRoute.sent;
  let cursor: string | null = null;
  const keys = (values: unknown, field: string) =>
    Array.isArray(values) ? values.map(v => isObj(v) ? v[field] : v) : [];
  for (let page = 0; page < 10; page++) {
    const response = object(await client.request("model/list", cursor ? { cursor } : {}));
    ensure(Array.isArray(response.data), "invalid_catalog");
    const entry = response.data.filter(isObj).find(m => m.hidden !== true && m.id === pick.model);
    if (entry) {
      if (pick.thinking) ensure(keys(entry.supportedReasoningEfforts, "reasoningEffort").includes(pick.thinking),
        "stale_thinking", "stale_version");
      const tiers = entry.serviceTiers ?? entry.additionalSpeedTiers;
      if (pick.fast && tiers != null) ensure(keys(tiers, "id").some(v => v === "priority" || v === "fast"),
        "unsupported_fast", "stale_version");
      if (image) ensure(Array.isArray(entry.inputModalities) && entry.inputModalities.includes("image"), "images_unavailable");
      return;
    }
    if (!response.nextCursor) break;
    cursor = text(response.nextCursor, 4096);
  }
  ensure(false, "model_unavailable", "stale_version");
}

export const codex: Perform = async (ctx, _signal, io) => {
  const launch = privateLaunch(io);
  launch.env.CODEX_HOME = launch.vendor;
  const { model, thinking, fast } = ctx.modelRoute.sent;
  // Disable native actions and project discovery; dynamic tools go to this host only.
  const args = ["app-server", "-c", "features.shell_tool=false", "-c", "features.apply_patch_freeform=false",
    "-c", "features.multi_agent=false", "-c", 'web_search="disabled"', "-c", "mcp_servers={}",
    "-c", 'cli_auth_credentials_store="file"'];
  await runChild(ctx, io, launch, args, async client => {
    await client.request("initialize", {
      clientInfo: { name: product.productId, title: product.productName, version: product.buildId },
      capabilities: { experimentalApi: true },
    });
    client.write({ jsonrpc: "2.0", method: "initialized", params: {} });
    await confirmModel(client, ctx, io.images.length > 0);
    const tools = io.tools.map(t => ({ type: "function", ...t }));
    const created = object(await client.request("thread/start", {
      cwd: ctx.workspaceRoot, approvalPolicy: "never", sandbox: "read-only", ephemeral: ctx.oneShot,
      model, baseInstructions: io.system, ...(tools.length ? { dynamicTools: tools } : {}),
    }));
    const threadId = text(object(created.thread).id);
    if (created.model != null) ensure(created.model === model, "unexpected_model", "stale_version");
    const input: Obj[] = [{ type: "text", text: io.prompt, text_elements: [] }];
    for (const image of io.images) input.push({ type: "image", url: "data:" + image.mediaType + ";base64," + image.base64 });
    let done = false, seenText = false, turnId: string | undefined;
    let counts: Usage | undefined;
    const handle = async (row: Obj) => {
      const p = object(row.params ?? {});
      if (p.threadId !== undefined && p.threadId !== threadId) {
        if (row.id != null) client.deny(row.id);
        return;
      }
      if (turnId && p.turnId != null) ensure(p.turnId === turnId, "wrong_turn");
      if (row.id != null) {
        if (row.method === "item/tool/call" && p.threadId === threadId && !ctx.oneShot && !io.terminal()) {
          const reply = await io.tool(text(p.callId), text(p.tool), object(p.arguments ?? {}));
          client.respond(row.id, { success: true, contentItems: [{ type: "inputText", text: JSON.stringify(reply.value) }] });
        } else if (row.method === "item/commandExecution/requestApproval" || row.method === "item/fileChange/requestApproval")
          client.respond(row.id, { decision: "decline" });
        else client.deny(row.id);
        return;
      }
      if (p.threadId !== threadId || (io.terminal() && row.method !== "thread/tokenUsage/updated" &&
          row.method !== "turn/completed")) return;
      if (row.method === "item/agentMessage/delta" && typeof p.delta === "string") {
        io.delta(p.delta);
        seenText = true;
      }
      if (row.method === "item/completed" && isObj(p.item) && p.item.type === "agentMessage" && !seenText &&
        typeof p.item.text === "string") io.delta(p.item.text);
      if (row.method === "thread/tokenUsage/updated" && isObj(p.tokenUsage)) {
        // A fresh thread's total is per attempt; "last" alone may describe only its final model call.
        const use = p.tokenUsage.total ?? p.tokenUsage.last;
        if (isObj(use)) counts = { inputTokens: count(use.inputTokens), outputTokens: count(use.outputTokens) };
      }
      if (row.method === "turn/completed") {
        const turn = object(p.turn);
        ensure(turn.status === "completed" && (!turnId || turn.id === turnId), "turn_failed", "unavailable");
        io.observed(turn.model ?? created.model, turn.serviceTier ?? turn.service_tier, counts);
        done = true;
      }
    };
    const early: Obj[] = [];
    io.dispatched(fast);
    const turn = object(await client.request("turn/start", {
      threadId, model, input, summary: "auto", ...(thinking ? { effort: thinking } : {}),
      ...(fast ? { serviceTierForTurn: "priority" } : {}),
    }, async row => {
      // Updates may precede turn/start's response. Never grant a callback on an unbound turn.
      if (row.id != null) client.deny(row.id);
      else { ensure(early.length < 512, "too_many_early_events"); early.push(row); }
    }));
    turnId = text(object(turn.turn).id);
    for (const row of early) { if (done) break; await handle(row); }
    while (!done) await handle(await client.next());
  });
};
