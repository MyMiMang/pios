import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { DepartmentView, RoleId } from "@pios/contracts";
import {
  buildDepartmentRoleIndexMap, type RoleAvatarPlacement,
} from "../api/role-avatars.ts";

export interface RoleAvatarContextValue {
  readonly executiveId: RoleId | null;
  readonly overrides: Readonly<Record<string, string>>;
  readonly roleMetaMap: Readonly<Record<string, RoleAvatarPlacement>>;
  readonly busyRoleId: RoleId | null;
  readonly setRoleAvatar: ((roleId: RoleId, avatarId: string | null) => Promise<boolean>) | null;
}

const DEFAULT_VALUE: RoleAvatarContextValue = {
  executiveId: null,
  overrides: {},
  roleMetaMap: {},
  busyRoleId: null,
  setRoleAvatar: null,
};

const RoleAvatarContext = createContext<RoleAvatarContextValue>(DEFAULT_VALUE);

export interface RoleAvatarProviderProps {
  readonly departments: readonly DepartmentView[];
  readonly executiveId?: RoleId | null | undefined;
  readonly overrides: Readonly<Record<string, string>>;
  readonly busyRoleId?: RoleId | null | undefined;
  readonly onSetRoleAvatar?: ((roleId: RoleId, avatarId: string | null) => Promise<boolean>) | undefined;
  readonly children: ReactNode;
}

export function RoleAvatarProvider({
  departments,
  executiveId = null,
  overrides,
  busyRoleId = null,
  onSetRoleAvatar,
  children,
}: RoleAvatarProviderProps) {
  const roleMetaMap = useMemo(
    () => buildDepartmentRoleIndexMap(departments, executiveId),
    [departments, executiveId],
  );
  const value = useMemo<RoleAvatarContextValue>(
    () => ({
      executiveId: executiveId ?? null,
      overrides,
      roleMetaMap,
      busyRoleId,
      setRoleAvatar: onSetRoleAvatar ?? null,
    }),
    [executiveId, overrides, roleMetaMap, busyRoleId, onSetRoleAvatar],
  );
  return (
    <RoleAvatarContext.Provider value={value}>
      {children}
    </RoleAvatarContext.Provider>
  );
}

export function useRoleAvatars(): RoleAvatarContextValue {
  return useContext(RoleAvatarContext);
}
