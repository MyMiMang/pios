import type { ChatLane, ChatRouteSettings, ChatRoutesView, ModelPick } from "../../contracts/src/index.ts";
import { change, find, input, json, requireThat, type Ledger } from "./ledger.ts";
import { company, role } from "./records.ts";
import { model, shape } from "./validate.ts";

export function chatRoutes(l: Ledger): ChatRoutesView {
  const org = company(l);
  const fallback = role(l, org.executiveRoleId).profile.modelRoute;
  const row = find(l, "SELECT * FROM chat_routes WHERE singleton=1");
  const pick = (key: string): ModelPick | null => typeof row?.[key] === "string"
    ? JSON.parse(row[key]) as ModelPick : null;
  const front = pick("front_json"), brain = pick("brain_json");
  const voiceFast = pick("voice_fast_json"), voiceSlow = pick("voice_slow_json");
  const resolve = (p: ModelPick | null) => p && org.allowedModels.some(r => r.provider === p.provider && r.model === p.model)
    ? p : fallback;
  const resolveVoice = (p: ModelPick | null) => p && org.allowedModels.some(r => r.provider === p.provider && r.model === p.model)
    ? p : null;
  return { rev: Number(row?.rev ?? 1), front, brain, voiceFast, voiceSlow,
    effective: { front: resolve(front), brain: resolve(brain), voiceFast: resolveVoice(voiceFast), voiceSlow: resolveVoice(voiceSlow) } };
}

export function setChatRoutes(l: Ledger, expectedRev: number, routes: Pick<ChatRouteSettings, ChatLane | "voiceFast" | "voiceSlow">) {
  shape(routes, ["front", "brain", "voiceFast", "voiceSlow"]);
  input(Number.isSafeInteger(expectedRev));
  const current = chatRoutes(l);
  requireThat(expectedRev === current.rev, "Chat routes changed", "stale_version");
  const pool = company(l).allowedModels;
  const checked = (p: ModelPick | null | undefined, prior: ModelPick | null | undefined) => p === undefined ? (prior ? json(prior) : null)
    : p === null ? null : json(model(pool, p));
  change(l, `INSERT INTO chat_routes (singleton,rev,front_json,brain_json,voice_fast_json,voice_slow_json)
    VALUES(1,?,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET rev=excluded.rev,front_json=excluded.front_json,
    brain_json=excluded.brain_json,voice_fast_json=excluded.voice_fast_json,voice_slow_json=excluded.voice_slow_json`,
  expectedRev + 1, checked(routes.front, current.front), checked(routes.brain, current.brain),
  checked(routes.voiceFast, current.voiceFast), checked(routes.voiceSlow, current.voiceSlow));
  return chatRoutes(l);
}
