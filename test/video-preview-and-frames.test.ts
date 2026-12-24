import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openCompanyWithWriter } from "@pios/company";
import { ATTACHMENT_MAX_COUNT, type ImportedFileRef } from "@pios/contracts";
import { acquireWriter, commandClient, extractVideoFrames, runtimeFiles, toolFiles, type VideoFrameExtractor } from "@pios/platform";
import { createRuntime } from "@pios/runtime";
import { createToolKit } from "../packages/tools/src/index.ts";
import { briefing } from "../apps/desktop/brief.ts";
import { startHost } from "../apps/desktop/host.ts";
import { profile } from "./company-support.ts";
import { api, array, chatReply, model, obj, ok, selection, server } from "./runtime-support.ts";
import { dataKey, repo } from "./support.ts";
import { poll } from "./tools-support.ts";

const setup = { executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }] };
const failureNotice = "视频已附带，暂未能自动提取画面帧，不影响正常发送和查看。";
const jpegBase64 = "/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAxAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAEwAAQEAAAAAAAAAAAAAAAAAAAAGAQEBAAAAAAAAAAAAAAAAAAAGBxABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIABAAEAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AIsATX9//9k=";
const jpeg = Buffer.from(jpegBase64, "base64");
const picture = `data:image/jpeg;base64,${jpegBase64}`;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const toRef = ({ id, name, mediaType, sizeBytes, sha256 }: ImportedFileRef): ImportedFileRef => ({ id, name, mediaType, sizeBytes, sha256 });
const sample = (timestampMs: number) => ({ timestampMs, jpeg });
const throwing: VideoFrameExtractor = () => { throw new Error("private decoder diagnostic"); };

