import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, linkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openCompanyWithWriter } from "../packages/company/src/index.ts";
import {
  ATTACHMENT_CHUNK_BYTES as chunk, ATTACHMENT_MAX_COUNT as count, ATTACHMENT_MAX_FILE_BYTES as limit,
  ATTACHMENT_MAX_RAW_UPLOAD_BYTES as rawLimit, classifyAttachmentMediaType, type ImportedFileRef, type ImportUploadCommitReply, type ImportUploadChunkReply, type ImportedFileChunk,
} from "../packages/contracts/src/index.ts";
import {
  acquireWriter, commandClient, normalizeAttachmentBatch, textPreview, toolFiles, transformOversizedAttachment, type AttachmentBytes,
} from "../packages/platform/src/index.ts";
import { unpackZip } from "../packages/platform/src/managed-zip.ts";
import { startHost } from "../apps/desktop/host.ts";
import { pool, profile } from "./company-support.ts";
import { ok } from "./runtime-support.ts";
import { dataKey, repo } from "./support.ts";

function fixture(t: TestContext) {
  const dir = join(repo, ".local");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Use real paths on macOS, where system temp directories may contain symlinks.
  const testBase = mkdtempSync(join(dir, "attachment-test-"));
  t.after(() => rmSync(testBase, { recursive: true, force: true }));
  const root = join(testBase, "store");
  return { testBase, root, env: { [dataKey]: root } };
}
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGTsAAAAASUVORK5CYII=", "base64");
const mp4 = Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex");
function ref({ id, name, mediaType, sizeBytes, sha256 }: ImportedFileRef) { return { id, name, mediaType, sizeBytes, sha256 }; }
function put(library: ReturnType<typeof toolFiles>["imports"], name: string, mediaType: string, bytes: Buffer) {
  return library.put({ name, mediaType, encoding: "base64", data: bytes.toString("base64") });
}
function expectFile(reply: ImportUploadCommitReply) {
  if (!reply.ok) assert.fail(reply.message);
  return reply.file;
}
async function unzip(base: string, tag: string, bytes: Uint8Array) {
  const source = join(base, tag + ".zip"), dest = join(base, tag);
  writeFileSync(source, bytes, { mode: 0o600 });
  mkdirSync(dest, { mode: 0o700 });
  await unpackZip(source, dest, () => true, new AbortController().signal);
  return dest;
}

