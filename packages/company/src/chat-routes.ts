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
  const resolve = (p: ModelPick | null) => p && org.allowedModels.some(r => r.provider === p.provider && r.model === p.model)
    ? p : fallback;
  return { rev: Number(row?.rev ?? 1), front, brain, effective: { front: resolve(front), brain: resolve(brain) } };
}

export function setChatRoutes(l: Ledger, expectedRev: number, routes: Pick<ChatRouteSettings, ChatLane>) {
  shape(routes, ["front", "brain"]);
  input(Number.isSafeInteger(expectedRev));
  requireThat(expectedRev === chatRoutes(l).rev, "Chat routes changed", "stale_version");
  const pool = company(l).allowedModels;
  const checked = (p: ModelPick | null) => p === null ? null : json(model(pool, p));
  change(l, `INSERT INTO chat_routes VALUES(1,?,?,?) ON CONFLICT(singleton) DO UPDATE
    SET rev=excluded.rev,front_json=excluded.front_json,brain_json=excluded.brain_json`,
  expectedRev + 1, checked(routes.front), checked(routes.brain));
  return chatRoutes(l);
}
