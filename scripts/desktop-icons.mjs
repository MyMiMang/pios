import { crc32, deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyChain } from "../packages/platform/src/hard-guard/index.ts";

// Deterministic 128 px RGBA development icon. No platform imaging tool or network needed.
function u32(n) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(n);
  return bytes;
}
function chunk(name, data) {
  const block = Buffer.concat([Buffer.from(name), data]);
  return Buffer.concat([u32(data.length), block, u32(crc32(block))]);
}
function png() {
  const size = 128;
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const end = Math.max(0, Math.abs(x - 63.5) - 36) ** 2 + Math.max(0, Math.abs(y - 63.5) - 36) ** 2;
      if (end > 27 ** 2) continue;
      const bar = y >= 33 && y <= 47 && x >= 25 && x <= 102;
      const legs = y > 47 && y < 96 && ((x >= 40 && x < 54) || (x >= 75 && x < 89));
      const offset = y * (size * 4 + 1) + 1 + x * 4;
      rows.set(bar || legs ? [242, 250, 239, 255] : [0, 104, 91, 255], offset);
    }
  }
  const header = Buffer.concat([u32(size), u32(size), Buffer.from([8, 6, 0, 0, 0])]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
export function createIcons(dir) {
  verifyChain(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const image = png();
  const ico = Buffer.alloc(22);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(1, 4);
  ico[6] = ico[7] = 128;
  ico.writeUInt16LE(1, 10);
  ico.writeUInt16LE(32, 12);
  ico.writeUInt32LE(image.length, 14);
  ico.writeUInt32LE(22, 18);
  const icns = Buffer.concat([Buffer.from("icns"), u32(image.length + 16), Buffer.from("ic07"), u32(image.length + 8), image]);
  for (const [name, data] of [["icon.png", image], ["icon.ico", Buffer.concat([ico, image])], ["icon.icns", icns]]) {
    const path = join(dir, name);
    verifyChain(path);
    writeFileSync(path, data);
  }
}
