import type { PiMcpExposure, PiMcpServerInput, PiMcpTestInput } from "@pios/contracts";

export interface McpKvRow {
  readonly rowId: number;
  readonly key: string;
  readonly value: string;
}

const SERVER_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_KEY_RE = /^[A-Za-z0-9-]{1,64}$/;

export function parseMcpArgsLines(raw: string): readonly string[] {
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
}

interface McpFormFields {
  readonly id: string;
  readonly transport: "stdio" | "http";
  readonly command: string;
  readonly argsText: string;
  readonly url: string;
  readonly exposure: PiMcpExposure;
  readonly enabled: boolean;
  readonly description: string;
  readonly kvRows: readonly McpKvRow[];
}

function buildKvMap(
  transport: "stdio" | "http",
  kvRows: readonly McpKvRow[],
): { readonly ok: true; readonly map: Record<string, string> } | { readonly ok: false; readonly error: string } {
  const map: Record<string, string> = {};
  for (const row of kvRows) {
    const k = row.key.trim();
    if (!k && !row.value) continue;
    if (transport === "stdio" && !ENV_KEY_RE.test(k)) {
      return { ok: false, error: `环境变量名「${k || "空"}」不合法，只能包含字母、数字和下划线。` };
    }
    if (transport === "http" && !HEADER_KEY_RE.test(k)) {
      return { ok: false, error: `请求头名称「${k || "空"}」不合法，只能包含字母、数字和短横线。` };
    }
    map[k] = row.value;
  }
  return { ok: true, map };
}

export function buildMcpTestInput(
  fields: McpFormFields,
): { readonly ok: true; readonly input: PiMcpTestInput } | { readonly ok: false; readonly error: string } {
  const cleanId = fields.id.trim();
  if (cleanId && !SERVER_ID_RE.test(cleanId)) {
    return { ok: false, error: "扩展名称需以小写字母开头，仅含小写字母、数字和短横线（最长 32 位）。" };
  }
  const kv = buildKvMap(fields.transport, fields.kvRows);
  if (!kv.ok) return kv;
  const hasKv = Object.keys(kv.map).length > 0;
  const desc = fields.description.trim();

  if (fields.transport === "stdio") {
    const cleanCmd = fields.command.trim();
    if (!cleanCmd) return { ok: false, error: "请填写要启动的本地命令（例如 npx、node 或 python3）。" };
    const args = parseMcpArgsLines(fields.argsText);
    return {
      ok: true,
      input: {
        ...(cleanId ? { id: cleanId } : {}),
        transport: "stdio",
        command: cleanCmd,
        ...(args.length > 0 ? { args } : {}),
        ...(hasKv ? { env: kv.map } : {}),
        exposure: fields.exposure,
        enabled: fields.enabled,
        ...(desc ? { description: desc } : {}),
      },
    };
  }

  const cleanUrl = fields.url.trim();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    return { ok: false, error: "远程接口地址须以 https:// 或 http:// 开头。" };
  }
  return {
    ok: true,
    input: {
      ...(cleanId ? { id: cleanId } : {}),
      transport: "http",
      url: cleanUrl,
      ...(hasKv ? { headers: kv.map } : {}),
      exposure: fields.exposure,
      enabled: fields.enabled,
      ...(desc ? { description: desc } : {}),
    },
  };
}

export function buildMcpSaveInput(
  fields: McpFormFields,
): { readonly ok: true; readonly input: PiMcpServerInput } | { readonly ok: false; readonly error: string } {
  const cleanId = fields.id.trim();
  if (!SERVER_ID_RE.test(cleanId)) {
    return { ok: false, error: "扩展名称需以小写字母开头，仅含小写字母、数字和短横线（最长 32 位）。" };
  }
  const built = buildMcpTestInput({ ...fields, id: cleanId });
  if (!built.ok) return built;
  return { ok: true, input: { ...built.input, id: cleanId } };
}
