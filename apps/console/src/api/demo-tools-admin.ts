import type {
  ArtifactId, ArtifactPreview, DepartmentId, DepartmentView, HostDriverStatus, ImportedFileSummary,
  ImportInput, McpExtensionView, McpProbe, McpToolBinding, PiSkillCatalog, RoleId, RoleProfile,
  RoleView, SkillImportInput, SkillImportResult, SkillSummary, SkillVersion, TextPreview,
  ToolCapabilities, VersionId,
} from "@pios/contracts";
import { demoNetworkFailureActive } from "./demo-flags.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import { buildDemoSkillCatalog, normalizeDemoSkillImport } from "./skill-catalog-helpers.ts";
import { isSafeServiceAddress, isValidLoopbackEndpoint, isValidMcpSlug, isValidMcpToken, isValidSkillId } from "./tools-admin-format.ts";
import type { ConsoleProjection } from "./types.ts";

function pseudoSha256(seed: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i += 1) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  const block = h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
  return (block + block + block + block).slice(0, 64);
}

export function createInitialDemoToolsAdmin(): {
  readonly toolCapabilities: ToolCapabilities;
  readonly hostDriverStatus: HostDriverStatus;
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly skills: readonly SkillSummary[];
  readonly skillCatalog: PiSkillCatalog;
  readonly mcpExtensions: readonly McpExtensionView[];
  readonly importBodies: Record<string, string | null>;
  readonly artifactBodies: Record<string, string>;
} {
  const now = Date.now();
  const body1 = `# 上海展馆 B 馆 · 春季场馆报价单（内部参考）\n\n- 场馆位置：上海 B 馆主厅（可容纳 220 人）\n- 提前进场搭建：4 月 17 日 18:00 后免费开放卸货口\n- 全场彩排时段：4 月 18 日 10:00 - 13:00（含灯光音响测试）\n- 闭门品鉴正场：4 月 18 日 13:30 签到，14:00 正式开场\n- 备注：确认档期前不对外公布活动日期。`;
  const body2 = `客户名称,区域,续费意向,核心反馈\n星辰精密,苏州,待沟通,希望售后工单 24 小时内给明确排期\n宏图智造,杭州,高,对新版本体验满意，想增加 10 个席位\n明远医疗,南京,中,定制报表来回确认周期偏长\n华耀机电,无锡,高,期待春季闭门品鉴会现场交流`;

  const imp1: ImportedFileSummary = {
    id: "imp-venue-quote",
    name: "春季场馆报价单.md",
    mediaType: "text/markdown",
    sizeBytes: new TextEncoder().encode(body1).byteLength,
    sha256: pseudoSha256(body1),
    isText: true,
    createdAt: now - 1_800_000,
  };
  const imp2: ImportedFileSummary = {
    id: "imp-east-clients",
    name: "华东客户回访纪要.csv",
    mediaType: "text/csv",
    sizeBytes: new TextEncoder().encode(body2).byteLength,
    sha256: pseudoSha256(body2),
    isText: true,
    createdAt: now - 3_600_000,
  };

  const sk1Body = "1. 所有活动排期必须逐项核对起止时间，严禁搭建、彩排与正式开场出现时间重叠。\n2. 涉及对外发送的邮件或联络文案，必须先核对是否标记「仅内部看」，未经你确认绝不外发。\n3. 交付前在文末附一段三行以内的核心结论，方便你 30 秒看完。";
  const sk2Body = "1. 全文使用自然顺口的简体中文大白话，每句不超过 35 字。\n2. 不确定或未查证的数字必须直接标「待确认」，绝不自行估算编造。";
  const sk1Hash = pseudoSha256("publish-checklist@2:" + sk1Body);
  const sk2Hash = pseudoSha256("plain-chinese-style@1:" + sk2Body);

  const skills: readonly SkillSummary[] = [
    {
      id: "publish-checklist",
      version: 2,
      ref: `publish-checklist@2:${sk1Hash}`,
      sha256: sk1Hash,
      preview: sk1Body.split("\n").slice(0, 2).join(" "),
      body: sk1Body,
      totalVersions: 2,
    },
    {
      id: "plain-chinese-style",
      version: 1,
      ref: `plain-chinese-style@1:${sk2Hash}`,
      sha256: sk2Hash,
      preview: sk2Body.split("\n").slice(0, 2).join(" "),
      body: sk2Body,
      totalVersions: 1,
    },
  ];

  const mcpExtensions: readonly McpExtensionView[] = [
    {
      id: "crm-local",
      endpoint: "http://127.0.0.1:19800/mcp",
      tokenConfigured: true,
      tools: [
        { alias: "lookup-client", remote: "crm_search_clients", risk: "read" },
        { alias: "draft-note", remote: "crm_append_note", risk: "write" },
        { alias: "send-notice", remote: "crm_send_email", risk: "outbound" },
      ],
    },
  ];

  const artifactBodies: Record<string, string> = {
    "file-schedule": `# 春季新品闭门品鉴会 · 活动排期核对表（第 2 版）\n\n> 已核对无时间冲突；所有对外通知均保留草稿未发送。\n\n| 时间节点 | 环节名称 | 执行安排与缓冲 |\n| --- | --- | --- |\n| 4 月 17 日 18:00 - 21:30 | 主舞台与视听进场搭建 | 提前一晚完工，彻底错开次日彩排 |\n| 4 月 18 日 10:00 - 13:00 | 全场灯光音响与动线彩排 | 留足 3 小时，现场问题当场修正 |\n| 4 月 18 日 13:30 - 14:00 | 180 位受邀伙伴签到体验 | 体验区提前 30 分钟开放 |\n| 4 月 18 日 14:00 - 16:00 | 新品闭门品鉴会正式开场 | 25 分钟主讲 + 实机体验 + 面对面交流 |`,
    "file-plan": `# 「把复杂留给后台，把顺手还给你」春季新品闭门品鉴会全案（第 2 版）\n\n## 一、核心定位\n面向 180 位华东核心渠道与老客户代表，打造不浮夸、可上手体验的闭门品鉴会。\n\n## 二、流程节奏\n1. 13:30 签到与实机上手体验区开放\n2. 14:00 主题分享（25 分钟，讲清 3 个真实解决痛点的新能力）\n3. 14:40 分组深度体验与现场答疑\n4. 15:30 重点客户一对一交流与合作意向登记\n\n## 三、外发控制\n严格按你的要求，本案及展馆沟通文案全部仅存内部，未对外发出任何邮件或消息。`,
    "file-supply": `供应商名称,证照状态,剩余有效期,建议动作\n华盛印务,即将到期,18 天,本周提醒续期并补交回执\n星河搭建,即将到期,26 天,同步备选一家备用搭建方\n青蓝视听,正常有效,14 个月,正常合作\n明光舞美,正常有效,11 个月,正常合作`,
  };

  return {
    toolCapabilities: {
      builtinBrowser: { available: true, detail: "检测到本机 Chrome（独立隔离运行）", reason: null },
      assistantDesktop: {
        available: false,
        detail: "已检测到本机容器工具（OrbStack），但尚未配置独立虚拟桌面镜像；绝不借用你的本机代替",
        reason: "desktop_image_not_configured",
      },
      hostControl: { available: false, detail: "尚未安装独立本机驱动", reason: "host_driver_not_installed" },
    },
    hostDriverStatus: {
      installed: false,
      version: null,
      availableVersion: "0.76.3",
      operation: null,
      progress: null,
      error: null,
      daemonRunning: false,
      permissionsGuide: "macOS 请打开「系统设置 › 隐私与安全性」，分别为「辅助功能」和「屏幕录制」允许 PiOS 独立的 CuaDriver；装好驱动不等于已授权系统权限，也不会自动开启总开关。",
    },
    importedFiles: [imp1, imp2],
    skills,
    skillCatalog: buildDemoSkillCatalog(skills),
    mcpExtensions,
    importBodies: { [imp1.id]: body1, [imp2.id]: body2 },
    artifactBodies,
  };
}

