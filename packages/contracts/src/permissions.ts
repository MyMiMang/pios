export type FullAccessCover = "builtinBrowser" | "assistantDesktop" | "hostControl"
  | "toolApprovals" | "computerApprovals" | "orgApprovals";
export type FullAccessAsk = "outbound" | "question";
export type FullAccessGuard = "secure_input" | "credentials" | "app_isolation" | "captcha_login";
export type FullAccessState = Readonly<{
  enabled: boolean; rev: number; changedAt: number | null;
  covers: readonly FullAccessCover[];      // 开启后放开的项（固定列表，供界面展示）
  stillAsks: readonly FullAccessAsk[];     // 即使开启仍需老板确认
  guards: readonly FullAccessGuard[];      // 永远硬拦的底线
  unavailable: readonly FullAccessCover[]; // 放开了但当前不可用的项（如驱动未装、助理电脑未就绪）
}>;
export type PermissionsCommand = Readonly<
  | { kind: "permissions.full.get" }
  | { kind: "permissions.full.set"; enabled: boolean; expectedRev: number }
>;
export type PermissionsReplies = Record<PermissionsCommand["kind"], FullAccessState>;
export function isPermissionsCommandName(name: string) {
  return /^permissions(?:\.|__)/i.test(name.normalize("NFKC"));
}
