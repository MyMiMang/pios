import { useCallback, useEffect, useRef, useState } from "react";
import type { HindsightStatus, ModelRef } from "@pios/contracts";
import {
  EMBEDDING_CHOICES, MODE_CHOICES, RERANKER_CHOICES, choiceLabel, hindsightIsBusy, validRemoteKey, type Choice,
} from "../api/hindsight-format.ts";
import { isSafeServiceAddress } from "../api/tools-admin-format.ts";
import type { HindsightActions } from "../state/useHindsightActions.ts";
import { HindsightModelPicker } from "./HindsightModelPicker.tsx";

interface SegProps<T extends string> {
  readonly label: string;
  readonly choices: readonly Choice<T>[];
  readonly value: T;
  readonly disabled: boolean;
  readonly dataKey: string;
  readonly onPick: (next: T) => void;
}

function Seg<T extends string>({ label, choices, value, disabled, dataKey, onPick }: SegProps<T>) {
  const current = choices.find(c => c.value === value);
  return (
    <div className="field-label">
      <span>{label}</span>
      <div className="seg-group" role="group" aria-label={label} style={{ flexWrap: "wrap" }}>
        {choices.map(c => (
          <button
            key={c.value}
            type="button"
            className="seg-btn"
            data-hs-choice={`${dataKey}:${c.value}`}
            aria-pressed={value === c.value}
            disabled={disabled}
            onClick={() => { if (value !== c.value) onPick(c.value); }}
          >
            {c.label}
          </button>
        ))}
      </div>
      {current && <span className="field-help">{current.help}</span>}
    </div>
  );
}

interface HindsightConfigFieldsProps {
  readonly status: HindsightStatus;
  readonly actions: HindsightActions;
  readonly allowedModels: readonly ModelRef[];
  readonly flatPrecision?: boolean;
}

type DestinationProps = Omit<HindsightConfigFieldsProps, "allowedModels">;

