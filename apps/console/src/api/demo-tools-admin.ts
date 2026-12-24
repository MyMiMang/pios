import {
  ATTACHMENT_CHUNK_BYTES, ATTACHMENT_LIBRARY_MAX_ITEMS, ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_RAW_UPLOAD_BYTES, classifyAttachmentMediaType,
} from "@pios/contracts";
import type {
  ArtifactId, ArtifactPreview, AttachmentTransformInfo, DepartmentId, DepartmentView, HostDriverStatus,
  ImportBatchNormalizeReply, ImportedFileChunk, ImportedFileRef, ImportedFileSummary, ImportInput,
  ImportUploadBeginReply, ImportUploadChunkReply, ImportUploadCommitReply, McpExtensionView, McpProbe,
  McpToolBinding, PiSkillCatalog, RoleId, RoleProfile, RoleView, SkillImportInput, SkillImportResult,
  SkillSummary, SkillVersion, TextPreview, ToolCapabilities, VersionId, VideoFramesResult,
} from "@pios/contracts";
import { formatOversizedAttachmentMessage } from "./attachment-media.ts";
import { demoNetworkFailureActive } from "./demo-flags.ts";
import { createInitialDemoToolsAdmin, pseudoSha256 } from "./demo-tools-admin-seed.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import { buildDemoSkillCatalog, normalizeDemoSkillImport } from "./skill-catalog-helpers.ts";
import {
  base64ToBytes, buildAttachmentTransformInfo, bytesToBase64, isSafeServiceAddress, isValidLoopbackEndpoint,
  isValidMcpSlug, isValidMcpToken, isValidSkillId,
} from "./tools-admin-format.ts";
import type { ConsoleProjection } from "./types.ts";

export { createInitialDemoToolsAdmin };

