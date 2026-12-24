import { randomBytes } from "node:crypto";
import { closeSync, constants as flags, fstatSync, openSync, unlinkSync, writeSync, type Stats } from "node:fs";
import { join } from "node:path";
import {
  ATTACHMENT_CHUNK_BYTES, ATTACHMENT_MAX_RAW_UPLOAD_BYTES, type ImportUploadBeginReply,
  type ImportUploadChunkReply, type ImportUploadCommitReply,
} from "../../contracts/src/index.ts";
import { oversizedAttachment, type AttachmentBytes } from "./attachment-transform.ts";
import { entry, verifyChain } from "./hard-guard/index.ts";
import { checkOwner } from "./ownership.ts";

const expiryMs = 10 * 60_000;
const maximumPendingUploads = 4;
export const importKey = /^[a-f0-9]{32}$/;
export const sameFile = (a: Stats, b: Stats | undefined) => b?.dev === a.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;

type Pending = { name: string; mediaType: string; total: number; received: number; location: () => string;
  stat: Stats; timer?: ReturnType<typeof setTimeout> };

type Options = {
  stage: () => () => string;
  names: (dir: string) => readonly string[];
  validateName: (name: string, mediaType: string) => void;
  read: (location: () => string, limit: number, expected: Stats) => Buffer;
  store: (input: AttachmentBytes, autoTransform: boolean) => ImportUploadCommitReply;
  badRequest: (message: string) => never;
  notFound: (message: string) => never;
};

/** Bytes stay on disk until a complete staged upload is committed; no partial library records. */
export function createImportUpload(options: Options) {
  const staged = new Map<string, Pending>();
  function clean(id: string, row: Pending) {
    clearTimeout(row.timer);
    staged.delete(id);
    const path = row.location();
    verifyChain(path);
    const stat = entry(path);
    if (!sameFile(row.stat, stat)) return;
    unlinkSync(path);
  }
  function expire(id: string, row: Pending) {
    row.timer = setTimeout(() => {
      try { clean(id, row); } catch { /* Never unlink a replaced or unverified path. */ }
    }, expiryMs).unref();
  }
  function current(id: string) {
    if (typeof id !== "string" || !importKey.test(id)) return options.badRequest("这个上传请求不正确，请重新选择文件。");
    return staged.get(id) ?? options.notFound("这次上传已失效，请重新选择文件。");
  }
  function sweep(folder: () => string) {
    const dir = folder();
    for (const name of options.names(dir)) {
      if (!/^[a-f0-9]{32}\.part$/.test(name) || staged.has(name.slice(0, -5))) continue;
      const path = join(dir, name);
      try {
        verifyChain(path);
        const stat = entry(path);
        if (!stat?.isFile() || Date.now() - stat.mtimeMs < expiryMs) continue;
        checkOwner(path, stat, true);
        if (folder() === dir && sameFile(stat, entry(path))) unlinkSync(path);
      } catch { /* Never remove a replaced or unverified entry. */ }
    }
  }
  function begin(name: string, mediaType: string, totalBytes: number): ImportUploadBeginReply {
    mediaType ||= "application/octet-stream";
    options.validateName(name, mediaType);
    if (!Number.isSafeInteger(totalBytes) || totalBytes < 0) return options.badRequest("没能读到文件大小，请重新选择文件。");
    if (totalBytes > ATTACHMENT_MAX_RAW_UPLOAD_BYTES) return oversizedAttachment(name, totalBytes, ATTACHMENT_MAX_RAW_UPLOAD_BYTES);
    if (staged.size >= maximumPendingUploads) return options.badRequest("还有文件在上传，请等它们传完再试。");
    const id = randomBytes(16).toString("hex"), folder = options.stage();
    if (!staged.size) sweep(folder);
    const location = () => join(folder(), id + ".part");
    const path = location();
    const fd = openSync(path, "wx", 0o600);
    let stat: Stats;
    try { stat = fstatSync(fd); }
    finally { closeSync(fd); }
    const row: Pending = { name, mediaType, total: totalBytes, received: 0, location, stat };
    expire(id, row);
    staged.set(id, row);
    return { ok: true, uploadId: id, chunkBytes: ATTACHMENT_CHUNK_BYTES };
  }
  function append(id: string, offset: number, base64: string): ImportUploadChunkReply {
    const row = current(id);
    try {
      const message = "这次上传没有接上，请重新选择文件再试。";
      if (offset !== row.received || typeof base64 !== "string" || base64.length > Math.ceil(ATTACHMENT_CHUNK_BYTES / 3) * 4)
        return options.badRequest(message);
      const bytes = Buffer.from(base64, "base64");
      if (!bytes.length || bytes.length > ATTACHMENT_CHUNK_BYTES || offset + bytes.length > row.total || bytes.toString("base64") !== base64)
        return options.badRequest(message);
      const path = row.location();
      verifyChain(path);
      const fd = openSync(path, flags.O_WRONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        if (!sameFile(row.stat, stat) || !stat.isFile() || stat.nlink !== 1 || stat.size !== row.received ||
            stat.ctimeMs !== row.stat.ctimeMs || !sameFile(stat, entry(row.location()))) throw new Error("Staged file changed");
        checkOwner(path, stat, true);
        for (let n = 0; n < bytes.length;) {
          const wrote = writeSync(fd, bytes, n, bytes.length - n, offset + n);
          if (!wrote) throw new Error("Short write");
          n += wrote;
        }
        row.stat = fstatSync(fd);
        row.received += bytes.length;
      } finally { closeSync(fd); }
      clearTimeout(row.timer);
      expire(id, row);
      return { uploadId: id, receivedBytes: row.received };
    } catch (error) { clean(id, row); throw error; }
  }
  function commit(id: string, autoTransform = true): ImportUploadCommitReply {
    const row = current(id);
    try {
      if (row.received !== row.total) return options.badRequest("文件还没传完，请重新选择文件再试。");
      const bytes = options.read(row.location, Math.max(row.total, 1), row.stat);
      return options.store({ name: row.name, mediaType: row.mediaType, bytes }, autoTransform);
    } finally { clean(id, row); }
  }
  return { begin, append, commit };
}
