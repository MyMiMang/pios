import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { verifyChain } from "./hard-guard/index.ts";
import { assetPath } from "./managed-archive.ts";
import { privateDirectory } from "./root.ts";

const limit = 384 * 1024 * 1024;
function valid(value: unknown): asserts value {
  if (!value) throw Error("unsafe_archive");
}

// Only the plain, single-disk ZIP subset used by Compress-Archive. No ZIP64,
// alternate names, Unix link records, encryption, reparse points or shell extraction.
export async function unpackZip(file: string, dest: string, entry: string | ((path: string) => boolean), signal: AbortSignal) {
  verifyChain(file);
  const b = await readFile(file, { signal });
  const u16 = (i: number) => b.readUInt16LE(i), u32 = (i: number) => b.readUInt32LE(i);
  // Ignore only standard NTFS timestamps for literal entries. Info-ZIP time and UID/GID
  // records remain limited to model bundles. Never apply metadata or accept alternate names.
  function metadata(at: number, length: number) {
    if (!length) return;
    valid(at + length <= b.length);
    const seen = new Set<number>();
    for (const stop = at + length; at < stop;) {
      valid(at + 4 <= stop);
      const tag = u16(at), n = u16(at + 2);
      at += 4;
      valid(at + n <= stop && !seen.has(tag));
      seen.add(tag);
      if (tag === 0x000a) valid(n === 32 && u32(at) === 0 && u16(at + 4) === 1 && u16(at + 6) === 24);
      else if (tag === 0x5455) valid(typeof entry === "function" && [5, 9, 13].includes(n) && !(b[at]! & ~7));
      else {
        valid(typeof entry === "function" && tag === 0x7875 && n >= 5 && n <= 19 && b[at] === 1);
        const uid = b[at + 1]!, gid = b[at + 2 + uid]!;
        valid(uid > 0 && uid <= 8 && gid > 0 && gid <= 8 && n === uid + gid + 3);
      }
      at += n;
    }
  }
  const end = b.length - 22;
  valid(end > 0 && b.length <= limit && u32(end) === 0x06054b50 && !u32(end + 4) && !u16(end + 20));
  const count = u16(end + 10), start = u32(end + 16);
  valid(count && count <= 4096 && count === u16(end + 8) && start + u32(end + 12) === end);
  const rows: { path: string; data: Buffer; size: number; sum: number; method: number }[] = [];
  const seen = new Set<string>(), dirs = new Set<string>(), files = new Set<string>();
  const offsets: [number, number][] = [];
  let p = start, total = 0;
  for (let i = 0; i < count; i++) {
    valid(p + 46 <= end && u32(p) === 0x02014b50 && !u16(p + 34));
    const flags = u16(p + 8), method = u16(p + 10), sum = u32(p + 16);
    const compressed = u32(p + 20), size = u32(p + 24), n = u16(p + 28);
    const attr = u32(p + 38), local = u32(p + 42);
    valid(!(flags & ~0x80e) && (method === 8 || method === 0 && compressed === size));
    const extra = u16(p + 30);
    valid(!u16(p + 32) && n > 0 && n <= 640 && p + 46 + n + extra <= end);
    metadata(p + 46 + n, extra);
    const raw = b.subarray(p + 46, p + 46 + n);
    const name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
    const dir = name.endsWith("/"), mode = attr >>> 28;
    valid(!(attr & 0x400) && (!mode || mode === (dir ? 4 : 8)) && (!(attr & 16) || dir));
    valid((!dir || !size && !compressed && !sum) && (total += size) <= limit);
    const path = assetPath(dir ? name.slice(0, -1) : name, true), key = path.toLowerCase();
    valid(!seen.has(key) && (dir || !dirs.has(key)));
    seen.add(key);
    const parts = key.split("/");
    while (parts.length > 1) {
      parts.pop();
      const parent = parts.join("/");
      valid(!files.has(parent));
      dirs.add(parent);
    }
    (dir ? dirs : files).add(key);
    valid(local + 30 + n <= start);
    const attrs = u16(local + 28);
    const from = local + 30 + n + attrs, to = from + compressed;
    metadata(local + 30 + n, attrs);
    valid(to <= start && u32(local) === 0x04034b50 && u16(local + 6) === flags && u16(local + 8) === method &&
      u16(local + 26) === n && raw.equals(b.subarray(local + 30, local + 30 + n)));
    const matches = (at: number) => u32(at) === sum && u32(at + 4) === compressed && u32(at + 8) === size;
    let next = to;
    if (flags & 8) {
      valid(matches(local + 14) || !u32(local + 14) && !u32(local + 18) && (!u32(local + 22) || u32(local + 22) === size));
      if (u32(next) === 0x08074b50) next += 4;
      valid(next + 12 <= start && matches(next));
      next += 12;
    } else valid(matches(local + 14));
    offsets.push([local, next]);
    if (!dir) rows.push({ path, data: b.subarray(from, to), size, sum, method });
    p += 46 + n + extra;
  }
  valid(p === end && rows.some(r => r.size && (typeof entry === "string" ? r.path === entry : entry(r.path))));
  let edge = 0;
  for (const [a, z] of offsets.sort(([a], [b]) => a - b)) { valid(a === edge); edge = z; }
  valid(edge === start);
  for (const row of rows) {
    signal.throwIfAborted();
    const bytes = row.method === 0 ? row.data : inflateRawSync(row.data, { maxOutputLength: row.size || 1 });
    valid(bytes.length === row.size && crc32(bytes) === row.sum);
    const parts = row.path.split("/"), leaf = parts.pop()!;
    const parent = join(dest, ...parts);
    privateDirectory(parent);
    const output = join(parent, leaf);
    verifyChain(output);
    await writeFile(output, bytes, { flag: "wx", mode: 0o600, flush: true, signal });
  }
}
