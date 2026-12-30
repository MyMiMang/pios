import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { InstallProgress, LocalKwsModelId, LocalTtsModelId } from "../../contracts/src/index.ts";
import { installVoiceSlot, voiceFingerprint } from "./local-asr-install.ts";
import { owned, type Download } from "./managed-install.ts";
import { removePrivateTempDir } from "./root.ts";
import { entry, verifyChain } from "./hard-guard/index.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";
import pins from "./local-tts-releases.json" with { type: "json" };
import shared from "./local-asr-releases.json" with { type: "json" };

type Override = { platform?: NodeJS.Platform; arch?: string };
type Pin = { url: string; sha256: string; files: string[]; name: string; description: string; sizeMb: number };
export type LocalVoiceFixture<T extends string> = { models: Partial<Record<T, Pick<Pin, "url" | "sha256">>> };
export const localSpeakerIds = Object.freeze(pins.models["kokoro-zh-v1_1"].speakers);
function createInstaller<T extends string>(writer: Writer, group: string, releases: Record<T, Pin>,
  fixture?: LocalVoiceFixture<T>, override?: Override) {
  assertWriter(writer);
  if ((fixture || override) && !(fixture && writerFixtureBase(writer) && process.env.PIOS_OFFLINE === "1")) throw Error("denied");
  const platform = override?.platform ?? process.platform;
  const base = join(writer.root, "managed", group);
  const ids = Object.keys(releases) as T[];
  function slot(id: T) {
    if (!ids.includes(id)) throw Error("bad_request");
    return { root: join(base, "models", id), pin: releases[id], asset: fixture ? fixture.models[id] : releases[id] };
  }
  function locateModel(id: T, verify = true) {
    const { root, pin, asset } = slot(id);
    try {
      const pointer = join(root, "current.json");
      verifyChain(pointer);
      if (!entry(pointer)) return null;
      const st = owned(writer, pointer, true);
      if (!asset || !st?.isFile() || st.nlink !== 1 || st.size > 1024) return null;
      const record: { version: string; sha256: string; tree: string } = JSON.parse(readFileSync(pointer, "utf8"));
      if (record.version !== pins.version || record.sha256 !== asset.sha256 || !/^[a-f0-9]{64}$/.test(record.tree)) return null;
      for (const file of pin.files) {
        const info = owned(writer, join(root, file));
        if (!info?.isFile() || !info.size || info.nlink !== 1) return null;
      }
      if (verify && voiceFingerprint(writer, root, false, platform, pin.files) !== record.tree) return null;
      return root;
    } catch { return null; }
  }
  return {
    supported: !!fixture || Object.hasOwn(shared.runtimes, `${platform}-${override?.arch ?? process.arch}`),
    describe: () => ids.map(id => {
      const { name, description, sizeMb } = releases[id];
      return { id, name, description, sizeMb, installed: !!locateModel(id, false) };
    }),
    locateModel,
    installModel(id: T, download: Download, signal: AbortSignal, progress: (p: InstallProgress) => void) {
      const { root, pin, asset } = slot(id);
      return installVoiceSlot(writer, base, root, asset, !!fixture, false, platform, download, signal, progress, pin.files);
    },
    uninstall(id?: T) {
      for (const target of id === undefined ? ids : [id]) {
        const { root } = slot(target);
        const stamp = owned(writer, root, true);
        if (stamp?.isDirectory()) removePrivateTempDir(root, stamp, () => { owned(writer, root, true); });
      }
    },
  };
}
export function createLocalTtsInstaller(writer: Writer, fixture?: LocalVoiceFixture<LocalTtsModelId>, override?: Override) {
  return createInstaller<LocalTtsModelId>(writer, "local-tts", pins.models, fixture, override);
}
export function createLocalKwsInstaller(writer: Writer, fixture?: LocalVoiceFixture<LocalKwsModelId>, override?: Override) {
  return createInstaller<LocalKwsModelId>(writer, "local-kws", pins.kwsModels, fixture, override);
}
