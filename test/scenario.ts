import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import type { TestContext } from "node:test";
import { profile } from "./company-support.ts";
import { api, array, callTool, chatReply, model, obj, selection, server, type Json, event } from "./runtime-support.ts";

export const setup = {
  executive: profile("总经理", selection()),
  allowedModels: ["chat", "lead", "design", "write"].map(model => ({ provider: "loop", model })),
};
export const artifact = (content: string) => ({
  title: "材料", mediaType: "text/plain", content, kind: "deliverable" as const,
});
export type Scenario = {
  reuse?: string; two?: boolean; ordered?: boolean;
  skipReview?: (feedback: Json, correct: () => void) => void;
  question?: (request: string, res: ServerResponse) => boolean;
  opening?: (send: () => void) => void;
  final?: (goal: string, res: ServerResponse, artifact: string) => boolean;
  delivery?: (lead: boolean, res: ServerResponse, result: string, replies: readonly unknown[]) => void;
  reflect?: (input: Json, res: ServerResponse) => void;
  returnFirst?: boolean;
  capability?: string; capabilities?: string[]; skillRefs?: string[];
  worker?: (goal: string, model: string, res: ServerResponse, output: unknown[], prompt: Json) => boolean;
};
function task(title: string) { return { title, instructions: "整理成品", criteriaIds: ["facts"] }; }
function batch(res: ServerResponse, calls: [string, Json][], prefix = "check") {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  event(res, { model: "approver", choices: [{ delta: { tool_calls: calls.map(([name, values], index) => ({
    id: prefix + "-" + index, index, function: { name: name.replaceAll(".", "__"), arguments: JSON.stringify(values) },
  })) }, finish_reason: "tool_calls" }] });
  res.end("data: [DONE]\n\n");
}
export function currentProviderTurn(body: Json) {
  const messages = array(body.messages).map(obj);
  const userIndex = messages.findLastIndex(row => row.role === "user");
  const content = messages[userIndex]?.content;
  const text = Array.isArray(content) ? content.map(obj).find(part => part.type === "text")?.text : content;
  assert(typeof text === "string", "Expected the latest user message to carry text");
  return { messages, userIndex, text, toolMessages: messages.slice(userIndex + 1).filter(row => row.role === "tool") };
}

export function parseProviderPrompt(text: string) {
  const marker = "[上下文更新]\n";
  if (text.startsWith(marker)) {
    const split = text.indexOf("\n\n", marker.length);
    assert(split >= 0, "Expected a separator after the context update");
    return { baseline: obj(JSON.parse(text.slice(marker.length, split))), payload: obj(JSON.parse(text.slice(split + 2))) };
  }
  const payload = obj(JSON.parse(text));
  return { baseline: payload.contextBaseline === undefined ? undefined : obj(payload.contextBaseline), payload };
}