function fixture(t: TestContext) {
  const base = join(repo, ".local", "tmp");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const testBase = mkdtempSync(join(base, "video-"));
  const previousTmp = process.env.TMPDIR;
  process.env.TMPDIR = testBase;
  t.after(() => {
    if (previousTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmp;
    rmSync(testBase, { recursive: true, force: true });
  });
  const root = join(testBase, "store");
  return { testBase, root, env: { [dataKey]: root } };
}

async function hostFixture(t: TestContext, f: ReturnType<typeof fixture>) {
  const prompts: unknown[] = [];
  const mock = await server(t, (body, res) => { prompts.push(body.messages); chatReply(res, "收到附件"); });
  const host = await startHost(f);
  const call = commandClient(host.bootstrap);
  try {
    const ch = ok(await call({ kind: "channel.put", channel: api(mock.url, "openai", [model("chat", { supportsImageInput: true })]), expectedRevision: 0 }));
    ok(await call({ kind: "account.put", expectedRevision: ch.revision,
      account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-test" }));
    ok(await call({ kind: "company.initialize", setup }));
    return { host, call, prompts };
  } catch (error) { await host.close(); throw error; }
}

test("真实 MP4：只读分块无损回放，命令抽帧，视觉模型收到 JPEG", async t => {
  const f = fixture(t);
  const ffmpeg = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/opt/local/bin/ffmpeg", "/usr/bin/ffmpeg"].find(path =>
    spawnSync(path, ["-version"], { cwd: f.testBase, stdio: "ignore", timeout: 2000 }).status === 0);
  if (!ffmpeg) return t.skip("没有本机 FFmpeg；注入抽帧器的验证仍照常执行");
  const features = (arg: string) => spawnSync(ffmpeg, ["-hide_banner", arg], { cwd: f.testBase, encoding: "utf8", timeout: 2000 }).stdout ?? "";
  if (!/^\s+fd\s*$/m.test(features("-protocols")) || !/\blibx264\b/.test(features("-encoders"))) {
    return t.skip("本机 FFmpeg 不支持只读文件描述符或测试视频编码；注入测试仍照常执行");
  }
  const original = join(f.testBase, "test.mp4");
  const encode = spawnSync(ffmpeg, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=64x48:rate=10:duration=2",
    "-an", "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-movflags", "+faststart", original],
  { cwd: f.testBase, encoding: "utf8", timeout: 3000 });
  assert.equal(encode.status, 0, encode.stderr || String(encode.error));
  const bytes = readFileSync(original), originalTime = statSync(original).mtimeMs;
  const { host, call, prompts } = await hostFixture(t, f);
  try {
    const video = toRef(ok(await call({ kind: "import.put", name: "运动短片.mp4", mediaType: "video/mp4", encoding: "base64", data: bytes.toString("base64") })));
    const snapshot = (suffix: string) => readFileSync(join(f.root, "imports", video.id + suffix));
    const before = [snapshot(".bin"), snapshot(".json")];
    const chunks: Buffer[] = [];
    for (let offset = 0; offset < bytes.length;) {
      const chunk = ok(await call({ kind: "import.read_chunk", id: video.id, offsetBytes: offset, maxBytes: 512 }));
      assert.equal(chunk.offsetBytes, offset);
      assert.equal(chunk.sizeBytes, bytes.length);
      assert(chunk.nextOffsetBytes > offset);
      chunks.push(Buffer.from(chunk.dataBase64, "base64"));
      offset = chunk.nextOffsetBytes;
      assert.equal(chunk.done, offset === bytes.length);
    }
    assert(chunks.length > 1);
    const playback = Buffer.concat(chunks);
    assert.deepEqual(playback, bytes);
    assert.equal(hash(playback), video.sha256);
    const decoded = spawnSync(ffmpeg, ["-nostdin", "-v", "error", "-i", "pipe:0", "-map", "0:v:0", "-f", "null", "-"],
      { cwd: f.testBase, input: playback, encoding: "utf8", timeout: 3000 });
    assert.equal(decoded.status, 0, decoded.stderr || String(decoded.error));
    const result = ok(await call({ kind: "import.video_frames", id: video.id, maxFrames: 2 }));
    assert.equal(result.status, "ok");
    assert.equal(result.frames.length, 2);
    assert(result.frames[1]!.timestampMs > result.frames[0]!.timestampMs);
    for (const frame of result.frames) {
      assert.match(frame.imageDataUrl, /^data:image\/jpeg;base64,\/9j\//);
      const bytes = Buffer.from(frame.imageDataUrl.split(",")[1]!, "base64");
      assert(bytes.length <= 512 * 1024);
      assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9);
    }
    const m = ok(await call({ kind: "message.submit", message: { clientId: "valid-video", content: "看看视频", importedFiles: [video] } }));
    await poll(async () => ok(await call({ kind: "message.result", messageId: m.id })).outputs[0]);
    const parts = array(array(prompts[0]).map(obj).find(item => item.role === "user")?.content).map(obj);
    const annotated = array(obj(JSON.parse(String(parts.find(part => part.type === "text")?.text))).importedFiles).map(obj);
    const images = parts.filter(part => part.type === "image_url");
    assert(images.length >= 2 && images.length <= 4);
    assert.equal(annotated[0]?.videoNotice, `已提取 ${images.length} 帧供画面理解。`);
    for (const image of images) assert.match(String(obj(image.image_url).url), /^data:image\/jpeg;base64,\/9j\//);
    assert.deepEqual([snapshot(".bin"), snapshot(".json")], before);
    assert.deepEqual(readFileSync(original), bytes);
    assert.equal(statSync(original).mtimeMs, originalTime);
    const cacheDir = join(f.testBase, "private-staging");
    const timedOut = extractVideoFrames({ ...video, bytes }, { cacheDir, timeoutMs: 1 });
    assert.deepEqual(timedOut, { id: video.id, status: "failed", frames: [], notice: failureNotice });
    assert.deepEqual(readdirSync(cacheDir), []);
    assert(!readdirSync(f.testBase).some(name => name.startsWith("pios-video-")));
  } finally { await host.close(); }
});

test("可注入抽帧器：分类、数量钳制、载荷与坏输出校验、无法抽帧的中文降级", () => {
  const media = { id: "video", name: "clip.mp4", mediaType: "application/octet-stream", bytes: Buffer.from("fixture") };
  let called = false;
  assert.deepEqual(extractVideoFrames({ ...media, name: "note.txt" }, { extractor: () => { called = true; return []; } }),
    { id: media.id, status: "unsupported", frames: [], notice: null });
  assert(!called);
  const extractor: VideoFrameExtractor = (input, budget) => {
    assert.deepEqual(input, media);
    assert.equal(budget.maxFrames, 6);
    return [sample(-1), { ...sample(1), jpeg: Buffer.from("not a picture") }, { ...sample(2), jpeg: Buffer.alloc(512 * 1024 + 1) },
      sample(500), sample(1000), sample(1500), sample(2000)];
  };
  assert.deepEqual(extractVideoFrames(media, { maxFrames: 99, extractor }), { id: media.id, status: "ok", notice: null,
    frames: [500, 1000, 1500].map(timestampMs => ({ timestampMs, imageDataUrl: picture })) });
  assert.deepEqual(extractVideoFrames(media, { maxFrames: 1, extractor: throwing }),
    { id: media.id, status: "failed", frames: [], notice: failureNotice });
});

test("briefing 共享图片与视频的视觉配额；解码异常不影响消息和模型输入", t => {
  const f = fixture(t), writer = acquireWriter(f), store = openCompanyWithWriter(writer, f);
  t.after(() => store.close());
  const kit = createToolKit(toolFiles(writer), store);
  const runtime = createRuntime(store.instanceId, runtimeFiles(writer));
  store.initializeCompany(setup);
  const image = toRef(kit.imports.put({ name: "still.jpg", mediaType: "application/octet-stream", encoding: "base64", data: jpegBase64 }));
  const video = toRef(kit.imports.put({ name: "short.mp4", mediaType: "video/mp4", encoding: "base64", data: "AAAAAA==" }));
  const msg = store.submitMessage({ clientId: "injected", content: "查视频", importedFiles: [image, video] });
  const run = store.startRun({ kind: "chat", messageId: msg.id });
  const role = store.getRoleVersion(run.roleVersionId);
  const extractOnce: VideoFrameExtractor = (input, budget) => {
    assert.equal(input.id, video.id);
    assert.equal(input.sha256, video.sha256);
    assert.equal(budget.maxFrames, 3);
    return [sample(1), sample(2), sample(3), sample(4)];
  };
  const brief = (extractor: VideoFrameExtractor, supportsImageInput = true) => briefing(store, run, role, [], runtime, [], kit,
    undefined, undefined, { supportsImageInput, videoFrameExtractor: extractor });
  const notice = (prompt: string) => array(obj(JSON.parse(prompt)).importedFiles).map(obj)[1]?.videoNotice;
  const result = brief(extractOnce);
  assert.deepEqual(result.images, Array.from({ length: 4 }, () => ({ mediaType: "image/jpeg", base64: jpegBase64 })));
  assert.equal(notice(result.prompt), "已提取 3 帧供画面理解。");
  const failed = brief(throwing);
  assert.equal(failed.images?.length, 1);
  assert.equal(notice(failed.prompt), "暂未能提取画面帧，但视频已附带。");
  let called = false;
  const textOnly = brief(() => { called = true; return []; }, false);
  assert(!called);
  assert.equal(textOnly.images, undefined);
  assert.match(String(notice(textOnly.prompt)), /视频已附带/);
});

test("损坏视频仍能发送；无效引用保留原有错误；共享上限 50 可发送而 51 走防线", async t => {
  const { host, call, prompts } = await hostFixture(t, fixture(t));
  try {
    const file = toRef(ok(await call({ kind: "import.put", name: "坏视频.mp4", mediaType: "video/mp4", encoding: "base64", data: "bm90IGEgdmlkZW8=" })));
    assert.deepEqual(ok(await call({ kind: "import.video_frames", id: file.id })),
      { id: file.id, status: "failed", frames: [], notice: failureNotice });
    for (const [id, code] of [["../wrong", "bad_request"], ["d".repeat(32), "not_found"]] as const) {
      const reply = await call({ kind: "import.video_frames", id });
      assert(!reply.ok);
      assert.equal(reply.code, code);
    }
    const bad = ok(await call({ kind: "message.submit", message: { clientId: "bad-video", content: "仍然发送", importedFiles: [file] } }));
    const output = await poll(async () => ok(await call({ kind: "message.result", messageId: bad.id })).outputs[0]);
    assert.equal(output.text, "收到附件");
    assert.match(JSON.stringify(prompts[0]), /暂未能提取画面帧，但视频已附带/);
    const items = [file];
    for (let i = 1; i <= ATTACHMENT_MAX_COUNT; i++) {
      items.push(toRef(ok(await call({ kind: "import.put", name: `文件${i}.txt`, mediaType: "text/plain", encoding: "utf8", data: `第 ${i} 份` }))));
    }
    const atLimit = ok(await call({ kind: "message.submit", message: { clientId: "at-limit", content: "刚好达到上限", importedFiles: items.slice(0, ATTACHMENT_MAX_COUNT) } }));
    assert.equal(atLimit.importedFiles?.length, ATTACHMENT_MAX_COUNT);
    await poll(async () => ok(await call({ kind: "message.result", messageId: atLimit.id })).outputs[0]);
    const tooMany = await call({ kind: "message.submit", message: { clientId: "over-limit", content: "不绕过打包直接提交", importedFiles: items } });
    assert(!tooMany.ok);
    assert.equal(tooMany.code, "bad_request");
    assert.match(tooMany.detail ?? "", new RegExp(`有 ${items.length} 个附件.*最多 ${ATTACHMENT_MAX_COUNT} 个`));
  } finally { await host.close(); }
});
