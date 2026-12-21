import { crc32, deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyChain } from "../packages/platform/src/hard-guard/index.ts";

// Deterministic Apple-style macOS squircle icon with the PiOS pixel cat (zero external deps).
const CAT_ROWS = [
  "................",
  "..OO........OO..",
  "..OSO......OSO..",
  ".OSPSOOOOOOSPSO.",
  ".OSPBBSBBSBBPSO.",
  ".OBBBBSBBSBBBBO.",
  ".OBBBBBBBBBBBBO.",
  ".OBBWEBBBBWEBBO.",
  ".OBBEEBBBBEEBBO.",
  ".OBKMMMNNMMMKBO.",
  "..OBMMDMMDMBO...",
  "...OOBMMMMBOO...",
  "....OTTAATTO....",
  "....OTOAAOTO....",
  ".....OOOOOO.....",
  "................",
];
const PALETTE = {
  O: [0x3B, 0x2B, 0x23], B: [0xF6, 0xD4, 0xA7], S: [0xE2, 0x9B, 0x59], P: [0xF7, 0xA8, 0xB8],
  W: [0xFF, 0xFF, 0xFF], E: [0x22, 0x1A, 0x16], K: [0xF5, 0x9E, 0xA8], M: [0xFF, 0xF3, 0xE1],
  N: [0xE8, 0x7A, 0x88], D: [0x6B, 0x4B, 0x3E], T: [0xE2, 0x5A, 0x5A], A: [0xC4, 0x3E, 0x43],
};
const CAT_GRID = CAT_ROWS.flatMap(row => [...row].map(ch => PALETTE[ch] ?? null));
const SHADOW_K = 8, SHADOW_W = 18 * SHADOW_K;

function blur1d(src, dst, rowStride, colStride) {
  for (let a = 0; a < SHADOW_W; a++) {
    const base = a * rowStride;
    for (let b = -2, sum = 0; b < SHADOW_W; b++) {
      if (b + 2 < SHADOW_W) sum += src[base + (b + 2) * colStride];
      if (b - 3 >= 0) sum -= src[base + (b - 3) * colStride];
      if (b >= 0) dst[base + b * colStride] = sum * 0.2;
    }
  }
}
const CAT_SHADOW = (() => {
  const bufA = new Float32Array(SHADOW_W * SHADOW_W), bufB = new Float32Array(SHADOW_W * SHADOW_W);
  for (let i = 0; i < 256; i++) {
    if (!CAT_GRID[i]) continue;
    const gx = ((i & 15) + 1) * SHADOW_K, gy = ((i >> 4) + 1) * SHADOW_K;
    for (let dy = 0; dy < SHADOW_K; dy++) bufA.fill(1, (gy + dy) * SHADOW_W + gx, (gy + dy) * SHADOW_W + gx + SHADOW_K);
  }
  for (let p = 0; p < 3; p++) { blur1d(bufA, bufB, SHADOW_W, 1); blur1d(bufB, bufA, 1, SHADOW_W); }
  return bufA;
})();

function u32(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; }
function chunk(name, data) {
  const block = Buffer.concat([Buffer.from(name), data]);
  return Buffer.concat([u32(data.length), block, u32(crc32(block))]);
}
// Apple macOS rounded-rect squircle SDF (corner radius = 22.5% of tile width = 0.45 * half).
function tileSdf(dx, dy, r) {
  const cr = r * 0.45, b = r - cr, qx = Math.abs(dx) - b, qy = Math.abs(dy) - b;
  return (qx > 0 || qy > 0) ? Math.hypot(qx > 0 ? qx : 0, qy > 0 ? qy : 0) - cr : Math.max(qx, qy) - cr;
}
function tileCov(x, y, cx, cy, r) {
  const cr = r * 0.45, b = r - cr, cr2 = cr * cr;
  let hits = 0;
  for (let sy = 0; sy < 4; sy++) {
    const qy = Math.abs(y + (sy + 0.5) * 0.25 - cy) - b, my = qy > 0 ? qy : 0, my2 = my * my;
    for (let sx = 0; sx < 4; sx++) {
      const qx = Math.abs(x + (sx + 0.5) * 0.25 - cx) - b, mx = qx > 0 ? qx : 0;
      if (mx * mx + my2 <= cr2) hits++;
    }
  }
  return hits / 16;
}
function sampleCatShadow(gxF, gyF) {
  const u = (gxF + 1) * SHADOW_K - 0.5, v = (gyF + 1) * SHADOW_K - 0.5;
  if (u < 0 || v < 0 || u >= SHADOW_W - 1 || v >= SHADOW_W - 1) return 0;
  const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, i = y0 * SHADOW_W + x0;
  const top = CAT_SHADOW[i] * (1 - fx) + CAT_SHADOW[i + 1] * fx;
  return top * (1 - fy) + (CAT_SHADOW[i + SHADOW_W] * (1 - fx) + CAT_SHADOW[i + SHADOW_W + 1] * fx) * fy;
}

