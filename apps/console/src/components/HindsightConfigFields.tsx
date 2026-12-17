import { useEffect, useState } from "react";
import type { HindsightStatus, ModelRef } from "@pios/contracts";
import {
  EMBEDDING_CHOICES, MODE_CHOICES, RERANKER_CHOICES, choiceLabel, type Choice,
} from "../api/hindsight-format.ts";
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
}

/** Everyday settings stay in view; the two precision choices sit in a folded section. */
export function HindsightConfigFields({ status, actions, allowedModels }: HindsightConfigFieldsProps) {
  const cfg = status.config;
  const locked = actions.busyKey !== null || status.operation !== null;
  const [url, setUrl] = useState(cfg.remoteUrl ?? "");
  const [key, setKey] = useState("");

  useEffect(() => { setUrl(cfg.remoteUrl ?? ""); }, [cfg.remoteUrl]);

  const urlDirty = url.trim() !== (cfg.remoteUrl ?? "");
  const saveRemote = async () => {
    const ok = await actions.configure({
      remoteUrl: url.trim() === "" ? null : url.trim(),
      ...(key.trim() !== "" ? { remoteKey: key.trim() } : {}),
    });
    if (ok) setKey("");
  };

  return (
    <div className="hs-fields" data-hs-fields="true">
      <Seg
        label="运行位置"
        choices={MODE_CHOICES}
        value={cfg.mode}
        disabled={locked}
        dataKey="mode"
        onPick={mode => void actions.configure({ mode })}
      />

      {cfg.mode === "remote" && (
        <div className="hs-remote" data-hs-remote="true">
          <label className="field-label">
            <span>远程服务地址</span>
            <input
              type="url"
              className="text-input"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={locked}
              value={url}
              onChange={e => setUrl(e.target.value)}
              placeholder="https://memory.example.com"
            />
          </label>
          <label className="field-label">
            <span>访问密钥{cfg.hasRemoteKey ? "（已保存）" : ""}</span>
            <input
              type="password"
              autoComplete="new-password"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              className="text-input"
              data-hs-remote-key="true"
              disabled={locked}
              value={key}
              onChange={e => setKey(e.target.value)}
            />
            <span className="field-help">
              留空就保持原来的密钥不变；填写新密钥会替换旧密钥。写入后不会再显示出来。
            </span>
          </label>
          <div>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={locked || (!urlDirty && key.trim() === "")}
              onClick={() => void saveRemote()}
            >
              保存远程设置
            </button>
          </div>
        </div>
      )}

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
          从公司已启用的模型里选一个，用来把零散记忆整理得更清楚；留空就只保存和检索，不额外调用模型。
        </span>
      </div>

      <details className="fold-steps hs-fold" data-hs-precision="true">
        <summary>
          检索精度设置（{choiceLabel(EMBEDDING_CHOICES, cfg.embeddingModel)} · {choiceLabel(RERANKER_CHOICES, cfg.reranker)}）
        </summary>
        <div className="hs-fold-body">
          <Seg
            label="语义理解模型"
            choices={EMBEDDING_CHOICES}
            value={cfg.embeddingModel}
            disabled={locked}
            dataKey="embedding"
            onPick={embeddingModel => void actions.configure({ embeddingModel })}
          />
          <Seg
            label="结果精排"
            choices={RERANKER_CHOICES}
            value={cfg.reranker}
            disabled={locked}
            dataKey="reranker"
            onPick={reranker => void actions.configure({ reranker })}
          />
          <span className="field-help">更换后，建议点「重建索引」，让已有记忆按新设置重新整理。</span>
        </div>
      </details>
    </div>
  );
}
