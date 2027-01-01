import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync, closeSync, fchmodSync, fstatSync, linkSync, lstatSync, mkdtempSync, openSync, renameSync, rmdirSync,
  unlinkSync, writeFileSync, type Stats,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { join, sep } from "node:path";
import { isHex32, isOwnerSocketReleaseCommandKind, type IpcResult } from "../../packages/contracts/src/index.ts";
import { verifyChain } from "../../packages/platform/src/hard-guard/index.ts";
import { checkOwner } from "../../packages/platform/src/ownership.ts";
import { privateDirectory } from "../../packages/platform/src/root.ts";
import { assertWriter, type Writer } from "../../packages/platform/src/writer.ts";

type Command = Record<string, unknown> & { kind: string };
type Handler = (command: Command, signal: AbortSignal) => Promise<IpcResult<unknown>>;
const maxInput = 2 * 1024 * 1024, maxOutput = 32 * 1024 * 1024, timeout = 30_000;
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const sameEntry = (a: Stats | undefined, b: Stats | undefined) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
const failure = (code: "unauthorized" | "denied" | "unavailable") => ({ ok: false, code } as const);

// The private console's spellings do not change the existing signed IPC schema.
function businessCommand(command: Command): Command {
  if (command.kind === "company.snapshot") return { ...command, kind: "console.snapshot" };
  if (command.kind === "message.submit" && Object.hasOwn(command, "input") && !Object.hasOwn(command, "message")) {
    const { input, ...rest } = command;
    return { ...rest, message: input };
  }
  if ((command.kind === "run.steer" || command.kind === "run.follow_up") &&
      Object.hasOwn(command, "content") && !Object.hasOwn(command, "text")) {
    const { content, ...rest } = command;
    return { ...rest, text: content };
  }
  return command;
}

