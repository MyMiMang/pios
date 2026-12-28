import type { Obj } from "./guard.ts";
import type { ModelImage, ToolReply } from "./protocol.ts";

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_BASE64_CHARS = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
const mediaTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const record = (value: unknown): Obj | undefined => value !== null && typeof value === "object" &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) ? value as Obj : undefined;

function matchesImageType(bytes: Buffer, mediaType: string): boolean {
  switch (mediaType) {
    case "image/png": return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case "image/jpeg": return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/webp": return bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
    case "image/gif": return /^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6));
    default: return false;
  }
}

function parseImage(mediaType: unknown, base64: unknown): ModelImage | undefined {
  if (typeof mediaType !== "string" || !mediaTypes.has(mediaType) || typeof base64 !== "string" ||
      !base64.length || base64.length > MAX_BASE64_CHARS || base64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return;
  const decoded = Buffer.from(base64, "base64");
  if (decoded.byteLength > MAX_IMAGE_BYTES || !matchesImageType(decoded, mediaType) || decoded.toString("base64") !== base64) return;
  return { mediaType, base64 };
}

function dimension(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Lift legacy screenshot data only for model-facing tools; gateway callers keep their original result. */
export function modelToolReply(reply: ToolReply, supportsImageInput: boolean): ToolReply {
  const fields = record(reply.value);
  const image = fields && Object.hasOwn(fields, "image") ? record(fields.image) : undefined;
  if (!image && reply.images === undefined) return reply;
  const mime = image?.mediaType ?? image?.mimeType ?? reply.images?.[0]?.mediaType;
  const images = !supportsImageInput ? [] : reply.images !== undefined
    ? reply.images.flatMap(item => parseImage(item.mediaType, item.base64) ?? [])
    : image ? [parseImage(mime, image.base64)].filter((item): item is ModelImage => item !== undefined) : [];
  const attached = images.length > 0;
  const reason = supportsImageInput ? "invalid_image" : "model_no_image_input";
  const value = image || (!attached && (reply.images?.length ?? 0) > 0) ? {
    ...(fields ?? { result: reply.value }),
    image: {
      ...(typeof mime === "string" && mediaTypes.has(mime) ? { mediaType: mime } : {}),
      ...(dimension(image?.width) ? { width: image.width } : {}),
      ...(dimension(image?.height) ? { height: image.height } : {}),
      attached,
      ...(!attached ? { reason } : {}),
    },
  } : reply.value;
  return { value, ...(reply.terminal === undefined ? {} : { terminal: reply.terminal }), ...(attached ? { images } : {}) };
}