function renderPng(size) {
  const rows = Buffer.alloc(size * (size * 4 + 1)), stride = size * 4 + 1;
  const cx = size * 0.5, cy = size * 0.5, r = size * 0.4025;
  const shY = size * 0.022, shR = r * 0.992, shBlur = size * 0.056, xMax = Math.max(r + 2, shR + shBlur);
  const yMin = Math.min(cy - r - 2, cy + shY - shR - shBlur), yMax = Math.max(cy + r + 2, cy + shY + shR + shBlur);
  const rimW = Math.max(1.25, size / 256), rimFade = Math.min(1, rimW * 0.5), glowR = r * 0.92, glowCy = cy - r * 0.03;
  const cell = (size * 5) >> 7, catSpan = 16 * cell, ox = (size - catSpan) >> 1, oy = ox;

  for (let y = 0; y < size; y++) {
    const py = y + 0.5; if (py < yMin || py > yMax) continue;
    const dy = py - cy, dySh = py - (cy + shY), rowOff = y * stride + 1;
    const inCatY = y >= oy && y < oy + catSpan, gy = inCatY ? ((y - oy) / cell) | 0 : -1;
    const gyF = (py - oy) / cell - 0.35, t = Math.max(0, Math.min(1, (py - (cy - r)) / (2 * r)));
    const baseR = 41 - 17 * t, baseG = 35 - 14 * t, baseB = 33 - 12 * t;
    for (let x = 0; x < size; x++) {
      if (inCatY && x >= ox && x < ox + catSpan) {
        const pxColor = CAT_GRID[gy * 16 + (((x - ox) / cell) | 0)];
        if (pxColor) {
          const o = rowOff + x * 4;
          rows[o] = pxColor[0]; rows[o + 1] = pxColor[1]; rows[o + 2] = pxColor[2]; rows[o + 3] = 255; continue;
        }
      }
      const px = x + 0.5, dx = px - cx;
      if (Math.abs(dx) > xMax) continue;
      const sd = tileSdf(dx, dy, r);
      const cov = sd <= -1.25 ? 1 : sd >= 1.25 ? 0 : tileCov(x, y, cx, cy, r);
      let shA = 0;
      if (cov < 1) {
        const shSd = tileSdf(dx, dySh, shR);
        if (shSd < shBlur) shA = 0.36 * Math.pow(1 - Math.max(0, Math.min(1, (shSd + shY) / (shBlur + shY))), 2.6);
        if (cov === 0 && shA < 0.002) continue;
      }
      let tr = baseR, tg = baseG, tb = baseB;
      if (cov > 0) {
        const gd = Math.hypot(dx, py - glowCy) / glowR;
        if (gd < 1) {
          const g = 0.14 * (1 - gd * gd) * (1 - gd * gd);
          tr += (246 - tr) * g; tg += (212 - tg) * g; tb += (167 - tb) * g;
        }
        if (gyF > -1 && gyF < 17) {
          const cs = sampleCatShadow((px - ox) / cell, gyF) * 0.48;
          if (cs > 0) { tr += (8 - tr) * cs; tg += (5 - tg) * cs; tb += (4 - tb) * cs; }
        }
        const inset = Math.max(0, -sd);
        if (inset < rimW) {
          const rimA = (0.14 - 0.09 * t) * Math.min(1, (rimW - inset) / rimFade);
          tr += (255 - tr) * rimA; tg += (243 + 12 * t - tg) * rimA; tb += (225 + 30 * t - tb) * rimA;
        }
      }
      const outA = cov + shA * (1 - cov), shW = shA * (1 - cov), o = rowOff + x * 4;
      rows[o] = Math.round((tr * cov + 10 * shW) / outA); rows[o + 1] = Math.round((tg * cov + 7 * shW) / outA);
      rows[o + 2] = Math.round((tb * cov + 6 * shW) / outA); rows[o + 3] = Math.round(outA * 255);
    }
  }
  const header = Buffer.concat([u32(size), u32(size), Buffer.from([8, 6, 0, 0, 0])]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

export function createIcons(dir) {
  verifyChain(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pngs = new Map([128, 256, 512, 1024].map(size => [size, renderPng(size)]));
  const png256 = pngs.get(256), png512 = pngs.get(512), ico = Buffer.alloc(22);
  ico.writeUInt16LE(1, 2); ico.writeUInt16LE(1, 4); ico.writeUInt16LE(1, 10); ico.writeUInt16LE(32, 12);
  ico.writeUInt32LE(png256.length, 14); ico.writeUInt32LE(22, 18); // width/height bytes 0,0 = 256px.
  const icnsBody = Buffer.concat([["ic07", 128], ["ic08", 256], ["ic09", 512], ["ic10", 1024]]
    .map(([tag, sz]) => { const d = pngs.get(sz); return Buffer.concat([Buffer.from(tag), u32(d.length + 8), d]); }));
  const icns = Buffer.concat([Buffer.from("icns"), u32(icnsBody.length + 8), icnsBody]);
  for (const [name, data] of [["icon.png", png512], ["icon.ico", Buffer.concat([ico, png256])], ["icon.icns", icns]]) {
    const path = join(dir, name); verifyChain(path); writeFileSync(path, data);
  }
}
