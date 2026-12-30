import type { DesktopState, DesktopStatus, ErrorCode } from "@pios/contracts";
import { detectConsolePlatform, type ConsolePlatform } from "./platform.ts";
import { isSafeServiceAddress } from "./service-address.ts";

const WINDOWS_RUNTIME_MISSING_HELP = "请先安装并打开 Docker Desktop，再点击「重新检查」（无需重启 PiOS）。";
const GENERIC_RUNTIME_MISSING_DETAILS: ReadonlySet<string> = new Set([
  "未找到标准位置的 Docker 客户端",
]);

const STATES: Record<DesktopState, readonly [string, string]> = {
  unchecked: ["自动检查中", "正在确认本机容器环境（不会下载或开机）；镜像就绪后派司需要时会自动开机。"],
  runtime_missing: ["缺少运行工具", "请先安装并打开 Docker Desktop 或 OrbStack，再检查一次。"],
  daemon_unavailable: ["运行工具未就绪", "请打开电脑上的桌面运行工具，等它启动后再检查。"],
  image_missing: ["需要下载", "运行工具已就绪。首次使用需要下载一份桌面镜像，之后可以重复使用。"],
  ready: ["待机就绪", "桌面镜像已就绪，派司和小组成员需要时会自动开机，无需你手动操作；如果想自己看画面，随时可手动开机。"],
  running: ["运行中", "派司和成员正在或随时可使用这台桌面；关机会保留文件和设置，下次需要时会自动开机。"],
};
const OPERATIONS = {
  check: "正在检查", prepare: "正在准备", start: "正在开机", stop: "正在关机",
  reset: "正在重置", remove: "正在删除",
};

export function desktopText(
  status: DesktopStatus,
  platform: ConsolePlatform = detectConsolePlatform(),
) {
  const [label, defaultHelp] = STATES[status.state];
  const help = status.state === "runtime_missing" && platform === "windows"
    ? WINDOWS_RUNTIME_MISSING_HELP
    : defaultHelp;
  const badge = status.operation ? OPERATIONS[status.operation] : label;
  // Only plain language status text, never a command line, link, port or diagnostic.
  const detail = status.detail.trim();
  const isGenericMissing = status.state === "runtime_missing" && GENERIC_RUNTIME_MISSING_DETAILS.has(detail);
  const safe = !isGenericMissing && /^[\p{Script=Han} ，。、；！？（）]{3,120}$/u.test(detail) ? detail : "";
  return { badge, help: safe || help };
}

export function validDesktopStatus(value: DesktopStatus): boolean {
  return Boolean(value && Object.hasOwn(STATES, value.state) && typeof value.takenOver === "boolean"
    && typeof value.hasData === "boolean" && typeof value.detail === "string"
    && (value.operation === null || Object.hasOwn(OPERATIONS, value.operation)));
}

export function desktopError(code: ErrorCode | "transport_error"): string {
  switch (code) {
    case "busy": return "助理电脑正在处理另一项操作，请等它结束。";
    case "conflict": return "电脑状态变了，请核对最新状态再操作。";
    case "cancelled": return "已取消下载。需要时可以重新准备。";
    case "unsupported_platform": return "这台电脑暂不支持此桌面。";
    case "not_installed": return "运行工具或桌面镜像还没准备好，请先检查环境。";
    case "proxy_unavailable": return "固定代理不可用，请检查代理设置，没有改用直接连接。";
    case "transport_failed": return "连接失败，请检查运行工具和网络。下载时可换用固定代理或镜像加速。";
    case "request_timeout": return "等待时间过长，请核对最新状态。";
    case "provider_rejected": return "下载来源拒绝了请求，请检查镜像来源和网络。";
    case "bad_request": return "设置不合适，请检查代理和镜像加速地址。";
    case "forbidden_port": return "该地址使用了受保护的网络入口，请换一个。";
    case "integrity_error": case "integrity_mismatch": case "unsafe_archive":
      return "镜像未通过安全校验，不能使用。请改用官方来源。";
    case "denied": case "unauthorized": return "现在没有操作权限，请确认已完成初始设置。";
    default: return "暂时无法确认助理电脑的状态，请检查运行工具后再读取。";
  }
}

/** Optional public HTTPS registry and lowercase repository namespace, never an image or a signed URL. */
export function validRegistryPrefix(raw: string): boolean {
  if (!raw) return true;
  if (raw.length > 512 || !isSafeServiceAddress(raw, "driver")) return false;
  const path = new URL(raw).pathname;
  return path === "/" || path.slice(1).replace(/\/$/, "").split("/")
    .every(segment => /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/.test(segment));
}
