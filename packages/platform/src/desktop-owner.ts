import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isHex32, validPort } from "../../contracts/src/index.ts";
import { DesktopError, desktopIdentity, freeDesktopPort, randomKey, requireDesktop, type DesktopCli } from "./desktop-cli.ts";
import { init } from "./desktop-boot.ts";
import { imageReference, inspectDesktopImage, validReference } from "./desktop-image.ts";
import { entry, verifyChain } from "./hard-guard/index.ts";
import { checkOwner } from "./ownership.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, type Writer } from "./writer.ts";
import release from "./desktop-releases.json" with { type: "json" };

const generationLabel = "com.pios.desktop.generation";
const containerLabel = "com.pios.desktop.launch";
const imageId = /^sha256:[0-9a-f]{64}$/;
const daemonId = /^[a-zA-Z0-9:-]{8,128}$/;
type Identity = Readonly<{ instance: string; daemon: string; generation: string }>;
type Ports = Readonly<{ vncPort: number; driverPort: number }>;
type Box = Ports & Readonly<{ id: string; launch: string; image: string; ref: string }>;
export type Registration = Identity & Readonly<{ created: string; container: Box | null }>;
// A single atomic record: a crash cannot lose an intent between two file updates. Stable
// registrations keep their original format. An intent never contains CLI arguments or secrets.
type Removal<T extends "volume" | "container"> = Registration & { intent: `remove-${T}`; name: string };
type Journal = Registration | (Identity & { intent: "create-volume"; name: string }) |
  (Registration & Ports & { intent: "create-container"; name: string; launch: string }) |
  Removal<"volume"> | Removal<"container">;

function validPorts({ vncPort, driverPort }: Ports) {
  return validPort(vncPort) && validPort(driverPort) && vncPort > 1023 && driverPort > 1023 && vncPort !== driverPort;
}
function bound(ports: unknown, box: Ports) {
  if (!ports || typeof ports !== "object" || Object.keys(ports).length !== 2) return false;
  function matches(value: unknown, port: number) {
    if (!Array.isArray(value) || value.length !== 1) return false;
    const item = value[0];
    return item?.HostIp === "127.0.0.1" && item.HostPort === String(port) && Object.keys(item).length === 2;
  }
  const bindings = ports as Record<string, unknown>;
  return matches(bindings[release.vnc + "/tcp"], box.vncPort) && matches(bindings[release.driver + "/tcp"], box.driverPort);
}
function empty(value: unknown) { return value === null || (Array.isArray(value) && value.length === 0); }

function absent(error: unknown) { return error instanceof DesktopError && error.code === "not_found"; }
function same(a: unknown, b: unknown) { return JSON.stringify(a) === JSON.stringify(b); }

