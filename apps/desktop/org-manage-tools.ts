import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import {
  isLearningCommandName, isMcpInvocation, isSettingsCommandName, isStageCardCommandName, isToolsAdminCommandName,
  type DepartmentId, type ModelPick, type RoleId, type RoleProfile,
} from "../../packages/contracts/src/index.ts";
import type { Obj, Runtime, ToolDefinition } from "../../packages/runtime/src/index.ts";
import type { ToolKit } from "../../packages/tools/src/index.ts";
import { requireTools } from "./gateway.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";

const PROFILE_FIELDS = ["title", "responsibilities", "persona", "provider", "model", "thinking", "fast",
  "skillRefs", "toolCaps", "hireReason"] as const;
const ACTION_FIELDS = {
  list_departments: [],
  create_department: ["name", "charter", "workspaceDir", ...PROFILE_FIELDS],
  update_department: ["departmentId", "name", "charter", "workspaceDir"],
  archive_department: ["departmentId"],
  hire_role: ["departmentId", ...PROFILE_FIELDS],
  update_role: ["roleId", ...PROFILE_FIELDS],
  retire_role: ["roleId"],
} as const;
type Action = keyof typeof ACTION_FIELDS;

const string = { type: "string" };
const strings = { type: "array", items: string };
export const ORG_MANAGE_DEFINITION: ToolDefinition = {
  name: "pi.org.manage",
  description: "列出部门与在岗成员，建立、更新、归档常设部门，或招聘、更新、退任岗位。总经理聊天模型请用 chat_routes_set。",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["action"], properties: {
      action: { type: "string", enum: Object.keys(ACTION_FIELDS) }, departmentId: string, roleId: string,
      name: string, charter: string, workspaceDir: { type: ["string", "null"] }, title: string,
      responsibilities: strings, persona: string, provider: string, model: string,
      thinking: { type: ["string", "null"] }, fast: { type: "boolean" }, skillRefs: strings,
      toolCaps: strings, hireReason: string,
    },
  },
};

// Keep in sync with the console's DEFAULT_FULL_ROLE_TOOL_CAPS; do not load frontend code in the host.
const DEFAULT_TOOL_CAPS = Object.freeze([
  "workspace.list", "workspace.read", "workspace.diff", "workspace.write", "artifact.read",
  "pi.ls", "pi.find", "pi.grep", "pi.read", "pi.edit", "pi.write", "pi.patch", "text.count",
  "browser.open", "browser.snapshot", "browser.click", "browser.type", "pi.bash", "pi.terminal", "sandbox.exec",
  "desktop.attach", "desktop.detach", "desktop.screen", "desktop.input", "host.screen", "host.input",
  "pi.host.app", "pi.vault.list", "pi.mail.list", "pi.mail.read", "pi.mail.send",
]);

const SENSITIVE_TEXT = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[a-z0-9._~+/=-]{8,}|\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{12,}|\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|secret)\s*[:=]\s*["']?\S{6,}|[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@)/i;
function invalid(message: string): never { throw new CompanyError("bad_request", message); }
function denied(message: string): never { throw new CompanyError("denied", message); }
function text(value: unknown, field: string, max = 4096): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0") || SENSITIVE_TEXT.test(value))
    invalid(`Invalid ${field}`);
  return value;
}
function reference(value: unknown, field: string): string {
  const clean = text(value, field, 160);
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._:/@+-]{0,159}$/u.test(clean)) invalid(`Invalid ${field}`);
  return clean;
}
function list(value: unknown, field: string, fieldsAreRefs: boolean): string[] {
  if (!Array.isArray(value) || value.length > 256 || (!fieldsAreRefs && !value.length)) invalid(`Invalid ${field}`);
  const parsed = Array.from(value, item => fieldsAreRefs ? reference(item, field) : text(item, field));
  if (new Set(parsed).size !== parsed.length) invalid(`Duplicate ${field}`);
  return parsed;
}
function validateToolCaps(caps: readonly string[]) {
  for (const cap of caps) {
    const normalized = cap.normalize("NFKC").replaceAll("__", ".").toLowerCase();
    if (cap === "artifact.read") continue; // Exact name resolves to the scoped gateway tool.
    const management = /^pi\.[a-z][a-z0-9-]*\.manage$/u.test(normalized);
    const ownerSurface = /^(?:executive|company|decision|effects|ext[._]channels|voice[._]config|task[._]owner|incident[._]owner|chat[._]routes)(?:[._]|$)/u.test(normalized);
    const mcpInvocation = isMcpInvocation(cap) && !normalized.startsWith("mcp.stdio.");
    if (management || ownerSurface || isSettingsCommandName(normalized) || isLearningCommandName(normalized) ||
        isStageCardCommandName(normalized) || (isToolsAdminCommandName(normalized) && !mcpInvocation)) denied("Owner-only tool");
  }
}

