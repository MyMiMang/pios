import {
  closeSync, constants as flags, fstatSync, fsyncSync, mkdirSync, openSync, readSync,
  opendirSync, renameSync, rmSync, unlinkSync, writeFileSync, type Stats,
} from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { ATTACHMENT_MAX_FILE_BYTES, ATTACHMENT_CHUNK_BYTES, ATTACHMENT_LIBRARY_MAX_ITEMS,
  ATTACHMENT_MAX_RAW_UPLOAD_BYTES, PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import type { ErrorCode, ImportedFileRef, ImportedFileSummary, ImportInput, ImportedFileChunk, ImportUploadCommitReply } from "../../contracts/src/index.ts";
import { localAttachmentAdapters, normalizeAttachmentBatch, oversizedAttachment, transformOversizedAttachment, type AttachmentBytes } from "./attachment-transform.ts";
import { createImportUpload, importKey } from "./import-upload.ts";
import { imagePreviewDataUrl, textPreview } from "./preview.ts";
import { assertCleanSyntax, assertNamesAllowed, below, entry, guardPath, verifyChain } from "./hard-guard/index.ts";
import { checkOwner } from "./ownership.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";

const random = () => randomBytes(16).toString("hex");
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const same = (a: Stats, b: Stats | undefined) => b?.dev === a.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;
const ceiling = ATTACHMENT_MAX_FILE_BYTES;
const workspaceCeiling = 8 * 1024 * 1024;
type Resolve = () => string;
function directory(path: string, create = false) {
  verifyChain(path);
  const meta = create ? privateDirectory(path) : entry(path);
  if (!meta?.isDirectory()) throw Error("Not an owned directory");
  checkOwner(path, meta, true);
  return () => {
    verifyChain(path);
    const current = entry(path);
    if (!current?.isDirectory() || !same(meta, current)) throw Error("Replaced directory");
    checkOwner(path, current, true);
    return path;
  };
}

/** Bound iteration before sorting; an overfull or hostile directory cannot grow host memory unboundedly. */
function scan(path: string, maximum = 4096) {
  verifyChain(path);
  const dir = opendirSync(path);
  const names: string[] = [];
  try {
    for (;;) {
      const row = dir.readSync();
      if (!row) return names.sort();
      if (names.length === maximum) throw Error("Directory limit");
      names.push(row.name);
    }
  } finally { dir.closeSync(); }
}

function readBytes(location: Resolve, limit: number, privateMode: boolean, options?: {
  offset?: number; staged?: Stats; verify?: (fd: number, stat: Stats) => void;
}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > (options?.staged ? ATTACHMENT_MAX_RAW_UPLOAD_BYTES : ceiling))
    throw Error("Read limit");
  const path = location();
  verifyChain(path);
  const meta = entry(path);
  if (!meta?.isFile()) throw Error("Not a file");
  checkOwner(path, meta, privateMode);
  const fd = openSync(path, flags.O_RDONLY | (flags.O_NOFOLLOW ?? 0) | (flags.O_NONBLOCK ?? 0));
  try {
    const st = fstatSync(fd);
    if (!same(meta, st) || !st.isFile() || st.nlink !== 1) throw Error("Replaced file");
    if (options?.staged && (!same(st, options.staged) || st.ctimeMs !== options.staged.ctimeMs || st.size !== options.staged.size))
      throw Error("Staged file changed");
    const offset = options?.offset ?? 0;
    if (offset > st.size) throw new ImportError("bad_request", "这个位置已经超出文件大小，请重新打开附件。");
    options?.verify?.(fd, st);
    const bytes = Buffer.alloc(Math.min(st.size - offset, limit));
    let n = 0;
    while (n < bytes.length) {
      const got = readSync(fd, bytes, n, bytes.length - n, offset + n);
      if (!got) throw Error("Short read");
      n += got;
    }
    const current = fstatSync(fd);
    if (!same(st, entry(location())) || current.nlink !== 1 || current.size !== st.size || current.ctimeMs !== st.ctimeMs)
      throw Error("Changed while reading");
    return { bytes, size: st.size, truncated: offset + n < st.size, identity: [st.dev, st.ino, st.ctimeMs].join(":") };
  } finally { closeSync(fd); }
}

