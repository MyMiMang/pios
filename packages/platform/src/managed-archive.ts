import { createReadStream, createWriteStream } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { assertCleanSyntax, verifyChain } from "./hard-guard/index.ts";
import { privateDirectory } from "./root.ts";

const block = 512;
const maxExpanded = 768 * 1024 * 1024;
type FilePart = { path: string; offset: number; size: number; executable: boolean };
function valid(condition: unknown): asserts condition {
  if (!condition) throw new Error("unsafe_archive");
}

/** Never delegate path interpretation to an extractor. Only deterministic, portable names are accepted. */
export function assetPath(value: string, bundle = false) {
  valid(typeof value === "string" && value.length > 0 && value.length <= 640 && !value.startsWith("/"));
  assertCleanSyntax(value, true);
  const parts = value.split("/");
  const segment = bundle ? /^[a-zA-Z0-9_+.@-][a-zA-Z0-9_+.@ -]{0,190}$/ : /^[a-zA-Z0-9_+.@-]{1,191}$/;
  valid(parts.length <= 24 && parts.every(s => segment.test(s)
    && !s.endsWith(".") && s !== ".git" && s !== ".env"));
  return value;
}

async function read(file: FileHandle, at: number, size: number) {
  const buf = Buffer.alloc(size);
  let i = 0;
  while (i < size) {
    const { bytesRead } = await file.read(buf, i, size - i, at + i);
    valid(bytesRead > 0);
    i += bytesRead;
  }
  return buf;
}
function str(buffer: Buffer, start = 0, length = buffer.length) {
  const bytes = buffer.subarray(start, start + length);
  const n = bytes.indexOf(0);
  valid(n === -1 || !bytes.subarray(n).some(Boolean));
  return new TextDecoder("utf-8", { fatal: true }).decode(n < 0 ? bytes : bytes.subarray(0, n));
}
function octal(header: Buffer, at: number, size: number) {
  const n = header.subarray(at, at + size).toString("latin1").replace(/[\0 ]+$/, "").trimStart();
  valid(/^[0-7]+$/.test(n));
  return Number.parseInt(n, 8);
}
function clean(raw: string, directory: boolean, bundle: boolean) {
  const s = raw.replace(/^(?:\.\/)+/, "");
  if (directory && (s === "." || !s)) return "";
  return assetPath(directory ? s.replace(/\/$/, "") : s, bundle);
}
function pax(buffer: Buffer, bundle: boolean) {
  let path: string | undefined;
  for (let i = 0; i < buffer.length;) {
    const space = buffer.indexOf(32, i);
    valid(space > i && space - i <= 6);
    const digits = buffer.subarray(i, space).toString("latin1");
    valid(/^[1-9][0-9]*$/.test(digits));
    const size = Number(digits);
    const next = i + size;
    valid(Number.isSafeInteger(size) && next > space + 2 && next <= buffer.length && buffer[next - 1] === 10);
    const record = buffer.subarray(space + 1, next - 1);
    const divider = record.indexOf(61);
    valid(divider > 0 && divider < 256 && !record.subarray(0, divider).includes(0));
    const key = str(record, 0, divider);
    // Apple bsdtar may annotate signed bundles. Only path changes the extraction plan;
    // never restore xattrs, links, file flags or permissions from PAX.
    const metadata = bundle && (["LIBARCHIVE.creationtime", "SCHILY.dev", "SCHILY.ino", "SCHILY.nlink",
      "SCHILY.fflags", "hdrcharset"].includes(key) || /^(LIBARCHIVE|SCHILY)\.xattr\.com\.apple\.[\w.-]+$/.test(key));
    if (metadata) { i = next; continue; } // xattr values can be binary. Never interpret/restore them.
    valid(["path", "mtime", "atime", "ctime", "uid", "gid", "uname", "gname"].includes(key));
    valid(!record.includes(0));
    const value = str(record, divider + 1);
    if (key === "path") {
      valid(path === undefined);
      path = clean(value, bundle && value.endsWith("/"), bundle);
      valid(path);
    }
    i = next;
  }
  return path;
}

