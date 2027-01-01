import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import type { ConsoleErrorCode } from "../api/ipc-errors.ts";
import { detectConsolePlatform, type ConsolePlatform } from "../api/platform.ts";
import type { RemoteWebInfo } from "../api/remote-web-client.ts";
import { BrandIcon } from "./Icons.tsx";
import { RemotePairingGate } from "./RemotePairingGate.tsx";

export interface StartupGateProps {
  readonly state: "checking" | "external" | "blocked" | "remote_pair";
  readonly errorCode?: ConsoleErrorCode | undefined;
  readonly recoveringRestart?: boolean | undefined;
  readonly platform?: ConsolePlatform | undefined;
  readonly remoteInfo?: RemoteWebInfo | undefined;
  readonly reason?: string | undefined;
  readonly onRetry: () => void;
}

interface GateCopy {
  readonly title: string;
  readonly hint: string;
}

function resolveBlockedCopy(errorCode: ConsoleErrorCode | undefined, platform: ConsolePlatform): GateCopy {
  switch (errorCode) {
    case "busy":
      return { title: "数据目录正被另一份应用占用", hint: "检测到已有另一份 PiOS 正在使用同一数据目录。请先关闭已运行的窗口或后台进程，再点击重试连接。" };
    case "denied": {
      const dirHint = platform === "windows"
        ? "请确认 %LOCALAPPDATA%\\PiOS-Data 归当前账户独占且可正常读写，不要跨账户或混用管理员权限打开，路径中也不要包含符号链接或受限名称。"
        : platform === "macos"
          ? "请确认 ~/Library/Application Support/PiOS 归当前用户独占且仅本人可读写，路径中不要包含符号链接或异常权限。"
          : "请确认应用数据目录归当前用户独占且权限正常，路径中不要包含符号链接或受限名称。";
      return { title: "数据目录权限核验未通过", hint: `本机数据目录的安全权限或所有者不符合要求。${dirHint}` };
    }
    case "ipc_timeout":
      return {
        title: "本机后台服务启动超时",
        hint: platform === "windows"
          ? "后台服务未能在规定时间内就绪，常见于 Windows 安全软件首次扫描拦截或电脑负载较高。请稍候点击重试；若持续超时，请检查安全软件拦截记录并将 PiOS 加入信任后重启应用。"
          : "后台服务未能在规定时间内就绪，可能是当前设备负载较高或初始化尚未完成。请稍候点击重试，或完全退出桌面应用后重新打开。",
      };
    case "ipc_busy":
      return { title: "本机后台服务正忙", hint: "后台服务正在处理启动初始化或较多并发请求，请稍候片刻再点击重试连接。" };
    case "ipc_restarting":
      return { title: "本机后台服务正在恢复中", hint: "后台服务刚刚重启或尚未完成衔接，请稍候片刻点击重试连接；若持续如此，请完全退出应用后重新打开。" };
    case "integrity_error":
      return { title: "本机安全数据校验未通过", hint: "检测到本机运行数据完整性异常，为保护你的资料已主动暂停连接。请完全退出应用后重新打开，或检查数据目录是否被外部工具改动。" };
    case "identity_mismatch":
      return { title: "本机服务身份校验不匹配", hint: "桌面界面与本机后台服务的版本或身份指纹不一致，已主动停止连接。请完全退出所有 PiOS 窗口及后台进程后，重新打开桌面应用。" };
    default:
      return { title: "未能连接本机后台服务", hint: "暂时无法连接到本机后台服务，服务可能尚未就绪或已异常退出。请点击重试连接，或完全退出桌面应用后重新启动。" };
  }
}

export function StartupGate({ state, errorCode, recoveringRestart = false, platform, remoteInfo, reason, onRetry }: StartupGateProps) {
  if (state === "remote_pair" && remoteInfo) return <RemotePairingGate info={remoteInfo} reason={reason} onPaired={onRetry} />;
  const safeState = state === "remote_pair" ? "checking" : state;
  const copy: GateCopy = safeState === "blocked"
    ? resolveBlockedCopy(errorCode, platform ?? detectConsolePlatform())
    : safeState === "external"
      ? { title: "请从桌面应用打开", hint: "浏览器直接打开不会寻找或连接本机服务。请从安装好的 PiOS 桌面应用中启动。" }
      : recoveringRestart
        ? { title: "正在等待新版服务就绪", hint: "正在完成安全重启并重新衔接本机服务，请稍候片刻。" }
        : { title: "正在核验本机服务", hint: "正在检查当前实例、版本和本机私有连接，请稍候。" };

  return (
    <section className="gate-shell" data-state={safeState}>
      <header className="brand" style={{ padding: 0 }}>
        <span className="brand-mark"><BrandIcon /></span>
        <strong className="brand-name">{product.productName}</strong>
        <span style={{ color: "var(--text-tertiary)", fontSize: 13 }}>{product.zhName}</span>
      </header>
      <div className="gate-card" role="status" aria-live="polite">
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--text-secondary)" }}>
          <span className={safeState === "blocked" ? "dot warn" : "dot accent"} />
          <span>安全启动检查</span>
        </div>
        <h1>{copy.title}</h1>
        <p>{copy.hint}</p>
        {safeState !== "external" && (
          <div>
            <button type="button" className="btn btn-primary" onClick={onRetry} disabled={safeState === "checking"}>
              {safeState === "checking" ? "核验中…" : "重试连接"}
            </button>
          </div>
        )}
      </div>
      <footer className="gate-foot">
        <span>本机独立运行</span>
        <span>{product.buildId}</span>
      </footer>
    </section>
  );
}
