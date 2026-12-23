import assert from "node:assert/strict";
import { test } from "node:test";
import { startHost } from "../apps/desktop/host.ts";
import { commandClient } from "@pios/platform";
import { action, binding, brief, chat, first, formation, profile, start } from "./company-support.ts";
import { api, array, chatReply, configure, environment, obj, ok, selection, server } from "./runtime-support.ts";
import { poll } from "./tools-support.ts";

test("真实宿主开机即派发安全项目的新尝试，已领取未结算的另一个项目不派发", async t => {
  const h = environment(t);
  const { store: s } = h;
  const inputs: string[] = [];
  const mock = await server(t, (body, res) => {
    // The active session retains earlier messages; count only a fresh JSON brief, not a text nudge.
    const row = obj(array(body.messages).at(-1));
    if (row.role === "user" && typeof row.content === "string" && row.content.startsWith("{")) {
      const input = obj(JSON.parse(row.content));
      if (input.assignment !== null && input.assignment !== undefined) inputs.push(String(obj(input.assignment).title));
    }
    chatReply(res, "已收到重开后的项目任务");
  });
  await configure(h.runtime, api(mock.url));
  const route = selection();
  s.initializeCompany({ executive: profile("总经理", route), allowedModels: [{ provider: route.provider, model: route.model }] });
  const seed = (title: string) => {
    const source = chat(s, title);
    const group = formation(title);
    const root = s.openMission(source.id, brief(title, [{
      ...group, department: { ...group.department, name: title, kind: "standing", charter: "资料", head: profile(title, route) },
      task: { ...group.task, title },
    }]));
    const task = first(s.getMissionTree(root.id).tasks);
    return { root, run: start(s, root, task) };
  };
  const safe = seed("可安全续跑");
  const unsafe = seed("必须核实");
  s.markRecoveryTracking(safe.run.id);
  s.saveCheckpoint(safe.run.id, { step: "保留原进展" });
  const card = s.createApproval({ runId: unsafe.run.id, action, kind: "computer", expiresAt: Date.now() + 60_000 });
  s.respondApproval({ ...binding(card), decision: "approve" });
  s.consumeApproval(card.id, unsafe.run.id, card.kind, action);
  await h.runtime.close();
  s.close();

  const host = await startHost(h.f);
  try {
    const call = commandClient(host.bootstrap);
    const safeTree = await poll(async () => {
      const tree = ok(await call({ kind: "mission.tree", missionId: safe.root.id }));
      return inputs.length && tree.runs.some(r => r.target.kind === "task" && r.id !== safe.run.id && r.state !== "queued") ? tree : undefined;
    });
    const unsafeTree = ok(await call({ kind: "mission.tree", missionId: unsafe.root.id }));
    assert.equal(safeTree.root.controlState, "active");
    assert.equal(safeTree.root.epoch, safe.root.epoch);
    assert.equal(safeTree.runs.find(r => r.id === safe.run.id)?.state, "cancelled");
    const replacement = first(safeTree.runs.filter(r => r.target.kind === "task" && r.id !== safe.run.id));
    assert.notEqual(replacement.execSessionId, safe.run.execSessionId);
    assert.deepEqual(replacement.checkpoint, { step: "保留原进展" });
    assert.equal(unsafeTree.root.controlState, "paused");
    assert.equal(first(unsafeTree.unresolvedEffects).runId, unsafe.run.id);
    assert.equal(unsafeTree.runs.filter(r => r.target.kind !== "chat").length, 1);
    assert.deepEqual(inputs, ["可安全续跑"]);
  } finally { await host.close(); }
});