/** No direct domain calls in the simulated provider. It sees only the actual provider request and tool results. */
export async function scenario(t: TestContext, opts: Scenario = {}) {
  const received: Json[] = [];
  let returned = false;
  const mock = await server(t, (body, res) => {
    received.push(body);
    const { text, toolMessages } = currentProviderTurn(body);
    const { payload: input } = parseProviderPrompt(text);
    const tools = new Set(array(body.tools ?? []).map(v => obj(obj(v).function).name));
    const results = toolMessages.map(r => JSON.parse(String(r.content)) as unknown);
    if (opts.reflect && Array.isArray(input.evidence)) {
      assert.equal(tools.size, 0);
      assert.equal(results.length, 0);
      return opts.reflect(input, res);
    }
    if (input.request !== undefined) {
      if (opts.question?.(String(input.request), res)) return;
      if (String(input.request).startsWith("问")) return chatReply(res, "主台答复");
      assert(tools.has("mission__open") && !tools.has("staffing__assign"));
      const department = opts.reuse ? { reuse: opts.reuse } :
        { name: "内容部", kind: "standing", charter: "材料", head: profile("主管", selection({ model: "lead" })) };
      const open = () => callTool(res, "mission.open", { mission: {
        title: input.request, goal: input.request, hardConstraints: ["先不要外发"],
        acceptance: [{ id: "facts", requirement: "形成材料", check: "可读" }],
        assignments: [{ department, task: task("组织材料") }],
      } });
      return opts.opening ? opts.opening(open) : open();
    }
    const goal = String(input.goal);
    assert.deepEqual(input.hardConstraints, ["先不要外发"]);
    if (body.model === "design" || body.model === "write") {
      assert(tools.has("artifact__submit") && !tools.has("staffing__assign") && !tools.has("task__review"));
      if (opts.worker?.(goal, body.model, res, results, input)) return;
      if (!results.length) return callTool(res, "text.count", { text: goal });
      assert.equal(obj(results[0]).characters, [...goal].length);
      return callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + body.model) }, "commit");
    }
    const children = array(input.children).map(obj);
    const lead = body.model === "lead";
    if (lead && !children.length) {
      assert(tools.has("staffing__assign") && !tools.has("mission__open") && tools.has("artifact__submit"));
      const team = obj(array(input.team)[0]);
      const existing = array(team.employees).map(obj);
      if (!results.length) {
        const assignments = (opts.two ? ["design", "write"] : ["write"]).map(model => {
          const employee = existing.find(e => e.title === model);
          const hire = { ...profile(model, selection({ model })), toolCaps: opts.capabilities ?? [opts.capability ?? "text.count"],
            ...(opts.skillRefs ? { skillRefs: opts.skillRefs } : {}) };
          return { task: task(model), ...(employee ? { roleId: employee.id } : { hire }) };
        });
        return callTool(res, "staffing.assign", { assignments });
      }
      if (opts.ordered && results.length === 1) {
        const [a, b] = array(results[0]).map(obj);
        return callTool(res, "task.depend", { prerequisite: a!.id, dependent: b!.id }, "dep");
      }
      return chatReply(res, "已安排");
    }
    if (lead && results.some(row => obj(row).state === "returned")) return chatReply(res, "已退回员工");
    const waiting = children.filter(c => c.state === "review");
    if (waiting.length && !results.length) {
      const checks: [string, Json][] = [];
      for (const child of waiting) {
        const info = obj(child.result);
        assert(String(info.preview).startsWith(goal + "-"));
        if (lead && !opts.skipReview && info.level === "checked") checks.push(["artifact.review", { id: info.id, note: "内容、格式已核对" }]);
        const revise = lead && opts.returnFirst && !returned;
        if (revise) returned = true;
        checks.push(["task.review", { taskId: child.id, expectedRev: child.rev,
          decision: revise ? "return" : "pass", note: revise ? "增加核对依据" : "符合要求" }]);
      }
      return batch(res, checks);
    }
    if (lead && opts.skipReview && waiting.length === 1 && results.length === 1) {
      const child = waiting[0]!, info = obj(child.result);
      return opts.skipReview(obj(results[0]), () => batch(res, [
        ["artifact.review", { id: info.id, note: "补读产物并核对内容" }],
        ["task.review", { taskId: child.id, expectedRev: child.rev, decision: "pass", note: "核对后通过" }],
      ], "corrected"));
    }
    if (children.some(c => c.state === "queued")) return chatReply(res, "前置已验收");
    if (lead && input.missionSupplements && children.some(c => c.state === "running")) return chatReply(res, "补充已收到");
    const result = obj(children[0]!.result).id;
    if (opts.delivery) return opts.delivery(lead, res, String(result), results);
    if (!lead && opts.final?.(goal, res, String(result))) return;
    return callTool(res, lead ? "task.report" : "mission.complete", { result }, "delivery");
  });
  return { ...mock, received, definition: api(mock.url, "openai", setup.allowedModels.map(m => model(m.model))) };
}