function createExclusive(path: string, bytes: Uint8Array) {
  verifyChain(path);
  if (entry(path)) throw Error("Destination exists");
  const fd = openSync(path, "wx", 0o600);
  const st = fstatSync(fd);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    if (!same(st, entry(path)) || fstatSync(fd).nlink !== 1) throw Error("Replaced output");
  } catch (error) {
    if (same(st, entry(path))) unlinkSync(path);
    throw error;
  } finally { closeSync(fd); }
  return st;
}
function replace(location: Resolve, bytes: Uint8Array, check: () => void) {
  const path = location(), tmp = join(dirname(path), "." + random() + ".partial");
  const st = createExclusive(tmp, bytes);
  try {
    check();
    if (!same(st, entry(tmp)) || path !== location()) throw Error("Changed destination");
    renameSync(tmp, path);
  } finally { if (same(st, entry(tmp))) unlinkSync(tmp); }
}

const importMessages: Partial<Record<ErrorCode, string>> = {
  bad_request: "没能处理这个附件，请重新选择文件。", not_found: "这个附件找不到了，请重新添加。",
  denied: "这个文件不能导入，请选择另一份文件。", conflict: "附件和原先选的不一样，请重新添加。",
  integrity_error: "附件副本已损坏或发生变化，请重新添加。",
};
export class ImportError extends Error {
  readonly code: ErrorCode;
  readonly userDetail: string;
  constructor(code: ErrorCode, userDetail?: string) {
    super(code);
    this.code = code;
    this.userDetail = userDetail ?? importMessages[code] ?? "暂时没能处理附件，请稍后再试。";
  }
}
function validName(name: unknown, media: unknown) {
  if (typeof name !== "string" || !name || name !== name.trim() || Buffer.byteLength(name) > 255 ||
    Buffer.from(name).toString() !== name || /[\\/:\p{Cc}\p{Cf}]/u.test(name.normalize("NFKC")) ||
    typeof media !== "string" || media.length > 160 ||
    !/^[a-z0-9][\w.+-]*\/[a-z0-9][\w.+-]*(?:;[ \t]*charset=[\w-]+)?$/i.test(media))
    throw new ImportError("bad_request");
  try { assertCleanSyntax(name, true); assertNamesAllowed(name); }
  catch { throw new ImportError("denied"); }
}
function decodeImport(input: ImportInput) {
  const { name, mediaType, encoding, data } = input;
  validName(name, mediaType);
  if (typeof data !== "string" || (encoding !== "base64" && encoding !== "utf8") ||
    data.length > Math.ceil(ATTACHMENT_MAX_RAW_UPLOAD_BYTES / 3) * 4) throw new ImportError("bad_request");
  const value = Buffer.from(data, encoding);
  if (value.toString(encoding) !== data) throw new ImportError("bad_request");
  return value;
}
function checkedImport<T>(op: () => T) {
  try { return op(); }
  catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError("integrity_error");
  }
}

