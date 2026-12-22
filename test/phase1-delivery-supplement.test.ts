import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelReceipt, Run } from "@pios/contracts";
import { ready } from "../apps/desktop/dispatch.ts";
import { brief, chat, file, first, harness, project, rejects, start, worker } from "./company-support.ts";

function output(run: Run, text: string) {
  const selected = run.modelSnapshot;
  const fast = { requested: selected.fast, dispatched: false, observed: "standard" } as const;
  const usage = { inputTokens: null, outputTokens: null };
  const receipt: ModelReceipt = {
    route: { selected, sent: selected, transport: "test", providerReportedModel: selected.model, fast,
      accountScope: "test-profile" as ModelReceipt["route"]["accountScope"], accountGeneration: 0,
      endpointRef: "test-endpoint" as ModelReceipt["route"]["endpointRef"] },
    usage, calls: 1, observations: [{ reportedModel: selected.model, fast, usage }],
  };
  return { text, receipt };
}

function activeProject(s: ReturnType<typeof harness>["store"], title: string) {
  const run = chat(s, title);
  const opened = s.settleModelRun(run.id, output(run, "已安排"), { type: "open", project: brief(title, []) });
  assert(opened.missionId && opened.messageId);
  return { root: s.getMission(opened.missionId), sourceId: opened.messageId };
}

function finishProject(s: ReturnType<typeof harness>["store"], root: ReturnType<typeof activeProject>["root"]) {
  const gm = start(s, root);
  const artifact = s.submitArtifact(gm.id, file("正式交付"));
  s.verifyArtifact(artifact.id, { level: "checked" });
  s.verifyArtifact(artifact.id, { level: "owner_accepted", note: "核对通过" });
  return s.settleModelRun(gm.id, output(gm, "最终验收结果"), { type: "complete", result: artifact.id });
}

test("阶段 1：验收回到原始消息，快照包含当前话题终态及最近 20 个完成且不重复", t => {
  const h = harness(t), s = h.store;
  const originalSegment = s.getConsoleSnapshot().company.segmentId;
  const { root, sourceId } = activeProject(s, "原话题最早完成");
  assert.equal(finishProject(s, root).messageId, sourceId);
  const dropped = activeProject(s, "原话题已取消").root;
  s.cancelMission(dropped.id, dropped.epoch);

  const otherSegment = s.turnPage();
  const otherCancelled = activeProject(s, "外部已取消").root;
  s.cancelMission(otherCancelled.id, otherCancelled.epoch);
  const later = Array.from({ length: 21 }, (_, i) => {
    const next = activeProject(s, `后续 ${i}`).root;
    finishProject(s, next);
    return next.id;
  });
  const stillActive = activeProject(s, "还在工作").root;
  assert.equal(s.getConsoleSnapshot().completedMissions?.length, 22);

  assert.equal(s.selectSegment(originalSegment), originalSegment);
  const snap = s.getConsoleSnapshot();
  assert.deepEqual(snap.missions.map(m => m.id), [stillActive.id]);
  assert.deepEqual(new Set(snap.completedMissions?.map(m => m.id)), new Set([...later.slice(1), root.id, dropped.id]));
  assert.equal(snap.completedMissions?.length, 22);
  assert.deepEqual(snap.replies.filter(o => o.messageId === sourceId).map(o => o.text), ["已安排", "最终验收结果"]);
  assert.equal(s.getConsoleSnapshot().company.segmentId, originalSegment);
  assert.equal(h.reopen().getMessageResult(sourceId).outputs[1]?.messageId, sourceId);
  assert.notEqual(otherSegment, originalSegment);
});