export function createDemoToolsAdmin(deps: {
  readonly get: () => ConsoleProjection;
  readonly set: (next: ConsoleProjection) => void;
  readonly nextId: (prefix: string) => string;
  readonly nowHHMM: () => string;
}) {
  const init = createInitialDemoToolsAdmin();
  const importBodies: Record<string, string | null> = { ...init.importBodies };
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
    for (const k of Object.keys(artifactBodies)) delete artifactBodies[k];
    Object.assign(artifactBodies, init.artifactBodies);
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
        const st = deps.get();
        if (st.importedFiles.length >= 200) throw new ConsoleApiError("conflict", "file_import");
        const id = deps.nextId("imp");
        const isText = input.encoding === "utf8";
        const sizeBytes = isText
          ? new TextEncoder().encode(input.data).byteLength
          : Math.floor((input.data.length * 3) / 4);
        const item: ImportedFileSummary = {
          id,
          name: input.name,
          mediaType: input.mediaType,
          sizeBytes,
          sha256: pseudoSha256(id + ":" + input.data.slice(0, 128)),
          isText,
          createdAt: Date.now(),
        };
        importBodies[id] = isText
          ? input.data
          : (input.mediaType.startsWith("image/") ? `data:${input.mediaType};base64,${input.data}` : null);
        const next: ConsoleProjection = { ...st, importedFiles: [item, ...st.importedFiles] };
        deps.set(next);
        return { item, projection: next };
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
      async removeImport(id: string) {
        const st = deps.get();
        delete importBodies[id];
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
