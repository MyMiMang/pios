import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { normalizeHostNativeAction, computeHostNativeActionDigest } from "../packages/platform/src/host-native-client.ts";
import { classifyHostRisk } from "../apps/desktop/host-risk-policy.ts";
import { parseVisionTurn, runFastRound, runVoiceMode } from "../apps/desktop/voice-mode-runner.ts";
import { routeVoice } from "../apps/desktop/voice-mode-routing.ts";
import { spokenStops } from "../apps/desktop/voice-mode-orchestrator.ts";
import { selection } from "./runtime-support.ts";

const click = (x: number) => ({ op: "input", args: { kind: "click", display: "primary", x, y: 12 } });
const act = (...actions: unknown[]) => ({ status: "act", actions });
const done = { status: "done", reply: "已经完成搜索。" };
const open = { op: "open_url", args: { url: "https://example.org/a" } };
const press = { op: "press", args: { key: "return" } };

test("V2 FIFO drains a burst in order without overlapping dispatch", async () => {
  const wire = [1, 2, 3].map(n => JSON.stringify({ n, ...click(n) })).join("\n") + '\n{"n":4,"op":"end"}\n';
  const events: number[] = [];
  let finished = 0;
  await runFastRound(async (_, feed) => feed(Buffer.from(wire)), async line => {
    if (finished) assert.ok(performance.now() - finished >= 75);
    events.push(line.n); await delay(5); events.push(-line.n); finished = performance.now();
  }, new AbortController().signal);
  assert.deepEqual(events, [1, -1, 2, -2, 3, -3]);
  assert.deepEqual(parseVisionTurn('结果：```json\n{“status”:“done”,“reply”:“好了”}\n```'), { status: "done", reply: "好了" });
  assert.throws(() => parseVisionTurn(JSON.stringify(act(click(1), click(2), click(3), click(4)))));
  for (const ms of [99, 3001, 500.1]) assert.throws(() => parseVisionTurn(JSON.stringify(act({ op: "wait", args: { ms } }))));
});

test("V2 组内间隔可取消，未执行的动作不再派发", async () => {
  const abort = new AbortController(), calls: number[] = [];
  const wire = [1, 2].map(n => JSON.stringify({ n, ...click(n) })).join("\n") + '\n{"n":3,"op":"end"}\n';
  await assert.rejects(runFastRound(async (_, feed) => feed(Buffer.from(wire)), async line => {
    calls.push(line.n); setTimeout(() => abort.abort(), 10);
  }, abort.signal));
  assert.deepEqual(calls, [1]);
});

test("V2 仅容忍有限说明及结束时空数组，中文网址规范化", () => {
  const parse = (value: unknown) => parseVisionTurn(JSON.stringify(value));
  for (const status of ["done", "need_user"]) {
    const terminal = { ...done, status };
    assert.deepEqual(parse({ ...terminal, actions: [], thought: "好".repeat(500), reason: "完成" }), terminal);
    for (const extra of [{ thought: 1 }, { reason: "x".repeat(501) }, { actions: [click(1)] }, { command: "run" }])
      assert.throws(() => parse({ ...terminal, ...extra }));
  }
  const url = "https://www.google.com/search?q=刘青云";
  assert.deepEqual(parse({ ...act({ ...open, args: { url } }), reason: "搜索" }),
    act({ n: 1, op: "url", args: { url: new URL(url).href } }));
});

test("V2 URL digest matches native vector; no credentials or protocol smuggling", () => {
  assert.equal(computeHostNativeActionDigest({ kind: "open_url", ...open.args }, "gen-7"),
    "4c578979033bccddb4542cdeb60526bf6d2ef42bb790ff5c599cd4d5afedcf35");
  for (const url of ["data:text/plain,test", "javascript:alert(1)", "file:///tmp/test", "https://name:x@example.org",
    "http://@example.org", "http:///x", "http://x\n", "https://x/ a", "https://x/" + "界".repeat(230), "https://x/" + "界".repeat(680)]) {
    assert.throws(() => normalizeHostNativeAction({ kind: "open_url", url }));
    assert.throws(() => parseVisionTurn(JSON.stringify(act({ op: "url", args: { url } }))));
  }
});

