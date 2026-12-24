import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { crc32, gunzipSync, inflateRawSync } from "node:zlib";
import {
  ATTACHMENT_CHUNK_BYTES, ATTACHMENT_LIBRARY_MAX_ITEMS, ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_RAW_UPLOAD_BYTES, formatAttachmentBytes,
  type BusinessCommand, type BusinessReply, type ImportedFileRef, type ImportedFileSummary, type InboxMessage, type MessageId,
} from "@pios/contracts";
import { mergeAgentChatTurns } from "../apps/console/src/api/agent-chat-merge.ts";
import {
  clearImportedMediaCache, getImportedMediaCacheSize, loadImportedMediaObjectUrl, uploadLocalFile,
} from "../apps/console/src/api/attachment-media.ts";
import { isImageUploadFile, isVideoUploadFile, resolveAttachmentFallbackPrompt } from "../apps/console/src/api/chat-format.ts";
import { createDemoTransport } from "../apps/console/src/api/demo-transport.ts";
import { buildHostChatTimeline } from "../apps/console/src/api/host-projection-chat.ts";
import { createHostToolsAdmin } from "../apps/console/src/api/host-tools-admin.ts";
import { mapErrorCodeToChinese } from "../apps/console/src/api/ipc-errors.ts";
import * as format from "../apps/console/src/api/tools-admin-format.ts";
import type { ConsoleTransport } from "../apps/console/src/api/types.ts";

test("attachment limits come from contracts, including legacy names and the file-library messages", () => {
  assert.equal(ATTACHMENT_MAX_COUNT, 50);
  assert.equal(ATTACHMENT_MAX_FILE_BYTES, 50 * 1024 * 1024);
  assert.equal(format.MAX_IMPORT_BYTES, ATTACHMENT_MAX_FILE_BYTES);
  assert.equal(format.ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_COUNT);
  assert.equal(format.ATTACHMENT_CHUNK_BYTES, ATTACHMENT_CHUNK_BYTES);
  assert.equal(format.ATTACHMENT_MAX_RAW_UPLOAD_BYTES, ATTACHMENT_MAX_RAW_UPLOAD_BYTES);
  for (const path of ["api/attachment-media", "api/tools-admin-format", "api/host-tools-admin", "api/demo-tools-admin",
    "api/demo-actions", "api/chat-format", "api/ipc-errors", "state/usePhase3Actions", "state/useToolsAdminActions"]) {
    const source = readFileSync(new URL(`../apps/console/src/${path}.ts`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /(?:\b(?:4|50)\s*\*\s*1024\s*\*\s*1024|\b(?:50|4)\s*M[i]?B|(?:MAX_IMPORT_BYTES|ATTACHMENT_MAX_\w+)\s*=\s*\d|(?:files|items|imports)\.length\s*[<>]=?\s*50\b)/, path);
  }
  assert.ok(mapErrorCodeToChinese("conflict", "file_import").includes(String(ATTACHMENT_LIBRARY_MAX_ITEMS)));
  assert.ok(mapErrorCodeToChinese("bad_request", "file_import").includes(formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES)));
});

test("video, images, documents, archives, code and unknown extensions use direct upload without an allowlist", async () => {
  const demo = createDemoTransport("empty");
  const types = {
    mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", png: "image/png", heic: "image/heic",
    zip: "application/zip", pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", txt: "text/plain", csv: "text/csv",
    md: "text/markdown", ts: "text/plain", uncommon: "application/octet-stream", constructor: "application/octet-stream",
  };
  for (const [extension, mime] of Object.entries(types)) {
    const file = new File(["\ufeff内容"], `资料.${extension.toUpperCase()}`, { type: "application/octet-stream" });
    assert.equal(format.inferSafeMimeType(file.name, file.type), mime);
    assert.equal(isVideoUploadFile(file), mime.startsWith("video/"));
    assert.equal(isImageUploadFile(file), mime.startsWith("image/"));
    const saved = await uploadLocalFile(file, { putImport(input) {
      assert.equal(input.autoTransform, true);
      return demo.putImport!(input);
    } });
    assert.ok(saved.ok);
    assert.equal(saved.item.mediaType, mime);
    assert.equal(saved.item.sizeBytes, file.size);
    assert.equal(saved.projection?.importedFiles[0]?.id, saved.item.id);
    const { dataBase64 } = await demo.readImportChunk!(saved.item.id);
    assert.equal(Buffer.from(dataBase64, "base64").toString(), "\ufeff内容");
  }
  assert.match(resolveAttachmentFallbackPrompt({ imageCount: 1, videoCount: 1, fileCount: 1 }), /图片.*视频.*文件/);
  assert.equal(resolveAttachmentFallbackPrompt({ imageCount: 0, videoCount: 1, fileCount: 0 }), "请查看我发送的视频");
  for (const name of ["", "..", "../sample", "资料\0表"]) {
    const invalid = await uploadLocalFile(new File(["a"], name), demo);
    assert.ok(!invalid.ok);
    assert.match(invalid.message, /名字|文件名/);
  }
});