test("各类附件按原字节保存与分块读取；异动、越界与硬链接不能绕过检查", async t => {
  const f = fixture(t), writer = acquireWriter(f), store = openCompanyWithWriter(writer), lib = toolFiles(writer).imports;
  t.after(() => store.close());
  store.initializeCompany({ executive: profile("总经理"), allowedModels: pool });
  const zip = Buffer.alloc(22);
  zip.writeUInt32LE(0x06054b50); // Empty, valid single-disk ZIP.
  const formats = [
    ["片段.mp4", "video/mp4", mp4], ["照片.png", "image/png", png], ["照片.jpg", "image/jpeg", Buffer.from("ffd8ffd9", "hex")],
    ["压缩包.zip", "application/zip", zip], ["资料.pdf", "application/pdf", Buffer.from("%PDF-1.7\n")],
    ["报告.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", Buffer.from("PK\x03\x04")],
    ["表格.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", Buffer.from("PK\x03\x04")],
    ["说明.txt", "text/plain", Buffer.from("能读中文")], ["数据.csv", "text/csv", Buffer.from("a,b\n1,2")],
    ["source.rs", "application/octet-stream", Buffer.from("fn main() {}")], ["无扩展名", "application/octet-stream", Buffer.of(0, 255)],
  ] as const;
  const refs: ImportedFileRef[] = [];
  for (const [name, type, bytes] of formats) {
    const source = join(f.testBase, name);
    writeFileSync(source, bytes);
    chmodSync(source, 0o400);
    const file = put(lib, name, type, readFileSync(source));
    refs.push(lib.reference(file).ref);
    const parts: Buffer[] = [];
    for (let offset = 0;;) {
      const part = lib.readChunk(file.id, offset, 7);
      assert.equal(part.offsetBytes, offset);
      assert.equal(part.sizeBytes, bytes.length);
      parts.push(Buffer.from(part.dataBase64, "base64"));
      if (part.done) break;
      offset = part.nextOffsetBytes;
    }
    assert.deepEqual(Buffer.concat(parts), bytes);
    assert.deepEqual(readFileSync(source), bytes);
    assert.equal(lib.readChunk(file.id, bytes.length).dataBase64, "");
    assert.throws(() => lib.readChunk(file.id, bytes.length + 1), /bad_request/);
    assert.throws(() => lib.readChunk(file.id, 0, chunk + 1), /bad_request/);
    if (type === "image/png") assert.match(lib.read(file.id).imageDataUrl ?? "", /^data:image\/png/);
  }
  const message = store.submitMessage({ clientId: "mixed", content: "核对资料", importedFiles: refs });
  assert.deepEqual(store.getMessage(message.id).importedFiles, refs);
  const sample = put(lib, "sample.bin", "application/octet-stream", Buffer.from("hello"));
  lib.readChunk(sample.id); // populate verification cache before replacement
  const link = join(f.testBase, "hard-link");
  linkSync(join(f.root, "imports", sample.id + ".bin"), link);
  assert.throws(() => lib.readChunk(sample.id), /integrity_error/);
  rmSync(link);
  writeFileSync(join(f.root, "imports", sample.id + ".bin"), "world");
  assert.throws(() => lib.readChunk(sample.id), /integrity_error/);
  assert.equal(classifyAttachmentMediaType("application/octet-stream", "CLIP.MOV"), "video");
  for (const bytes of [Buffer.from("____ftypmp42"), Buffer.from("RIFF____AVI "), Buffer.from("1a45dfa3", "hex")])
    assert.equal(textPreview("application/octet-stream", bytes, 32, "clip.txt").isText, false);
});

test("单文件上限前后：原样保留、真实 ZIP 往返、媒体适配及不可转换中文提示", async t => {
  const f = fixture(t);
  const original = Buffer.alloc(limit + 1, 0x61);
  for (const size of [limit - 1, limit]) {
    const bytes = original.subarray(0, size);
    const result = transformOversizedAttachment({ name: "说明.txt", mediaType: "text/plain", bytes });
    assert(result.ok);
    assert.equal(result.file.bytes, bytes);
    assert.equal(result.transform.transformed, false);
  }
  const result = transformOversizedAttachment({ name: "large-document.txt", mediaType: "text/plain", bytes: original });
  assert(result.ok);
  assert.equal(result.transform.strategy, "archive_compress");
  assert.equal(result.transform.originalBytes, limit + 1);
  assert.equal(result.transform.finalBytes, result.file.bytes.length);
  assert.match(result.transform.notice, /从 .+ 变成 .+/);
  const dir = await unzip(f.testBase, "big", result.file.bytes);
  assert.deepEqual(readFileSync(join(dir, "large-document.txt")), original);
  for (const [category, mediaType, bytes, name] of [["image", "image/png", png, "缩小.png"], ["video", "video/mp4", mp4, "压缩.mp4"]] as const) {
    const result = transformOversizedAttachment({ name, mediaType, bytes: original }, {
      [category]: (input: AttachmentBytes, maxBytes: number) => {
        assert.equal(input.bytes, original);
        assert.equal(maxBytes, limit);
        return { name, mediaType, bytes };
      },
    });
    assert(result.ok);
    assert.equal(result.transform.strategy, category === "image" ? "image_reencode" : "video_transcode");
    assert.equal(result.transform.finalBytes, bytes.length);
  }
  const fallback = transformOversizedAttachment({ name: "失败后打包.mp4", mediaType: "video/mp4", bytes: original }, {
    video: () => { throw new Error("sample decoder failure"); },
  });
  assert(fallback.ok);
  assert.equal(fallback.transform.strategy, "archive_compress");
  const failed = transformOversizedAttachment({ name: "随机数据.bin", mediaType: "application/octet-stream", bytes: randomBytes(limit + 1) });
  assert(!failed.ok);
  assert.equal(failed.limitBytes, limit);
  assert.match(failed.message, /随机数据\.bin.+50 兆字节.+压缩.+分批发送/);
  assert.doesNotMatch(failed.message, /file_too_large|originalBytes/);
});

