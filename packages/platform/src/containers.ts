import { accessSync, constants, statSync } from "node:fs";
import type { EngineCapability } from "../../contracts/src/index.ts";

function executable(path: string) {
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch { return false; }
}

function candidates(os: NodeJS.Platform) {
  const paths: [string, string][] = [];
  if (os === "darwin") {
    paths.push(["OrbStack", "/Applications/OrbStack.app/Contents/MacOS/bin/orbctl"],
      ["Docker", "/Applications/Docker.app/Contents/Resources/bin/docker"]);
  }
  if (os === "darwin" || os === "linux") {
    const dirs = os === "darwin" ? ["/opt/homebrew/bin/", "/usr/local/bin/"] : ["/usr/bin/", "/usr/local/bin/"];
    for (const [bin, title] of Object.entries({ docker: "Docker", podman: "Podman", colima: "Colima",
      lima: "Lima", limactl: "Lima", orbctl: "OrbStack" })) {
      for (const dir of dirs) paths.push([title, dir + bin]);
    }
  }
  if (os === "win32") paths.push(
    ["Docker", "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe"],
    ["Podman", "C:\\Program Files\\RedHat\\Podman\\podman.exe"]);
  return paths;
}

/** A binary at a known location is only a hint. Never run it, query its daemon, or use PATH. */
export function containerRuntime(os: NodeJS.Platform = process.platform, exists = executable) {
  return candidates(os).find(([, path]) => exists(path))?.[0] ?? null;
}

/** Docker Desktop and Docker-compatible local sockets. Other CLIs are not interchangeable. */
export function desktopBinary() {
  return candidates(process.platform).find(([name, path]) => name === "Docker" && executable(path))?.[1];
}

export function missingDesktop(runtime = containerRuntime()): EngineCapability {
  return runtime ? { available: false, reason: "desktop_image_not_configured",
    detail: "已检测到本机容器工具（" + runtime + "），但尚未配置独立虚拟桌面镜像；绝不借用你的本机代替" }
    : { available: false, reason: "desktop_runtime_missing",
      detail: "未检测到容器运行时（如 Docker / OrbStack / Lima），暂无法开启独立助理桌面；不会借用本机代替" };
}