async function readCopy(ref: ImportedFileRef, demo: ConsoleTransport): Promise<Buffer> {
  const buffers: Buffer[] = [];
  let offset = 0;
  do {
    const part = await demo.readImportChunk!(ref.id, offset);
    assert.equal(part.offsetBytes, offset);
    assert.ok(part.nextOffsetBytes > offset);
    buffers.push(Buffer.from(part.dataBase64, "base64"));
    offset = part.nextOffsetBytes;
    if (part.done) break;
  } while (offset < ref.sizeBytes);
  assert.equal(offset, ref.sizeBytes);
  return Buffer.concat(buffers);
}

for (const delta of [-1, 0, 1]) {
  test(`size boundary ${delta}: sequential chunks and a byte-for-byte restorable copy`, async () => {
    const demo = createDemoTransport("empty");
    const size = ATTACHMENT_MAX_FILE_BYTES + delta;
    const source = new Uint8Array(size).fill(65);
    source[0] = 66;
    source[size - 1] = 67;
    const file = new File([source], "表格.csv");
    let offset = 0;
    let committed = false;
    const result = await uploadLocalFile(file, {
      putImport: async () => assert.fail("a large file must not use import.put"),
      beginImportUpload: args => {
        assert.deepEqual(args, { name: file.name, mediaType: "text/csv", totalBytes: size });
        return demo.beginImportUpload!(args);
      },
      pushImportUploadChunk: args => {
        assert.equal(args.offsetBytes, offset);
        const count = Buffer.byteLength(args.dataBase64, "base64");
        assert.equal(count, Math.min(ATTACHMENT_CHUNK_BYTES, size - offset));
        offset += count;
        return demo.pushImportUploadChunk!(args);
      },
      commitImportUpload: args => {
        assert.equal(args.autoTransform, true);
        assert.equal(offset, size);
        committed = true;
        return demo.commitImportUpload!(args);
      },
    });
    assert.ok(result.ok && committed);
    assert.ok(result.item.sizeBytes <= ATTACHMENT_MAX_FILE_BYTES);
    assert.equal(result.projection?.importedFiles[0]?.id, result.item.id);
    const copy = await readCopy(result.item, demo);
    if (delta > 0) {
      assert.ok(result.notice?.includes(formatAttachmentBytes(size)));
      assert.ok(result.notice?.includes(formatAttachmentBytes(copy.length)));
      assert.equal(result.item.mediaType, "application/gzip");
      assert.ok(gunzipSync(copy).equals(source));
    } else {
      assert.equal(result.notice, undefined);
      assert.ok(copy.equals(source));
    }
    assert.equal(file.size, size);
    assert.equal(file.name, "表格.csv");
  });
}

test("oversized failure has advice, both sizes and no raw diagnostics; staging overflow is not uploaded", async () => {
  let calls = 0;
  for (const size of [ATTACHMENT_MAX_FILE_BYTES + 1, ATTACHMENT_MAX_RAW_UPLOAD_BYTES + 1]) {
    class SizedFile extends File { override get size() { return size; } }
    const result = await uploadLocalFile(new SizedFile([], "演示.mov"), {
      async beginImportUpload() {
        calls++;
        return { ok: false, reason: "file_too_large", originalBytes: size, limitBytes: ATTACHMENT_MAX_FILE_BYTES,
          message: "无法转码：file_too_large originalBytes limitBytes uploadId" };
      },
      async pushImportUploadChunk() { return assert.fail(); },
      async commitImportUpload() { return assert.fail(); },
    });
    assert.ok(!result.ok);
    assert.ok(result.message.includes(formatAttachmentBytes(size)));
    assert.ok(result.message.includes(formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES)));
    assert.match(result.message, /本机压缩.*拆分/);
    assert.doesNotMatch(result.message, /file_too_large|originalBytes|limitBytes|uploadId/);
  }
  assert.equal(calls, 1);
});

