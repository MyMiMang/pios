import { HOST_GUARDRAIL_REASONS, type HostGuardrailReason, type HostPlatform, type HostWitness,
  type HostWitnessSnapshot } from "../../contracts/src/host-execution.ts";
import { localForeground } from "./cua-focus.ts";

export function hostPlatform(platform: string = process.platform): HostPlatform {
  return platform === "darwin" || platform === "win32" || platform === "linux" ? platform : "unknown";
}
export function hostPermissionsGuide(platform = hostPlatform()) {
  switch (platform) {
    case "darwin": return "安装后如需操作本机窗口，请在「系统设置 › 隐私与安全性」的「辅助功能」和「屏幕录制」中分别允许 PiOS 独立的 CuaDriver。";
    case "win32": return "仅支持已解锁的当前用户桌面；请在本机确认系统授权。安全桌面、密码框和提权窗口不可操作。";
    default: return "需要可核验的本地图形会话与辅助功能服务。锁屏、无法确认焦点或权限时不可操作。";
  }
}

function positiveId(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 1);
}
function reasons(value: unknown): value is HostGuardrailReason[] {
  return Array.isArray(value) && value.length <= HOST_GUARDRAIL_REASONS.length &&
    value.every(r => HOST_GUARDRAIL_REASONS.some(allowed => allowed === r));
}
export function parseHostWitness(value: unknown, platform: HostPlatform): HostWitnessSnapshot {
  if (!value || typeof value !== "object") throw Error("witness_unavailable");
  const row = value as Record<string, unknown>;
  const { supported, locked, secureInput, sensitive, frontmostPid, frontmostWindowId, frontmostApp,
    frontmostTitle, focusGeneration, humanInputActive, humanIdleMs, blockedReasons, sampledAtMs } = row;
  if (row.platform !== platform || typeof supported !== "boolean" || typeof locked !== "boolean" ||
    (typeof secureInput !== "boolean" && secureInput !== "accessibility") || typeof sensitive !== "boolean" ||
    !positiveId(frontmostPid) || !positiveId(frontmostWindowId) || typeof frontmostApp !== "string" ||
    frontmostApp.length > 1024 || typeof frontmostTitle !== "string" || frontmostTitle.length > 4096 ||
    typeof focusGeneration !== "string" || focusGeneration.length > 160 || typeof humanInputActive !== "boolean" ||
    !(humanIdleMs === null || (typeof humanIdleMs === "number" && Number.isFinite(humanIdleMs) && humanIdleMs >= 0)) ||
    typeof sampledAtMs !== "number" || !Number.isSafeInteger(sampledAtMs) || sampledAtMs <= 0 || !reasons(blockedReasons))
    throw Error("witness_unavailable");
  return Object.freeze({ platform, supported, locked, secureInput, sensitive, frontmostPid, frontmostWindowId,
    frontmostApp, frontmostTitle, focusGeneration, humanInputActive, humanIdleMs,
    blockedReasons: Object.freeze([...blockedReasons]), sampledAtMs });
}

export type HostWitnessProbe = (signal: AbortSignal) => unknown | Promise<unknown>;
export function createHostWitness(options: Readonly<{ platform?: HostPlatform; probe?: HostWitnessProbe }> = {}): HostWitness {
  const { platform = hostPlatform(), probe } = options;
  let cached: HostWitnessSnapshot | null = null, sequence = 0;
  const blocked = (reason: HostGuardrailReason) => ({ platform, supported: false, locked: true, secureInput: true,
    sensitive: true, frontmostPid: null, frontmostWindowId: null, frontmostApp: "", frontmostTitle: "", focusGeneration: "",
    humanInputActive: false, humanIdleMs: null, blockedReasons: [reason], sampledAtMs: Date.now() });
  // Native bridges can supply complete snapshots. Legacy evidence cannot attest password fields or human input.
  return Object.freeze({ inspect: () => cached,
    async sample(signal: AbortSignal) {
      const request = ++sequence;
      signal.throwIfAborted();
      let snapshot: HostWitnessSnapshot;
      try {
        if (probe) snapshot = parseHostWitness(await probe(signal), platform);
        else if (platform === "darwin" && platform === hostPlatform()) {
          const partial = await localForeground({}, "/", signal);
          snapshot = parseHostWitness({ ...blocked("witness_unavailable"), locked: partial.locked,
            secureInput: partial.secureInput, frontmostPid: partial.pid, frontmostWindowId: partial.windowId,
            blockedReasons: [...(partial.locked ? ["screen_locked"] : []),
              ...(partial.secureInput === true ? ["secure_input"] : []), "witness_unavailable"] }, platform);
        } else snapshot = parseHostWitness(blocked("unsupported_platform"), platform);
      } catch { snapshot = parseHostWitness(blocked("witness_unavailable"), platform); }
      signal.throwIfAborted();
      if (request === sequence) cached = snapshot;
      return snapshot;
    },
  });
}