test("V2 Return respects target, app, intent, title and modifiers; stops are spoken", () => {
  const tier = (frontmostApp: string, keys = ["return"], extra = {}) =>
    classifyHostRisk({ action: { kind: "hotkey", keys }, context: { frontmostApp, ...extra } }).tier;
  assert.equal(tier("Chrome"), "direct_safe");
  for (const app of ["微信", "com.tencent.xinwechat", "Terminal", "Slack", "Mail"]) assert.equal(tier(app), "force_confirm");
  for (const modifier of ["cmd", "ctrl", "opt", "shift"]) assert.equal(tier("Chrome", [modifier, "enter"]), "force_confirm");
  for (const extra of [{ targetLabel: "发送" }, { userIntent: "转账" }, { frontmostTitle: "确认支付" }])
    assert.equal(tier("Chrome", ["return"], extra), "force_confirm");
  assert.equal(tier("Chrome", ["cmd", "q"]), "hard_block");
  for (const text of Object.values(spokenStops)) assert.match(text, /\p{Script=Han}/u);
});

type Runtime = Parameters<typeof runVoiceMode>[1];
type Hooks = Parameters<typeof runVoiceMode>[4];
function scenario(turns: unknown[], errors: string[] = [], app = "Chrome", memory: NonNullable<Hooks["memory"]> = { turns: [], summary: "" }) {
  const calls: unknown[] = [], overlays: unknown[] = [], prompts: string[] = [], captures: number[] = [];
  let slow = 0;
  const stream = async (...args: Parameters<Runtime["streamModelText"]>) => {
    if (args[1] === "slow") { slow++; throw new Error("unavailable"); }
    prompts.push(args[3]);
    const output = JSON.stringify(turns.shift() ?? done);
    args[6](output); return output;
  };
  const runtime = { streamModelText: Object.assign(stream, { available() {}, diagnose: () => ({ ok: true }) }) } as unknown as Runtime;
  const hooks: Hooks = {
    memory, context: "前台 Chrome，上一轮搜索刘青云", report() {}, overlay(request) { overlays.push(request); },
    async pios() { return assert.fail("not a chat request"); },
    async host(name, args) {
      if (name === "pi.host.screen") {
        captures.push(performance.now());
        return { value: { application: app, title: "", generation: `g${captures.length}`, display: "primary", logicalBounds: { x: -2560, y: 0, width: 2560, height: 1440 },
          imageSize: { width: 1280, height: 720 }, elements: [{ role: "AXButton", label: "完成", frame: { x: -2000, y: 80, width: 120, height: 36 } }],
          image: { mediaType: "image/png", base64: "dGVzdA==" } } };
      }
      calls.push(args); const reason = errors.shift();
      return { value: reason ? { ok: false, reason } : { confirmed: true } };
    },
  };
  return { memory, calls, overlays, captures, prompts, slow: () => slow,
    run: (text = "搜索刘青云", signal = new AbortController().signal) => runVoiceMode(text, runtime, selection(), signal, hooks) };
}

test("V2 navigation clips batch, waits then finishes fast; corrections keep context", async () => {
  const scene = scenario([act(open, click(10)), done]);
  assert.equal((await scene.run()).spokenSummary, done.reply);
  assert.deepEqual(scene.calls, [{ action: "open_url", ...open.args }]);
  assert.equal(scene.slow(), 0);
  assert.ok(scene.captures[1]! - scene.captures[0]! >= 580);
  assert.ok(scene.memory.turns.length && scene.memory.summary.includes(done.reply));
  await scene.run("不对，我说的是刘青云不是流星雨");
  assert.match(scene.prompts.at(-1)!, /已经完成搜索/);
  for (const text of [
    "打开谷歌浏览器", "搜索刘青云", "点第一个",
    "帮我点这个聪明 AI", "帮我点聪明 AI", "点那个按钮", "点开它", "点进去", "点下确定",
    "帮我看下屏幕", "看看当前页面是什么", "屏幕上有什么",
  ])
    assert.equal((await routeVoice(text, null, "", "", async () => assert.fail(text))).kind, "host", text);
  const { classifyDeterministicVoiceIntent, isPureHostVoiceIntent } = await import("../apps/desktop/voice-mode-routing.ts");
  assert.equal(classifyDeterministicVoiceIntent("明天下午3点提醒我交稿")?.kind, "reminder");
  for (const text of ["给邓邓发微信", "发微信给张三", "跟邓邓发个消息", "跟邓邓发条消息", "在微信里查找联系人张三", "向李四留言"]) {
    assert.equal(isPureHostVoiceIntent(text), true, text);
    assert.equal((await routeVoice(text, null, "", "", async () => assert.fail(text))).kind, "host", text);
  }
  for (const nonHost of ["能不能发微信", "为什么不能发微信", "给派司发个提醒", "发个提醒", "发通知", "发微信可以吗", "帮我点个外卖", "帮我看看怎么处理", "回看操控历史", "你看看他说还看不到我的屏幕"])
    assert.equal(isPureHostVoiceIntent(nonHost), false, nonHost);
});

