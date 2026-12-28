import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import type { CuaDriver } from "../packages/tools/src/index.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createHostScreenHistory, HOST_HISTORY_TOOL_DEFINITION } from "../apps/desktop/host-screen-history.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { obj } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { lab } from "./tools-support.ts";

const minute = 60_000;
const tinyJpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBkSEw8UHRofHh0QEx8iJCcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==", "base64");
function picture(mark: number) {
  const bytes = Buffer.concat([tinyJpeg.subarray(0, 20), Buffer.from([0xff, 0xfe, 0, 3, mark]), tinyJpeg.subarray(20)]);
  return { mediaType: "image/jpeg", base64: bytes.toString("base64") };
}
function paths(root: string) {
  const dir = join(root, "screen-history");
  return { dir, frames: join(dir, "frames"), journal: join(dir, "events.jsonl") };
}
function record(history: ReturnType<typeof createHostScreenHistory>, n: number, timestampMs = Date.now(), app = "Safari") {
  history.recordScreen({ app, title: "Reading list", display: "1", image: picture(n), timestampMs, captureGeneration: "live-only" });
}

test("private JPEG history persists, reuses consecutive bytes and omits sensitive input and windows", t => {
  const { root } = fixture(t), history = createHostScreenHistory(root), { dir, frames, journal } = paths(root);
  assert.deepEqual(history.stats(), { files: 0, bytes: 0, events: 0 });
  assert.equal(existsSync(dir), false);
  for (const [app, title] of [["Keychain Access", ""], ["Safari", "Enter Password"], ["com.apple.UserNotificationCenter", "Permission"]]) {
    history.recordScreen({ app, title, display: "1", image: picture(1) });
    history.recordAction({ app, title, op: "click", summary: "must-not-be-recorded" });
  }
  assert.equal(existsSync(dir), false);
  const now = Date.now();
  record(history, 1, now - 4);
  history.recordAction({ app: "Safari", title: "private-document-name", op: "type", summary: "正文🌱" });
  record(history, 1, now - 2);
  record(history, 2, now - 1);
  record(history, 1, now);
  const saved = readdirSync(frames).sort();
  assert.deepEqual(saved, ["seq_1.jpg", "seq_2.jpg", "seq_3.jpg"]);
  if (process.platform !== "win32") {
    for (const dirPath of [dir, frames]) assert.equal(statSync(dirPath).mode & 0o777, 0o700);
    for (const file of [journal, ...saved.map(name => join(frames, name))]) assert.equal(statSync(file).mode & 0o777, 0o600);
  }
  assert.deepEqual(readFileSync(join(frames, saved[0]!)), Buffer.from(picture(1).base64, "base64"));
  const journalText = readFileSync(journal, "utf8");
  assert.doesNotMatch(journalText, /正文|🌱|private-document-name|Reading list|live-only|Password|must-not-be-recorded/u);
  assert.match(journalText, /type\(3chars\)/u);
  assert.deepEqual(journalText.trimEnd().split("\n").map(line => obj(JSON.parse(line))).flatMap(e => e.kind === "screen" ? [e.frameSeq] : []), [1, 1, 2, 3]);

  const reopened = createHostScreenHistory(root);
  assert.equal(reopened.stats().files, 3);
  assert.equal(reopened.stats().events, 5);
  assert(reopened.recentSummary().some(line => line === "Safari：type(3chars)"));
  assert(reopened.recentSummary(20).join("").length <= 400);
  reopened.clear();
  assert.equal(existsSync(journal), false);
  assert.deepEqual(readdirSync(frames), []);
  assert.deepEqual(reopened.recall(), { entries: [], images: [] });
  assert.deepEqual(reopened.stats(), { files: 0, bytes: 0, events: 0 });
  record(reopened, 3);
  assert.deepEqual(reopened.recall().images, [picture(3)]);
});

test("recall filters by time and folded app, samples in order and skips missing or changed JPEGs", t => {
  const { root } = fixture(t), history = createHostScreenHistory(root), now = Date.now(), { frames } = paths(root);
  record(history, 99, now - 9 * minute);
  for (let n = 1; n <= 7; n++) record(history, n, now - minute + n);
  record(history, 90, now - minute, "Calculator");
  const query = { lastMinutes: 2, app: "ｓａＦａ", limit: 2, maxImages: 3 };
  const recalled = history.recall(query);
  assert.deepEqual(recalled.entries.map(e => [e.app, e.timestampMs]), [["Safari", now - minute + 6], ["Safari", now - minute + 7]]);
  assert.deepEqual(recalled.images, [picture(1), picture(4), picture(7)]);
  assert.deepEqual(history.recall({ ...query, includeImages: false }).images, []);
  assert.equal(history.recall({ lastMinutes: 2, app: "calculator" }).entries.length, 1);
  assert.equal(history.recall({ ...query, maxImages: 99 }).images.length, 4);
  rmSync(join(frames, "seq_2.jpg"));
  writeFileSync(join(frames, "seq_5.jpg"), Buffer.from(picture(100).base64, "base64"));
  const repaired = history.recall(query);
  assert.equal(repaired.images.length, 3);
  assert.deepEqual(repaired.images, [picture(2), picture(5), picture(7)]);
});