/** User filenames never become paths. The JSON record is published last, as the commit marker. */
function referenceLibrary(root: Resolve, instance: string) {
  const folder = () => directory(join(root(), "imports"), true);
  const stamp = (file: ImportedFileSummary) => digest(Buffer.from(JSON.stringify([instance, file])));
  function paths(dir: Resolve, id: string) {
    if (typeof id !== "string" || !importKey.test(id)) throw new ImportError("bad_request");
    return { meta: () => join(dir(), id + ".json"), blob: () => join(dir(), id + ".bin") };
  }
  function get(dir: Resolve, id: string) {
    const { meta, blob } = paths(dir, id);
    if (!entry(meta())) throw new ImportError("not_found");
    const record = readBytes(meta, 4096, true);
    if (record.truncated) throw new ImportError("integrity_error");
    const parsed: unknown = JSON.parse(record.bytes.toString());
    if (!parsed || typeof parsed !== "object" || !("file" in parsed) || !("hash" in parsed))
      throw new ImportError("integrity_error");
    const { name, mediaType, sizeBytes, sha256, isText, createdAt } = parsed.file as ImportedFileSummary;
    const file = { id, name, mediaType, sizeBytes, sha256, isText, createdAt };
    verifyChain(blob());
    const stat = entry(blob());
    if (!stat?.isFile() || stat.size !== sizeBytes || sizeBytes > ceiling ||
      !Number.isSafeInteger(createdAt) || createdAt < 0 || typeof isText !== "boolean" ||
      typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) ||
      parsed.hash !== stamp(file) || JSON.stringify(parsed.file) !== JSON.stringify(file))
      throw new ImportError("integrity_error");
    checkOwner(blob(), stat, true);
    validName(name, mediaType);
    return { file, meta, blob, stat, identity: record.identity };
  }
  function ids(dir: Resolve) {
    const names = scan(dir(), ATTACHMENT_LIBRARY_MAX_ITEMS * 2 + 256);
    return names.filter(n => /^[a-f0-9]{32}\.json$/.test(n)).map(n => n.slice(0, -5));
  }
  const staging = () => {
    const dir = folder();
    const stage = directory(join(dir(), ".uploads"), true);
    return () => { root(); dir(); return stage(); };
  };
  const adapters = localAttachmentAdapters(() => staging()());
  function store(input: AttachmentBytes): ImportedFileSummary {
    const { bytes } = input;
    validName(input.name, input.mediaType);
    if (bytes.length > ceiling) throw new ImportError("bad_request");
    const dir = folder();
    if (ids(dir).length >= ATTACHMENT_LIBRARY_MAX_ITEMS) throw new ImportError("conflict", "附件库已满，请先移除不再需要的附件。");
    const id = random(), { name, mediaType } = input, { meta, blob } = paths(dir, id);
    const file = { id, name, mediaType, sizeBytes: bytes.length, sha256: digest(bytes),
      isText: textPreview(mediaType, bytes, 0, name).isText, createdAt: Date.now() };
    const created = createExclusive(blob(), bytes);
    try {
      if (!same(created, entry(blob()))) throw new ImportError("integrity_error");
      replace(meta, Buffer.from(JSON.stringify({ file, hash: stamp(file) })), () => {
        if (entry(meta()) || !same(created, entry(blob()))) throw new ImportError("integrity_error");
      });
    } catch (error) {
      if (same(created, entry(blob()))) unlinkSync(blob());
      throw error;
    }
    return file;
  }
  function storeUpload(input: AttachmentBytes, autoTransform: boolean): ImportUploadCommitReply {
    if (input.bytes.length <= ceiling) return { ok: true, file: store(input) };
    if (!autoTransform) return oversizedAttachment(input.name, input.bytes.length);
    const result = transformOversizedAttachment(input, adapters);
    if (!result.ok) return result;
    return { ok: true, file: { ...store(result.file), transform: result.transform } };
  }
  const upload = createImportUpload({ stage: staging, names: dir => scan(dir, 4096), validateName: validName, store: storeUpload,
    read: (location, limit, staged) => readBytes(location, limit, true, { staged }).bytes,
    badRequest: detail => { throw new ImportError("bad_request", detail); },
    notFound: detail => { throw new ImportError("not_found", detail); },
  });
  function put(input: ImportInput): ImportedFileSummary {
    const file = input.mediaType === "" ? { ...input, mediaType: "application/octet-stream" } : input;
    const result = storeUpload({ ...file, bytes: decodeImport(file) }, input.autoTransform !== false);
    if (!result.ok) throw new ImportError("bad_request", result.message);
    return result.file;
  }
  const verified = new Map<string, { stat: Stats; hash: string }>();
  function verifyBlob(file: ImportedFileRef, fd: number, stat: Stats) {
    const previous = verified.get(file.id);
    if (previous?.hash === file.sha256 && same(stat, previous.stat) && previous.stat.ctimeMs === stat.ctimeMs && previous.stat.size === stat.size) return;
    if (stat.size !== file.sizeBytes) throw new ImportError("integrity_error");
    const hash = createHash("sha256"), block = Buffer.alloc(Math.min(stat.size, ATTACHMENT_CHUNK_BYTES));
    for (let offset = 0; offset < stat.size;) {
      const n = readSync(fd, block, 0, Math.min(block.length, stat.size - offset), offset);
      if (!n) throw new ImportError("integrity_error");
      hash.update(block.subarray(0, n));
      offset += n;
    }
    if (hash.digest("hex") !== file.sha256 || fstatSync(fd).ctimeMs !== stat.ctimeMs) throw new ImportError("integrity_error");
    if (verified.size >= ATTACHMENT_LIBRARY_MAX_ITEMS) verified.clear();
    verified.set(file.id, { stat, hash: file.sha256 });
  }
  function readChunk(id: string, offsetBytes = 0, maxBytes = ATTACHMENT_CHUNK_BYTES): ImportedFileChunk {
    if (!Number.isSafeInteger(offsetBytes) || offsetBytes < 0 || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > ATTACHMENT_CHUNK_BYTES)
      throw new ImportError("bad_request", "没能读取这段附件，请重新打开附件。");
    const { file, blob } = get(folder(), id);
    const { bytes, truncated } = readBytes(blob, maxBytes, true, { offset: offsetBytes, verify: (fd, stat) => verifyBlob(file, fd, stat) });
    return { id, offsetBytes, nextOffsetBytes: offsetBytes + bytes.length, sizeBytes: file.sizeBytes, dataBase64: bytes.toString("base64"), done: !truncated };
  }
  function read(id: string, limit?: number) {
    const { file, blob } = get(folder(), id);
    const { bytes, truncated } = readBytes(blob, ceiling, true);
    if (truncated || bytes.length !== file.sizeBytes || digest(bytes) !== file.sha256)
      throw new ImportError("integrity_error");
    const preview = textPreview(file.mediaType, bytes, limit, file.name);
    if (preview.isText !== file.isText) throw new ImportError("integrity_error");
    const imageDataUrl = imagePreviewDataUrl(file.mediaType, bytes);
    return { ...file, ...preview, ...(imageDataUrl ? { imageDataUrl } : {}) };
  }
  const refOf = ({ id, name, mediaType, sizeBytes, sha256 }: ImportedFileRef) => ({ id, name, mediaType, sizeBytes, sha256 });
  function matching(input: ImportedFileRef) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new ImportError("bad_request");
    const row = get(folder(), input.id);
    const { file } = row;
    if (input.name !== file.name || input.mediaType !== file.mediaType ||
      input.sizeBytes !== file.sizeBytes || input.sha256 !== file.sha256)
      throw new ImportError("conflict");
    return row;
  }
  function readRaw(input: ImportedFileRef) {
    const { file, blob } = matching(input);
    const { bytes, truncated } = readBytes(blob, ceiling, true);
    if (truncated || bytes.length !== file.sizeBytes || digest(bytes) !== file.sha256)
      throw new ImportError("integrity_error");
    return { ref: refOf(file), bytes, mediaType: file.mediaType };
  }
  function reference(input: ImportedFileRef, limit = 0) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(k => !["id", "name", "mediaType", "sizeBytes", "sha256", "isText", "createdAt", "transform"].includes(k)))
      throw new ImportError("bad_request");
    const { file: summary, blob } = matching(input);
    const file = limit === 0 ? (() => {
      readBytes(blob, 1, true, { offset: summary.sizeBytes, verify: (fd, stat) => verifyBlob(summary, fd, stat) });
      return { ...summary, content: summary.isText ? "" : null, truncated: summary.isText && summary.sizeBytes > 0 };
    })() : read(input.id, limit);
    const { id, name, mediaType, sizeBytes, sha256 } = file;
    if (input.name !== name || input.mediaType !== mediaType || input.sizeBytes !== sizeBytes || input.sha256 !== sha256 ||
      ("isText" in input && input.isText !== file.isText) || ("createdAt" in input && input.createdAt !== file.createdAt))
      throw new ImportError("conflict");
    return { ref: { id, name, mediaType, sizeBytes, sha256 }, file };
  }
  function normalizeBatch(items: readonly ImportedFileRef[]) {
    if (!Array.isArray(items) || items.length > ATTACHMENT_LIBRARY_MAX_ITEMS)
      throw new ImportError("bad_request", "这次选的文件太多，请分批发送。");
    const canonical = items.map(item => refOf(matching(item).file));
    if (new Set(canonical.map(item => item.id)).size !== canonical.length)
      throw new ImportError("bad_request", "同一个附件选了不止一次，请去掉重复的附件再发送。");
    const stored: ImportedFileSummary[] = [];
    try {
      return normalizeAttachmentBatch(canonical, ref => readRaw(ref).bytes, input => {
        const file = store(input);
        stored.push(file);
        return refOf(file);
      });
    } catch (error) {
      for (const file of stored) remove(file.id);
      throw error;
    }
  }
  function remove(id: string) {
    const { meta, blob, stat, identity } = get(folder(), id);
    if (identity !== readBytes(meta, 4096, true).identity || !same(stat, entry(blob())))
      throw new ImportError("integrity_error");
    unlinkSync(meta());
    verified.delete(id);
    if (!same(stat, entry(blob()))) throw new ImportError("integrity_error");
    unlinkSync(blob());
    return { id, removed: true } as const;
  }
  return Object.freeze({
    list: () => checkedImport(() => {
      const dir = folder();
      return ids(dir).map(id => get(dir, id).file).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
    }),
    put: (input: ImportInput) => checkedImport(() => put(input)),
    read: (id: string) => checkedImport(() => read(id)),
    readChunk: (id: string, offsetBytes?: number, maxBytes?: number) => checkedImport(() => readChunk(id, offsetBytes, maxBytes)),
    beginUpload: (name: string, mediaType: string, totalBytes: number) => checkedImport(() => upload.begin(name, mediaType, totalBytes)),
    appendUploadChunk: (id: string, offsetBytes: number, dataBase64: string) => checkedImport(() => upload.append(id, offsetBytes, dataBase64)),
    commitUpload: (id: string, autoTransform?: boolean) => checkedImport(() => upload.commit(id, autoTransform)),
    normalizeBatch: (items: readonly ImportedFileRef[]) => checkedImport(() => normalizeBatch(items)),
    readRaw: (input: ImportedFileRef) => checkedImport(() => readRaw(input)),
    reference: (input: ImportedFileRef, limit?: number) => checkedImport(() => reference(input, limit)),
    remove: (id: string) => checkedImport(() => remove(id)),
  });
}

