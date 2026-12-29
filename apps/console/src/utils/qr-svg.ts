/**
 * Zero-dependency QR Code SVG helper for mobile pairing & local QR rendering.
 * Reuses the ISO/IEC 18004 Byte-mode EC-L encoder and safely degrades to null
 * on empty or over-capacity input (> 271 UTF-8 bytes).
 */
import { encodeQrMatrix as encodeRawQrMatrix, qrSvgPath, type QrMatrix } from "../api/qr-svg.ts";

export type { QrMatrix };
export { qrSvgPath };

export interface QrSvgPayload {
  readonly size: number;
  readonly quietZone: number;
  readonly viewBox: string;
  readonly path: string;
  readonly matrix: QrMatrix;
}

const DEFAULT_QUIET_ZONE = 4;

function escapeAttr(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function encodeQrMatrix(text: string): QrMatrix | null {
  if (!text || !text.trim()) return null;
  return encodeRawQrMatrix(text);
}

export function buildQrSvgPayload(text: string, quietZone = DEFAULT_QUIET_ZONE): QrSvgPayload | null {
  const matrix = encodeQrMatrix(text);
  if (!matrix) return null;
  const q = Math.max(0, Math.floor(quietZone));
  const span = matrix.size + q * 2;
  return {
    size: matrix.size,
    quietZone: q,
    viewBox: `${-q} ${-q} ${span} ${span}`,
    path: qrSvgPath(matrix),
    matrix,
  };
}

export function renderQrSvg(
  text: string,
  opts?: { readonly sizePx?: number; readonly label?: string; readonly quietZone?: number },
): string | null {
  const payload = buildQrSvgPayload(text, opts?.quietZone);
  if (!payload) return null;
  const px = Math.max(64, Math.floor(opts?.sizePx ?? 168));
  const span = payload.size + payload.quietZone * 2;
  const label = escapeAttr(opts?.label ?? "扫码连接二维码");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${payload.viewBox}" width="${px}" height="${px}" `
    + `role="img" aria-label="${label}" shape-rendering="crispEdges">`
    + `<rect x="${-payload.quietZone}" y="${-payload.quietZone}" width="${span}" height="${span}" fill="#ffffff"/>`
    + `<path d="${payload.path}" fill="#111111"/>`
    + `</svg>`
  );
}