test("V2 transient focus drift clips tail; local wait recaptures without a host action", async () => {
  const scene = scenario([act(click(1), click(2), click(3)), act({ op: "wait", args: { ms: 100 } }), done], ["", "focus_changed"]);
  await scene.run();
  assert.equal(scene.calls.length, 2); assert.equal(scene.slow(), 0);
  assert.ok(scene.captures[1]! - scene.captures[0]! >= 280 && scene.captures[2]! - scene.captures[1]! >= 90);
  assert.match(scene.prompts[1]!, /lastPointer/);
  const interrupted = scenario([act({ op: "wait", args: { ms: 3000 } })]);
  await assert.rejects(interrupted.run("往下翻页", AbortSignal.timeout(40)), /user_stopped/);
  assert.equal(interrupted.captures.length, 1);
});

test("V2 repeated proposal invokes slow rescue once, no replay even when rescue fails", async () => {
  const scene = scenario([act(click(1)), act(click(1)), done]);
  await scene.run(); assert.equal(scene.calls.length, 1); assert.equal(scene.slow(), 1);
  const failed = scenario([act(click(1)), act(click(2)), done], ["focus_changed", "focus_changed"]);
  await failed.run(); assert.equal(failed.slow(), 1);
});

test("V2 approval capsule is separate from emergency stop", async () => {
  const scene = scenario([act(press), done], [], "微信");
  await scene.run("按回车");
  assert.deepEqual(scene.overlays, [{ phase: "awaiting_approval", text: "请确认高危操作" }]);
  const denied = scenario([act(press), done], ["owner_denied"], "微信");
  await assert.rejects(denied.run("按回车"), /owner_denied/);
  assert.equal(denied.calls.length, 1);
});

test("desktop commands route directly and project external display controls in screenshot pixels", async () => {
  for (const text of ["新建备忘录", "新建文档", "全选", "撤销", "剪切", "重命名", "切回访达", "放大", "缩小"])
    assert.equal((await routeVoice(text, null, "", "", async () => assert.fail(text))).kind, "host");
  const scene = scenario([act(click(280)), done], [], "Notes");
  await scene.run("新建笔记");
  assert.deepEqual(JSON.parse(scene.prompts[0]!).observation.elements[0].frame, { x: 280, y: 40, width: 60, height: 18 });
});

test("scroll uses screenshot center, aliases and bounded pixel conversion before dispatch", async () => {
  const scene = scenario([{ op: "scroll", direction: "DOWN", steps: 300, deltaY: -300 }, done]);
  await scene.run("向下滚动页面");
  assert.deepEqual(scene.calls, [{ kind: "scroll", display: "primary", direction: "down", amount: 3, x: 640, y: 360, coordSpace: "image" }]);
  const center = { x: -50, y: 60, coordSpace: "logical" } as const;
  for (const [clicks, amount] of [[1.7, 2], [500, 4], [5000, 20]]) {
    assert.deepEqual(parseVisionTurn(JSON.stringify({ kind: "scroll", direction: "up", clicks }), center),
      act({ n: 1, op: "input", args: { ...center, display: "primary", kind: "scroll", direction: "up", amount } }));
  }
  assert.throws(() => parseVisionTurn('{"kind":"scroll"}', center), /malformed_action:scroll_missing_direction/);
  assert.throws(() => parseVisionTurn('{"kind":"scroll","direction":"up","amount":5001}', center));
});