/** A host-selected file is an exact capability, never a directory search or a model-supplied path. */
export type SelectedFile = Readonly<{
  directory: string; name: string; mode: "import" | "export";
}>;

export function toolFiles(writer: Writer) {
  const root = () => { assertWriter(writer); return writer.root; };
  function records(category: "skills" | "extensions") {
    const dir = join(root(), category);
    verifyChain(dir);
    if (!entry(dir)) return [];
    const names = scan(directory(dir)());
    if (names.length > 4096 || names.some(k => !/^[a-z][a-z0-9-]{0,47}\.json$/.test(k))) throw Error("Invalid registry");
    return names.map(k => k.slice(0, -5)).sort();
  }
  function registry(category: "skills" | "extensions", key: string) {
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(key)) throw Error("Invalid key");
    const folder = directory(join(root(), category), true);
    function path() { root(); return join(folder(), key + ".json"); }
    function load(): unknown {
      if (!entry(path())) return null;
      const { bytes, truncated } = readBytes(path, 2_097_152, true);
      if (truncated) throw Error("Oversized registry");
      return JSON.parse(bytes.toString());
    }
    return {
      load,
      remove() {
        if (category !== "extensions") throw Error("Immutable registry");
        const original = readBytes(path, 2_097_152, true);
        if (original.identity !== readBytes(path, 2_097_152, true).identity) throw Error("Registry changed");
        unlinkSync(path());
      },
      save(value: unknown, immutable = false) {
        const bytes = Buffer.from(JSON.stringify(value));
        if (bytes.length > 2_097_152) throw Error("Oversized registry");
        const file = path();
        if (immutable || !entry(file)) createExclusive(file, bytes);
        else {
          const original = readBytes(path, 2_097_152, true);
          replace(path, bytes, () => {
            if (readBytes(path, 2_097_152, true).identity !== original.identity) throw Error("Registry changed");
          });
        }
      },
    };
  }

  function bind(session: string, cwd: string) {
    const hash = createHash("sha256").update(JSON.stringify([product.productId, writer.info.instanceId, session])).digest("hex");
    const home = join(root(), "attempts", hash);
    if (cwd !== join(home, "work")) throw Error("Foreign attempt");
    const anchor = directory(home), work = directory(cwd), temp = directory(join(home, "tmp"));
    const check = () => { root(); anchor(); work(); temp(); };
    function local(name: string) {
      if (isAbsolute(name) || !name || name.length > 1024 || /[:\\]|\/\/|\/$/.test(name)) throw Error("Relative path required");
      assertCleanSyntax(name, true);
      assertNamesAllowed(name);
      const path = resolve(cwd, name);
      if (!below(cwd, path)) throw Error("Outside attempt");
      check();
      verifyChain(path);
      return path;
    }
    function file(location: Resolve, external: boolean) {
      const read = (limit: number) => readBytes(location, limit, false);
      function stamp() {
        const path = location(), st = entry(path);
        if (!st) return null;
        if (!st.isFile() || st.size > workspaceCeiling) throw Error("Invalid original");
        checkOwner(path, st, false);
        // External content is never read to prepare the card. Bind the selected file identity instead.
        const identity = digest(Buffer.from([st.dev, st.ino, st.ctimeMs, st.size].join(":")));
        return { identity, hash: external ? identity : digest(read(workspaceCeiling).bytes) };
      }
      function plan(bytes: Uint8Array) {
        if (bytes.length > 1_048_576) throw Error("Oversized write");
        const path = location(), was = stamp(), parent = dirname(path);
        const dir = entry(parent);
        if (!dir?.isDirectory()) throw Error("Missing parent");
        const validate = () => {
          const current = stamp();
          if (!same(dir, entry(parent)) || was?.identity !== current?.identity || was?.hash !== current?.hash)
            throw Error("Stale authorization");
        };
        const fingerprint = digest(bytes);
        return {
          oldHash: was?.hash ?? null, hash: fingerprint, validate,
          commit() {
            validate();
            let backup: string | null = null;
            if (!was) createExclusive(location(), bytes);
            else {
              const versions = directory(join(anchor(), "originals"), true);
              backup = random();
              const copy = read(workspaceCeiling);
              if (copy.truncated || (!external && digest(copy.bytes) !== was.hash)) throw Error("Stale original");
              createExclusive(join(versions(), backup), copy.bytes);
              replace(location, bytes, validate);
            }
            return { hash: fingerprint, size: bytes.length, backup };
          },
        };
      }
      return { read, plan, external };
    }
    function selected(grant: SelectedFile) {
      const testBase = writerFixtureBase(writer);
      if (Object.keys(grant).some(k => !["directory", "name", "mode"].includes(k))) throw Error("Unknown selection field");
      if (!grant.name || basename(grant.name) !== grant.name || grant.name.includes(":")) throw Error("Invalid selection");
      const resolveGrant = () => {
        check();
        return guardPath(grant.name, { workspace: grant.directory, protectedRoots: [writer.root],
          ...(testBase ? { testBase } : {}) });
      };
      const first = resolveGrant(), original = entry(first);
      if ((!original && grant.mode === "import") || (original && !original.isFile())) throw Error("Invalid user file");
      const parent = entry(grant.directory)!;
      checkOwner(grant.directory, parent, false);
      const selected = file(() => {
        const path = resolveGrant();
        if (path !== first || !same(parent, entry(grant.directory))) throw Error("Selection replaced");
        return path;
      }, true);
      return { ...selected, check() {
        const current = entry(resolveGrant());
        checkOwner(grant.directory, entry(grant.directory)!, false);
        if (!same(parent, entry(grant.directory)) || (original
          ? !same(original, current) || current?.ctimeMs !== original.ctimeMs : !!current)) throw Error("Selection changed");
      } };
    }
    function list(name?: string) {
      check();
      const path = name === undefined ? work() : local(name);
      if (!entry(path)?.isDirectory()) throw Error("Not a directory");
      const entries: { name: string; kind: "file" | "directory"; size: number }[] = [];
      for (const child of scan(path)) {
        const key = relative(cwd, join(path, child)).split("\\").join("/");
        try {
          const st = entry(local(key));
          if (!st?.isFile() && !st?.isDirectory()) continue;
          if (entries.length >= 256) return { entries, truncated: true };
          entries.push({ name: child, kind: st.isFile() ? "file" : "directory", size: st.isFile() ? st.size : 0 });
        } catch { /* Do not enumerate protected entries, links, devices or non-canonical names. */ }
      }
      return { entries, truncated: false };
    }
    function verifyMounts() {
      check();
      let count = 0;
      function visit(path: string, depth: number) {
        if (depth > 24) throw Error("Deep mount");
        for (const item of scan(path, 4096 - count)) {
          if (++count > 4096) throw Error("Large mount");
          const dest = join(path, item);
          const key = relative(cwd, dest);
          assertCleanSyntax(key, true);
          assertNamesAllowed(key);
          const st = entry(dest);
          if (!st || (!st.isFile() && !st.isDirectory())) throw Error("Unsupported mount");
          checkOwner(dest, st, false);
          if (st.isDirectory()) visit(dest, depth + 1);
        }
      }
      visit(work(), 0);
    }
    /** Never mount the CLI's tmp itself. The child sees one new directory for this invocation only. */
    function scratch() {
      verifyMounts();
      const name = product.sandboxPrefix + random();
      const path = join(temp(), name);
      const validate = () => {
        check();
        if (entry(path)) throw Error("Duplicate sandbox");
      };
      return {
        name, work: work(), tmp: path, validate,
        create() {
          validate();
          mkdirSync(path, { mode: 0o700 });
          const owned = directory(path);
          return () => { root(); anchor(); temp(); rmSync(owned(), { recursive: true, force: false }); };
        },
      };
    }
    function originals() {
      verifyMounts();
      const items: { name: string; bytes: Buffer; hash: string }[] = [];
      let total = 0;
      function visit(path: string) {
        for (const name of scan(path)) {
          const dest = join(path, name);
          if (entry(dest)?.isDirectory()) visit(dest);
          else {
            const key = relative(cwd, dest).split("\\").join("/");
            const data = readBytes(() => local(key), workspaceCeiling, false);
            if (data.truncated || (total += data.size) > 16_777_216) throw Error("Cannot guarantee backup");
            items.push({ name: key, bytes: data.bytes, hash: digest(data.bytes) });
          }
        }
      }
      visit(work());
      return { items, hash: digest(Buffer.from(JSON.stringify(items.map(x => [x.name, x.hash])))) };
    }
    function mountDigest() { return originals().hash; }
    function snapshotMount(expected: string) {
      const { items, hash } = originals();
      if (expected !== hash) throw Error("Changed before execution");
      if (!items.length) return;
      const dest = directory(join(anchor(), "originals", random()), true);
      items.forEach((v, i) => createExclusive(join(dest(), String(i)), v.bytes));
      createExclusive(join(dest(), "index.json"), Buffer.from(JSON.stringify(items.map(x => [x.name, x.hash]))));
    }
    function browserProfile() {
      check();
      const path = join(anchor(), "browser");
      if (entry(path)) throw Error("Browser profile already exists");
      mkdirSync(path, { mode: 0o700 });
      const owned = directory(path);
      return { path: owned(), close() { root(); anchor(); rmSync(owned(), { recursive: true, force: false }); } };
    }
    return Object.freeze({ check, file: (key: string) => file(() => local(key), false), selected, list, scratch, verifyMounts, mountDigest, snapshotMount, browserProfile });
  }
  const imports = referenceLibrary(root, writer.info.instanceId);
  return Object.freeze({ instanceId: writer.info.instanceId, registry, records, bind, imports });
}
export type ToolFiles = ReturnType<typeof toolFiles>;
export type AttemptPaths = ReturnType<ToolFiles["bind"]>;