function parse(args: Obj) {
  if (!args || Object.getPrototypeOf(args) !== Object.prototype || typeof args.action !== "string" ||
      !Object.hasOwn(ACTION_FIELDS, args.action)) invalid("Unknown organization action");
  const action = args.action as Action;
  const fields: readonly string[] = ACTION_FIELDS[action];
  if (Object.keys(args).some(key => key !== "action" && !fields.includes(key))) invalid("Unexpected organization field");
  const str = (key: string, max?: number) => Object.hasOwn(args, key) ? text(args[key], key, max) : undefined;
  const arr = (key: string, refs: boolean) => Object.hasOwn(args, key) ? list(args[key], key, refs) : undefined;
  const deptId = fields.includes("departmentId") ? reference(args.departmentId, "departmentId") as DepartmentId : undefined;
  const roleId = fields.includes("roleId") ? reference(args.roleId, "roleId") as RoleId : undefined;
  const provider = str("provider", 120), model = str("model", 240);
  if ((provider === undefined) !== (model === undefined)) invalid("provider and model must be supplied together");
  const fast = args.fast;
  if (Object.hasOwn(args, "fast") && typeof fast !== "boolean") invalid("Invalid fast");
  const thinking = args.thinking === null ? null : str("thinking", 80);
  const workspaceDir = args.workspaceDir === null ? null : str("workspaceDir");
  const profile = { title: str("title", 120), responsibilities: arr("responsibilities", false), persona: str("persona", 16_384),
    skillRefs: arr("skillRefs", true), toolCaps: arr("toolCaps", true), hireReason: str("hireReason") };
  if (profile.toolCaps) validateToolCaps(profile.toolCaps);
  const name = str("name", 120), charter = str("charter");
  if (action === "create_department" && (name === undefined || charter === undefined)) invalid("name and charter are required");
  const changed = fields.filter(key => key !== "departmentId" && key !== "roleId" && Object.hasOwn(args, key));
  if ((action === "update_department" || action === "update_role") && !changed.length) invalid("No changes supplied");
  return { action, deptId, roleId, name, charter, workspaceDir, profile, provider, model, thinking,
    fast: typeof fast === "boolean" ? fast : undefined, changed };
}

type OrgAction = Readonly<{
  write: boolean; summary: string; parameters: Readonly<Record<string, string>>; execute(): unknown;
}>;
const SUMMARIES: Record<Action, string> = {
  list_departments: "列出部门与在岗成员", create_department: "新建常设部门", update_department: "更新部门",
  archive_department: "归档部门", hire_role: "招聘岗位", update_role: "更新岗位", retire_role: "退任岗位",
};