/** Explicit POSIX-only listener under the live writer. Neither TCP nor the Rust IPC bootstrap is involved. */
export async function startOwnerSocket(
  writer: Writer | {root: string; info: Pick<Writer["info"], "instanceId" | "bootNonce" | "startedAt">},
  handler: Handler,
  releaseHandler?: Handler,
  options?: Readonly<{ requireSocket?: boolean; trialTx?: string; bootId?: string }>,
) {
  const dir = join(writer.root, "ctl"), sockPath = join(dir, "ctl.sock"), metaPath = join(dir, "ctl.json");
  if (process.platform === "win32" || Buffer.byteLength(sockPath) >= 100) {
    if (options?.requireSocket) throw new Error("Owner socket unavailable for release probe");
    return { async close() {} };
  }
  if (options?.trialTx) {
    if (!releaseHandler || "close" in writer) throw Error("Invalid trial");
  } else if ("close" in writer) assertWriter(writer);
  else throw Error("Writer required");
  const dirStamp = privateDirectory(dir);
  if ((dirStamp.mode & 0o7777) !== 0o700) throw new Error("Invalid owner socket directory mode");
  function checkDir() {
    verifyChain(dir);
    const current = stat(dir);
    if (!current?.isDirectory() || !sameEntry(current, dirStamp) || (current.mode & 0o7777) !== 0o700)
      throw new Error("Owner socket directory changed");
    checkOwner(dir, current, true);
  }
  checkDir();
  const stale = stat(sockPath);
  if (stale) {
    if (!stale.isSocket()) throw new Error("Owner socket path occupied");
    checkOwner(sockPath, stale, false);
    unlinkSync(sockPath);
  }
  verifyChain(metaPath);
  const previous = stat(metaPath);
  if (previous) {
    if (!previous.isFile() || (previous.mode & 0o7777) !== 0o600) throw new Error("Invalid owner socket metadata");
    checkOwner(metaPath, previous, true);
  }

  const key = randomBytes(32), sockets = new Set<Socket>();
  let closing = false, closed: Promise<void> | undefined;
  let socketStamp: Stats | undefined, metaStamp: Stats | undefined;
  // Node unlinks its bound path on close, even if that pathname was replaced. Publish only a link
  // to the listening inode so the public path is removed exclusively by our identity-checked cleanup.
  const staging = mkdtempSync(dir + sep), bound = join(staging, "s"), tempMeta = join(staging, "meta");
  const stagingStamp = stat(staging);
  const server = createServer(socket => {
    const controller = new AbortController();
    const { signal } = controller;
    const chunks: Buffer[] = [];
    let length = 0, received = false;
    sockets.add(socket);
    const deadline = setTimeout(() => socket.destroy(), timeout);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => { clearTimeout(deadline); sockets.delete(socket); controller.abort(); });

    function reply(result: IpcResult<unknown>) {
      if (socket.destroyed || signal.aborted || socket.writableEnded) return;
      let line: string;
      try { line = JSON.stringify(result); }
      catch { line = JSON.stringify(failure("unavailable")); }
      if (Buffer.byteLength(line) > maxOutput) line = JSON.stringify(failure("unavailable"));
      socket.end(line + "\n");
    }
    socket.once("end", () => {
      if (!received) reply(failure("unauthorized"));
      controller.abort();
    });
    if (closing) return reply(failure("unavailable"));

    socket.on("data", (chunk: Buffer) => {
      if (received) return;
      const newline = chunk.indexOf(0x0a);
      const part = newline < 0 ? chunk : chunk.subarray(0, newline);
      length += part.byteLength;
      if (length > maxInput || (newline >= 0 && newline + 1 !== chunk.byteLength)) {
        received = true;
        chunks.length = 0;
        reply(failure("unauthorized"));
        return;
      }
      chunks.push(part);
      if (newline < 0) return;
      received = true;
      let message: unknown;
      try { message = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, length))); }
      catch { reply(failure("unauthorized")); return; }
      finally { chunks.length = 0; }
      if (!plain(message) || !Object.hasOwn(message, "token") || !isHex32(message.token) ||
          !timingSafeEqual(key, Buffer.from(message.token, "hex"))) return reply(failure("unauthorized"));
      const command = message.command;
      if (!Object.hasOwn(message, "command") || !plain(command) || !Object.hasOwn(command, "kind") ||
          typeof command.kind !== "string") return reply(failure("unauthorized"));
      const isReleaseInternal = isOwnerSocketReleaseCommandKind(command.kind);
      if (options?.trialTx ? !isReleaseInternal : command.kind.startsWith("internal.")) return reply(failure("denied"));
      if (closing) return reply(failure("unavailable"));
      const targetHandler = isReleaseInternal ? releaseHandler! : handler;
      const dispatched = isReleaseInternal ? { ...command, kind: command.kind as string } : businessCommand({ ...command, kind: command.kind as string });
      void Promise.resolve().then(() => {
        signal.throwIfAborted();
        return targetHandler(dispatched, signal);
      }).then(reply, () => reply(failure("unavailable")));
    });
  });
  server.maxConnections = 32;

  function removeOwned(path: string, stamp: Stats | undefined) {
    if (stamp && sameEntry(stat(path), stamp)) unlinkSync(path);
  }
  function removeStaging() {
    verifyChain(staging);
    const current = stat(staging);
    if (!current?.isDirectory() || !sameEntry(current, stagingStamp)) return;
    removeOwned(tempMeta, metaStamp);
    removeOwned(bound, socketStamp);
    rmdirSync(staging);
  }
  function close() {
    if (closed) return closed;
    closing = true;
    return closed = (async () => {
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      });
      try {
        if (!stat(dir)) return;
        checkDir();
      } catch {
        // A moved or untrusted directory no longer authorizes filesystem cleanup.
        return;
      }
      try { removeOwned(metaPath, metaStamp); }
      finally { try { removeOwned(sockPath, socketStamp); } finally { removeStaging(); } }
    })();
  }
  try {
    verifyChain(staging);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ path: bound, exclusive: true }, () => { server.off("error", reject); resolve(); });
    });
    server.on("error", () => { void close().catch(() => {}); });
    socketStamp = stat(bound);
    if (!socketStamp?.isSocket()) throw new Error("Invalid listening socket");
    chmodSync(bound, 0o600);
    checkDir();
    linkSync(bound, sockPath);
    const fd = openSync(tempMeta, "wx", 0o600);
    try {
      metaStamp = fstatSync(fd);
      fchmodSync(fd, 0o600);
      writeFileSync(fd, JSON.stringify({ version: 1, socket: sockPath, token: key.toString("hex"),
        instanceId: writer.info.instanceId, bootId: options?.bootId ?? writer.info.bootNonce, pid: process.pid, startedAt: writer.info.startedAt, execPath: process.execPath,
        ...(options?.trialTx ? { trialMode: true, txId: options.trialTx } : {}) }));
    } finally { closeSync(fd); }
    const current = stat(metaPath);
    if ((previous || current) && !sameEntry(current, previous)) throw new Error("Owner socket metadata path changed");
    renameSync(tempMeta, metaPath);
    removeStaging();
    return { close };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}
