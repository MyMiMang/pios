/**
 * Minimal ISO/IEC 18004 QR Code encoder (Byte mode, EC level L, Versions 1..10, up to 271 UTF-8 bytes).
 * Pure TypeScript with zero runtime dependencies for offline WeChat ClawBot QR rendering.
 */

type VersionSpec = readonly [
  totalData: number,
  ecPerBlock: number,
  g1Blocks: number,
  g1Data: number,
  g2Blocks: number,
  g2Data: number,
  align: readonly number[],
  verBits: number,
];

const VERSIONS: readonly VersionSpec[] = [
  [19, 7, 1, 19, 0, 0, [], 0],
  [34, 10, 1, 34, 0, 0, [6, 18], 0],
  [55, 15, 1, 55, 0, 0, [6, 22], 0],
  [80, 20, 1, 80, 0, 0, [6, 26], 0],
  [108, 26, 1, 108, 0, 0, [6, 30], 0],
  [136, 18, 2, 68, 0, 0, [6, 34], 0],
  [156, 20, 2, 78, 0, 0, [6, 22, 38], 0x07c94],
  [194, 24, 2, 97, 0, 0, [6, 24, 42], 0x085bc],
  [232, 30, 2, 116, 0, 0, [6, 26, 46], 0x09a99],
  [274, 18, 2, 68, 2, 69, [6, 28, 50], 0x0a4d3],
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i++) {
        rem[i] = rem[i]! ^ gfMul(gen[i + 1]!, factor);
      }
    }
  }
  return rem;
}

function computeFormatBits(mask: number): number {
  const data = (0b01 << 3) | (mask & 7); // EC level L = 01
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function maskCond(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

export interface QrMatrix {
  readonly size: number;
  readonly modules: readonly (readonly boolean[])[];
}

export function encodeQrMatrix(text: string): QrMatrix | null {
  const bytes = new TextEncoder().encode(text);
  let version = 0;
  for (let v = 1; v <= VERSIONS.length; v++) {
    const countBits = v <= 9 ? 8 : 16;
    const capacityBits = VERSIONS[v - 1]![0] * 8;
    if (4 + countBits + bytes.length * 8 <= capacityBits) {
      version = v;
      break;
    }
  }
  if (version === 0) return null;

  const [totalData, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, align, verBits] = VERSIONS[version - 1]!;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const capBits = totalData * 8;
  for (let i = 0; i < 4 && bits.length < capBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(totalData);
  let cwIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]!;
    codewords[cwIdx++] = byte;
  }
  const pads = [0xec, 0x11];
  for (let p = 0; cwIdx < totalData; p++) codewords[cwIdx++] = pads[p & 1]!;

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let off = 0;
  for (let i = 0; i < g1Blocks; i++) {
    const blk = codewords.subarray(off, off + g1Data);
    off += g1Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }
  for (let i = 0; i < g2Blocks; i++) {
    const blk = codewords.subarray(off, off + g2Data);
    off += g2Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }

  const finalBits: number[] = [];
  const maxDataLen = Math.max(g1Data, g2Data);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) {
        const b = blk[i]!;
        for (let k = 7; k >= 0; k--) finalBits.push((b >> k) & 1);
      }
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      const b = ec[i]!;
      for (let k = 7; k >= 0; k--) finalBits.push((b >> k) & 1);
    }
  }

  const size = 17 + version * 4;
  const grid: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const func: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    grid[r]![c] = dark;
    func[r]![c] = true;
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dark = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (
          dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        );
        setFn(r0 + dr, c0 + dc, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }
  setFn(size - 8, 8, true); // dark module

  for (const ar of align) {
    for (const ac of align) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 9) || (ar >= size - 9 && ac <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFn(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Reserve format info & optional version info
  for (let i = 0; i <= 8; i++) {
    if (!func[8]![i]) setFn(8, i, false);
    if (!func[i]![8]) setFn(i, 8, false);
  }
  for (let i = size - 8; i < size; i++) setFn(8, i, false);
  for (let i = size - 7; i < size; i++) setFn(i, 8, false);
  if (verBits) {
    for (let i = 0; i < 18; i++) {
      const bit = ((verBits >> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  // Place data bits in zig-zag columns
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (func[r]![c]) continue;
        grid[r]![c] = bitIdx < finalBits.length ? finalBits[bitIdx++] === 1 : false;
      }
    }
    upward = !upward;
  }

  const applyFormat = (m: boolean[][], mask: number) => {
    const fbits = computeFormatBits(mask);
    for (let i = 0; i <= 5; i++) m[8]![i] = ((fbits >> (14 - i)) & 1) === 1;
    m[8]![7] = ((fbits >> 8) & 1) === 1;
    m[8]![8] = ((fbits >> 7) & 1) === 1;
    m[7]![8] = ((fbits >> 6) & 1) === 1;
    for (let i = 0; i <= 5; i++) m[5 - i]![8] = ((fbits >> (5 - i)) & 1) === 1;
    for (let i = 0; i < 7; i++) m[size - 1 - i]![8] = ((fbits >> (14 - i)) & 1) === 1;
    for (let i = 0; i < 8; i++) m[8]![size - 8 + i] = ((fbits >> (7 - i)) & 1) === 1;
  };

  let bestGrid = grid;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    const cand = grid.map((row, r) => row.map((v, c) => (func[r]![c] ? v : (maskCond(mask, r, c) ? !v : v))));
    applyFormat(cand, mask);
    let score = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (cand[r]![c] === cand[r]![c - 1]) {
          run += 1;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else {
          run = 1;
        }
      }
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (cand[r]![c] === cand[r - 1]![c]) {
          run += 1;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else {
          run = 1;
        }
      }
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = cand[r]![c];
        if (v === cand[r]![c + 1] && v === cand[r + 1]![c] && v === cand[r + 1]![c + 1]) score += 3;
      }
    }
    if (score < bestScore) {
      bestScore = score;
      bestGrid = cand;
    }
  }
  return Object.freeze({ size, modules: bestGrid });
}

export function qrSvgPath(matrix: QrMatrix): string {
  const parts: string[] = [];
  for (let r = 0; r < matrix.size; r++) {
    const row = matrix.modules[r]!;
    for (let c = 0; c < matrix.size; c++) {
      if (row[c]) parts.push(`M${c},${r}h1v1h-1z`);
    }
  }
  return parts.join("");
}
