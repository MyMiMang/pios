import type {
  ErrorCode, FullAccessAsk, FullAccessCover, FullAccessGuard,
} from "@pios/contracts";

/** Plain-words wording for the one-switch "full access" feature. No field names ever reach the screen. */

export const COVER_TEXT: Readonly<Record<FullAccessCover, { readonly name: string; readonly help: string }>> = {
  builtinBrowser: { name: "内置浏览器", help: "派司和成员查资料、操作网页，不用再单独批准" },
  assistantDesktop: { name: "助理电脑", help: "派司和成员在 PiOS 自己的虚拟桌面里干活" },
  hostControl: { name: "操作本机应用与桌面", help: "派司和成员可直接操作你这台电脑上的应用、鼠标和键盘" },
  toolApprovals: { name: "本机项目读写与工具操作", help: "可直接读写本机任意项目与目录、只读查看本机其他软件目录与数据库、复用本机 Git/SSH 登录态并自动放行工具操作" },
  computerApprovals: { name: "电脑类的确认", help: "操作电脑前要你点头的步骤，自动放行" },
  orgApprovals: { name: "小组与成员调整的确认", help: "调整小组和成员前要你点头的步骤，自动放行" },
};

export const ASK_TEXT: Readonly<Record<FullAccessAsk, { readonly name: string; readonly help: string }>> = {
  outbound: { name: "对外发送", help: "给外部联系人发邮件、消息，每次仍等你点头" },
  question: { name: "向你提问", help: "派司或成员需要你拿主意时，仍会停下来问你" },
};

export const GUARD_TEXT: Readonly<Record<FullAccessGuard, { readonly name: string; readonly help: string }>> = {
  secure_input: { name: "系统密码框和锁屏", help: "一律不碰，并马上通知你" },
  credentials: { name: "明文密钥与敏感凭据", help: "严禁读取或外传明文密钥、令牌等敏感凭据" },
  app_isolation: { name: "软件自身核心数据与活跃库防写红线", help: "PiOS 自身核心数据始终隔离保护；完全权限下可只读查看其他软件目录与数据库，但严禁直接改写运行中软件的活跃数据库" },
  captcha_login: { name: "网站登录和验证码", help: "停下来，等你本人接管" },
};

export type JumpTarget = "driver" | "engines";

export interface UnavailableInfo {
  readonly cover: FullAccessCover;
  readonly text: string;
  readonly actionLabel: string | null;
  readonly target: JumpTarget | null;
}

export function describeUnavailable(cover: FullAccessCover): UnavailableInfo {
  switch (cover) {
    case "hostControl":
      return { cover, text: "操作你这台电脑：已放开，但还用不了——本机操控驱动还没装好。", actionLabel: "去安装驱动", target: "driver" };
    case "assistantDesktop":
      return { cover, text: "助理电脑：已放开，但还用不了——助理电脑还没准备好。", actionLabel: "去看准备情况", target: "engines" };
    case "builtinBrowser":
      return { cover, text: "内置浏览器：已放开，但还用不了——这台电脑上没检测到可用的浏览器。", actionLabel: "去看准备情况", target: "engines" };
    default:
      return { cover, text: `${COVER_TEXT[cover].name}：已放开，但暂时还用不了。`, actionLabel: null, target: null };
  }
}

export function permissionErrorText(code: ErrorCode | "transport_error"): string {
  switch (code) {
    case "denied": return "请先完成 PiOS 初始化，再来设置完全权限。";
    case "conflict":
    case "stale_version": return "完全权限刚刚有变动，请重新读取后再试。";
    case "busy": return "还有操作正在进行，请稍后再切换完全权限。";
    case "bad_request": return "这次权限切换没有通过检查，请重新打开设置后再试。";
    default: return "完全权限的状态未确认，请重新读取。";
  }
}
