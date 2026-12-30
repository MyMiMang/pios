import { ATTACHMENT_LIBRARY_MAX_ITEMS, ATTACHMENT_MAX_FILE_BYTES, formatAttachmentBytes } from "@pios/contracts";
import type { ErrorCode, IpcErrorReason, IpcResult } from "@pios/contracts";
import {
  isKnownIpcErrorReason, ownerActionFallbackErrorText, resolveSpecificIpcErrorMessage,
  runControlFallbackErrorText, sanitizeIpcErrorDetail, shouldRefreshForIpcErrorReason, voiceFallbackErrorText,
} from "./ipc-error-reasons.ts";
import { permissionErrorText } from "./permissions-format.ts";

const KNOWN_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  "unauthorized",
  "origin_denied",
  "bad_request",
  "not_found",
  "replay",
  "denied",
  "cursor_expired",
  "stale_version",
  "unavailable",
  "identity_mismatch",
  "forbidden_port",
  "conflict",
  "paused",
  "circuit_open",
  "busy",
  "integrity_error",
  "proxy_unavailable",
  "provider_rejected",
  "transport_failed",
  "request_timeout",
  "model_unavailable", "route_unavailable",
  "integrity_mismatch",
  "unsafe_archive",
  "not_installed",
  "unsupported_platform",
  "login_required",
  "quota_exhausted",
  "rate_limited",
  "login_failed",
  "probe_failed",
  "confirmation_required",
  "cancelled",
]);

const REFRESH_CODES: ReadonlySet<string> = new Set<ErrorCode>(["conflict", "stale_version", "cursor_expired", "busy"]);

export type CommandErrorContext =
  | "general"
  | "message_submit_mission"
  | "runtime_settings"
  | "api_discovery"
  | "api_test"
  | "channel_remove"
  | "channel_update"
  | "cli_manage"
  | "approval"
  | "company_models"
  | "onboarding"
  | "artifact"
  | "tools_policy"
  | "browser_control"
  | "browser_release"
  | "artifact_revise"
  | "learning_rule"
  | "learning_memory"
  | "learning_evolution"
  | "tools_skills"
  | "tools_mcp"
  | "file_import"
  | "artifact_read"
  | "owner_org"
  | "host_driver"
  | "hindsight"
  | "permissions"
  | "workspace_dir"
  | "pi_mcp"
  | "pi_prompts"
  | "owner_retry"
  | "owner_resolve"
  | "run_control" | "voice" | "head_decision";

export class ConsoleApiError extends Error {
  readonly code: ErrorCode | "transport_error";
  readonly reason?: IpcErrorReason | undefined;
  readonly detail?: string | undefined;
  readonly userMessage: string;
  readonly needsRefresh: boolean;

  constructor(
    code: ErrorCode | "transport_error",
    context: CommandErrorContext = "general",
    reason?: IpcErrorReason,
    detail?: string,
  ) {
    const safeReason = isKnownIpcErrorReason(reason) ? reason : undefined;
    const safeDetail = sanitizeIpcErrorDetail(detail);
    const userMessage = mapErrorCodeToChinese(code, context, safeReason, safeDetail);
    super(userMessage);
    this.name = "ConsoleApiError";
    this.code = code;
    this.reason = safeReason;
    this.detail = safeDetail;
    this.userMessage = userMessage;
    this.needsRefresh = REFRESH_CODES.has(code) || shouldRefreshForIpcErrorReason(safeReason);
  }
}

/** Network-class failures where a fixed proxy is the natural next thing to try. */
export function isNetworkFailureCode(code: ErrorCode | null | undefined): boolean {
  return code === "transport_failed" || code === "request_timeout" || code === "proxy_unavailable";
}

