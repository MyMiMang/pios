import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { DesktopStatus, ModelPick } from "@pios/contracts";
import { CHANNEL_CATALOG, type ChannelOption } from "../apps/console/src/api/catalog.ts";
import { desktopText } from "../apps/console/src/api/desktop-format.ts";
import {
  createDraftFromTemplate, pickTemplateModel, type TeamProvisionDraft,
} from "../apps/console/src/api/team-templates.ts";
import { formatEngineCapabilityText } from "../apps/console/src/api/tools-admin-format.ts";
import type { DesktopAction, DesktopTransport } from "../apps/console/src/api/types.ts";
import { createDesktopSession, type DesktopActions } from "../apps/console/src/state/useDesktopActions.ts";

interface Phase4HarnessApi {
  readonly renderDesktopPanel: (status: DesktopStatus) => string;
  readonly renderDesktopSidebar: (status: DesktopStatus | null) => string;
  readonly renderProvisionForm: (draft: TeamProvisionDraft, channels: readonly ChannelOption[]) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-phase4-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DesktopSidebar } from "/src/components/DesktopSidebar.tsx";
import { SettingsDesktopPanel } from "/src/components/SettingsDesktopPanel.tsx";
import { TeamProvisioningForm } from "/src/components/TeamProvisioningForm.tsx";

const makeDesktopActions = (status) => ({
  status,
  pending: null,
  uncertain: false,
  error: "",
  screen: 0,
  run: async () => {},
  refresh: async () => {},
  handleChanged: async () => {},
  view: async () => { throw new Error("unused"); },
  demo: false,
  listFiles: undefined,
  pushFile: undefined,
  pullFile: undefined,
  removeFile: undefined,
});

export const renderDesktopPanel = (status) =>
  renderToStaticMarkup(createElement(SettingsDesktopPanel, {
    actions: makeDesktopActions(status),
    proxies: [],
  }));

export const renderDesktopSidebar = (status) =>
  renderToStaticMarkup(createElement(DesktopSidebar, {
    actions: makeDesktopActions(status),
    onOpen: () => {},
  }));

export const renderProvisionForm = (draft, channels) =>
  renderToStaticMarkup(createElement(TeamProvisioningForm, {
    draft,
    channels,
    skills: [],
    mcpExtensions: [],
    fullAccessEnabled: true,
    submitting: false,
    lockedDepartment: null,
    createdMemberCount: 0,
    formErr: null,
    onSelectTemplate: () => {},
    onChangeDraft: () => {},
    onAddMember: () => {},
    onRemoveMember: () => {},
    onUpdateMember: () => {},
    onToggleMemberTool: () => {},
  }));
