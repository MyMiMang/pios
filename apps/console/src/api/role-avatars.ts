import type { DepartmentView, RoleId, RoleView } from "@pios/contracts";

export type RoleAvatarKind = RoleView["kind"];
export type RoleAvatarStatusBadge = "working" | "review" | "done" | "warn" | "error" | "idle";
export type LiveActivityTone = "working" | "done" | "warn" | "error" | "paused";

export const ROLE_AVATAR_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;

export type RoleAvatarId =
  | "pios-cat"
  | "fox-amber"
  | "owl-indigo"
  | "otter-teal"
  | "lynx-violet"
  | "shiba-coral"
  | "panda-jade"
  | "falcon-sky"
  | "bear-copper"
  | "crane-rose"
  | "wolf-slate"
  | "koala-sage"
  | "deer-gold";

export interface RoleAvatarPreset {
  readonly id: RoleAvatarId;
  readonly label: string;
  readonly species: string;
  readonly isExecutiveDefault?: boolean;
}

export const ROLE_AVATAR_PRESETS: readonly RoleAvatarPreset[] = [
  { id: "pios-cat", label: "派司猫", species: "奶橘像素猫", isExecutiveDefault: true },
  { id: "fox-amber", label: "赤狐", species: "暖琥珀赤狐" },
  { id: "owl-indigo", label: "猫头鹰", species: "靛蓝猫头鹰" },
  { id: "otter-teal", label: "水獭", species: "青碧水獭" },
  { id: "lynx-violet", label: "猞猁", species: "暮紫猞猁" },
  { id: "shiba-coral", label: "柴犬", species: "珊瑚柴犬" },
  { id: "panda-jade", label: "熊猫", species: "翡翠熊猫" },
  { id: "falcon-sky", label: "游隼", species: "晴空游隼" },
  { id: "bear-copper", label: "棕熊", species: "古铜棕熊" },
  { id: "crane-rose", label: "丹顶鹤", species: "绯霞丹顶鹤" },
  { id: "wolf-slate", label: "银狼", species: "石青银狼" },
  { id: "koala-sage", label: "考拉", species: "鼠尾草考拉" },
  { id: "deer-gold", label: "梅花鹿", species: "金桂梅花鹿" },
];

export const MEMBER_AVATAR_PRESETS: readonly RoleAvatarPreset[] = ROLE_AVATAR_PRESETS.filter(
  p => !p.isExecutiveDefault,
);

const PRESET_BY_ID: ReadonlyMap<string, RoleAvatarPreset> = new Map(
  ROLE_AVATAR_PRESETS.map(p => [p.id, p]),
);

export function isValidRoleAvatarId(value: unknown): value is RoleAvatarId {
  return typeof value === "string" && ROLE_AVATAR_ID_RE.test(value) && PRESET_BY_ID.has(value);
}

export function getRoleAvatarPreset(id: string | null | undefined): RoleAvatarPreset | null {
  if (!id) return null;
  return PRESET_BY_ID.get(id) ?? null;
}

function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export interface RoleAvatarPlacement {
  readonly roleKind: RoleAvatarKind;
  readonly departmentId?: string | null | undefined;
  readonly roleIndexInDept?: number | undefined;
}

export interface ResolveRoleAvatarParams {
  readonly roleId?: string | null | undefined;
  readonly roleKind?: RoleAvatarKind | undefined;
  readonly departmentId?: string | null | undefined;
  readonly roleIndexInDept?: number | undefined;
  readonly overrides?: Readonly<Record<string, string>> | null | undefined;
}

/**
 * Deterministic avatar assignment:
 * 1. Explicit valid override in `overrides[roleId]`;
 * 2. Executive defaults to `pios-cat`;
 * 3. Head/specialist offset from a stable department hash + `roleIndexInDept` so members inside
 *    the same department never collide and different departments start from distinct animals.
 */
export function resolveRoleAvatar(params: ResolveRoleAvatarParams): RoleAvatarPreset {
  const { roleId, roleKind, departmentId, roleIndexInDept, overrides } = params;
  if (roleId && overrides) {
    const custom = getRoleAvatarPreset(overrides[roleId]);
    if (custom) return custom;
  }
  if (roleKind === "executive") {
    return ROLE_AVATAR_PRESETS[0]!;
  }
  const pool = MEMBER_AVATAR_PRESETS;
  const seed = departmentId?.trim() || roleId?.trim() || "pios-dept";
  const baseOffset = stableHash(seed) % pool.length;
  const step = typeof roleIndexInDept === "number" && Number.isFinite(roleIndexInDept) && roleIndexInDept >= 0
    ? Math.floor(roleIndexInDept)
    : (roleId ? stableHash(`${seed}:${roleId}`) % pool.length : 0);
  return pool[(baseOffset + step) % pool.length]!;
}

/** Builds a lookup from every department roleId to its kind, departmentId, and 0-based index (head = 0). */
export function buildDepartmentRoleIndexMap(
  departments: readonly DepartmentView[],
  executiveId?: RoleId | null,
): Readonly<Record<string, RoleAvatarPlacement>> {
  const map: Record<string, RoleAvatarPlacement> = {};
  if (executiveId) {
    map[executiveId] = { roleKind: "executive" };
  }
  for (const dept of departments) {
    map[dept.head.id] = { roleKind: "head", departmentId: dept.id, roleIndexInDept: 0 };
    for (let i = 0; i < dept.specialists.length; i += 1) {
      const sp = dept.specialists[i]!;
      map[sp.id] = { roleKind: "specialist", departmentId: dept.id, roleIndexInDept: i + 1 };
    }
  }
  return map;
}