function cliSpecificText(code: ErrorCode): string | null {
  switch (code) {
    case "login_required":
      return "尚未登录，请先点「登录」完成官方授权。";
    case "quota_exhausted":
      return "当前渠道可用账号的额度已全部用完，已自动标记冷却。你可以补充新账号，或等冷却结束后再试。";
    case "rate_limited":
      return "当前渠道请求触发了频率限制，已自动标记短暂冷却，稍后再试或补充同渠道备用账号。";
    case "model_unavailable":
      return "已登录，但这个账号下暂未返回可用模型，请稍后点「刷新模型」重试。";
    case "login_failed":
      return "官方授权登录未能完成，请重试或检查网络与固定代理设置。";
    case "probe_failed":
      return "暂时无法核实登录状态或模型列表，请稍后点「刷新模型」再试。";
    case "bad_request":
      return "官方下载地址或安装请求没有通过检查，已自动停下，请刷新页面后重试。";
    case "denied":
      return "安全限制拦截了这次访问：当前网络策略或隔离规则不允许连接该地址，请检查网络或固定代理设置。";
    case "forbidden_port":
      return "这个地址使用了受保护的端口，已被拦截，请检查固定代理的地址或网络设置。";
    case "proxy_unavailable":
      return "固定代理连不上，已拦截直连，请检查代理服务是否在线，或换一个固定代理再试。";
    case "transport_failed":
      return "网络连接失败，请检查网络；访问官方站点不稳定时，可配置固定代理后重试。";
    case "provider_rejected":
      return "官方服务拒绝了请求或返回的内容异常，请稍后再试。";
    case "request_timeout":
      return "连接超时，请检查网络；必要时配置固定代理后重试。";
    case "integrity_mismatch":
      return "下载的文件没有通过官方完整性校验，已自动丢弃，请重试。";
    case "unsafe_archive":
      return "下载的压缩包内容不安全，已自动拦截并清理，请重试。";
    case "integrity_error":
      return "本地组件文件状态异常，已停止使用，请重新安装。";
    case "not_installed":
      return "该组件尚未安装，请先点「一键安装」。";
    case "unsupported_platform":
      return "当前电脑系统暂未提供该组件的官方发布包。";
    case "busy":
      return "该官方工具正在执行安装、登录或状态检测（或仍有该工具的对话在运行），暂时无法执行这项操作。请等当前操作完成后再试，或先点取消。";
    case "cancelled":
      return "已取消本次操作。";
    case "conflict":
      return "当前没有正在进行中的对应操作，已为你同步最新状态。";
    case "unauthorized":
      return "认证未通过，请重新完成官方登录。";
    default:
      return null;
  }
}

export function formatCliInlineError(code: ErrorCode | null): string | null {
  if (!code) return null;
  return cliSpecificText(code) ?? "操作未能完成，请稍后重试。";
}

export function formatHostDriverInlineError(code: ErrorCode | null): string | null {
  if (!code) return null;
  switch (code) {
    case "unsupported_platform":
      return "当前电脑系统平台暂不支持本机操控独立驱动。";
    case "integrity_mismatch":
      return "下载的安装包官方校验值不匹配，已自动丢弃并拦截安装，请检查网络或固定代理后再试。";
    case "unsafe_archive":
      return "检测到安装包内容或压缩路径不安全，已自动拦截并清理暂存文件。";
    case "identity_mismatch":
      return "检测到本机驱动程序或版本身份核验不一致，为保障安全已停止加载，请尝试重新安装。";
    case "integrity_error":
      return "本地驱动目录状态异常，已停止覆盖未知文件，请检查本机环境后再试。";
    case "proxy_unavailable":
      return "指定的固定代理连不上，已拦截直连，请检查代理服务是否在线或改选不设代理。";
    case "transport_failed":
      return "下载独立驱动时网络连接失败，请检查网络或固定代理设置后再试。";
    case "provider_rejected":
      return "下载站拒绝了请求或返回的内容不对，请检查加速前缀，或稍后再试。";
    case "request_timeout":
      return "下载独立驱动超时，请检查网络或固定代理设置后重试。";
    case "cancelled":
      return "已取消本机驱动安装。";
    case "busy":
      return "当前正有本机操控任务、待确认动作或安装作业在进行，请先等它结束或暂停后再操作。";
    case "conflict":
      return "当前没有正在进行的安装任务，已为你同步最新状态。";
    case "denied":
      return "安全保护拦截了本次访问（禁止非官方跳转或当前处于离线限制），请检查网络与固定代理配置。";
    case "bad_request":
      return "请检查下载加速前缀和固定代理，修改后再试。";
    case "forbidden_port":
      return "这个下载地址或代理使用了受保护的端口，请换一个加速前缀或代理。";
    default:
      return "独立驱动操作未能完成，请稍后重试。";
  }
}