export function createOrgManagement({ store, runtime, missionWorkspaces, skills }: {
  store: CompanyStore; runtime: Runtime; missionWorkspaces: MissionWorkspacesService; skills: ToolKit["skills"];
}): (args: Obj) => OrgAction {
  return args => {
    const input = parse(args);
    const { action, deptId, roleId, profile, name, charter, workspaceDir } = input;
    function department() {
      if (!deptId) invalid("departmentId is required");
      const dept = store.getDepartment(deptId);
      if (dept.lifecycle !== "active") denied("Department is not active");
      return dept;
    }
    function role() {
      if (!roleId) invalid("roleId is required");
      const target = store.getRole(roleId);
      if (target.kind === "executive") denied("总经理模型请用 chat_routes_set；不支持通过组织工具修改该岗位");
      if (target.status !== "active" || store.getDepartment(target.departmentId).lifecycle !== "active")
        denied("Role or department is not active");
      if (action === "retire_role" && target.kind !== "specialist") denied("Only a specialist may be retired");
      return target;
    }
    function updatedProfile(base: RoleProfile): RoleProfile {
      const modelRoute: ModelPick = {
        provider: input.provider ?? base.modelRoute.provider, model: input.model ?? base.modelRoute.model,
        thinking: input.thinking === undefined ? base.modelRoute.thinking : input.thinking,
        fast: input.fast ?? base.modelRoute.fast,
      };
      if (!store.getCompany().allowedModels.some(m => m.provider === modelRoute.provider && m.model === modelRoute.model))
        denied("Model is not in the company pool");
      runtime.checkModel(modelRoute);
      requireTools(runtime, modelRoute);
      const toolCaps = profile.toolCaps ?? base.toolCaps;
      validateToolCaps(toolCaps);
      const skillRefs = profile.skillRefs ?? base.skillRefs;
      skills.freeze(skillRefs);
      return { title: profile.title ?? base.title, responsibilities: profile.responsibilities ?? base.responsibilities,
        persona: profile.persona ?? base.persona, modelRoute, skillRefs, toolCaps,
        workspaceTemplate: base.workspaceTemplate, hireReason: profile.hireReason ?? base.hireReason };
    }
    function newProfile(kind: "head" | "specialist", purpose: string): RoleProfile {
      const company = store.getCompany();
      const modelRoute = store.getRole(company.executiveRoleId).profile.modelRoute;
      return updatedProfile({
        title: kind === "head" ? "组长" : "专员", responsibilities: [purpose], persona: "务实协作，按职责推进工作并如实汇报。",
        modelRoute, skillRefs: [], toolCaps: DEFAULT_TOOL_CAPS, workspaceTemplate: kind, hireReason: purpose,
      });
    }
    function workspace() {
      const fullAccess = store.fullAccessState().enabled;
      return { fullAccess, path: typeof workspaceDir === "string"
        ? missionWorkspaces.validateRequested(workspaceDir, fullAccess) : workspaceDir };
    }
    function execute() {
      switch (action) {
        case "list_departments": {
          const paths = missionWorkspaces.listDepartments();
          return { allowedModels: store.getCompany().allowedModels, departments: store.getDepartmentViews().map(({ head, specialists, ...dept }) => ({
            ...dept, workspaceDir: paths[dept.id] ?? null,
            roles: [head, ...specialists].filter(member => member.status === "active").map(member => ({
              id: member.id, rev: member.rev, kind: member.kind, title: member.profile.title, modelRoute: member.profile.modelRoute,
              responsibilities: member.profile.responsibilities, persona: member.profile.persona,
              skillRefs: member.profile.skillRefs, toolCaps: member.profile.toolCaps,
            })),
          })) };
        }
        case "create_department": {
          if (name === undefined || charter === undefined) invalid("name and charter are required");
          const { path, fullAccess } = workspace();
          const dept = store.ownerCreateDepartment(name, charter, newProfile("head", charter));
          if (path !== undefined) missionWorkspaces.bindForDepartment(dept.id, dept.name, path, fullAccess);
          return { ...dept, workspaceDir: missionWorkspaces.dirForDepartment(dept.id) };
        }
        case "update_department": {
          const dept = department();
          const { path, fullAccess } = workspace();
          const updated = name === undefined && charter === undefined ? dept
            : store.ownerUpdateDepartment(dept.id, dept.rev, name ?? dept.name, charter ?? dept.charter);
          if (path !== undefined) missionWorkspaces.bindForDepartment(dept.id, updated.name, path, fullAccess);
          return { ...updated, workspaceDir: missionWorkspaces.dirForDepartment(dept.id) };
        }
        case "archive_department": {
          const dept = department();
          return store.ownerArchiveDepartment(dept.id, dept.rev);
        }
        case "hire_role": {
          const dept = department();
          return store.ownerHireRole(dept.id, dept.rev, newProfile("specialist", dept.charter));
        }
        case "update_role": {
          const target = role();
          return store.ownerUpdateRole(target.id, target.rev, updatedProfile(target.profile));
        }
        case "retire_role": {
          const target = role();
          return store.ownerRetireRole(target.id, target.rev);
        }
      }
    }
    const parameters: Record<string, string> = { action };
    // Only verified ledger identifiers and constant field names enter approval cards, never submitted content.
    if (deptId) parameters.departmentId = department().id;
    if (roleId) parameters.roleId = role().id;
    if (input.changed.length) parameters.fields = input.changed.join(", ");
    return Object.freeze({ write: action !== "list_departments", summary: SUMMARIES[action],
      parameters: Object.freeze(parameters), execute });
  };
}
