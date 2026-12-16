import { isUtf8 } from "node:buffer";
import type { TextPreview } from "../../contracts/src/index.ts";

const maximumPreview = 262_144;

/** Inspect the entire payload, including bytes beyond the preview. Never transcode a broken file. */
export function textPreview(mediaType: string, bytes: Uint8Array, limit = maximumPreview): TextPreview {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > maximumPreview) throw new TypeError("Invalid preview length");
  const type = mediaType.split(";", 1)[0]!.trim().toLowerCase();
  const textual = /^text\/[\w.+-]+$|^application\/(?:json|xml|javascript|typescript|yaml|x-yaml)$|^[\w.+-]+\/[\w.+-]+\+(?:json|xml)$/.test(type);
  if (!textual || !isUtf8(bytes)) return { isText: false, content: null, truncated: false };
  const truncated = bytes.byteLength > limit;
  const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    .decode(bytes.subarray(0, limit), { stream: truncated });
  return { isText: true, content, truncated };
}