test("bare calculator symbols, hotkey aliases and harmless annotations still pass strict input validation", () => {
  const parse = (v: unknown) => parseVisionTurn(JSON.stringify(v), { x: 1, y: 2, coordSpace: "image" });
  const input = (args: unknown) => act({ n: 1, op: "input", args });
  for (const text of "=*+-/.") assert.deepEqual(parse({ op: "hotkey", keys: [text] }), input({ kind: "type", text }));
  for (const keys of ["command+t", ["meta+t"], ["⌘", "T"]])
    assert.deepEqual(parse({ kind: "hotkey", keys, display: "primary", coordSpace: "image" }), input({ kind: "hotkey", keys: ["cmd", "t"] }));
  assert.deepEqual(parse({ op: "press", key: "control+arrow_down" }), input({ kind: "hotkey", keys: ["ctrl", "down"] }));
  assert.deepEqual(parse({ kind: "hotkey", key: "enter" }), input({ kind: "hotkey", keys: ["return"] }));
  assert.deepEqual(parse({ ...act({ kind: "click", button: "left", x: 1.2345678, y: 8.7654321, label: "A", target: "B" }),
    thought: "分析", reason: "理由", plan: "计划", note: "备注", reply: "开始" }),
    { ...input({ kind: "click", x: 1.23, y: 8.77, display: "primary", coordSpace: "image" }), say: "开始" });
  for (const bad of [{ kind: "hotkey", keys: ["cmd", "="] }, { kind: "hotkey", keys: ["*"], command: "x" },
    { kind: "type", text: "x", display: "other" }, { kind: "clipboard", text: "x" }, { ...done, note: "x" },
    { kind: "click", x: 1, y: 2, button: "right" }, { ...act(click(1)), plan: "x".repeat(501) }]) assert.throws(() => parse(bad), /malformed_action/);
});

test("two targeted corrections reuse one capture and dispatch only the valid calculator action", async () => {
  const many = act(click(1), click(2), click(3), click(4));
  assert.throws(() => parseVisionTurn(JSON.stringify(many)), /malformed_action:too_many_actions/);
  const scene = scenario([many, { op: "hotkey", keys: ["cmd", "*"] }, { op: "press", key: "=" }, done], [], "Calculator");
  await scene.run("输入25*4=");
  assert.match(JSON.parse(scene.prompts[1]!).formatCorrection, /最多 3 步/);
  assert.match(JSON.parse(scene.prompts[2]!).formatCorrection, /hotkey.*type/);
  assert.deepEqual(scene.calls, [{ kind: "type", text: "=" }]);
  assert.equal(scene.captures.length, 2);
  const failed = scenario([many, many, many, done]);
  await assert.rejects(failed.run(), /malformed_action/);
  assert.equal(failed.prompts.length, 3); assert.equal(failed.calls.length, 0);
});

test("vision history replays only confirmed actions as valid turns, without typed text or clipped tails", async () => {
  const scene = scenario([act(click(4), click(5)), act({ kind: "type", text: "private-input" }), act(open, click(9)), done],
    ["", "focus_changed"]);
  await scene.run();
  const answers = scene.memory.turns.filter(t => t.role === "assistant").map(t => {
    assert.doesNotMatch(t.text, /executedActions|private-input/);
    parseVisionTurn(t.text);
    return JSON.parse(t.text) as unknown;
  });
  assert.deepEqual(answers, [act({ op: "input", args: { ...click(4).args, coordSpace: "image" } }),
    act({ op: "input", args: { kind: "type", text: "[已隐藏]" } }), act(open), done]);
  const retry = scenario([act(click(8)), done], ["focus_changed"]);
  await retry.run();
  assert.deepEqual(retry.memory.turns.map(t => t.role), ["user", "assistant"]);
  assert.deepEqual(JSON.parse(retry.memory.turns[1]!.text), done);
  const question = { status: "need_user", reply: "选哪个窗口？" };
  const ask = scenario([question]);
  await assert.rejects(ask.run(), { reason: "need_user", detail: question.reply });
  assert.deepEqual(JSON.parse(ask.memory.turns[1]!.text), question);
});

test("format hints stay model-only; malformed turns never enter memory or log private values", async t => {
  const invalid = { status: "act", actions: [{ kind: "hotkey", keys: ["cmd", "*"] }], thought: "private-value" };
  const scene = scenario([invalid, invalid, invalid]);
  const log = t.mock.method(console, "error", () => {});
  await assert.rejects(scene.run(), { reason: "malformed_action", detail: undefined });
  assert.equal(scene.memory.turns.length, 0);
  assert.equal(scene.prompts.length, 3);
  for (const prompt of scene.prompts.slice(1)) assert.match(JSON.parse(prompt).formatCorrection, /hotkey.*type/);
  assert.equal(log.mock.callCount(), 1);
  assert.deepEqual(log.mock.calls[0]!.arguments, ["[voice-mode] malformed_action:", "invalid_hotkey", '["status","actions","thought"]']);
});