test("阶段 1：补充同事务入账、幂等、无模型回执伪造，终审运行时仍可接收", t => {
  const h = harness(t), s = h.store;
  const { root, sourceId } = activeProject(s, "可以追问");
  const gm = start(s, root);
  const input = { clientId: "supplement-final", content: "检查第三页的数字", targetMissionId: root.id,
    replyToId: sourceId, chatLane: "front" } as const;
  const accepted = s.acceptMessage(input);
  assert(accepted.supplement);
  assert.equal(accepted.queued, null);
  assert.equal(accepted.supplement.messageId, accepted.message.id);
  assert.deepEqual(s.acceptMessage(input), { message: accepted.message, queued: null, supplement: null });
  rejects("conflict", () => s.acceptMessage({ ...input, content: "同键不同内容" }));
  rejects("conflict", () => s.acceptMessage({ ...input, clientId: "stale-supplement", expectedEpoch: root.epoch + 1 }));
  assert.deepEqual(s.getConsoleSnapshot().supplementReceipts, [accepted.supplement]);
  assert.deepEqual(s.getMessageResult(accepted.message.id), { supplementReceipt: accepted.supplement, runs: [], outputs: [] });
  const event = first(s.getEventsAfter(0).events.filter(e => e.kind === "mission.supplement"));
  assert.equal(event.seq, accepted.supplement.cursor);
  assert.deepEqual(event.payload, { epoch: root.epoch, revision: root.rev });
  assert.equal(s.getRun(gm.id).state, "running");
  assert.deepEqual(ready(s.getMissionTree(root.id), new Set()), []);
  const batch = s.missionSupplementsForRun(gm.id);
  assert.deepEqual(batch, { entries: [{ cursor: event.seq, message: accepted.message }], through: event.seq });

  const next = s.acceptMessage({ ...input, clientId: "after-brief", content: "还要核对封面" });
  assert(next.supplement);
  const artifact = s.submitArtifact(gm.id, file("验收材料"));
  s.verifyArtifact(artifact.id, { level: "checked" });
  s.verifyArtifact(artifact.id, { level: "owner_accepted", note: "核对通过" });
  const deferred = s.settleModelRun(gm.id, { ...output(gm, "暂缓验收"), supplementThrough: batch.through },
    { type: "complete", result: artifact.id });
  assert.equal(deferred.messageId, null);
  assert.equal(s.getMission(root.id).controlState, "active");
  assert.equal(s.getMessageResult(sourceId).outputs.length, 1);
  const resumed = start(s, s.getMission(root.id));
  const lastBatch = s.missionSupplementsForRun(resumed.id);
  assert.deepEqual(lastBatch, {
    entries: [{ cursor: next.supplement.cursor, message: next.message }], through: next.supplement.cursor,
  });
  const updated = s.submitArtifact(resumed.id, file("补验封面后的材料"));
  s.verifyArtifact(updated.id, { level: "checked" });
  s.verifyArtifact(updated.id, { level: "owner_accepted", note: "补验通过" });
  const finished = s.settleModelRun(resumed.id, { ...output(resumed, "补验完成"), supplementThrough: lastBatch.through },
    { type: "complete", result: updated.id });
  assert.equal(finished.messageId, sourceId);
  assert.equal(s.getMission(root.id).controlState, "completed");
  assert.deepEqual(s.getMessageResult(sourceId).outputs.map(item => item.text), ["已安排", "补验完成"]);
  assert.deepEqual(ready(s.getMissionTree(root.id), new Set()), []);
  assert.deepEqual(h.reopen().getMessageResult(next.message.id), { supplementReceipt: next.supplement, runs: [], outputs: [] });
});

test("阶段 1：新补充只唤醒空闲组长，员工不收；失败结算不吞游标，成功后不重复唤醒", t => {
  const { store: s } = harness(t);
  const p = project(s, "补充给主管");
  const w = worker(s, p);
  s.settleModelRun(p.head.id, output(p.head, "等待员工"), { type: "yield" });
  const requests = () => ready(s.getMissionTree(p.root.id), new Set());
  assert.deepEqual(requests(), []);

  const { message, supplement } = s.acceptMessage({ clientId: "supplement-head", content: "结果中列出来源", targetMissionId: p.root.id });
  assert(supplement);
  assert.deepEqual(s.missionSupplementsForRun(w.employee.id), { entries: [], through: null });
  const wake = first(requests());
  assert.equal(wake.kind, "task");
  assert.equal(wake.taskId, p.parent.id);
  assert.equal(requests().length, 1);
  const head = s.dispatchRun(s.queueRun(wake).id);
  assert.deepEqual(requests(), []);
  assert.deepEqual(s.missionSupplementsForRun(head.id), { entries: [{ message, cursor: supplement.cursor }], through: supplement.cursor });
  rejects("conflict", () => s.settleModelRun(head.id,
    { ...output(head, "未完成的错误结算"), supplementThrough: supplement.cursor }, { type: "finish" }));
  assert.equal(s.getMissionTree(p.root.id).supplements?.consumedByTarget[p.parent.id], undefined);
  assert.equal(s.missionSupplementsForRun(head.id).through, supplement.cursor);
  s.settleModelRun(head.id, { ...output(head, "已记下来源要求"), supplementThrough: supplement.cursor }, { type: "yield" });
  assert.equal(s.getMissionTree(p.root.id).supplements?.consumedByTarget[p.parent.id], supplement.cursor);
  assert.deepEqual(requests(), []);
  assert.equal(s.getRun(w.employee.id).state, "running");
  const headAgain = start(s, p.root, p.parent);
  assert.deepEqual(s.missionSupplementsForRun(headAgain.id), { entries: [], through: null });
});
