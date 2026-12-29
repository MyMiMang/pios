import type { Focus, HostExecutionBackend, HostInputLease, HostInputLeaseGrant, HostPlatform } from "../../contracts/src/host-execution.ts";
import { hostPlatform } from "../../platform/src/host-witness.ts";
import { guard, ToolError } from "./core.ts";
import type { CuaDriver } from "./host-cua.ts";

let holder: HostInputLeaseGrant | null = null;
let quarantined = false;
const activeLeases = new WeakSet<HostInputLeaseGrant>();
export function currentHostInputLeaseOwner() { return holder?.ownerId ?? null; }
export function assertHostInputLease(grant: HostInputLeaseGrant) {
  guard(holder === grant && !quarantined, "lease_busy", "busy");
}
/** Unconfirmed process teardown: keep the slot blocked for the life of this host. */
export function quarantineHostInputLease(grant: HostInputLeaseGrant) {
  if (holder === grant) quarantined = true;
}
const managedDrivers = new WeakMap<CuaDriver, HostExecutionBackend>();
/** Register the managed driver's lease-owning I/O; legacy drivers are wrapped below. */
export function registerManagedCuaBackend(driver: CuaDriver, backend: HostExecutionBackend) {
  managedDrivers.set(driver, backend);
}
export async function runUnderHostInputLease<T>(grant: HostInputLeaseGrant, run: () => Promise<T>) {
  assertHostInputLease(grant);
  guard(!activeLeases.has(grant), "lease_busy", "busy");
  activeLeases.add(grant);
  try { return await run(); } finally { activeLeases.delete(grant); }
}
export function acquireHostInputLease(ownerId: string): HostInputLeaseGrant {
  guard(ownerId.trim() && ownerId.length <= 256, "invalid_lease_owner", "bad_request");
  guard(!holder, "lease_busy", "busy");
  const grant: HostInputLeaseGrant = Object.freeze({ ownerId, token: Symbol(), acquiredAtMs: Date.now(),
    release() { if (holder === grant && !quarantined && !activeLeases.has(grant)) holder = null; },
  });
  return holder = grant;
}
export async function withHostInputLease<T>(ownerId: string, run: (grant: HostInputLeaseGrant) => Promise<T>): Promise<T> {
  const grant = acquireHostInputLease(ownerId);
  // Do not race against abort here: a backend can still be executing after the caller times out.
  try { return await run(grant); } finally { grant.release(); }
}
export const hostInputLease: HostInputLease = Object.freeze({
  acquire: acquireHostInputLease, currentOwner: currentHostInputLeaseOwner,
});

export function isHostExecutionBackend(value: unknown): value is HostExecutionBackend {
  if (value === null || typeof value !== "object") return false;
  const b = value as Record<string, unknown>;
  return ["native_macos", "native_windows", "miniskydive", "cua_driver", "cua", "win32", "custom"].some(k => k === b.kind) &&
    typeof b.id === "string" && !!b.id.trim() && typeof b.version === "string" && !!b.version.trim() &&
    Array.isArray(b.supportedPlatforms) && b.supportedPlatforms.every(p => typeof p === "string" &&
      (p === "unknown" || hostPlatform(p) !== "unknown")) &&
    ["inspect", "screen", "input"].every(k => typeof b[k] === "function") &&
    ["available", "reserve", "validate", "refresh"].every(k => b[k] === undefined || typeof b[k] === "function");
}
export function adaptCuaDriverToBackend(driver: CuaDriver): HostExecutionBackend {
  const managed = managedDrivers.get(driver);
  if (managed) return managed;
  guard(driver.version === "0.76.3" && typeof driver.inspect === "function" && typeof driver.screen === "function" &&
    typeof driver.input === "function" && (driver.available === undefined || typeof driver.available === "function"),
  "host_unavailable", "unavailable");
  return Object.freeze<HostExecutionBackend>({
    id: "cua-driver", kind: "cua", version: driver.version, supportedPlatforms: Object.freeze([hostPlatform()]),
    ...(driver.available ? { available: driver.available.bind(driver) } : {}),
    ...(driver.reserve ? { reserve: driver.reserve.bind(driver) } : {}),
    ...(driver.validate ? { validate: driver.validate.bind(driver) } : {}),
    ...(driver.refresh ? { refresh: driver.refresh.bind(driver) } : {}),
    inspect: driver.inspect.bind(driver),
    screen(generation, signal, lease) {
      const act = (grant: HostInputLeaseGrant) => runUnderHostInputLease(grant, () => driver.screen(generation, signal));
      return lease ? act(lease) : withHostInputLease("cua-driver", act);
    },
    input(action, generation, signal, lease, _authorization) {
      const act = (grant: HostInputLeaseGrant) => runUnderHostInputLease(grant, () => driver.input(action, generation, signal));
      return lease ? act(lease) : withHostInputLease("cua-driver", act);
    },
  });
}
export function createUnsupportedPlatformBackend(platform: HostPlatform = hostPlatform()): HostExecutionBackend {
  const unavailable = () => { throw new ToolError("unsupported_platform", "unsupported_platform"); };
  return Object.freeze<HostExecutionBackend>({
    id: platform + "-preview", kind: platform === "win32" ? "win32" : "custom", version: "preview",
    supportedPlatforms: Object.freeze([]), available: () => false,
    inspect(): Focus { return unavailable(); }, async screen() { return unavailable(); }, async input() { return unavailable(); },
  });
}
export const createWin32PreviewBackend = () => createUnsupportedPlatformBackend("win32");