for (const dimension of ["bytes", "files"] as const) {
  test(`retention trims ${dimension} to the 85 percent low-water mark`, t => {
    const { root } = fixture(t), bytes = Buffer.from(picture(1).base64, "base64").length;
    const history = createHostScreenHistory(root, { minKeep: 1, ...(dimension === "bytes" ? { maxBytes: 4 * bytes } : { maxFiles: 4 }) });
    for (let n = 1; n <= 5; n++) record(history, n);
    assert.deepEqual(history.stats(), { files: 3, bytes: 3 * bytes, events: 5 });
    assert.deepEqual(readdirSync(paths(root).frames).sort(), ["seq_3.jpg", "seq_4.jpg", "seq_5.jpg"]);
    assert.deepEqual(history.recall().images, [picture(3), picture(4), picture(5)]);
  });
}

test("retention ages old records out, respecting the disk floor until a fresh frame arrives", t => {
  const { root } = fixture(t), now = Date.now();
  const history = createHostScreenHistory(root, { maxAgeMs: minute, minKeep: 1 });
  record(history, 1, now - 2 * minute);
  assert.equal(history.stats().files, 1);
  assert.deepEqual(history.recall(), { entries: [], images: [] });
  record(history, 2, now);
  assert.deepEqual(readdirSync(paths(root).frames), ["seq_2.jpg"]);
  assert.equal(history.stats().events, 1);
  assert.deepEqual(history.recall().images, [picture(2)]);
});

test("guarded chat capture and confirmed input feed the read-only history tool; disabled policy denies it", async t => {
  const h = await lab(t);
  h.policy({ hostControl: true });
  h.s.setFullAccess(1, true);
  const display = { id: "1", width: 100, height: 100, scale: 1, isPrimary: true };
  const image = { mimeType: "image/jpeg" as const, base64: picture(8).base64, width: 1, height: 1 };
  const driver: CuaDriver = {
    version: "0.76.3",
    inspect: () => ({ locked: false, sensitive: false, secureInput: false, generation: "focus", displays: [display], application: "Notes", title: "Untitled" }),
    async screen(generation) { return { generation, display: display.id, index: 1, elements: [], image }; },
    async input(action) { assert.equal(action.kind, "type"); return { confirmed: true }; },
  };
  const chat = createChatTools(h.f.root, h.s, createPiWorkspaceConfig({ root: h.f.root }),
    createChatApprovals(h.s, () => {}), createLearning(h.s), { host: driver },
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
  const msg = h.s.acceptMessage({ content: "回看刚才的 Notes", clientId: "history" });
  assert(msg.queued);
  const run = h.s.dispatchRun(msg.queued.id);
  const role = { ...h.s.getRoleVersion(run.roleVersionId), modelRoute: run.modelSnapshot };
  const tools = chat.chatDefinitionsFor(h.s.toolsPolicy()).map(d => d.name);
  const session = h.runtime.createRunSession({ run, role, companyId: h.s.getCompany().id, tools,
    oneShot: false, ephemeral: false, abortSignal: new AbortController().signal, assertLive() {} });
  try {
    const call = (name: string, args: Record<string, unknown> = {}) => chat.invokeChatTool(session.context, run, name, args, null);
    const name = HOST_HISTORY_TOOL_DEFINITION.name;
    assert(tools.includes(name));
    assert(chat.chatDefinitionsFor(h.s.toolsPolicy(), { roleKind: "specialist", targetKind: "chat" }).some(tool => tool.name === name));
    const capture = obj((await call("pi.host.screen")).value);
    assert.equal(capture.application, "Notes", JSON.stringify(capture));
    assert.equal(obj((await call("pi.host.input", { kind: "type", text: "不记🌱" })).value).confirmed, true);
    const reply = await call(name, { app: "notes", lastMinutes: 5 });
    assert.deepEqual(reply.images, [picture(8)]);
    assert.equal(obj(reply.value).count, 2);
    assert.match(JSON.stringify(reply.value), /type\(3chars\)/u);
    assert.doesNotMatch(JSON.stringify(reply), /不记🌱|Untitled/u);
    assert.deepEqual((await call(name, { includeImages: false })).images, []);
    if (process.platform !== "win32") {
      chmodSync(paths(h.f.root).frames, 0o755);
      assert.equal(obj((await call("pi.host.screen")).value).application, "Notes");
      assert.equal(obj((await call(name)).value).reason, "history_unavailable");
      chmodSync(paths(h.f.root).frames, 0o700);
    }
    h.policy({ hostControl: false });
    assert(!chat.chatDefinitionsFor(h.s.toolsPolicy()).some(tool => tool.name === name));
    assert.deepEqual(await call(name), { value: { ok: false, denied: true, reason: "host_disabled" } });
  } finally {
    session.abort();
    await chat.close();
  }
});
