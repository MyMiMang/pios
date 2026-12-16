import type { ToolFiles } from "../../platform/src/index.ts";
import type { SkillSummary, SkillVersion } from "../../contracts/src/index.ts";
import { digest, fields, guard, integer, safe, string, ToolError } from "./core.ts";

export type { SkillVersion } from "../../contracts/src/index.ts";
function validId(name: string) {
  guard(typeof name === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(name) && !name.includes("--"), "invalid_skill", "bad_request");
  return name;
}
export function skillRegistry(files: ToolFiles) {
  function derive(id: string, version: number, previous: string | null, body: string): SkillVersion {
    const sha256 = digest(JSON.stringify([files.instanceId, id, version, previous, body]));
    return Object.freeze({ id, version, previous, body, sha256, ref: id + "@" + version + ":" + sha256 });
  }
  /** Each version is its own immutable head. Publishing never rewrites a version or a shared latest pointer. */
  function load(id: string, version: number, previous: string | null) {
    const row = safe(() => files.registry("skills", id + "--" + version).load(), "skill_integrity");
    fields(row, ["id", "version", "previous", "body", "sha256", "ref"]);
    const expected = derive(id, version, previous, string(row.body, 32_768));
    guard(row.id === id && row.version === version && row.previous === previous &&
      row.sha256 === expected.sha256 && row.ref === expected.ref, "skill_integrity", "integrity_error");
    return expected;
  }
  function through(id: string, count: number) {
    let prior: SkillVersion | null = null;
    for (let i = 1; i <= count; i++) prior = load(id, i, prior?.sha256 ?? null);
    return prior;
  }
  function head(id: string) {
    const prefix = validId(id) + "--";
    const names = safe(() => files.records("skills")).filter(n => n.startsWith(prefix));
    return through(id, names.length);
  }
  function publish(id: string, body: string, expectedVersion: number) {
    integer(expectedVersion, 0, 4096);
    const last = head(id);
    guard((last?.version ?? 0) === expectedVersion, "stale_skill", "conflict");
    guard(expectedVersion < 4096, "skill_registry_full", "conflict");
    const version = expectedVersion + 1;
    const skill = derive(id, version, last?.sha256 ?? null, string(body, 32_768));
    safe(() => files.registry("skills", id + "--" + version).save(skill, true), "skill_integrity");
    return skill;
  }
  function resolve(ref: string) {
    const match = /^([a-z][a-z0-9-]{0,31})@([1-9]\d{0,3}):([a-f0-9]{64})$/.exec(ref);
    guard(match, "skill_version_required", "bad_request");
    const id = validId(match[1]!);
    const version = through(id, Number(match[2]))!;
    guard(ref === version.ref, "skill_digest_mismatch", "integrity_error");
    return version;
  }
  function get(id: string, version?: number): SkillVersion {
    validId(id);
    if (version !== undefined) {
      integer(version, 1, 4096);
      guard(safe(() => files.records("skills")).includes(id + "--" + version), "skill_not_found", "not_found");
    }
    const result = version === undefined ? head(id) : through(id, version);
    guard(result, "skill_not_found", "not_found");
    return result;
  }
  function freeze(refs: readonly string[]) {
    const loaded: SkillVersion[] = [], inactive: string[] = [];
    let size = 0;
    for (const ref of refs) {
      if (!ref.includes("@")) { inactive.push(ref); continue; } // pre-M4 labels are not executable instructions
      const version = resolve(ref);
      guard(!loaded.some(x => x.id === version.id) && (size += version.body.length) <= 65_536, "invalid_skill_set");
      loaded.push(version);
    }
    return Object.freeze({ loaded: Object.freeze(loaded), inactive: Object.freeze(inactive) });
  }
  function heads() {
    // A corrupt unrelated version may not block the main chat or unpinned employees.
    const counts = new Map<string, number>();
    try {
      for (const name of safe(() => files.records("skills"))) {
        const id = name.split("--")[0]!;
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    } catch (error) { if (error instanceof ToolError) return []; throw error; }
    const versions: SkillVersion[] = [];
    for (const [id, length] of counts) {
      try { versions.push(through(validId(id), length)!); }
      catch (error) { if (!(error instanceof ToolError)) throw error; }
    }
    return versions;
  }
  const catalog = () => heads().map(v => v.ref);
  const list = (): SkillSummary[] => heads().map(({ id, version, ref, sha256, body }) =>
    ({ id, version, ref, sha256, body, preview: Array.from(body).slice(0, 160).join(""), totalVersions: version }));
  return Object.freeze({ publish, resolve, head, freeze, catalog, get, list });
}
