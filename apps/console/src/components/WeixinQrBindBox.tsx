import { useEffect, useMemo, useRef, useState } from "react";
import type { ExtChannelView, ExtVoiceReplyMode } from "@pios/contracts";
import { encodeQrMatrix, qrSvgPath } from "../api/qr-svg.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

interface WeixinQrBindBoxProps {
  readonly phase3: Phase3Actions;
  readonly channelId?: string | undefined;
  readonly name: string;
  readonly endpoint: string;
  readonly proxyId: string | null;
  readonly voiceReplyMode: ExtVoiceReplyMode;
  readonly onBound: (channel: ExtChannelView) => void;
}

type QrState = "idle" | "loading" | "wait" | "scanned" | "confirmed" | "expired" | "error";

export function WeixinQrBindBox({
  phase3,
  channelId,
  name,
  endpoint,
  proxyId,
  voiceReplyMode,
  onBound,
}: WeixinQrBindBoxProps) {
  const [qrState, setQrState] = useState<QrState>("idle");
  const [qrcode, setQrcode] = useState<string>("");
  const [qrcodeUrl, setQrcodeUrl] = useState<string>("");
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRunRef = useRef(0);

  const stopPolling = () => {
    activeRunRef.current += 1;
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => () => { stopPolling(); }, []);

  const startQr = async () => {
    if (!phase3.startWeixinQr || !phase3.pollWeixinQr) {
      setErrMsg("当前环境暂不支持微信扫码绑定。");
      setQrState("error");
      return;
    }
    stopPolling();
    const runId = activeRunRef.current;
    setQrState("loading");
    setErrMsg(null);
    const started = await phase3.startWeixinQr({ endpoint: endpoint.trim() || null, proxyId });
    if (runId !== activeRunRef.current) return;
    if (!started.ok) {
      setQrState("error");
      setErrMsg(started.message);
      return;
    }
    setQrcode(started.value.qrcode);
    setQrcodeUrl(started.value.qrcodeUrl);
    setQrState("wait");

    const schedulePoll = (delayMs: number) => {
      pollTimerRef.current = setTimeout(async () => {
        if (runId !== activeRunRef.current || !phase3.pollWeixinQr) return;
        const polled = await phase3.pollWeixinQr({
          qrcode: started.value.qrcode,
          channelId: channelId ?? null,
          name: name.trim() || "微信 ClawBot",
          endpoint: endpoint.trim() || null,
          proxyId,
          voiceReplyMode,
        });
        if (runId !== activeRunRef.current) return;
        if (!polled.ok) {
          setQrState("error");
          setErrMsg(polled.message);
          return;
        }
        const status = polled.value.status;
        if (status === "confirmed") {
          setQrState("confirmed");
          if (polled.value.channel) onBound(polled.value.channel);
          return;
        }
        if (status === "expired") {
          setQrState("expired");
          return;
        }
        setQrState(status === "scanned" ? "scanned" : "wait");
        schedulePoll(1800);
      }, delayMs);
    };
    schedulePoll(1200);
  };

  const qrMatrix = useMemo(() => {
    if (!qrcodeUrl || qrcodeUrl.startsWith("data:image/")) return null;
    return encodeQrMatrix(qrcodeUrl);
  }, [qrcodeUrl]);

  const statusText =
    qrState === "loading" ? "正在向微信 iLink 申请登录二维码…"
      : qrState === "wait" ? "请用手机微信扫描二维码（绑定后自动将你的账号设为主人白名单）"
        : qrState === "scanned" ? "已扫码，请在手机微信上点击「确认登录」…"
          : qrState === "confirmed" ? "微信已绑定成功，双向通道已自动启动。"
            : qrState === "expired" ? "二维码已过期，请点击重新生成。"
              : null;

  return (
    <div className="weixin-qr-panel" data-weixin-qr-panel="true">
      <div className="weixin-qr-head">
        <span className="set-title-inline">
          <strong>官方微信 ClawBot 扫码绑定</strong>
          <SettingHelpTip
            label="微信 ClawBot 扫码说明"
            text="采用腾讯官方 OpenClaw iLink 协议（ilinkai.weixin.qq.com），本机主动出站长轮询，无需公网域名或内网穿透；扫码凭据仅加密存于本机。"
          />
        </span>
        <div className="skill-toolbar-actions">
          <button
            type="button"
            id="btn-weixin-qr-start"
            className="btn btn-sm btn-primary"
            disabled={qrState === "loading"}
            onClick={() => void startQr()}
          >
            {qrState === "loading" ? "生成中…" : qrcode ? "刷新二维码" : "生成微信登录二维码"}
          </button>
          {(qrState === "wait" || qrState === "scanned") && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => { stopPolling(); setQrState("idle"); setQrcode(""); setQrcodeUrl(""); }}
            >
              取消
            </button>
          )}
        </div>
      </div>

      {qrcodeUrl && (qrState === "wait" || qrState === "scanned" || qrState === "expired") && (
        <div className="weixin-qr-body" data-weixin-qr-state={qrState}>
          <div className="weixin-qr-box" aria-label="微信 ClawBot 扫码二维码">
            {qrcodeUrl.startsWith("data:image/") ? (
              <img src={qrcodeUrl} alt="微信登录二维码" width={168} height={168} />
            ) : qrMatrix ? (
              <svg
                className="weixin-qr-svg"
                viewBox={`-4 -4 ${qrMatrix.size + 8} ${qrMatrix.size + 8}`}
                width={168}
                height={168}
                role="img"
                aria-label="微信登录二维码"
                shapeRendering="crispEdges"
              >
                <rect x={-4} y={-4} width={qrMatrix.size + 8} height={qrMatrix.size + 8} fill="#ffffff" />
                <path d={qrSvgPath(qrMatrix)} fill="#111111" />
              </svg>
            ) : (
              <div className="set-row-desc" style={{ wordBreak: "break-all" }}>{qrcodeUrl}</div>
            )}
          </div>
          {statusText && <div className="set-row-desc">{statusText}</div>}
        </div>
      )}

      {!qrcodeUrl && statusText && <div className="set-row-desc">{statusText}</div>}
      {qrState === "confirmed" && statusText && <div className="tag tag-ok">{statusText}</div>}
      {errMsg && <div className="release-warn-box" role="alert">{errMsg}</div>}
    </div>
  );
}
