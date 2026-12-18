import { X509Certificate } from "node:crypto";
import { isHex32 } from "../../contracts/src/index.ts";
import { requireDesktop, type DesktopCli } from "./desktop-cli.ts";

// Docker persists this constant command. Only PID 1 generates the two per-boot values.
export const init = [
  "set -euo pipefail", "umask 077",
  "VNC_PW=$(od -An -N32 -tx1 /dev/urandom | tr -d '[:space:]')",
  "CUA_ENV_TOKEN=$(od -An -N32 -tx1 /dev/urandom | tr -d '[:space:]')",
  'test "${#VNC_PW}" = 64 && test "${#CUA_ENV_TOKEN}" = 64 || exit 1',
  'printf "%s\\n%s\\n" "$VNC_PW" "$CUA_ENV_TOKEN" > /dev/shm/pios-boot.tmp',
  'rm -f "$HOME/.vnc/self.pem"',
  'mv /dev/shm/pios-boot.tmp /dev/shm/pios-boot',
  'export VNC_PW CUA_ENV_TOKEN CUA_ENV_QUIC_PORT=0 CUA_SPACESD_NO_ACCESS_LOG=true',
  'export KASM_SVC_AUDIO=0 KASM_SVC_AUDIO_INPUT=0 KASM_SVC_UPLOADS=0 KASM_SVC_GAMEPAD=0',
  'export KASM_SVC_PRINTER=0 KASM_SVC_WEBCAM=0 KASM_SVC_RECORDER=0',
  'exec /dockerstartup/kasm_default_profile.sh /dockerstartup/vnc_startup.sh /dockerstartup/kasm_startup.sh --wait',
].join("\n");

// Unlink before releasing either value. Never retry this command after a lost reply.
const consume = ["set -eu", "file=/dev/shm/pios-boot",
  'for i in {1..50}; do [ -s "$file" ] && break; sleep 0.1; done',
  'test ! -L "$file" && test "$(stat -c %a "$file")" = 600 || exit 1',
  'exec 3<"$file"', 'rm -- "$file"', 'cat <&3'].join("\n");
// PID 1 removed the previous leaf before publishing the boot file. No timestamp comparison
// across filesystems. openssl x509 outputs just the public leaf, never the private key.
const publicLeaf = ["set -eu", 'file="$HOME/.vnc/self.pem"', 'for i in {1..150}; do',
  '  if [ -s "$file" ] && [ ! -L "$file" ] && leaf=$(openssl x509 -in "$file" -outform PEM 2>/dev/null); then',
  '    printf "%s\\n" "$leaf"; exit 0', '  fi', '  sleep 0.1', 'done', 'exit 1'].join("\n");

export async function readDesktopBoot(cli: DesktopCli, id: string, signal: AbortSignal) {
  requireDesktop(isHex32(id));
  const exec = (script: string, timeout: number) => cli(["container", "exec", id, "/bin/bash", "-c", script], { signal, timeout });
  const [vncPw, cuaToken, ...extra] = (await exec(consume, 7000)).split("\n");
  requireDesktop(isHex32(vncPw) && isHex32(cuaToken) && vncPw !== cuaToken && !extra.length, "integrity_mismatch");
  const cert = await exec(publicLeaf, 18000);
  requireDesktop(cert.length < 16384 && /^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+\n-----END CERTIFICATE-----$/.test(cert),
    "integrity_mismatch");
  const leaf = new X509Certificate(cert);
  return { vncPw, cuaToken, cert: leaf.toString(), fingerprint: leaf.fingerprint256 };
}
