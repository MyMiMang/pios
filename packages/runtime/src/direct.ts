import { ensure, RuntimeError } from "./guard.ts";
import { continueDialog, requestBody, startDialog } from "./api-request.ts";
import { readTurn } from "./api-response.ts";
import type { Perform } from "./protocol.ts";
import { receive } from "./transport.ts";
import { validateArguments } from "./policy.ts";

export const directApi: Perform = async (ctx, signal, io) => {
  const dialog = startDialog(io);
  for (let turn = 0; turn < 32; turn++) {
    io.assertLive();
    const { url, headers, body } = requestBody(ctx, io, dialog);
    const reader = readTurn(io, turn);
    io.dispatched(body.service_tier === "priority");
    for await (const frame of receive(url, io.account.proxy, headers, body, signal, io.timeoutMs)) {
      reader.push(frame.event, frame.data);
      if (frame.event === "done") break;
    }
    const result = reader.finish();
    io.observed(result.model, result.tier, result.usage);
    if (!result.calls.length) return;
    ensure(!ctx.oneShot && result.calls.every(c => io.tools.some(t => t.name === c.name)), "tool_denied", "denied");
    for (const call of result.calls) validateArguments(call.args);
    const results: string[] = [];
    for (const call of result.calls) {
      const reply = await io.tool(call.id, call.name, call.args);
      if (reply.terminal) return;
      results.push(JSON.stringify(reply.value));
    }
    continueDialog(io, dialog, result, results);
  }
  throw new RuntimeError("turn_limit", "circuit_open");
};
