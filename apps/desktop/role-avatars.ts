import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { RoleId } from "../../packages/contracts/src/index.ts";
import { entry, verifyChain } from "../../packages/platform/src/index.ts";

const limit = 262_144;
const validAvatar = (id: unknown): id is string => typeof id === "string" && /^[a-z][a-z0-9-]{1,31}$/.test(id);
export type RoleAvatarsService = ReturnType<typeof createRoleAvatars>;

export function createRoleAvatars(writerRoot: string) {
  const dir = join(writerRoot, "run"), file = join(dir, "role-avatars.json");
  function check() {
    verifyChain(file);
    const st = entry(file);
    if (st && (!st.isFile() || st.size > limit)) throw new CompanyError("unavailable", "头像偏好文件异常");
    return st;
  }
  function list(): Readonly<Record<string, string>> {
    if (!check()) return Object.freeze({});
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data) || !Object.values(data).every(validAvatar))
      throw new CompanyError("unavailable", "头像偏好格式异常");
    return Object.freeze(data as Record<string, string>);
  }
  function save(next: Record<string, string>) {
    const json = JSON.stringify(next);
    if (Buffer.byteLength(json) > limit) throw new CompanyError("unavailable", "头像偏好超出容量");
    verifyChain(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `.role-avatars-${randomUUID()}.tmp`);
    verifyChain(tmp);
    const fd = openSync(tmp, "wx", 0o600);
    try {
      try { writeFileSync(fd, json); } finally { closeSync(fd); }
      verifyChain(tmp);
      check();
      renameSync(tmp, file);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* already removed */ }
      throw error;
    }
  }
  function set(roleId: RoleId, avatarId: string | null) {
    if (avatarId !== null && !validAvatar(avatarId)) throw new CompanyError("bad_request", "无效的头像标识");
    const next = { ...list() };
    if (avatarId === null) delete next[roleId];
    else next[roleId] = avatarId;
    save(next);
    return Object.freeze({ roleId, avatarId });
  }
  function prune(validRoleIds: ReadonlySet<string>) {
    const next = { ...list() };
    const removed = Object.keys(next).filter(id => !validRoleIds.has(id));
    for (const id of removed) delete next[id];
    if (removed.length) save(next);
  }
  return Object.freeze({ list, set, prune });
}
