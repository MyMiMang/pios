import type {
  BrowserLiveFrame, DesktopExchangeFile, DesktopFileList, DesktopFilePull, DesktopFileRemove,
} from "@pios/contracts";
import { ConsoleApiError } from "./ipc-errors.ts";

interface DemoStoredFile {
  readonly name: string;
  readonly mediaType: string;
  readonly dataBase64: string;
  readonly sizeBytes: number;
  readonly updatedAt: number;
}

const EXCHANGE_DIR = "/home/kasm-user/Desktop/PiOS-Exchange" as const;
const MAX_EXCHANGE_BYTES = 12 * 1024 * 1024;
const TEXT_PREVIEW_LIMIT = 64 * 1024;

// 1x1 neutral slate JPEG (valid RFC/SOI/EOI) used only in offline demo preview mode.
const DEMO_BROWSER_JPEG_B64 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function guessMediaType(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".txt") || lower.endsWith(".log") || lower.endsWith(".csv")) return "text/plain";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".pdf")) return "application/pdf";
  return "application/octet-stream";
}

function isTextMedia(mediaType: string): boolean {
  return mediaType.startsWith("text/") || mediaType === "application/json";
}

function isImageMedia(mediaType: string): boolean {
  return mediaType === "image/png" || mediaType === "image/jpeg"
    || mediaType === "image/webp" || mediaType === "image/gif";
}

function isValidExchangeName(name: string): boolean {
  return name.length > 0 && name.length <= 160 && !/[\\/\0]/.test(name) && name !== "." && name !== "..";
}

export function createDemoDesktopFiles(isRunning: () => boolean) {
  const sampleText = "# PiOS 助理电脑安全互传区\n\n放进这里的文件会同步到助理电脑桌面「PiOS-Exchange」文件夹。\n不挂载你的主电脑磁盘，边界清晰安全。\n";
  const sampleB64 = utf8ToBase64(sampleText);
  const files = new Map<string, DemoStoredFile>([
    [
      "欢迎使用互传区.md",
      {
        name: "欢迎使用互传区.md",
        mediaType: "text/markdown",
        dataBase64: sampleB64,
        sizeBytes: new TextEncoder().encode(sampleText).length,
        updatedAt: Date.now() - 60_000,
      },
    ],
  ]);

  function toEntry(item: DemoStoredFile): DesktopExchangeFile {
    return {
      name: item.name,
      sizeBytes: item.sizeBytes,
      updatedAt: item.updatedAt,
      location: isRunning() ? "desktop" : "staged",
    };
  }

  return {
    async listFiles(): Promise<DesktopFileList> {
      const sorted = Array.from(files.values())
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(toEntry);
      return { running: isRunning(), exchangeDir: EXCHANGE_DIR, files: sorted };
    },
    async pushFile(name: string, dataBase64: string): Promise<DesktopExchangeFile> {
      const clean = name.trim();
      if (!isValidExchangeName(clean)) throw new ConsoleApiError("bad_request");
      let bytes: Uint8Array;
      try {
        bytes = base64ToBytes(dataBase64);
      } catch {
        throw new ConsoleApiError("bad_request");
      }
      if (bytes.length > MAX_EXCHANGE_BYTES) throw new ConsoleApiError("bad_request");
      const entry: DemoStoredFile = {
        name: clean,
        mediaType: guessMediaType(clean),
        dataBase64: dataBase64.replace(/\s+/g, ""),
        sizeBytes: bytes.length,
        updatedAt: Date.now(),
      };
      files.set(clean, entry);
      return toEntry(entry);
    },
    async pullFile(name: string): Promise<DesktopFilePull> {
      const found = files.get(name);
      if (!found) throw new ConsoleApiError("not_found");
      const textFlag = isTextMedia(found.mediaType);
      let content: string | null = null;
      let truncated = false;
      if (textFlag) {
        const raw = base64ToBytes(found.dataBase64);
        truncated = raw.length > TEXT_PREVIEW_LIMIT;
        content = new TextDecoder("utf-8", { fatal: false }).decode(raw.subarray(0, TEXT_PREVIEW_LIMIT));
      }
      const imageDataUrl = isImageMedia(found.mediaType)
        ? `data:${found.mediaType};base64,${found.dataBase64}`
        : undefined;
      return {
        name: found.name,
        sizeBytes: found.sizeBytes,
        mediaType: found.mediaType,
        dataBase64: found.dataBase64,
        isText: textFlag,
        content,
        truncated,
        ...(imageDataUrl ? { imageDataUrl } : {}),
      };
    },
    async removeFile(name: string): Promise<DesktopFileRemove> {
      if (!files.has(name)) throw new ConsoleApiError("not_found");
      files.delete(name);
      return { name, removed: true };
    },
  };
}

export function createDemoBrowserFrame(screenshotIndex: number): BrowserLiveFrame {
  return {
    screenshotIndex,
    mediaType: "image/jpeg",
    dataBase64: DEMO_BROWSER_JPEG_B64,
  };
}