test("a file that cannot shrink below the cap is never silently truncated or saved", async () => {
  const demo = createDemoTransport("empty");
  const previous = (await demo.listImports!()).length;
  const content = new Uint8Array(ATTACHMENT_MAX_FILE_BYTES + 4);
  // A deterministic, hard-to-compress binary sample with no external downloads or test files.
  const words = new Uint32Array(content.buffer);
  let n = 1;
  for (let i = 0; i < words.length; i++) {
    n ^= n << 13;
    n ^= n >>> 17;
    n ^= n << 5;
    words[i] = n;
  }
  const result = await uploadLocalFile(new File([content], "录制.bin"), demo);
  assert.ok(!result.ok);
  assert.ok(result.message.includes(formatAttachmentBytes(content.length)));
  assert.ok(result.message.includes(formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES)));
  assert.match(result.message, /拆分/);
  assert.equal((await demo.listImports!()).length, previous);
});

test("oversized image uses the canvas result when available and releases the bitmap", async t => {
  const demo = createDemoTransport("empty");
  const bitmap = { width: 8000, height: 4000, close: t.mock.fn() };
  const draw = t.mock.fn();
  class Canvas {
    getContext() { return { drawImage: draw, fillRect() {} }; }
    async convertToBlob() { return new Blob(["encoded"], { type: "image/jpeg" }); }
  }
  for (const [key, value] of Object.entries({ OffscreenCanvas: Canvas, createImageBitmap: async () => bitmap })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  class LargeImage extends File { override get size() { return ATTACHMENT_MAX_FILE_BYTES + 1; } }
  const src = new LargeImage([], "图.png");
  const result = await uploadLocalFile(src, demo);
  assert.ok(result.ok);
  assert.ok(result.notice?.includes(formatAttachmentBytes(src.size)));
  assert.ok(result.notice?.includes(formatAttachmentBytes(result.item.sizeBytes)));
  assert.equal(result.item.mediaType, "image/jpeg");
  assert.equal(result.item.name, "图.jpg");
  assert.equal((await readCopy(result.item, demo)).toString(), "encoded");
  assert.deepEqual(draw.mock.calls[0]?.arguments, [bitmap, 0, 0, 2560, 1280]);
  assert.equal(bitmap.close.mock.callCount(), 1);
});

test("partial acknowledgements are not committed and invalid offsets are rejected", async () => {
  const demo = createDemoTransport("empty");
  let commits = 0;
  const result = await uploadLocalFile(new File(["example"], "说明.md"), {
    beginImportUpload: demo.beginImportUpload!,
    async pushImportUploadChunk(input) { return { uploadId: input.uploadId, receivedBytes: 1 }; },
    async commitImportUpload(input) { commits++; return demo.commitImportUpload!(input); },
  });
  assert.ok(!result.ok);
  assert.equal(commits, 0);
  const begin = await demo.beginImportUpload!({ name: "样本.md", mediaType: "text/markdown", totalBytes: 2 });
  assert.ok(begin.ok);
  await assert.rejects(demo.pushImportUploadChunk!({ uploadId: begin.uploadId, offsetBytes: 1, dataBase64: "QQ==" }));
  await assert.rejects(demo.commitImportUpload!({ uploadId: begin.uploadId }));
});

test("batch boundaries 49/50/51: preserved order, a real ZIP with both originals, and before/after totals", async () => {
  const demo = createDemoTransport("empty");
  const refs: ImportedFileRef[] = [];
  const bodies: string[] = [];
  for (let i = 0; i <= ATTACHMENT_MAX_COUNT; i++) {
    const body = `附件 ${i} 的内容`;
    const saved = await uploadLocalFile(new File([body], "同名.txt"), demo);
    assert.ok(saved.ok);
    refs.push(format.toImportedFileRef(saved.item));
    bodies.push(body);
    if (refs.length >= ATTACHMENT_MAX_COUNT - 1 && refs.length <= ATTACHMENT_MAX_COUNT) {
      const unchanged = await demo.normalizeImportBatch!(refs);
      assert.deepEqual(unchanged, { ok: true, items: refs });
    }
  }
  const normalized = await demo.normalizeImportBatch!(refs);
  assert.ok(normalized.ok && normalized.transform?.transformed);
  assert.equal(normalized.items.length, ATTACHMENT_MAX_COUNT);
  assert.deepEqual(normalized.items.slice(0, -1), refs.slice(0, -2));
  const { notice, originalCount, finalCount } = normalized.transform;
  assert.equal(originalCount, refs.length);
  assert.equal(finalCount, normalized.items.length);
  for (const list of [refs, normalized.items]) {
    assert.ok(notice.includes(`${list.length} 个`));
    assert.ok(notice.includes(formatAttachmentBytes(list.reduce((n, f) => n + f.sizeBytes, 0))));
  }
  const bundle = normalized.items.at(-1)!;
  assert.equal(bundle.mediaType, "application/zip");
  const zip = await readCopy(bundle, demo);
  let local = 0;
  for (const expected of bodies.slice(-2)) {
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + zip.readUInt16LE(local + 26);
    const end = start + zip.readUInt32LE(local + 18);
    const body = inflateRawSync(zip.subarray(start, end));
    assert.equal(body.toString(), expected);
    assert.equal(crc32(body), zip.readUInt32LE(local + 14));
    local = end;
  }
  assert.equal(zip.readUInt32LE(local), 0x02014b50);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.equal(zip.readUInt32LE(zip.length - 6), local);
});

const picture: ImportedFileRef = { id: "pic", name: "样本.png", mediaType: "image/png", sizeBytes: 1, sha256: "a".repeat(64) };
const video: ImportedFileRef = { id: "vid", name: "样本.mp4", mediaType: "video/mp4", sizeBytes: 3, sha256: "b".repeat(64) };

test("media reads are bounded to four, coalesced, revoked on eviction, and isolated by transport", async t => {
  clearImportedMediaCache();
  t.after(clearImportedMediaCache);
  let active = 0;
  let peak = 0;
  let calls = 0;
  const reader = {
    async readImportChunk(id: string) {
      peak = Math.max(peak, ++active);
      calls++;
      await new Promise<void>(resolve => setImmediate(resolve));
      active--;
      return { id, offsetBytes: 0, nextOffsetBytes: 1, sizeBytes: 1, dataBase64: "YQ==", done: true };
    },
  };
  const queue = Array.from({ length: ATTACHMENT_MAX_COUNT }, (_, i) => ({ ...picture, id: `img-${i}` }));
  const urls = await Promise.all([...queue, queue[0]!].map(f => loadImportedMediaObjectUrl(f, reader)));
  assert.ok(urls.every(url => url?.startsWith("blob:")));
  assert.equal(urls.at(-1), urls[0]);
  assert.equal(calls, queue.length);
  assert.equal(peak, 4);
  assert.equal(getImportedMediaCacheSize(), queue.length);
  assert.ok(resolveObjectURL(urls[0]!));
  for (let i = queue.length; i <= 64; i++) await loadImportedMediaObjectUrl({ ...picture, id: `img-${i}` }, reader);
  assert.equal(getImportedMediaCacheSize(), 64);
  assert.equal(resolveObjectURL(urls[0]!), undefined);
  assert.equal(await loadImportedMediaObjectUrl(queue[1]!, { readImportChunk: async () => null }), null);
  clearImportedMediaCache();
  assert.equal(resolveObjectURL(urls[1]!), undefined);
});

test("media assembly preserves all chunks; partial reads never cache; old image previews still work", async t => {
  t.after(clearImportedMediaCache);
  const demo = createDemoTransport("empty");
  const src = new Uint8Array(ATTACHMENT_CHUNK_BYTES + 1);
  src[0] = 5;
  src[src.length - 1] = 8;
  const saved = await uploadLocalFile(new File([src], "样本.mp4"), demo);
  assert.ok(saved.ok);
  const frames = await demo.readVideoFrames!(saved.item.id, 2);
  assert.deepEqual(frames.frames, []);
  const url = await loadImportedMediaObjectUrl(saved.item, demo);
  assert.ok(url);
  const media = resolveObjectURL(url);
  assert.equal(media?.type, "video/mp4");
  assert.ok(Buffer.from(await media.arrayBuffer()).equals(src));
  assert.equal(await loadImportedMediaObjectUrl(video, {
    readImportChunk: async id => ({ id, sizeBytes: 3, offsetBytes: 0, nextOffsetBytes: 1, dataBase64: "YQ==", done: true }),
  }), null);
  const image = await uploadLocalFile(new File(["a"], "预览.png"), demo);
  assert.ok(image.ok);
  assert.equal(await loadImportedMediaObjectUrl(image.item, { readImport: demo.readImport! }), "data:image/png;base64,YQ==");
});

test("demo send, host snapshot, history and live agent turns carry full media refs and legacy names", async () => {
  const demo = createDemoTransport("empty");
  const { snapshot } = await demo.load();
  const importedFiles = [picture, video];
  const message: InboxMessage = {
    id: "msg-attachment" as MessageId, clientId: "upload-test", requestHash: "sample", content: "请查看附件",
    segmentId: snapshot.company.segmentId, ephemeral: false, replyToId: null, targetMissionId: null, targetEpoch: null,
    executiveRoleVersionId: snapshot.executive.profileHead, executiveModelSnapshot: snapshot.executive.profile.modelRoute,
    attachments: [], importedFiles, createdAt: 1700000000000,
  };
  const sent = await demo.dispatch({ kind: "message.submit", message: { clientId: message.clientId, content: message.content, importedFiles } });
  const { chat } = buildHostChatTimeline({
    snapshot: { ...snapshot, messages: [message] }, catalog: [], artifactById: new Map(), approvals: [], unresolvedEffects: [],
    missionTrees: {}, completedTrees: {}, messageResults: {},
  });
  const turns = mergeAgentChatTurns({
    mode: "role", role: snapshot.executive, snapshot, history: [{ message, result: { outputs: [], runs: [] } }], streams: [],
    directTurns: [{ id: "live", roleId: snapshot.executive.id, messageId: null, prompt: "查看", importedFiles,
      reply: null, pending: true, createdAt: message.createdAt + 1 }],
  });
  assert.equal(turns.length, 2);
  const joined = mergeAgentChatTurns({
    mode: "role", role: snapshot.executive, snapshot, streams: [],
    history: [{ message: { ...message, importedFiles: [] }, result: { outputs: [], runs: [] } }],
    directTurns: [{ id: "sent", roleId: snapshot.executive.id, messageId: message.id, prompt: message.content, importedFiles,
      reply: null, pending: true, createdAt: message.createdAt }],
  });
  assert.equal(joined.length, 1);
  for (const item of [sent.chat.find(x => x.role === "user"), chat.find(x => x.role === "user"), ...turns, ...joined]) {
    assert.deepEqual(item?.importedFiles, importedFiles);
    assert.deepEqual(item?.importedFileNames, importedFiles.map(f => f.name));
  }
});

test("host maps six IPC methods and publishes a committed file even when import.list refresh fails", async () => {
  const initial = await createDemoTransport("empty").load();
  const commands: BusinessCommand[] = [];
  const item: ImportedFileSummary = { ...video, isText: false, createdAt: 0 };
  const host: ReturnType<typeof createHostToolsAdmin> = createHostToolsAdmin({
    async callBusiness<C extends BusinessCommand>(command: C): Promise<BusinessReply<C>> {
      commands.push(command);
      if (command.kind === "import.list") throw new Error("offline");
      const reply: unknown = command.kind === "import.upload.commit" ? { ok: true, file: item } : { ok: true };
      return reply as BusinessReply<C>;
    },
    syncAll: async () => initial, isInitialized: () => true,
    buildProjection: () => ({ ...initial, importedFiles: host.state.importedFiles }),
  });
  const begin = { name: video.name, mediaType: video.mediaType, totalBytes: 3 };
  const push = { uploadId: "session", offsetBytes: 0, dataBase64: "YWJj" };
  const commit = { uploadId: "session", autoTransform: true };
  await host.methods.beginImportUpload(begin);
  await host.methods.pushImportUploadChunk(push);
  const saved = await host.methods.commitImportUpload(commit);
  assert.deepEqual(saved.projection?.importedFiles, [item]);
  await host.methods.readImportChunk(video.id, 1, 2);
  await host.methods.normalizeImportBatch([video]);
  await host.methods.readVideoFrames(video.id, 2);
  assert.deepEqual(commands, [
    { kind: "import.upload.begin", ...begin }, { kind: "import.upload.chunk", ...push }, { kind: "import.upload.commit", ...commit },
    { kind: "import.list" }, { kind: "import.read_chunk", id: video.id, offsetBytes: 1, maxBytes: 2 },
    { kind: "import.batch_normalize", items: [video] }, { kind: "import.video_frames", id: video.id, maxFrames: 2 },
  ]);
});