function hindsightErrorText(code: ErrorCode): string | null {
  switch (code) {
    case "busy":
      return "语义记忆引擎正在安装、启动或重建索引，请等它结束后再操作。";
    case "conflict":
      return "现在的状态不适合这个操作（比如还没开启，或没有进行中的安装），已为你刷新最新状态。";
    case "bad_request":
      return "设置内容没有通过检查，请核对远程服务地址（须以 https:// 开头，或是本机地址）后再保存。";
    case "denied":
      return "安全保护拦截了这次操作，请检查服务地址和网络设置。";
    case "proxy_unavailable":
      return "所选固定代理不存在或连不上，请换一个，或选「不设代理」。";
    case "not_installed":
      return "还没有安装，请先点「一键安装」。";
    default:
      return cliSpecificText(code);
  }
}

function channelUpdateErrorText(code: ErrorCode | "transport_error"): string | null {
  switch (code) {
    case "conflict":
      return "保存被拦下了：如果你去掉了某个型号，请先给用到它的成员换个模型、并取消启用后再移除；如果改了地址或协议，请先核对并勾选安全确认。";
    case "busy":
      return "另一项设置保存或账号切换正在提交中，暂时未能写入这次修改。请稍等 1–2 秒后再重试保存。";
    case "bad_request":
      return "请检查服务地址（须是安全网址或本机地址，不带账号密码和参数）、协议、模型清单与账号设置后再保存。";
    case "denied":
      return "安全保护拦截了这次修改：请确认地址安全，免密钥只限「OpenAI 兼容」协议，官方订阅工具不能在这里编辑。";
    case "not_found":
      return "这个渠道或账号已经不存在，已为你刷新最新列表。";
    case "proxy_unavailable":
      return "所选固定代理不存在或连不上，请换一个固定代理，或选「不设代理」。";
    case "stale_version":
      return "配置刚刚被更新过，已为你刷新最新内容，请重新核对后再保存。";
    default:
      return null;
  }
}