/** The writer is the sole issuer. Never enumerate a daemon or select a resource by prefix. */
export function desktopOwner(writer: Writer) {
  const identity = desktopIdentity(writer.info.instanceId);
  const directory = join(writer.root, "desktop");
  const file = join(directory, "owner.json");
  const selection = join(directory, "image.json");
  function volume(generation: string) { return identity.volume + "-" + generation; }
  function load(): Journal | null {
    assertWriter(writer);
    verifyChain(file);
    const dir = entry(directory);
    if (!dir) return null;
    requireDesktop(dir.isDirectory());
    checkOwner(directory, dir, true);
    const st = entry(file);
    if (!st) return null;
    requireDesktop(st.isFile() && st.size <= 4096);
    checkOwner(file, st, true);
    const saved: Journal | null = JSON.parse(readFileSync(file, "utf8"));
    if (saved === null) return null;
    requireDesktop(saved.instance === identity.hash && isHex32(saved.generation) &&
      typeof saved.daemon === "string" && daemonId.test(saved.daemon));
    if ("intent" in saved && saved.intent === "create-volume") {
      requireDesktop(saved.name === volume(saved.generation) && !("container" in saved) && !("created" in saved));
      return saved;
    }
    const box = saved.container;
    requireDesktop(typeof saved.created === "string" && !!saved.created &&
      (box === null || (box && validPorts(box) && isHex32(box.id) && isHex32(box.launch) && typeof box.image === "string" &&
        imageId.test(box.image) && typeof box.ref === "string" && validReference(box.ref))));
    if ("intent" in saved) requireDesktop(
      (saved.intent === "create-container" && validPorts(saved) && !box && saved.name === identity.name && isHex32(saved.launch)) ||
      (saved.intent === "remove-container" && box && saved.name === identity.name) ||
      (saved.intent === "remove-volume" && !box && saved.name === volume(saved.generation)));
    return saved;
  }
  function read(): Registration | null {
    const saved = load();
    requireDesktop(!saved || !("intent" in saved));
    return saved;
  }
  function needsRelease() {
    const saved = load();
    return !!saved && ("intent" in saved || !!saved.container);
  }
  function registered() {
    const saved = load();
    return saved && !("intent" in saved) ? saved : null;
  }
  function save(previous: Journal | null, next: Journal | null) {
    assertWriter(writer);
    privateDirectory(directory);
    requireDesktop(same(load(), previous));
    commit(file, next);
  }
  function commit(destination: string, next: unknown) {
    const tmp = join(directory, randomKey() + ".tmp");
    const fd = openSync(tmp, "wx", 0o600);
    try { writeFileSync(fd, JSON.stringify(next)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, destination);
    if (process.platform !== "win32") {
      const parent = openSync(directory, "r");
      try { fsyncSync(parent); } finally { closeSync(parent); }
    }
  }
  function reference(): string | undefined {
    assertWriter(writer);
    verifyChain(selection);
    const st = entry(selection);
    if (!st) return;
    checkOwner(selection, st, true);
    requireDesktop(st.isFile() && st.size <= 1024);
    const data = JSON.parse(readFileSync(selection, "utf8"));
    requireDesktop(data?.instance === identity.hash && typeof data.ref === "string" && validReference(data.ref));
    return data.ref;
  }
  function remember(ref: string) {
    assertWriter(writer);
    privateDirectory(directory);
    requireDesktop(validReference(ref));
    if (reference() !== ref) commit(selection, { instance: identity.hash, ref });
  }
  function labels(generation: string, launch?: string) {
    const args = ["--label", identity.label + "=" + identity.hash, "--label", generationLabel + "=" + generation];
    if (launch) args.push("--label", containerLabel + "=" + launch);
    return args;
  }
  function owns(value: Record<string, string> | null, generation: string) {
    return value?.[identity.label] === identity.hash && value[generationLabel] === generation;
  }
  async function guard(cli: DesktopCli, saved: Journal) {
    requireDesktop(await cli(["info", "--format", "{{.ID}}"]) === saved.daemon && same(load(), saved));
  }
  async function verifyVolume(cli: DesktopCli, generation: string, created?: string): Promise<string> {
    const name = volume(generation);
    const row = JSON.parse(await cli(["volume", "inspect", "--format", "{{json .}}", name]));
    // Named local volumes have no separate Docker ID. Bind the unique name, nonce label and creation time.
    requireDesktop(row.Name === name && row.Driver === "local" && row.Scope === "local" &&
      !Object.keys(row.Options ?? {}).length && owns(row.Labels, generation) &&
      typeof row.CreatedAt === "string" && !!row.CreatedAt && (!created || created === row.CreatedAt));
    return row.CreatedAt;
  }
  async function inspectBox(cli: DesktopCli, key: string) {
    const text = await cli(["container", "inspect", "--format", "{{json .}}", key]);
    const row = JSON.parse(text);
    requireDesktop(isHex32(row?.Id) && row.Name === "/" + identity.name && (key === identity.name || row.Id === key));
    return row;
  }
  function checkBox(row: Awaited<ReturnType<typeof inspectBox>>, generation: string, box: Box): boolean {
    const config = row.Config, host = row.HostConfig, mounts = row.Mounts;
    requireDesktop(row.Id === box.id && row.Image === box.image && config?.Image === box.ref &&
      owns(config.Labels, generation) && config.Labels[containerLabel] === box.launch && config.User === "1000" &&
      same(config.Entrypoint, ["/bin/bash"]) && same(config.Cmd, ["-c", init]) &&
      host?.Privileged === false && host.NetworkMode === "bridge" && host.RestartPolicy?.Name === "no" &&
      host.NanoCpus === 2_000_000_000 && host.Memory === 2_147_483_648 && host.ShmSize === 536_870_912 &&
      host.PidsLimit === 512 && empty(host.Binds) && host.PublishAllPorts === false &&
      bound(host.PortBindings, box) && empty(host.CapAdd) && empty(host.Devices) &&
      !host.DeviceRequests?.length && !host.VolumesFrom?.length && !host.PidMode && !host.UTSMode &&
      (!host.IpcMode || host.IpcMode === "private") && Array.isArray(host.SecurityOpt) && host.SecurityOpt.length === 1 &&
      ["no-new-privileges", "no-new-privileges=true"].includes(host.SecurityOpt[0]) &&
      Array.isArray(mounts) && mounts.length === 1 && mounts[0].Type === "volume" && mounts[0].RW === true &&
      mounts[0].Name === volume(generation) && mounts[0].Destination === release.home &&
      typeof row.State?.Running === "boolean");
    return row.State.Running;
  }
  async function verify(cli: DesktopCli, daemon: string, reg: Registration): Promise<boolean> {
    requireDesktop(reg.daemon === daemon && same(reg, read()));
    await verifyVolume(cli, reg.generation, reg.created);
    const box = reg.container;
    return box ? checkBox(await inspectBox(cli, box.id), reg.generation, box) : false;
  }
  async function createVolume(cli: DesktopCli, daemon: string): Promise<Registration> {
    const generation = randomKey(), name = volume(generation);
    const intent = { instance: identity.hash, daemon, generation, intent: "create-volume", name } as const;
    requireDesktop(daemonId.test(daemon));
    save(null, intent);
    await guard(cli, intent);
    requireDesktop(await cli(["volume", "create", "--driver", "local", ...labels(generation), name]) === name);
    const created = await verifyVolume(cli, generation);
    await guard(cli, intent);
    const reg = { instance: identity.hash, daemon, generation, created, container: null };
    save(intent, reg);
    return reg;
  }
  async function start(cli: DesktopCli, daemon: string, reg: Registration, image: { id: string; ref: string },
    canStart: () => boolean = () => true) {
    requireDesktop(!reg.container && validReference(image.ref) && imageId.test(image.id));
    await verify(cli, daemon, reg);
    if ((reference() ?? imageReference()) !== image.ref) remember(image.ref);
    const launch = randomKey();
    const vncPort = await freeDesktopPort(), driverPort = await freeDesktopPort(vncPort);
    const intent = { ...reg, intent: "create-container", name: identity.name, launch, vncPort, driverPort } as const;
    save(reg, intent);
    await guard(cli, intent);
    const id = await cli(["container", "create", "--pull=never", "--name", identity.name,
      ...labels(reg.generation, launch), "--network=bridge", "--restart=no", "--cpus=2", "--memory=2g",
      "-p", `127.0.0.1:${vncPort}:${release.vnc}`, "-p", `127.0.0.1:${driverPort}:${release.driver}`,
      "--shm-size=512m", "--pids-limit=512", "--security-opt=no-new-privileges", "--user=1000",
      "--mount", `type=volume,source=${volume(reg.generation)},target=${release.home}`,
      "--entrypoint=/bin/bash", image.ref, "-c", init]);
    requireDesktop(isHex32(id));
    const next = { ...reg, container: { id, launch, image: image.id, ref: image.ref, vncPort, driverPort } };
    save(intent, next);
    requireDesktop(!await verify(cli, daemon, next));
    await guard(cli, next);
    requireDesktop(canStart(), "cancelled");
    await cli(["container", "start", id]);
    requireDesktop(await verify(cli, daemon, next), "unavailable");
    return next;
  }
  async function confirmGone(cli: DesktopCli, key: string) {
    try { await inspectBox(cli, key); }
    catch (err) { if (absent(err)) return; throw err; }
    throw new DesktopError("identity_mismatch");
  }
  async function finishStop(cli: DesktopCli, pending: Removal<"container">) {
    const box = pending.container;
    requireDesktop(box);
    await verifyVolume(cli, pending.generation, pending.created);
    let row;
    try { row = await inspectBox(cli, box.id); }
    catch (err) { if (!absent(err)) throw err; }
    if (row) {
      if (checkBox(row, pending.generation, box)) {
        await guard(cli, pending);
        await cli(["container", "stop", "--time", "6", box.id]);
        await verifyVolume(cli, pending.generation, pending.created);
        requireDesktop(!checkBox(await inspectBox(cli, box.id), pending.generation, box));
      }
      await guard(cli, pending);
      await cli(["container", "rm", box.id]);
      await confirmGone(cli, box.id);
    }
    // Never treat a lost rm acknowledgement as success if the name has been rebound.
    await confirmGone(cli, pending.name);
    await guard(cli, pending);
    const { instance, daemon, generation, created } = pending;
    const next = { instance, daemon, generation, created, container: null };
    save(pending, next);
    return next;
  }
  async function stop(cli: DesktopCli, daemon: string, reg: Registration) {
    await verify(cli, daemon, reg);
    if (!reg.container) return reg;
    const pending = { ...reg, intent: "remove-container", name: identity.name } as const;
    save(reg, pending);
    return finishStop(cli, pending);
  }
  async function finishVolume(cli: DesktopCli, pending: Removal<"volume">) {
    let found = true;
    try { await verifyVolume(cli, pending.generation, pending.created); }
    catch (err) { if (!absent(err)) throw err; found = false; }
    await guard(cli, pending);
    if (found) {
      await cli(["volume", "rm", pending.name]);
      try {
        await verifyVolume(cli, pending.generation, pending.created);
        throw new DesktopError("unavailable");
      } catch (err) { if (!absent(err)) throw err; }
      await guard(cli, pending);
    }
    save(pending, null);
  }
  async function remove(cli: DesktopCli, daemon: string, reg: Registration) {
    const stopped = await stop(cli, daemon, reg);
    const pending = { ...stopped, intent: "remove-volume", name: volume(stopped.generation) } as const;
    save(stopped, pending);
    await finishVolume(cli, pending);
  }
  async function recover(cli: DesktopCli, daemon: string, expected?: string): Promise<Registration | null> {
    const saved = load();
    if (expected) requireDesktop(saved && "container" in saved && saved.container?.id === expected);
    if (!saved) return null;
    requireDesktop(saved.daemon === daemon);
    if (!("intent" in saved)) return saved;
    await guard(cli, saved);
    const { instance, generation } = saved;
    if (saved.intent === "create-volume") {
      let created: string;
      try { created = await verifyVolume(cli, generation); }
      catch (err) {
        if (!absent(err)) throw err;
        await guard(cli, saved);
        save(saved, null);
        return null;
      }
      // A volume which never reached registration could never have been mounted by this writer.
      const pending = { instance, daemon, generation, created, container: null, intent: "remove-volume", name: saved.name } as const;
      save(saved, pending);
      await finishVolume(cli, pending);
      return null;
    }
    if (saved.intent === "remove-volume") { await finishVolume(cli, saved); return null; }
    if (saved.intent === "remove-container") return finishStop(cli, saved);
    const { created, launch, vncPort, driverPort } = saved;
    const base = { instance, daemon, generation, created, container: null };
    await verifyVolume(cli, generation, created);
    let row;
    try { row = await inspectBox(cli, saved.name); }
    catch (err) {
      if (!absent(err)) throw err;
      await guard(cli, saved);
      save(saved, base);
      return base;
    }
    const image = await inspectDesktopImage(cli, reference() ?? imageReference());
    requireDesktop(image, "integrity_mismatch");
    const container: Box = { id: row.Id, launch, image: image.id, ref: image.ref, vncPort, driverPort };
    checkBox(row, generation, container);
    // Only the original nonce and a second lookup by full ID can authorize removal. Never start it.
    checkBox(await inspectBox(cli, container.id), generation, container);
    const pending = { ...base, container, intent: "remove-container", name: saved.name } as const;
    save(saved, pending);
    return finishStop(cli, pending);
  }
  return { identity, directory, read, registered, needsRelease, recover, verify, volume, createVolume, start, stop, remove, reference, remember };
}
export type DesktopOwner = ReturnType<typeof desktopOwner>;