test("49、50、51 个附件经上限校验；合并包可打开，消息历史保留原引用", async t => {
  const f = fixture(t), writer = acquireWriter(f), store = openCompanyWithWriter(writer), lib = toolFiles(writer).imports;
  t.after(() => store.close());
  store.initializeCompany({ executive: profile("总经理"), allowedModels: pool });
  const doc = ref(put(lib, "same.txt", "text/plain", Buffer.from("第一份")));
  const items = [doc, ...Array.from({ length: count - 1 }, (_, i) => ref(put(lib, `图-${i}.png`, "image/png", png))),
    ref(put(lib, "same.txt", "text/plain", Buffer.from("第二份")))];
  const send = (n: number, files: readonly ImportedFileRef[]) => store.submitMessage({ clientId: `count-${n}`, content: "查看附件", importedFiles: files });
  for (const n of [count - 1, count]) {
    const subset = items.slice(0, n);
    const normalized = lib.normalizeBatch(subset);
    assert(normalized.ok);
    assert.deepEqual(normalized.items, subset);
    assert.deepEqual(send(n, normalized.items).importedFiles, subset);
  }
  assert.throws(() => send(count + 1, items));
  const normalized = lib.normalizeBatch(items);
  assert(normalized.ok);
  assert.equal(normalized.items.length, count);
  assert.equal(normalized.transform?.strategy, "batch_bundle");
  assert.match(normalized.transform?.notice ?? "", /51 个附件合并为 50 个.+总大小从 .+ 变为/);
  assert.equal(normalized.items.filter(item => item.mediaType === "image/png").length, count - 1);
  const zipped = normalized.items.at(-1)!;
  assert.equal(zipped.mediaType, "application/zip");
  assert(zipped.sizeBytes <= limit);
  const unpacked = await unzip(f.testBase, "bundle", lib.readRaw(zipped).bytes);
  const contents = readdirSync(unpacked).map(name => readFileSync(join(unpacked, name), "utf8")).sort();
  assert.deepEqual(contents, ["第一份", "第二份"]);
  const message = send(count + 1, normalized.items);
  assert.deepEqual(store.getMessage(message.id).importedFiles, normalized.items);
  for (const n of [limit - 1, limit])
    assert.equal(send(n, [{ ...doc, sizeBytes: n }]).importedFiles?.[0]?.sizeBytes, n);
  assert.throws(() => send(limit + 1, [{ ...doc, sizeBytes: limit + 1 }]));
});

test("51 份无法两两装进同一包时不丢附件或生成残缺合并包", () => {
  const bytes = randomBytes(Math.floor(limit * 0.9));
  const digest = hash(bytes);
  const refs = Array.from({ length: count + 1 }, (_, i) => ({ id: i.toString(16).padStart(32, "0"), name: `数据-${i}.bin`,
    sizeBytes: bytes.length, mediaType: "application/octet-stream", sha256: digest }));
  const result = normalizeAttachmentBatch(refs, () => bytes, () => assert.fail("should not persist partial bundles"));
  assert(!result.ok);
  assert.equal(result.originalCount, count + 1);
  assert.equal(result.originalBytes, bytes.length * refs.length);
  assert.match(result.message, /51 个附件.+每条最多 50 个、每个最多 50 兆字节.+分几条消息/);
});