/** Complete first pass, including entries after the executable, duplicate paths, and end-of-archive padding. */
async function inspect(file: FileHandle, entry: string, signal: AbortSignal, bundle: boolean) {
  const { size: length } = await file.stat();
  valid(length <= maxExpanded && length % block === 0);
  const files: FilePart[] = [];
  const nodes = new Map<string, "file" | "dir">();
  const seen = new Set<string>();
  let nextName: string | undefined;
  let extended = false, count = 0;
  for (let pos = 0; pos < length;) {
    signal.throwIfAborted();
    valid(++count <= 4096);
    const header = await read(file, pos, block);
    if (!header.some(Boolean)) {
      valid(!extended && length - pos >= 2 * block && files.some(part => part.path === entry && part.size > 0));
      for (let i = pos + block; i < length; i += 65536) {
        signal.throwIfAborted();
        valid(!(await read(file, i, Math.min(65536, length - i))).some(Boolean));
      }
      return files;
    }
    const checksum = octal(header, 148, 8);
    header.fill(32, 148, 156);
    valid(checksum === header.reduce((n, b) => n + b, 0));
    const size = octal(header, 124, 12), mode = octal(header, 100, 8);
    const offset = pos + block;
    pos = offset + Math.ceil(size / block) * block;
    valid(pos <= length && !str(header, 157, 100));
    const type = header[156]!;
    const prefix = header.subarray(257, 263).toString("latin1") === "ustar\0" ? str(header, 345, 155) : "";
    const raw = (prefix ? prefix + "/" : "") + str(header, 0, 100);
    // GNU/PAX may truncate an already checked extended name at byte 100, even mid-extension.
    // Only that exact prefix is redundant; unrelated fallback names still require full validation.
    const name = !prefix && raw.length === 100 && nextName?.startsWith(raw)
      ? nextName : clean(raw, type === 53, bundle);
    if (type === 76 || type === 120) { // GNU long name or limited per-file PAX metadata, never a link.
      valid(!extended && size > 0 && size <= 16_384);
      const data = await read(file, offset, size);
      nextName = type === 76 ? clean(str(data), false, bundle) : pax(data, bundle);
      extended = true;
      continue;
    }
    valid(type === 0 || type === 48 || (type === 53 && size === 0));
    const path = nextName ?? name;
    extended = false;
    nextName = undefined;
    if (!path) continue;
    const key = path.toLowerCase();
    valid(!seen.has(key));
    seen.add(key);
    const parts = key.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join("/");
      valid(nodes.get(parent) !== "file");
      nodes.set(parent, "dir");
    }
    valid(!nodes.has(key) || type === 53 && nodes.get(key) === "dir");
    nodes.set(key, type === 53 ? "dir" : "file");
    if (type !== 53) files.push({ path, size, offset, executable: !!(mode & 0o111) });
  }
  throw new Error("unsafe_archive");
}

/** Inflate into a bounded private spool; no archive-derived directory or file exists until inspection succeeds. */
export async function unpack(source: string, spool: string, dest: string, entry: string, signal: AbortSignal, bundle = false) {
  const sink = createWriteStream(spool, { flags: "wx", mode: 0o600 });
  let bytes = 0;
  await pipeline(createReadStream(source), createGunzip(), async function* (input) {
    for await (const chunk of input) {
      valid(Buffer.isBuffer(chunk) && (bytes += chunk.length) <= maxExpanded);
      yield chunk;
    }
  }, sink, { signal });
  verifyChain(spool);
  const file = await open(spool, "r");
  try {
    const files = await inspect(file, entry, signal, bundle);
    const buffer = Buffer.allocUnsafe(256 * 1024);
    for (const part of files) {
      signal.throwIfAborted();
      const parts = part.path.split("/");
      const filename = parts.pop()!;
      const parent = join(dest, ...parts);
      privateDirectory(parent);
      const output = join(parent, filename);
      verifyChain(output);
      const target = await open(output, "wx", part.executable ? 0o700 : 0o600);
      try {
        for (let i = 0; i < part.size;) {
          signal.throwIfAborted();
          const n = Math.min(buffer.length, part.size - i);
          const { bytesRead } = await file.read(buffer, 0, n, part.offset + i);
          valid(bytesRead > 0);
          await target.writeFile(buffer.subarray(0, bytesRead));
          i += bytesRead;
        }
        await target.sync();
      } finally { await target.close(); }
    }
  } finally { await file.close(); }
}