export function createDemoToolsAdmin(deps: {
  readonly get: () => ConsoleProjection;
  readonly set: (next: ConsoleProjection) => void;
  readonly nextId: (prefix: string) => string;
  readonly nowHHMM: () => string;
}) {
  const init = createInitialDemoToolsAdmin();
  const importBodies: Record<string, string | null> = { ...init.importBodies };
  const importBytes: Record<string, Uint8Array<ArrayBuffer>> = {};
  const uploadSessions = new Map<string, {
    readonly name: string; readonly mediaType: string; readonly totalBytes: number;
    readonly chunks: Uint8Array<ArrayBuffer>[]; receivedBytes: number;
  }>();
  const artifactBodies: Record<string, string> = { ...init.artifactBodies };
  let driverTimers: ReturnType<typeof globalThis.setTimeout>[] = [];

  function clearDriverTimers() {
    for (const id of driverTimers) globalThis.clearTimeout(id);
    driverTimers = [];
  }

  function patchDriver(patch: Partial<HostDriverStatus>, hostAvailable?: boolean) {
    const latest = deps.get();
    const baseDriver = latest.hostDriverStatus ?? init.hostDriverStatus;
    const nextDriver: HostDriverStatus = { ...baseDriver, ...patch };
    const baseCaps = latest.toolCapabilities ?? init.toolCapabilities;
    const nextCaps: ToolCapabilities = hostAvailable === undefined
      ? baseCaps
      : {
          ...baseCaps,
          hostControl: hostAvailable
            ? { available: true, detail: `已安装独立本机驱动 v${nextDriver.version ?? "0.76.3"}`, reason: null }
            : { available: false, detail: "尚未安装独立本机驱动", reason: "host_driver_not_installed" },
        };
    deps.set({ ...latest, hostDriverStatus: nextDriver, toolCapabilities: nextCaps });
    return nextDriver;
  }

  function resetBodies() {
    clearDriverTimers();
    for (const k of Object.keys(importBodies)) delete importBodies[k];
    Object.assign(importBodies, init.importBodies);
    for (const k of Object.keys(importBytes)) delete importBytes[k];
    uploadSessions.clear();
    for (const k of Object.keys(artifactBodies)) delete artifactBodies[k];
    Object.assign(artifactBodies, init.artifactBodies);
  }

  function resolveImportBytes(id: string): Uint8Array<ArrayBuffer> {
    if (importBytes[id]) return importBytes[id];
    const stored = importBodies[id];
    if (!stored) return new Uint8Array(0);
    return stored.startsWith("data:") && stored.includes(";base64,")
      ? base64ToBytes(stored.split(";base64,", 2)[1] ?? "")
      : new TextEncoder().encode(stored);
  }

  function commitDemoBytes(
    name: string, mediaType: string, rawBytes: Uint8Array<ArrayBuffer>, isText: boolean, declaredBytes: number, autoTransform: boolean,
  ): { readonly reply: ImportUploadCommitReply; readonly projection?: ConsoleProjection } {
    const st = deps.get();
    if (st.importedFiles.length >= ATTACHMENT_LIBRARY_MAX_ITEMS) throw new ConsoleApiError("conflict", "file_import");
    const origBytes = Math.max(rawBytes.byteLength, declaredBytes);
    if (origBytes > ATTACHMENT_MAX_RAW_UPLOAD_BYTES || (origBytes > ATTACHMENT_MAX_FILE_BYTES && !autoTransform)) {
      return { reply: { ok: false, reason: "file_too_large", originalBytes: origBytes, limitBytes: ATTACHMENT_MAX_FILE_BYTES, message: formatOversizedAttachmentMessage(name, origBytes) } };
    }
    let finalName = name;
    let finalMediaType = mediaType;
    let storedBytes = rawBytes;
    let transform: AttachmentTransformInfo | undefined;
    if (origBytes > ATTACHMENT_MAX_FILE_BYTES) {
      storedBytes = rawBytes.byteLength > ATTACHMENT_MAX_FILE_BYTES ? rawBytes.slice(0, 65_536) : (rawBytes.byteLength > 0 ? rawBytes : new TextEncoder().encode("transformed"));
      const built = buildAttachmentTransformInfo(name, mediaType, origBytes, Math.min(Math.max(storedBytes.byteLength, 1), ATTACHMENT_MAX_FILE_BYTES));
      finalName = built.finalName;
      finalMediaType = built.finalMediaType;
      transform = built.transform;
    }
    const id = deps.nextId("imp");
    const finalIsText = isText && !transform;
    const item: ImportedFileSummary = {
      id, name: finalName, mediaType: finalMediaType, sizeBytes: storedBytes.byteLength,
      sha256: pseudoSha256(`${id}:${finalName}:${storedBytes.byteLength}`), isText: finalIsText, createdAt: Date.now(),
      ...(transform ? { transform } : {}),
    };
    importBytes[id] = storedBytes;
    importBodies[id] = finalIsText
      ? new TextDecoder("utf-8").decode(storedBytes)
      : (finalMediaType.startsWith("image/") && storedBytes.byteLength <= ATTACHMENT_CHUNK_BYTES ? `data:${finalMediaType};base64,${bytesToBase64(storedBytes)}` : null);
    const next: ConsoleProjection = { ...st, importedFiles: [item, ...st.importedFiles] };
    deps.set(next);
    return { reply: { ok: true, file: item }, projection: next };
  }

  return {
    resetBodies,
    methods: {
      async getToolCapabilities(): Promise<ToolCapabilities> {
        return deps.get().toolCapabilities ?? init.toolCapabilities;
      },
      async getHostDriverStatus(): Promise<HostDriverStatus> {
        return deps.get().hostDriverStatus ?? init.hostDriverStatus;
      },
      async installHostDriver(proxyId?: string | null, mirror?: string | null): Promise<HostDriverStatus> {
        if (mirror && !isSafeServiceAddress(mirror, "driver")) throw new ConsoleApiError("bad_request", "host_driver");
        const cur = deps.get().hostDriverStatus ?? init.hostDriverStatus;
        if (cur.operation) throw new ConsoleApiError("busy", "host_driver");
        clearDriverTimers();
        const total = 38_400_000;
        const accepted = patchDriver({
          operation: "install",
          error: null,
          progress: { phase: "downloading", downloadedBytes: 11_520_000, totalBytes: mirror ? null : total },
        });
        if (demoNetworkFailureActive() && !proxyId && !mirror) {
          driverTimers.push(globalThis.setTimeout(() => {
            clearDriverTimers();
            patchDriver({ operation: null, progress: null, error: "request_timeout" });
          }, 1200));
          return accepted;
        }
        driverTimers.push(globalThis.setTimeout(() => {
          patchDriver({ progress: { phase: "downloading", downloadedBytes: 28_800_000, totalBytes: total } });
        }, 700));
        driverTimers.push(globalThis.setTimeout(() => {
          patchDriver({ progress: { phase: "verifying", downloadedBytes: total, totalBytes: total } });
        }, 1400));
        driverTimers.push(globalThis.setTimeout(() => {
          patchDriver({ progress: { phase: "extracting", downloadedBytes: total, totalBytes: total } });
        }, 2000));
        driverTimers.push(globalThis.setTimeout(() => {
          clearDriverTimers();
          patchDriver({
            installed: true,
            version: cur.availableVersion ?? "0.76.3",
            operation: null,
            error: null,
            daemonRunning: false,
            progress: { phase: "ready", downloadedBytes: total, totalBytes: total },
          }, true);
        }, 2600));
        return accepted;
      },
      async cancelHostDriver(): Promise<HostDriverStatus> {
        const cur = deps.get().hostDriverStatus ?? init.hostDriverStatus;
        if (cur.operation !== "install") throw new ConsoleApiError("conflict", "host_driver");
        clearDriverTimers();
        return patchDriver({ operation: null, progress: null, error: "cancelled" });
      },
      async uninstallHostDriver(): Promise<HostDriverStatus> {
        const cur = deps.get().hostDriverStatus ?? init.hostDriverStatus;
        if (cur.operation) throw new ConsoleApiError("busy", "host_driver");
        clearDriverTimers();
        return patchDriver({
          installed: false,
          version: null,
          operation: null,
          progress: null,
          error: null,
          daemonRunning: false,
        }, false);
      },
      async readArtifact(id: ArtifactId): Promise<ArtifactPreview> {
        const st = deps.get();
        const art = st.artifacts.find(a => a.id === id) ?? st.snapshot.recent.find(a => a.id === id);
        if (!art) throw new ConsoleApiError("not_found", "artifact_read");
        const detail = st.fileDetails[id];
        const fallback = detail
          ? `# ${art.title}\n\n${detail.summary}\n\n${detail.rows.map(r => `- ${r[0]}：${r[1]}（${r[2]}）`).join("\n")}`
          : `# ${art.title}\n\n已核验完成的正文内容。`;
        const body = artifactBodies[id] ?? fallback;
        return {
          id: art.id, title: art.title, mediaType: art.mediaType, sizeBytes: art.sizeBytes,
          contentHash: art.contentHash, isText: true, content: body, truncated: false,
        };
      },
      async putImport(input: ImportInput) {
        const isText = input.encoding === "utf8";
        const rawBytes = isText ? new TextEncoder().encode(input.data) : base64ToBytes(input.data);
        const committed = commitDemoBytes(input.name, input.mediaType, rawBytes, isText, rawBytes.byteLength, input.autoTransform !== false);
        if (!committed.reply.ok || !committed.projection) throw new ConsoleApiError("bad_request", "file_import");
        return { item: committed.reply.file, projection: committed.projection };
      },
      async listImports() { return deps.get().importedFiles; },
      async readImport(id: string): Promise<ImportedFileSummary & TextPreview> {
        const item = deps.get().importedFiles.find(f => f.id === id);
        if (!item) throw new ConsoleApiError("not_found", "file_import");
        const stored = importBodies[id] ?? null;
        if (!item.isText && stored?.startsWith("data:image/")) {
          return { ...item, content: null, truncated: false, imageDataUrl: stored };
        }
        return { ...item, content: item.isText ? (stored ?? "") : null, truncated: false };
      },
      async readImportChunk(id: string, offsetBytes = 0, maxBytes = ATTACHMENT_CHUNK_BYTES): Promise<ImportedFileChunk> {
        if (!deps.get().importedFiles.some(f => f.id === id)) throw new ConsoleApiError("not_found", "file_import");
        const bytes = resolveImportBytes(id);
        const offset = Math.max(0, Math.min(Math.trunc(offsetBytes), bytes.byteLength));
        const limit = Math.max(1, Math.min(Math.trunc(maxBytes), ATTACHMENT_CHUNK_BYTES));
        const slice = bytes.subarray(offset, Math.min(offset + limit, bytes.byteLength));
        const nextOffset = offset + slice.byteLength;
        return { id, offsetBytes: offset, nextOffsetBytes: nextOffset, sizeBytes: bytes.byteLength, dataBase64: bytesToBase64(slice), done: nextOffset >= bytes.byteLength };
      },
      async beginImportUpload(input: { readonly name: string; readonly mediaType: string; readonly totalBytes: number }): Promise<ImportUploadBeginReply> {
        if (deps.get().importedFiles.length >= ATTACHMENT_LIBRARY_MAX_ITEMS) throw new ConsoleApiError("conflict", "file_import");
        if (input.totalBytes > ATTACHMENT_MAX_RAW_UPLOAD_BYTES) return { ok: false, reason: "file_too_large", originalBytes: input.totalBytes, limitBytes: ATTACHMENT_MAX_FILE_BYTES, message: formatOversizedAttachmentMessage(input.name, input.totalBytes) };
        const uploadId = deps.nextId("upl");
        uploadSessions.set(uploadId, { name: input.name, mediaType: input.mediaType, totalBytes: input.totalBytes, chunks: [], receivedBytes: 0 });
        return { ok: true, uploadId, chunkBytes: ATTACHMENT_CHUNK_BYTES };
      },
      async pushImportUploadChunk(input: { readonly uploadId: string; readonly offsetBytes: number; readonly dataBase64: string }): Promise<ImportUploadChunkReply> {
        const session = uploadSessions.get(input.uploadId);
        if (!session) throw new ConsoleApiError("not_found", "file_import");
        const bytes = base64ToBytes(input.dataBase64);
        session.chunks.push(bytes);
        session.receivedBytes += bytes.byteLength;
        return { uploadId: input.uploadId, receivedBytes: session.receivedBytes };
      },
      async commitImportUpload(input: { readonly uploadId: string; readonly autoTransform?: boolean }) {
        const session = uploadSessions.get(input.uploadId);
        if (!session) throw new ConsoleApiError("not_found", "file_import");
        uploadSessions.delete(input.uploadId);
        const merged = new Uint8Array(session.receivedBytes);
        for (let pos = 0, i = 0; i < session.chunks.length; i += 1) { merged.set(session.chunks[i]!, pos); pos += session.chunks[i]!.byteLength; }
        return commitDemoBytes(session.name, session.mediaType, merged, session.mediaType.startsWith("text/"), session.totalBytes, input.autoTransform !== false);
      },
      async normalizeImportBatch(items: readonly ImportedFileRef[]): Promise<ImportBatchNormalizeReply> {
        if (items.length <= ATTACHMENT_MAX_COUNT) return { ok: true, items };
        const kept = items.slice(0, ATTACHMENT_MAX_COUNT - 1);
        const overflow = items.slice(ATTACHMENT_MAX_COUNT - 1);
        const manifest = new TextEncoder().encode(JSON.stringify({ bundled: overflow.map(f => ({ name: f.name, sizeBytes: f.sizeBytes })) }));
        const committed = commitDemoBytes(`附件合集（含 ${overflow.length} 个文件）.zip`, "application/zip", manifest, false, manifest.byteLength, true);
        if (!committed.reply.ok) return committed.reply;
        const f = committed.reply.file;
        const bundleRef: ImportedFileRef = { id: f.id, name: f.name, mediaType: f.mediaType, sizeBytes: f.sizeBytes, sha256: f.sha256 };
        return {
          ok: true, items: [...kept, bundleRef],
          transform: {
            transformed: true, strategy: "batch_bundle", originalName: `${items.length} 个附件`,
            originalBytes: items.reduce((s, x) => s + x.sizeBytes, 0), finalBytes: kept.reduce((s, x) => s + x.sizeBytes, 0) + bundleRef.sizeBytes,
            originalCount: items.length, finalCount: ATTACHMENT_MAX_COUNT,
            notice: `本次共附带 ${items.length} 个附件，超过单条上限（${ATTACHMENT_MAX_COUNT} 个）；已自动保留前 ${ATTACHMENT_MAX_COUNT - 1} 个，并将多出的 ${overflow.length} 个归并打包为「${bundleRef.name}」，合并后共 ${ATTACHMENT_MAX_COUNT} 个附件，可直接发送。`,
          },
        };
      },
      async readVideoFrames(id: string): Promise<VideoFramesResult> {
        const item = deps.get().importedFiles.find(f => f.id === id);
        if (!item) throw new ConsoleApiError("not_found", "file_import");
        const isVideo = classifyAttachmentMediaType(item.mediaType, item.name) === "video";
        return { id, status: "unsupported", frames: [], notice: isVideo ? "演示环境暂不解码视频帧，视频仍可正常发送和本地播放。" : "该文件不是视频，无需抽取画面帧。" };
      },
      async removeImport(id: string) {
        const st = deps.get();
        delete importBodies[id];
        delete importBytes[id];
        const next: ConsoleProjection = { ...st, importedFiles: st.importedFiles.filter(f => f.id !== id) };
        deps.set(next);
        return next;
      },
      async listSkills() { return deps.get().skills; },
      async getSkill(id: string, version?: number): Promise<SkillVersion> {
        const sk = deps.get().skills.find(s => s.id === id);
        if (!sk || (version !== undefined && version > sk.version)) {
          throw new ConsoleApiError("not_found", "tools_skills");
        }
        return {
          id: sk.id, version: version ?? sk.version, previous: sk.version > 1 ? pseudoSha256(sk.id + ":prev") : null,
          body: sk.body, sha256: sk.sha256, ref: sk.ref,
        };
      },
      async publishSkill(id: string, body: string, expectedVersion: number) {
        if (!isValidSkillId(id) || !body.trim()) throw new ConsoleApiError("bad_request", "tools_skills");
        const st = deps.get();
        const existing = st.skills.find(s => s.id === id);
        const curVer = existing?.version ?? 0;
        if (curVer !== expectedVersion) throw new ConsoleApiError("conflict", "tools_skills");
        const nextVer = curVer + 1;
        const hash = pseudoSha256(`${id}@${nextVer}:${body}`);
        const ref = `${id}@${nextVer}:${hash}`;
        const summary: SkillSummary = {
          id, version: nextVer, ref, sha256: hash, body: body.trim(),
          preview: body.trim().split("\n").slice(0, 2).join(" "),
          totalVersions: nextVer,
        };
        const nextSkills = existing
          ? st.skills.map(s => (s.id === id ? summary : s))
          : [summary, ...st.skills];
        const nextProj: ConsoleProjection = {
          ...st,
          skills: nextSkills,
          skillCatalog: buildDemoSkillCatalog(nextSkills),
        };
        deps.set(nextProj);
        return {
          version: { id, version: nextVer, previous: existing?.sha256 ?? null, body: summary.body, sha256: hash, ref },
          projection: nextProj,
        };
      },
      async getSkillCatalog(): Promise<PiSkillCatalog> {
        const st = deps.get();
        const catalog = buildDemoSkillCatalog(st.skills);
        deps.set({ ...st, skillCatalog: catalog });
        return catalog;
      },
      async importSkill(
        input: SkillImportInput,
      ): Promise<{ readonly result: SkillImportResult; readonly projection: ConsoleProjection }> {
        const st = deps.get();
        const { id, description, normalized, expectedVersion, existing } = normalizeDemoSkillImport(input, st.skills);
        const nextVer = expectedVersion + 1;
        const hash = pseudoSha256(`${id}@${nextVer}:${normalized}`);
        const ref = `${id}@${nextVer}:${hash}`;
        const summary: SkillSummary = {
          id,
          version: nextVer,
          ref,
          sha256: hash,
          body: normalized,
          preview: description || normalized.split("\n").slice(0, 2).join(" "),
          totalVersions: nextVer,
        };
        const nextSkills = existing
          ? st.skills.map(s => (s.id === id ? summary : s))
          : [summary, ...st.skills];
        const nextProj: ConsoleProjection = {
          ...st,
          skills: nextSkills,
          skillCatalog: buildDemoSkillCatalog(nextSkills),
        };
        deps.set(nextProj);
        const skill: SkillVersion = {
          id, version: nextVer, previous: existing?.sha256 ?? null, body: normalized, sha256: hash, ref,
        };
        return { result: { skill, name: id, description }, projection: nextProj };
      },
      async listMcp() { return deps.get().mcpExtensions; },
      async testMcp(input: { readonly id?: string; readonly endpoint: string; readonly token?: string }): Promise<McpProbe> {
        if (!isValidLoopbackEndpoint(input.endpoint)) throw new ConsoleApiError("denied", "tools_mcp");
        const st = deps.get();
        const existing = input.id ? st.mcpExtensions.find(m => m.id === input.id) : undefined;
        if (!input.token) {
          if (!existing || existing.endpoint !== input.endpoint.trim()) {
            throw new ConsoleApiError("conflict", "tools_mcp");
          }
        } else if (!isValidMcpToken(input.token)) {
          throw new ConsoleApiError("bad_request", "tools_mcp");
        }
        return {
          ok: true,
          latencyMs: 38,
          protocolVersion: "2025-03-26",
          remoteTools: [
            { name: "crm_search_clients", description: "按客户名称或地区查询客户基础档案（只读）" },
            { name: "crm_append_note", description: "在本地客户档案中追加一条内部跟进备注" },
            { name: "crm_send_email", description: "通过本地企业网关发送正式对外通知邮件" },
          ],
        };
      },
      async putMcp(input: {
        readonly id: string;
        readonly endpoint: string;
        readonly token?: string;
        readonly tools: readonly McpToolBinding[];
      }) {
        if (!isValidMcpSlug(input.id) || input.tools.length === 0) throw new ConsoleApiError("bad_request", "tools_mcp");
        if (!isValidLoopbackEndpoint(input.endpoint)) throw new ConsoleApiError("denied", "tools_mcp");
        const st = deps.get();
        const existing = st.mcpExtensions.find(m => m.id === input.id);
        if (!input.token && (!existing || existing.endpoint !== input.endpoint.trim())) {
          throw new ConsoleApiError("conflict", "tools_mcp");
        }
        if (input.token && !isValidMcpToken(input.token)) throw new ConsoleApiError("bad_request", "tools_mcp");
        const ext: McpExtensionView = {
          id: input.id.trim(), endpoint: input.endpoint.trim(), tokenConfigured: true, tools: [...input.tools],
        };
        const nextList = existing
          ? st.mcpExtensions.map(m => (m.id === ext.id ? ext : m))
          : [ext, ...st.mcpExtensions];
        const nextProj: ConsoleProjection = { ...st, mcpExtensions: nextList };
        deps.set(nextProj);
        return { extension: ext, projection: nextProj };
      },
      async removeMcp(id: string) {
        const st = deps.get();
        const nextProj: ConsoleProjection = { ...st, mcpExtensions: st.mcpExtensions.filter(m => m.id !== id) };
        deps.set(nextProj);
        return nextProj;
      },
      async createDepartment(name: string, charter: string, head: RoleProfile) {
        const st = deps.get();
        const deptId = deps.nextId("dept") as DepartmentId;
        const headId = deps.nextId("role-head") as RoleId;
        const verId = (`ver-${headId}-1`) as VersionId;
        const headView: RoleView = {
          companyId: st.snapshot.company.id, id: headId, kind: "head", departmentId: deptId,
          profileHead: verId, rev: 1, status: "active",
          profile: {
            ...head, id: verId, roleId: headId, kind: "head", parentId: null, version: 1,
            authoredBy: st.snapshot.company.ownerPrincipal, createdAt: Date.now(),
          },
        };
        const dept: DepartmentView = {
          companyId: st.snapshot.company.id, id: deptId, name: name.trim(), charter: charter.trim(),
          headRoleId: headId, kind: "standing", missionId: null, lifecycle: "active", rev: 1,
          head: headView, specialists: [], activeTasks: 0, liveRuns: 0, waiting: 0,
        };
        const nextProj: ConsoleProjection = {
          ...st,
          snapshot: {
            ...st.snapshot,
            company: { ...st.snapshot.company, orgRev: st.snapshot.company.orgRev + 1 },
            departments: [...st.snapshot.departments, dept],
          },
          scenes: {
            ...st.scenes,
            [headId]: {
              roleId: headId, status: "done", statusLabel: "常设待命",
              task: head.responsibilities.join("；") || charter, hasBrowser: false, takeover: "idle",
              docPreview: [`小组职责：${charter}`, `组长风格：${head.persona}`],
              steps: [`${deps.nowHHMM()} 由你创建专长小组「${dept.name}」并指定组长`],
            },
          },
        };
        deps.set(nextProj);
        return { department: dept, projection: nextProj };
      },
      async updateDepartment(departmentId: DepartmentId, expectedRev: number, name: string, charter: string) {
        const cleanName = name.trim();
        const cleanCharter = charter.trim();
        if (!cleanName || !cleanCharter) throw new ConsoleApiError("bad_request", "owner_org");
        const st = deps.get();
        const target = st.snapshot.departments.find(d => d.id === departmentId);
        if (!target) throw new ConsoleApiError("not_found", "owner_org");
        if (target.rev !== expectedRev || target.lifecycle === "archived") {
          throw new ConsoleApiError("conflict", "owner_org");
        }
        const updated: DepartmentView = {
          ...target,
          name: cleanName,
          charter: cleanCharter,
          rev: target.rev + 1,
        };
        const nextProj: ConsoleProjection = {
          ...st,
          snapshot: {
            ...st.snapshot,
            departments: st.snapshot.departments.map(d => (d.id === departmentId ? updated : d)),
          },
        };
        deps.set(nextProj);
        return { department: updated, projection: nextProj };
      },
      async hireRole(departmentId: DepartmentId, expectedDepartmentRev: number, profile: RoleProfile) {
        const st = deps.get();
        const dept = st.snapshot.departments.find(d => d.id === departmentId);
        if (!dept) throw new ConsoleApiError("not_found", "owner_org");
        if (dept.rev !== expectedDepartmentRev || dept.lifecycle === "archived") {
          throw new ConsoleApiError("conflict", "owner_org");
        }
        const roleId = deps.nextId("emp") as RoleId;
        const verId = (`ver-${roleId}-1`) as VersionId;
        const role: RoleView = {
          companyId: st.snapshot.company.id, id: roleId, kind: "specialist", departmentId,
          profileHead: verId, rev: 1, status: "active",
          profile: {
            ...profile, id: verId, roleId, kind: "specialist", parentId: null, version: 1,
            authoredBy: st.snapshot.company.ownerPrincipal, createdAt: Date.now(),
          },
        };
        const nextProj: ConsoleProjection = {
          ...st,
          snapshot: {
            ...st.snapshot,
            departments: st.snapshot.departments.map(d =>
              d.id === departmentId ? { ...d, rev: d.rev + 1, specialists: [...d.specialists, role] } : d,
            ),
          },
          scenes: {
            ...st.scenes,
            [roleId]: {
              roleId, status: "done", statusLabel: "待命中",
              task: profile.responsibilities.join("；") || profile.hireReason,
              hasBrowser: false, takeover: "idle",
              docPreview: [`已按你的配置就位，等待下发任务。`, `成员风格：${profile.persona}`],
              steps: [`${deps.nowHHMM()} 由你直接加入「${dept.name}」`],
            },
          },
        };
        deps.set(nextProj);
        return { role, projection: nextProj };
      },
      async updateRole(roleId: RoleId, expectedRev: number, profile: RoleProfile) {
        const st = deps.get();
        let updated: RoleView | null = null;
        const nextDepts = st.snapshot.departments.map(d => {
          if (d.head.id === roleId) {
            if (d.head.rev !== expectedRev || d.lifecycle === "archived") throw new ConsoleApiError("conflict", "owner_org");
            const verId = (`ver-${roleId}-${d.head.profile.version + 1}`) as VersionId;
            updated = {
              ...d.head, rev: d.head.rev + 1, profileHead: verId,
              profile: {
                ...profile, id: verId, roleId, kind: "head", parentId: d.head.profile.id,
                version: d.head.profile.version + 1, authoredBy: st.snapshot.company.ownerPrincipal, createdAt: Date.now(),
              },
            };
            return { ...d, rev: d.rev + 1, head: updated };
          }
          const sp = d.specialists.find(s => s.id === roleId);
          if (!sp) return d;
          if (sp.rev !== expectedRev || sp.status === "retired" || d.lifecycle === "archived") {
            throw new ConsoleApiError("conflict", "owner_org");
          }
          const verId = (`ver-${roleId}-${sp.profile.version + 1}`) as VersionId;
          updated = {
            ...sp, rev: sp.rev + 1, profileHead: verId,
            profile: {
              ...profile, id: verId, roleId, kind: "specialist", parentId: sp.profile.id,
              version: sp.profile.version + 1, authoredBy: st.snapshot.company.ownerPrincipal, createdAt: Date.now(),
            },
          };
          return { ...d, rev: d.rev + 1, specialists: d.specialists.map(s => (s.id === roleId ? updated! : s)) };
        });
        if (!updated) throw new ConsoleApiError("not_found", "owner_org");
        const sc = st.scenes[roleId];
        const nextProj: ConsoleProjection = {
          ...st,
          snapshot: { ...st.snapshot, departments: nextDepts },
          scenes: sc
            ? { ...st.scenes, [roleId]: { ...sc, task: profile.responsibilities.join("；") || sc.task, steps: [...sc.steps, `${deps.nowHHMM()} 你调整了成员职责与模型配置`] } }
            : st.scenes,
        };
        deps.set(nextProj);
        return { role: updated, projection: nextProj };
      },
      async retireRole(roleId: RoleId, expectedRev: number) {
        const st = deps.get();
        let retired: RoleView | null = null;
        const nextDepts = st.snapshot.departments.map(d => {
          if (d.head.id === roleId) throw new ConsoleApiError("denied", "owner_org");
          const sp = d.specialists.find(s => s.id === roleId);
          if (!sp) return d;
          if (sp.rev !== expectedRev || sp.status === "retired") throw new ConsoleApiError("conflict", "owner_org");
          retired = { ...sp, rev: sp.rev + 1, status: "retired" };
          return { ...d, rev: d.rev + 1, specialists: d.specialists.map(s => (s.id === roleId ? retired! : s)) };
        });
        if (!retired) throw new ConsoleApiError("not_found", "owner_org");
        const sc = st.scenes[roleId];
        const nextProj: ConsoleProjection = {
          ...st,
          snapshot: { ...st.snapshot, departments: nextDepts },
          scenes: sc ? { ...st.scenes, [roleId]: { ...sc, status: "paused", statusLabel: "已停用" } } : st.scenes,
        };
        deps.set(nextProj);
        return { role: retired, projection: nextProj };
      },
      async archiveDepartment(departmentId: DepartmentId, expectedRev: number) {
        const st = deps.get();
        const target = st.snapshot.departments.find(d => d.id === departmentId);
        if (!target) throw new ConsoleApiError("not_found", "owner_org");
        if (target.rev !== expectedRev || target.lifecycle === "archived") {
          throw new ConsoleApiError("conflict", "owner_org");
        }
        const archived: DepartmentView = {
          ...target,
          rev: target.rev + 1,
          lifecycle: "archived",
          head: { ...target.head, rev: target.head.rev + 1, status: "retired" },
          specialists: target.specialists.map(s => ({ ...s, rev: s.rev + 1, status: "retired" })),
        };
        const nextProj: ConsoleProjection = {
          ...st,
          snapshot: {
            ...st.snapshot,
            departments: st.snapshot.departments.map(d => (d.id === departmentId ? archived : d)),
          },
        };
        deps.set(nextProj);
        return { department: archived, projection: nextProj };
      },
    },
  };
}