test("已验证的 RPC 支持超过普通请求体上限的分块；提交后清理，失败也清理", async t => {
  const f = fixture(t);
  const host = await startHost(f);
  // Close the service before removing the test fixture.
  try {
    const call = commandClient(host.bootstrap);
    const staging = join(f.root, "imports", ".uploads");
    const bytes = Buffer.alloc(limit + 1, 0x61);
    const overRaw = ok(await call({ kind: "import.upload.begin", name: "超出暂存.bin", mediaType: "application/octet-stream", totalBytes: rawLimit + 1 }));
    assert(!overRaw.ok);
    assert.match(overRaw.message, /50 兆字节.+分批发送/);
    const start = ok(await call({ kind: "import.upload.begin", name: "large-notes.txt", mediaType: "text/plain", totalBytes: bytes.length }));
    assert(start.ok);
    assert.equal(start.chunkBytes, chunk);
    let offset = 0;
    while (offset < bytes.length) {
      const block = bytes.subarray(offset, offset + start.chunkBytes);
      const result: ImportUploadChunkReply = ok(await call({ kind: "import.upload.chunk", uploadId: start.uploadId, offsetBytes: offset, dataBase64: block.toString("base64") }));
      offset += block.length;
      assert.equal(result.receivedBytes, offset);
    }
    assert.equal(ok(await call({ kind: "import.list" })).length, 0);
    const file = expectFile(ok(await call({ kind: "import.upload.commit", uploadId: start.uploadId })));
    assert.equal(file.transform?.originalBytes, bytes.length);
    assert.deepEqual(readdirSync(staging), []);
    assert.equal(ok(await call({ kind: "import.read", id: file.id })).transform, undefined);
    const record = JSON.parse(readFileSync(join(f.root, "imports", file.id + ".json"), "utf8"));
    assert.equal(Object.keys(record.file).length, 7);
    const result = ok(await call({ kind: "import.read_chunk", id: file.id }));
    assert(result.done);
    const dest = await unzip(f.testBase, "upload", Buffer.from(result.dataBase64, "base64"));
    assert.equal(hash(readFileSync(join(dest, "large-notes.txt"))), hash(bytes));
    const exact = bytes.subarray(0, limit);
    const large = ok(await call({ kind: "import.put", name: "full.png", mediaType: "image/png", encoding: "base64", data: exact.toString("base64") }));
    assert.equal(large.sizeBytes, limit);
    assert.equal(ok(await call({ kind: "import.read", id: large.id })).imageDataUrl, undefined);
    const h = createHash("sha256");
    for (let offsetBytes = 0;;) {
      const part: ImportedFileChunk = ok(await call({ kind: "import.read_chunk", id: large.id, offsetBytes }));
      h.update(Buffer.from(part.dataBase64, "base64"));
      if (part.done) break;
      offsetBytes = part.nextOffsetBytes;
    }
    assert.equal(h.digest("hex"), hash(exact));
    const same = ok(await call({ kind: "import.batch_normalize", items: [file, large] }));
    assert(same.ok);
    assert.deepEqual(same.items, [ref(file), ref(large)]);
    const abandoned = join(staging, "e".repeat(32) + ".part");
    writeFileSync(abandoned, "abandoned", { mode: 0o600 });
    utimesSync(abandoned, new Date(0), new Date(0));
    for (const kind of ["bad-offset", "incomplete"] as const) {
      const next = ok(await call({ kind: "import.upload.begin", name: "短.txt", mediaType: "text/plain", totalBytes: 4 }));
      assert(next.ok);
      const bad = kind === "bad-offset" ? await call({ kind: "import.upload.chunk", uploadId: next.uploadId, offsetBytes: 1, dataBase64: "YQ==" })
        : await call({ kind: "import.upload.commit", uploadId: next.uploadId, autoTransform: false });
      assert(!bad.ok);
      assert.match(bad.detail ?? "", /重新选择文件/);
      assert.deepEqual(readdirSync(staging), []);
    }
  } finally { await host.close(); }
});