/** Clearing a credential is independent of the unsaved address and never selects a new service. */
function SavedKey({ status, actions, discardDraft }: DestinationProps & { readonly discardDraft: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const keyStatus = useRef<HTMLSpanElement>(null);
  const locked = actions.busyKey !== null || hindsightIsBusy(status);
  const saved = status.config.hasRemoteKey;
  const confirm = () => {
    if (!dialog.current?.open || !saved || locked) return;
    dialog.current.close();
    keyStatus.current?.focus();
    discardDraft();
    void actions.configure({ remoteKey: "" });
  };

  return (
    <div className="hs-key-status">
      <span ref={keyStatus} tabIndex={-1} role="status" className="field-help">
        {saved ? "已保存远程服务密钥" : "没有已保存的远程服务密钥"}
      </span>
      {saved && (
        <>
          <button
            id="hs-clear-key" type="button" className="btn btn-sm btn-danger-ghost"
            disabled={locked} aria-haspopup="dialog"
            onClick={() => {
              if (cancel.current) cancel.current.autofocus = true;
              dialog.current?.showModal();
            }}
          >清除已保存密钥</button>
          <dialog ref={dialog} id="hs-clear-dialog" aria-labelledby="hs-clear-title" aria-describedby="hs-clear-help">
            <div className="dlg-head"><h1 id="hs-clear-title">清除已保存的密钥？</h1></div>
            <div className="dlg-body scroller" id="hs-clear-help">
              只清除这里保存的密钥，不更换服务地址，也不会删除远程记忆。
              正在运行的服务可能重新连接。如果服务需要密钥，清除后要重新填写才能连接。
            </div>
            <div className="dlg-foot">
              <button ref={cancel} type="button" className="btn" onClick={() => dialog.current?.close()}>取消</button>
              <button id="hs-clear-confirm" type="button" className="btn btn-danger" disabled={locked} onClick={confirm}>
                确认清除
              </button>
            </div>
          </dialog>
        </>
      )}
    </div>
  );
}

function Destination({ status, actions }: DestinationProps) {
  const cfg = status.config;
  const locked = actions.busyKey !== null || hindsightIsBusy(status);
  const [remote, setRemote] = useState(cfg.mode === "remote");
  const [url, setUrl] = useState(cfg.remoteUrl && isSafeServiceAddress(cfg.remoteUrl, "memory") ? cfg.remoteUrl : "");
  const [touched, setTouched] = useState(false);
  const [blockedPaste, setBlockedPaste] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [keyState, setKeyState] = useState<"blank" | "valid" | "invalid">("blank");
  const forgetDraft = useCallback(() => {
    if (input.current) input.current.value = "";
    setKeyState("blank");
    setAgreed(false);
  }, []);

  useEffect(() => {
    forgetDraft();
    window.addEventListener("pagehide", forgetDraft);
    return () => window.removeEventListener("pagehide", forgetDraft);
  }, [forgetDraft, cfg.hasRemoteKey, cfg.enabled]);

  const addressChanged = url !== cfg.remoteUrl;
  const switching = cfg.mode !== "remote" || addressChanged;
  const badAddress = blockedPaste || !isSafeServiceAddress(url, "memory");
  const needsKey = cfg.hasRemoteKey && addressChanged && keyState !== "valid";
  const canSave = !locked && !badAddress && !needsKey && keyState !== "invalid"
    && (switching ? agreed : keyState === "valid");

  function save() {
    if (!canSave || !input.current) return;
    const value = input.current.value;
    const hasValue = value.trim() !== "";
    // Password managers may change a field without an input event. Never send such a value.
    if (hasValue !== (keyState === "valid") || (hasValue && !validRemoteKey(value))) {
      forgetDraft();
      return;
    }
    forgetDraft();
    void actions.configure({ mode: "remote", remoteUrl: url, ...(hasValue ? { remoteKey: value } : {}) });
  }

  return (
    <>
      <Seg
        label="运行位置" choices={MODE_CHOICES} value={remote ? "remote" : "local"}
        disabled={locked} dataKey="mode"
        onPick={mode => {
          forgetDraft();
          if (mode === "local" && cfg.mode === "remote") void actions.configure({ mode });
          else setRemote(mode === "remote");
        }}
      />
      {remote && (
        <div className="hs-remote" data-hs-remote="true">
          {cfg.mode !== "remote" && <span className="field-help">尚未切换。保存前仍使用本机设置。</span>}
          <div className="field-label">
            <label htmlFor="hs-service-url">远程服务地址</label>
            <input
              id="hs-service-url" inputMode="url" className="text-input" autoComplete="off"
              autoCorrect="off" autoCapitalize="none" spellCheck={false}
              disabled={locked} value={url} placeholder="https://memory.example.com"
              aria-describedby="hs-url-error" aria-invalid={badAddress && touched}
              onBlur={() => setTouched(true)}
              onPaste={event => {
                if (!isSafeServiceAddress(event.clipboardData.getData("text"), "memory")) {
                  event.preventDefault();
                  setBlockedPaste(true);
                  setTouched(true);
                  forgetDraft();
                }
              }}
              onChange={event => {
                setUrl(event.currentTarget.value);
                setBlockedPaste(false);
                forgetDraft();
              }}
            />
            <span id="hs-url-error" role="alert">
              {badAddress && touched && "请填有效的 HTTPS 地址，不带账号、密钥、参数或 #。仅本机 127.0.0.1 可用 HTTP。"}
            </span>
          </div>
          <div className="field-label">
            <label htmlFor="hs-service-key">访问密钥{cfg.hasRemoteKey ? "（已保存）" : ""}</label>
            <input
              ref={input} id="hs-service-key" type="password" autoComplete="new-password"
              autoCorrect="off" autoCapitalize="none" spellCheck={false} className="text-input"
              data-hs-remote-key="true" disabled={locked} aria-invalid={keyState === "invalid"}
              aria-describedby="hs-key-help hs-key-error"
              onInput={event => {
                const value = event.currentTarget.value;
                setKeyState(!value.trim() ? "blank" : validRemoteKey(value) ? "valid" : "invalid");
              }}
            />
            <span className="field-help" id="hs-key-help">同一地址留空保留原密钥；填写新密钥会替换旧的。保存后不再显示。</span>
            <span id="hs-key-error" role="alert">
              {keyState === "invalid" ? "请检查密钥长度，去掉空格和特殊空白字符。"
                : needsKey && !badAddress ? "换地址不能沿用旧密钥。请填写新密钥，或先清除已保存密钥。" : ""}
            </span>
          </div>
          {switching && (
            <label className="hs-consent">
              <input type="checkbox" checked={agreed} disabled={locked || badAddress || needsKey}
                onChange={event => setAgreed(event.currentTarget.checked)} />
              <span>我同意将允许同步的记忆内容和检索词发给这个服务。保存后可能立即连接。</span>
            </label>
          )}
          <div className="hs-actions">
            <button id="hs-save-remote" type="button" className="btn btn-sm btn-primary" disabled={!canSave} onClick={save}>
              {cfg.mode === "remote" ? "保存远程设置" : "保存并切到远程"}
            </button>
            {cfg.enabled && !switching && !badAddress && keyState === "blank" && status.state !== "ready" && (
              <button id="btn-hs-connect" type="button" className="btn btn-sm" disabled={locked}
                onClick={() => void actions.start()}>
                连接已保存的远程服务
              </button>
            )}
          </div>
        </div>
      )}
      {(remote || cfg.hasRemoteKey) && <SavedKey status={status} actions={actions} discardDraft={forgetDraft} />}
    </>
  );
}

/** Technical Hindsight settings (mode, remote endpoint, LLM, embedding & reranker). */
export function HindsightConfigFields({
  status, actions, allowedModels, flatPrecision = false,
}: HindsightConfigFieldsProps) {
  const cfg = status.config;
  const locked = actions.busyKey !== null || hindsightIsBusy(status);

  return (
    <div className="hs-fields" data-hs-fields="true">
      <Destination key={cfg.mode + ":" + (cfg.remoteUrl ?? "")} status={status} actions={actions} />
      {cfg.enabled && (
        <ModelFields
          status={status}
          actions={actions}
          allowedModels={allowedModels}
          disabled={locked}
          flatPrecision={flatPrecision}
        />
      )}
    </div>
  );
}

function ModelFields({
  status, actions, allowedModels, disabled: locked, flatPrecision = false,
}: HindsightConfigFieldsProps & { readonly disabled: boolean }) {
  const cfg = status.config;
  const precisionContent = (
    <div className="hs-fold-body" data-hs-precision="true">
      <Seg
        label="语义理解模型（向量模型）"
        choices={EMBEDDING_CHOICES}
        value={cfg.embeddingModel}
        disabled={locked}
        dataKey="embedding"
        onPick={embeddingModel => void actions.configure({ embeddingModel })}
      />
      <Seg
        label="结果精排（重排器）"
        choices={RERANKER_CHOICES}
        value={cfg.reranker}
        disabled={locked}
        dataKey="reranker"
        onPick={reranker => void actions.configure({ reranker })}
      />
      <span className="field-help">更换后，建议点「重建索引」，让已有记忆按新设置重新整理。</span>
    </div>
  );

  return (
    <>
      <div className="field-label">
        <span>记忆整理用的模型</span>
        <HindsightModelPicker
          id="hs-llm-picker"
          models={allowedModels}
          value={cfg.llmModel}
          disabled={locked}
          onChange={llmModel => void actions.configure({ llmModel })}
        />
        <span className="field-help">
          自动选择会先试派司的模型，再试已配置的其他可用 API 模型，可能产生费用。没有可用模型时，暂缓整理。
        </span>
      </div>

      {flatPrecision ? precisionContent : (
        <details className="fold-steps hs-fold" data-hs-precision="true">
          <summary>
            检索精度（{choiceLabel(EMBEDDING_CHOICES, cfg.embeddingModel)} · {choiceLabel(RERANKER_CHOICES, cfg.reranker)}）
          </summary>
          {precisionContent}
        </details>
      )}
    </>
  );
}
