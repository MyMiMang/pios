import { useEffect, useState } from "react";
import type { ChatRouteSettings, ChatRoutesView, Company, ModelPick, RoleView } from "@pios/contracts";

interface ChatRoutesCardProps {
  readonly company: Company;
  readonly executive: RoleView;
  readonly routes: ChatRoutesView | null;
  readonly saving: boolean;
  readonly onSave: (next: Pick<ChatRouteSettings, "front" | "brain">) => Promise<boolean>;
}

function pickKey(pick: ModelPick | null): string {
  return pick ? `${pick.provider}\0${pick.model}` : "";
}

function parsePick(raw: string): ModelPick | null {
  if (!raw) return null;
  const idx = raw.indexOf("\0");
  if (idx <= 0) return null;
  return { provider: raw.slice(0, idx), model: raw.slice(idx + 1), thinking: null, fast: false };
}

export function ChatRoutesCard({ company, executive, routes, saving, onSave }: ChatRoutesCardProps) {
  const [frontVal, setFrontVal] = useState("");
  const [brainVal, setBrainVal] = useState("");

  useEffect(() => {
    setFrontVal(pickKey(routes?.front ?? null));
    setBrainVal(pickKey(routes?.brain ?? null));
  }, [routes]);

  const dirty = routes !== null && (frontVal !== pickKey(routes.front) || brainVal !== pickKey(routes.brain));
  const fallbackLabel = `${executive.profile.modelRoute.provider} / ${executive.profile.modelRoute.model}`;

  return (
    <section className="set-card" id="settings-chat-routes-card">
      <div className="set-card-title">
        <span>前台快模型与总控大脑路由</span>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={!routes || saving || !dirty}
          onClick={() => void onSave({ front: parsePick(frontVal), brain: parsePick(brainVal) })}
        >
          {saving ? "保存中…" : "保存路由"}
        </button>
      </div>
      <p className="field-help" style={{ marginBottom: 12 }}>
        前台通道负责日常秒回与后台异步轻任务分流，总控大脑按需唤醒用于复杂拆解与跨部门统筹；留空则沿用主助理默认模型（{fallbackLabel}）。
      </p>
      <div style={{ display: "grid", gap: 10 }}>
        <label className="field-label">
          <span>前台快响应模型</span>
          <select
            className="text-input"
            aria-label="前台快响应模型"
            value={frontVal}
            disabled={!routes || saving}
            onChange={e => setFrontVal(e.target.value)}
          >
            <option value="">跟随默认（{fallbackLabel}）</option>
            {company.allowedModels.map(ref => {
              const key = `${ref.provider}\0${ref.model}`;
              return <option key={key} value={key}>{ref.provider} / {ref.model}</option>;
            })}
          </select>
        </label>
        <label className="field-label">
          <span>总控大脑模型</span>
          <select
            className="text-input"
            aria-label="总控大脑模型"
            value={brainVal}
            disabled={!routes || saving}
            onChange={e => setBrainVal(e.target.value)}
          >
            <option value="">跟随默认（{fallbackLabel}）</option>
            {company.allowedModels.map(ref => {
              const key = `${ref.provider}\0${ref.model}`;
              return <option key={key} value={key}>{ref.provider} / {ref.model}</option>;
            })}
          </select>
        </label>
      </div>
    </section>
  );
}