export function mapErrorCodeToChinese(
  code: ErrorCode | "transport_error",
  context: CommandErrorContext = "general",
  reason?: IpcErrorReason,
  detail?: string,
): string {
  const specific = resolveSpecificIpcErrorMessage(reason, detail, context);
  if (specific) return specific;
  if (context === "voice") {
    const voiceMsg = voiceFallbackErrorText(code);
    if (voiceMsg) return voiceMsg;
  }
  if (context === "run_control") return runControlFallbackErrorText(code);
  if (context === "owner_retry" || context === "owner_resolve" || context === "head_decision") {
    const ownerText = ownerActionFallbackErrorText(code, context);
    if (ownerText) return ownerText;
  }
  if (context === "host_driver") {
    if (code === "transport_error") {
      return "暂时连不上本机服务，请稍后重试。";
    }
    return formatHostDriverInlineError(code) ?? "独立驱动操作未能完成，请稍后重试。";
  }
  if (context === "cli_manage" && code !== "transport_error") {
    const specific = cliSpecificText(code);
    if (specific) return specific;
  }
  if (context === "permissions") return permissionErrorText(code);
  if (context === "hindsight" && code !== "transport_error") {
    const text = hindsightErrorText(code);
    if (text) return text;
  }
  if (context === "channel_update") {
    const text = channelUpdateErrorText(code);
    if (text) return text;
  }
  if (code === "proxy_unavailable") {
    return "固定代理连不上，已拦截直连，请检查代理服务是否在线。";
  }
  if (code === "provider_rejected") {
    return context === "api_discovery" || context === "api_test"
      ? "地址填错了、接口不兼容，或服务商拒绝了模型列表请求，请核对地址和协议类型。"
      : "对方服务拒绝了请求或返回的目录无效，请稍后再试。";
  }
  if (code === "model_unavailable") {
    return context === "cli_manage"
      ? "已登录，但未在这个账号下找到可用模型。"
      : "服务已连通，但未在模型列表里找到指定型号。";
  }
  if (code === "request_timeout") {
    if (context === "tools_mcp") {
      return "连接这个本地扩展超时，请确认扩展服务已经在本机启动运行。";
    }
    return "连接超时，请检查网络、服务地址或固定代理后再试。";
  }
  if (code === "transport_failed") {
    if (context === "tools_mcp") {
      return "连不上这个本地扩展服务，请检查服务是否已启动以及端口和路径是否填写正确。";
    }
    return context === "api_discovery" || context === "api_test"
      ? "连不上这个地址，请检查网址是否填写正确，或本地服务是否已经启动。"
      : "网络连接失败，请检查网络和代理设置后再试。";
  }
  if (code === "not_installed") {
    return "这个官方组件尚未安装，请先点「一键安装」。";
  }
  if (code === "unsupported_platform") {
    return "当前电脑系统暂未提供该官方组件的发布版本。";
  }
  if (code === "integrity_mismatch" || code === "unsafe_archive") {
    return "下载文件完整性校验未通过或压缩包不安全，已自动拦截清理，请稍后重试。";
  }
  if (code === "login_required") {
    return "这个账号尚未登录，请先完成官方授权登录。";
  }
  if (code === "quota_exhausted") {
    return "当前渠道可用账号的额度已全部用完，已自动标记冷却。你可以补充新账号，或等冷却结束后再试。";
  }
  if (code === "rate_limited") {
    return "当前渠道请求触发了频率限制，已自动标记短暂冷却，稍后再试或补充同渠道备用账号。";
  }
  if (code === "login_failed") {
    return "官方授权登录未能完成，请重新尝试或检查网络与代理设置。";
  }
  if (code === "probe_failed") {
    return "暂时无法核实登录状态或模型目录，请稍后点「刷新模型」重试。";
  }
  if (code === "confirmation_required") {
    return "这项操作会影响整个项目，需要明确二次确认后才会执行。";
  }
  if (code === "cancelled") {
    return "已取消本次操作。";
  }

  if (code === "busy") {
    if (context === "message_submit_mission") {
      return "这个项目已经进入收尾复核，暂时收不进新补充。已帮你刷新最新进度，你可以直接查看结果或另发一条新消息。";
    }
    if (context === "channel_remove") {
      return "这个渠道当前还有进行中的对话或任务请求，无法直接删除。请等它们结束或中止后再试，或先到「模型与分流」切换默认模型。";
    }
    if (context === "cli_manage") {
      return "该官方工具正在执行安装、登录或状态检测（或仍有该工具的对话在运行），暂时无法执行这项操作。请等当前操作完成后再试，或先点取消。";
    }
    if (context === "runtime_settings") {
      return "另一项设置保存或账号切换正在提交中（或对应的官方工具正在执行安装、登录或检测），暂时未能保存这次修改。请稍等 1–2 秒，或等当前安装/登录完成后再重试保存。";
    }
    return "另一项操作正在处理中，暂时未能提交这次请求。请稍等 1–2 秒后再试。";
  }

  if (code === "conflict") {
    if (context === "channel_remove") {
      return "这个渠道的模型还有派司或成员在用，请先给他们换个模型、并取消启用后再删。";
    }
    if (context === "api_discovery" || context === "api_test") {
      return "更改地址或协议并沿用旧密钥时，请先确认允许将旧密钥发往新地址后再试。";
    }
    if (context === "cli_manage") {
      return "当前没有正在进行中的对应操作，已为你同步最新状态。";
    }
    if (context === "approval") {
      return "这张确认卡的状态刚刚变动过，已同步最新进度，请核对后再决定。";
    }
    if (context === "company_models") {
      return "请先等正在运行的任务结束或暂停，再调整已启用模型范围。";
    }
    if (context === "runtime_settings") {
      return "设置刚刚被更新过，或目标代理仍绑定着账号（请先改绑再删）。已为你同步最新配置。";
    }
    if (context === "tools_policy") {
      return "工具与电脑设置刚刚变动过，已同步最新配置，请核对后再切换。";
    }
    if (context === "browser_release") {
      return "页面上的验证或登录还没完成，完成后再点交回；若网页控制权已变动，已为你同步最新现场。";
    }
    if (context === "browser_control") {
      return "网页控制权或当前项目状态刚刚变动过，已为你同步最新现场，请查看后再操作。";
    }
    if (context === "artifact_revise") {
      return "这份文件当前不能按该请求续改，或同一条改版要求已提交过不同内容。已同步最新列表，请确认后再试。";
    }
    if (context === "learning_rule") {
      return "规矩库刚刚有变动，或这条内容与现有规矩重复、已永久撤销过不可复活。已为你刷新最新规矩列表。";
    }
    if (context === "learning_memory") {
      return "这条记录刚刚更新、已被晋升过，或所属小组已归档。已为你同步最新列表。";
    }
    if (context === "learning_evolution") {
      return "这条改进建议的状态刚刚变化（例如试用已计次或已到期），或同主题已有更新版本。已为你刷新最新状态。";
    }
    if (context === "tools_skills") {
      return "同名技能已存在或刚有新版本；导入文件夹/压缩包如需替换请勾选「覆盖更新」，发布新版请先刷新核对。";
    }
    if (context === "tools_mcp") {
      return "更换扩展地址必须重新填写访问令牌，系统绝不把旧令牌发给新地址；或当前配置已更新，请确认后再试。";
    }
    if (context === "file_import") {
      return `参考资料库已达上限（最多 ${ATTACHMENT_LIBRARY_MAX_ITEMS} 份），请先移除不再需要的旧资料后再导入。`;
    }
    if (context === "owner_org") {
      return "这个小组还有没做完的工作或待你确认的卡片（或成员状态刚变动），请先处理完再操作；已为你同步最新状态。";
    }
    return "当前状态刚刚有新变化，已帮你同步到最新内容，请核对后再操作。";
  }

  if (code === "unavailable") {
    if (context === "tools_mcp" || context === "pi_mcp") {
      return "暂时连不上这个扩展服务，请确认命令或服务地址可用且接口协议兼容。";
    }
    if (context === "tools_policy" || context === "browser_control" || context === "browser_release") {
      return "本机尚未配备可用的独立浏览器或桌面引擎，当前不可开启使用。";
    }
    return "暂时连不上本机服务或所选模型渠道，请检查网络、代理或桌面服务状态后再试。";
  }

  if (code === "denied") {
    if (context === "workspace_dir") {
      return "安全保护拦截了这个路径：不能绑定系统目录、家目录根路径、密钥目录或受保护路径，请选择具体的项目文件夹。";
    }
    if (context === "pi_mcp") {
      return "安全保护拦截了这次扩展访问（例如离线模式仅允许本机地址或路径不合规），请检查配置。";
    }
    if (context === "tools_mcp") {
      return "安全保护拦截了这个地址：私有扩展仅限本机回环地址（127.0.0.1），禁止外部域名或附带参数。";
    }
    if (context === "owner_org") {
      return "所选模型或工具能力不在已启用范围内，或该角色不可直接停用（派司与小组组长不可单独停用）。";
    }
    if (context === "api_discovery" || context === "api_test") {
      return "安全保护拦截了这个地址，请确认使用安全的线上网址或本机服务地址，且不要在网址里附带账号密码或参数。";
    }
    if (context === "cli_manage") {
      return "当前网络策略或离线限制阻止了官方组件访问，请检查网络或代理设置。";
    }
    if (context === "tools_policy") {
      return "当前安全保护边界不允许调整这项开关，已保留现有设置。";
    }
    if (context === "browser_control" || context === "browser_release") {
      return "独立内置浏览器当前未开启或不在可接管状态，已同步最新现场。";
    }
    if (context === "artifact_revise") {
      return "当前安全规则或所选模型能力不允许直接续改这份文件，请确认派司模型支持完整调度能力后再试。";
    }
    if (context === "learning_rule") {
      return "规矩内容包含敏感凭据或安全保护词，未予保存，请改成常规工作要求后再试。";
    }
    if (context === "learning_memory") {
      return "内容包含文件路径、联系方式、敏感信息或私有原文摘录，请改写为通用做法后再发布。";
    }
    if (context === "learning_evolution") {
      return "这条建议触及安全保护红线、包含敏感信息或属于仅限人工审阅的软件建议，不能直接试用或生效。";
    }
    return "当前安全规则不允许执行这一步，请检查填写的认证方式、权限或限制条件。";
  }

  if (code === "paused") {
    if (context === "browser_control" || context === "browser_release") {
      return "这件事当前处于暂停状态，对应的独立浏览器已安全关闭，不能再接管或交回。";
    }
    return "这件事当前处于暂停状态，如需继续请先点恢复。";
  }

  if (code === "bad_request") {
    if (context === "api_discovery" || context === "api_test") {
      return "请检查填写的服务地址格式和密钥，地址须以安全网址或本机地址开头，且不能带多余参数。";
    }
    if (context === "cli_manage") {
      return "请求信息不完整，请刷新后重试。";
    }
    if (context === "tools_policy") {
      return "未检测到需要改动的开关项，请重新确认后再保存。";
    }
    if (context === "artifact_revise") {
      return "请先写明想怎么修改这份文件，再发给小组。";
    }
    if (context === "browser_control" || context === "browser_release") {
      return "当前现场信息不完整，已为你刷新最新状态。";
    }
    if (context === "learning_rule") {
      return "请检查规矩标题（不超过 120 字）与正文（不超过 2048 字）是否填写完整。";
    }
    if (context === "learning_memory") {
      return "请检查标题（不超过 120 字）与脱敏概括（不超过 1024 字）是否填写完整。";
    }
    if (context === "learning_evolution") {
      return "请检查主题代号、问题与做法说明、至少勾选一条真实记录与一项核查要点，或核对试用次数（1–100 次）与有效期（1–30 天）。";
    }
    if (context === "workspace_dir") {
      return "请输入完整的本机文件夹绝对路径（例如 /Users/你的名字/Projects/demo）。";
    }
    if (context === "pi_mcp") {
      return "请检查扩展标识（小写字母开头、字母数字短横线）、执行命令或接口地址及环境变量名格式是否正确。";
    }
    if (context === "pi_prompts") {
      return "请检查模板名称（小写字母开头、字母数字和单个短横线，最多 48 字）与模板正文是否完整。";
    }
    if (context === "tools_skills") {
      return "请检查技能标识与 SKILL.md 内容：标识需以小写字母开头、仅含小写字母数字和单个短横线（最多 32 字）；带头部信息的 SKILL.md 需包含有效的 name 和 description，正文不能为空且不超过 32 KB。";
    }
    if (context === "tools_mcp") {
      return "请检查扩展标识、本机回环地址（如 http://127.0.0.1:端口/路径）、访问令牌（16 位以上字符）以及工具映射是否填写正确。";
    }
    if (context === "file_import") {
      return `没有导入成功。请检查文件名里有没有路径符号；单个文件上限是 ${formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES)}，如果文件太大，请在本机压缩或拆分后重试。`;
    }
    if (context === "owner_org") {
      return "请把小组或成员的名称、职责、人设和模型信息填写完整后再提交。";
    }
    return "填写的信息格式有误，请检查名称、接口地址、代理格式或必填项后再试。";
  }

  if (code === "unauthorized") {
    if (context === "tools_mcp") {
      return "本地扩展拒绝了这个访问令牌，请核对后重试。";
    }
    if (context === "api_discovery" || context === "api_test") {
      return "密钥无效或无权访问，请检查访问密钥后再试。";
    }
    if (context === "cli_manage") {
      return "认证未通过，请重新完成官方登录。";
    }
    return "本机安全连接需要重新核验，请回到桌面应用重试。";
  }

  switch (code) {
    case "stale_version":
      return "配置或模型选项刚刚更新过，已帮你同步最新状态，请重新确认。";
    case "cursor_expired":
      return "消息进度需要重新对齐，正在为你拉取最新记录。";
    case "not_found":
      if (context === "workspace_dir") {
        return "找不到这个文件夹，请确认路径存在且是一个真实文件夹后再保存。";
      }
      if (context === "runtime_settings" || context === "channel_remove" || context === "company_models") {
        return "找不到对应的模型渠道或账号，可能已被更新或移除，请刷新后核对最新列表。";
      }
      return context === "onboarding"
        ? "还没有完成初始设置，请先完成首次配置。"
        : "找不到这条记录，可能已经被更新或移除。";
    case "forbidden_port":
      return "这个地址使用了受保护端口，请更换其它可用端口。";
    case "circuit_open":
      return "这一步连续失败太多次，已自动停下来保护，请检查模型渠道后再试。";
    case "integrity_error":
      if (context === "artifact_read" || context === "file_import") {
        return "文件完整性校验未通过，为保护数据安全已停止读取。";
      }
      if (context === "tools_skills") {
        return "该技能历史版本校验异常，为保障安全已停止读取。";
      }
      return "文件校验未通过，为保护数据安全已停止读取。";
    case "origin_denied":
    case "replay":
    case "identity_mismatch":
      return "本机安全连接需要重新核验，请回到桌面应用重试。";
    case "route_unavailable":
      return "当前语音操控模型暂不可用于快慢回路，请在「设置 → 模型与连接 → 对话模型与智能分流」更换模型或恢复「跟随前台对话模型」。";
    case "transport_error":
    default:
      return "暂时连不上本机服务或所选模型渠道，请检查网络、代理或桌面服务状态后再试。";
  }
}

export function parseIpcEnvelope<T>(raw: unknown): IpcResult<T> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.ok === true && "value" in obj) {
    return { ok: true, value: obj.value as T };
  }
  if (obj.ok === false && typeof obj.code === "string" && KNOWN_CODES.has(obj.code)) {
    const reason = isKnownIpcErrorReason(obj.reason) ? obj.reason : undefined;
    const detail = sanitizeIpcErrorDetail(obj.detail);
    return {
      ok: false,
      code: obj.code as ErrorCode,
      ...(reason !== undefined ? { reason } : {}),
      ...(detail !== undefined ? { detail } : {}),
    };
  }
  return null;
}

/** The failure code worth pinning on a card; busy/conflict mean "something else is running", so no. */
export function persistentFailureCode(err: unknown): ErrorCode | null {
  if (!(err instanceof ConsoleApiError)) return null;
  if (err.code === "transport_error" || err.code === "busy" || err.code === "conflict") return null;
  return err.code;
}

export function isConsoleApiError(err: unknown): err is ConsoleApiError {
  return err instanceof ConsoleApiError;
}