`;

let server: ViteDevServer;
let harness: Phase4HarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-phase4-harness",
      resolveId(id) {
        return id === virtualId ? virtualId : null;
      },
      load(id) {
        return id === virtualId ? harnessSource : null;
      },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as Phase4HarnessApi;
});

after(async () => {
  await server?.close();
});

function makeStatus(overrides: Partial<DesktopStatus>): DesktopStatus {
  return {
    state: "ready",
    runtime: "OrbStack",
    version: "1.0.0",
    operation: null,
    progress: null,
    takenOver: false,
    hasData: false,
    error: null,
    detail: "",
    ...overrides,
  };
}

test("SettingsDesktopPanel and DesktopSidebar render calm agent-first standby states without primary start CTA", () => {
  const readyHtml = harness.renderDesktopPanel(makeStatus({ state: "ready" }));
  assert.match(readyHtml, /class="tag tag-ok"[^>]*>待机就绪<\/span>/);
  assert.match(readyHtml, /class="btn btn-soft"[^>]*>手动开机<\/button>/);
  assert.match(readyHtml, /class="btn btn-soft"[^>]*>重新检查<\/button>/);
  assert.doesNotMatch(readyHtml, /btn-primary/);
  assert.doesNotMatch(readyHtml, /<select\b|dangerouslySetInnerHTML/);

  const uncheckedHtml = harness.renderDesktopPanel(makeStatus({ state: "unchecked", runtime: null }));
  assert.match(uncheckedHtml, /自动检查中/);
  assert.match(uncheckedHtml, /class="btn btn-soft"[^>]*>重新检查<\/button>/);
  assert.doesNotMatch(uncheckedHtml, /btn-primary/);

  const missingImgHtml = harness.renderDesktopPanel(makeStatus({ state: "image_missing" }));
  assert.match(missingImgHtml, /class="btn btn-primary"[^>]*>下载桌面镜像<\/button>/);

  const sideReady = harness.renderDesktopSidebar(makeStatus({ state: "ready" }));
  assert.match(sideReady, /<span class="ds-link">待机就绪<\/span>/);

  const sideRunning = harness.renderDesktopSidebar(makeStatus({ state: "running" }));
  assert.match(sideRunning, /<span class="ds-link">实时画面<\/span>/);

  const sideUnchecked = harness.renderDesktopSidebar(makeStatus({ state: "unchecked" }));
  assert.match(sideUnchecked, /<span class="ds-link">自动检查<\/span>/);

  const sideMissing = harness.renderDesktopSidebar(makeStatus({ state: "image_missing" }));
  assert.match(sideMissing, /<span class="ds-link">查看状态<\/span>/);

  assert.equal(desktopText(makeStatus({ state: "ready" })).badge, "待机就绪");
  assert.equal(desktopText(makeStatus({ state: "unchecked" })).badge, "自动检查中");
  assert.equal(desktopText(makeStatus({ state: "running" })).badge, "运行中");
});

test("createDesktopSession silently runs check:true once on initial unchecked in host mode, never in demo mode", async () => {
  const hostCalls: DesktopAction[] = [];
  let availabilityCalls = 0;
  const hostApi: DesktopTransport = {
    async execute(command) {
      hostCalls.push(command);
      if (command.kind === "desktop.status" && command.check) {
        return makeStatus({ state: "ready" });
      }
      return makeStatus({ state: "unchecked", runtime: null });
    },
    async view() {
      throw new Error("unused");
    },
  };

  const hostSession = createDesktopSession(hostApi, async () => { availabilityCalls += 1; }, true);
  const unmountHost = hostSession.mount();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(hostSession.read().status?.state, "ready");
  assert.equal(hostCalls.filter(c => c.kind === "desktop.status" && c.check === true).length, 1);
  assert.ok(availabilityCalls >= 1);

  // Subsequent refresh must not re-run silent check:true for the same boot
  await hostSession.refresh();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(hostCalls.filter(c => c.kind === "desktop.status" && c.check === true).length, 1);
  unmountHost();

  // Demo mode (allowAutoCheck=false) must never trigger silent check:true
  const demoCalls: DesktopAction[] = [];
  const demoApi: DesktopTransport = {
    async execute(command) {
      demoCalls.push(command);
      return makeStatus({ state: "unchecked", runtime: null });
    },
    async view() {
      throw new Error("unused");
    },
  };
  const demoSession = createDesktopSession(demoApi, async () => {}, false);
  const unmountDemo = demoSession.mount();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(demoSession.read().status?.state, "unchecked");
  assert.equal(demoCalls.filter(c => c.kind === "desktop.status" && c.check === true).length, 0);
  unmountDemo();

  // Type sanity check: DesktopActions shape stays compatible
  const _checkType: DesktopActions["demo"] = false;
  assert.equal(_checkType, false);
});

test("formatEngineCapabilityText treats desktop_ready as available ok without leaking diagnostics", () => {
  const secret = "内部诊断 /var/run/docker.sock?token=secret-fixture";
  const ready = formatEngineCapabilityText("assistantDesktop", {
    available: false,
    reason: "desktop_ready",
    detail: secret,
  });
  assert.equal(ready.available, true);
  assert.equal(ready.tone, "ok");
  assert.equal(ready.badge, "待机就绪");
  assert.match(ready.detail, /自动开机/);
  assert.doesNotMatch(ready.detail, /docker\.sock|secret|内部诊断/);

  const unchecked = formatEngineCapabilityText("assistantDesktop", {
    available: false,
    reason: "desktop_unchecked",
    detail: secret,
  });
  assert.equal(unchecked.available, false);
  assert.equal(unchecked.tone, "muted");
  assert.equal(unchecked.badge, "自动检查中");
  assert.doesNotMatch(unchecked.detail, /docker\.sock|secret|内部诊断/);
});

test("createDraftFromTemplate assigns role-appropriate thinking tiers with fast=false and clean SSR hint", () => {
  const runtimeChannels: readonly ChannelOption[] = [
    {
      id: "anthropic-main",
      name: "Anthropic",
      note: "主力通道",
      models: [
        {
          id: "claude-opus-4-6",
          name: "Claude Opus 4.6",
          shortName: "Opus 4.6",
          desc: "主力模型",
          thinkingLevels: ["low", "medium", "high", "xhigh"],
          defaultThinking: "high",
          supportsFast: true,
          supportsImageInput: true,
        },
        {
          id: "claude-sonnet-4-6",
          name: "Claude Sonnet 4.6",
          shortName: "Sonnet 4.6",
          desc: "均衡模型",
          thinkingLevels: ["minimal", "medium", "high"],
          defaultThinking: "medium",
          supportsFast: true,
          supportsImageInput: true,
        },
      ],
    },
  ];
  const fallback: ModelPick = { provider: "anthropic-main", model: "claude-opus-4-6", thinking: "high", fast: true };

  const eng = createDraftFromTemplate("engineering", runtimeChannels, fallback);
  assert.equal(eng.headModelRoute.thinking, "high");
  assert.equal(eng.headModelRoute.fast, false);
  assert.equal(eng.members[0]!.modelRoute.thinking, "medium");
  assert.equal(eng.members[0]!.modelRoute.fast, false);
  assert.equal(eng.members[1]!.modelRoute.thinking, "minimal");
  assert.equal(eng.members[1]!.modelRoute.fast, false);

  const rw = createDraftFromTemplate("research_writing", CHANNEL_CATALOG, fallback);
  assert.equal(rw.headModelRoute.thinking, "高");
  assert.equal(rw.members[0]!.modelRoute.thinking, "中");
  assert.equal(rw.members[1]!.modelRoute.thinking, "低");
  assert.equal(rw.headModelRoute.fast, false);
  assert.equal(rw.members[0]!.modelRoute.fast, false);
  assert.equal(rw.members[1]!.modelRoute.fast, false);

  // Fallback when no enabled channels still enforces fast=false
  const emptyPick = pickTemplateModel([], fallback, "primary", "low");
  assert.equal(emptyPick.fast, false);

  const formHtml = harness.renderProvisionForm(eng, runtimeChannels);
  assert.match(formHtml, /data-thinking-tier-hint="true"/);
  assert.match(formHtml, /按岗位选思考档位更省额度/);
  assert.doesNotMatch(formHtml, /<select\b|dangerouslySetInnerHTML/);
});
