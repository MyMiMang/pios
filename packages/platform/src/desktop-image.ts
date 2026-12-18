import { setTimeout as delay } from "node:timers/promises";
import type { InstallProgress } from "../../contracts/src/index.ts";
import { DesktopError, desktopImage, requireDesktop, type DesktopCli } from "./desktop-cli.ts";

/** A registry prefix is data, never a URL supplied to a general network client. */
export function imageReference(mirror?: string | null) {
  const pin = desktopImage();
  if (mirror == null) return pin.ref;
  requireDesktop(typeof mirror === "string" && mirror.length <= 256 &&
    /^https:\/\/[a-z0-9.-]+(?::443)?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*\/?$/.test(mirror), "bad_request");
  const url = new URL(mirror);
  const host = url.hostname;
  requireDesktop(host.includes(".") && host !== "docker.io" && !host.endsWith(".localhost") &&
    /^[a-z]{2,63}$/.test(host.split(".").at(-1) ?? "") &&
    host.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)), "bad_request");
  return host + url.pathname.replace(/\/$/, "") + "/" + pin.ref;
}

export function validReference(ref: string) {
  const pin = desktopImage();
  if (ref === pin.ref) return true;
  return ref.endsWith("/" + pin.ref) && imageReference("https://" + ref.slice(0, -pin.ref.length)) === ref;
}

export async function inspectDesktopImage(cli: DesktopCli, ref: string, signal?: AbortSignal) {
  requireDesktop(validReference(ref));
  let text: string;
  try { text = await cli(["image", "inspect", "--format", "{{json .}}", ref], signal ? { signal } : {}); }
  catch (err) {
    if (err instanceof DesktopError && err.code === "not_found") return null;
    throw err;
  }
  const image: { Id: string; Os: string; Architecture: string; RepoDigests: string[] } = JSON.parse(text);
  requireDesktop(image.Os === "linux" && image.Architecture === desktopImage().platform &&
    /^sha256:[a-f0-9]{64}$/.test(image.Id) && Array.isArray(image.RepoDigests) &&
    image.RepoDigests.includes(ref), "integrity_mismatch");
  return { id: image.Id, ref };
}

function layerProgress(report: (progress: InstallProgress) => void) {
  const layers = new Map<string, { current: number; total?: number }>();
  let last = -1;
  return (line: string) => {
    // Non-TTY clients may emit only layer status, without byte counters. Never invent a total.
    const match = /^([0-9a-f]{12,64}):\s+(.*)$/.exec(line);
    if (match?.[1] && match[2]) {
      const id = match[1], status = match[2];
      const layer = layers.get(id) ?? { current: 0 };
      if (/^Download complete/.test(status) && layer.total) layer.current = layer.total;
      const bytes = /^Downloading\s+(?:\[.*?\]\s*)?(\d+)B\s*\/\s*(\d+)B$/.exec(status);
      if (bytes) { layer.current = Number(bytes[1]); layer.total = Number(bytes[2]); }
      if (layers.size < 1024) layers.set(id, layer);
    } else if (line.startsWith("{")) {
      try {
        const { id, status, progressDetail } = JSON.parse(line);
        if (typeof id !== "string" || !/^[a-f0-9]{12,64}$/.test(id) || layers.size >= 1024) return;
        if (status === "Downloading") layers.set(id, { current: progressDetail?.current, total: progressDetail?.total });
      } catch { return; }
    }
    const downloadedBytes = [...layers.values()].reduce((sum, row) => sum +
      (Number.isSafeInteger(row.current) && row.current > 0 ? row.current : 0), 0);
    if (last === downloadedBytes || !Number.isSafeInteger(downloadedBytes)) return;
    last = downloadedBytes;
    report({ phase: "downloading", downloadedBytes, totalBytes: null });
  };
}

export async function pullDesktopImage(cli: DesktopCli, ref: string, signal: AbortSignal,
  report: (progress: InstallProgress) => void) {
  requireDesktop(validReference(ref));
  const platform = "linux/" + desktopImage().platform;
  for (let attempt = 0; ; attempt++) {
    requireDesktop(!signal.aborted, "cancelled");
    report({ phase: "downloading", downloadedBytes: 0, totalBytes: null });
    try {
      await cli(["image", "pull", "--platform", platform, ref], { signal, timeout: 30 * 60_000, line: layerProgress(report) });
      break;
    } catch (err) {
      if (signal.aborted) throw new DesktopError("cancelled");
      if (attempt >= 2 || !(err instanceof DesktopError) || !["transport_failed", "request_timeout"].includes(err.code)) throw err;
      await delay(attempt ? 2500 : 1000, undefined, { signal }).catch(() => { throw new DesktopError("cancelled"); });
    }
  }
  requireDesktop(!signal.aborted, "cancelled");
  const image = await inspectDesktopImage(cli, ref, signal);
  requireDesktop(image, "integrity_mismatch");
  return image;
}
