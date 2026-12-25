// Executed only from a temporary, pinned tar or wheel in the offline harness.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [file, ...args] = process.argv.slice(2);
const e = process.env, project = process.cwd(), root = dirname(project);
const disk = name => join(root, name);
const log = row => appendFileSync(disk("trace"), JSON.stringify(row) + "\n", { mode: 0o600 });
const flag = name => existsSync(disk(name));
const write = (path, value) => writeFileSync(path, value, { mode: 0o700 });
assert.equal(project, disk("project"));
assert.equal(file, disk("uv/0.13.7/uv"));
assert.equal(e.HOME, disk("home"));
assert.equal(e.USERPROFILE, e.HOME);
for (const key of ["XDG_CACHE_HOME","XDG_DATA_HOME","XDG_CONFIG_HOME","UV_CACHE_DIR","UV_PYTHON_INSTALL_DIR",
  "UV_TOOL_DIR","HF_HOME","PIOS_ONNX","PIOS_RANK","TMPDIR"]) assert(e[key].startsWith(root + "/"));
assert.equal(e.UV_PYTHON_PREFERENCE, "only-managed");
assert.equal(e.UV_NO_CONFIG, "1");
assert.equal(e.UV_PYTHON, "3.12");
assert.equal(e.HF_HUB_DISABLE_TELEMETRY, "1");
if (process.platform === "darwin") {
  assert.equal(e.HINDSIGHT_API_EMBEDDINGS_LOCAL_FORCE_CPU, "1");
  assert.equal(e.HINDSIGHT_API_RERANKER_LOCAL_FORCE_CPU, "1");
}
assert(!JSON.stringify([args,e]).includes("FORBIDDEN_FIXTURE_VALUE"));
if (args[0] === "sync") {
  assert.deepEqual(args, ["sync","--directory",project,"--no-progress"]);
  log({ sync: process.pid, index: e.UV_INDEX ?? e.UV_DEFAULT_INDEX, hf: e.HF_ENDPOINT });
  if (flag("stall")) await new Promise(resolve => setTimeout(resolve, 16000));
  if (flag("fallback") && !e.UV_INDEX) process.exit(1);
  mkdirSync(".venv/bin", { recursive: true, mode: 0o700 });
  write(".venv/bin/hindsight-embed","fixture");
} else if (args.includes("python")) {
  assert(args.at(-1).includes("snapshot_download") && args.at(-1).includes("local_dir"));
  const dest = join(e.PIOS_ONNX, "onnx");
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  write(join(dest,"model.onnx"), "model");
  if (e.PIOS_RERANKER !== "off") write(join(e.PIOS_ARCHIVE, e.PIOS_RERANKER + ".zip"), readFileSync(disk("rank.zip")));
} else {
  assert.equal(e.HINDSIGHT_API_HOST,"127.0.0.1");
  assert.equal(e.HINDSIGHT_API_MCP_ENABLED,"false");
  assert.equal(e.HINDSIGHT_API_ENABLE_OBSERVATIONS, "true");
  assert.equal(e.HINDSIGHT_API_ENABLE_AUTO_CONSOLIDATION, "true");
  assert.equal(e.HINDSIGHT_API_LLM_MODEL, "memory");
  assert.equal(e.HINDSIGHT_API_LLM_TRACE_ENABLED, "false");
  assert.equal(e.HINDSIGHT_API_LLM_TRACE_DELETE_WITH_DOCUMENT, "true");
  assert.equal(e.HINDSIGHT_API_EMBEDDINGS_PROVIDER, "onnx");
  assert.equal(e.HINDSIGHT_API_EMBEDDINGS_ONNX_MODEL_ID, e.PIOS_EMBEDDING);
  assert.equal(e.HINDSIGHT_API_EMBEDDINGS_ONNX_MODEL_PATH, join(e.PIOS_ONNX, "onnx", "model.onnx"));
  assert.equal(e.HINDSIGHT_API_EMBEDDINGS_ONNX_TOKENIZER_NAME_OR_PATH, e.PIOS_ONNX);
  if (e.PIOS_RERANKER !== "off") {
    assert.equal(e.HINDSIGHT_API_RERANKER_PROVIDER, "flashrank");
    assert.equal(e.HINDSIGHT_API_RERANKER_FLASHRANK_MODEL, e.PIOS_RERANKER);
    assert.equal(e.HINDSIGHT_API_RERANKER_FLASHRANK_CACHE_DIR, e.PIOS_RANK);
  }
  assert.equal(e.HF_HUB_OFFLINE, "1");
  const key = e.HINDSIGHT_API_TENANT_API_KEY, token = e.HINDSIGHT_API_LLM_API_KEY;
  assert(key && token && key !== token && !args.join().includes(key) && !args.join().includes(token));
  const bridge = e.HINDSIGHT_API_LLM_BASE_URL;
  assert.match(bridge, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  if (args.includes("create")) {
    assert(args.includes("--merge") && args.includes("pios"));
    assert(args.includes("HINDSIGHT_API_ENABLE_OBSERVATIONS=true"));
    assert(args.includes("HINDSIGHT_API_ENABLE_AUTO_CONSOLIDATION=true"));
    assert(args.includes("HINDSIGHT_API_LLM_TRACE_ENABLED=false"));
    assert(args.includes("HINDSIGHT_API_LLM_TRACE_DELETE_WITH_DOCUMENT=true"));
    const port = Number(args[args.indexOf("--port") + 1]);
    write(disk("port"), String(port));
    log({ port, bridge, rank: e.HINDSIGHT_API_RERANKER_PROVIDER });
  } else {
    const port = Number(readFileSync(disk("port"),"utf8"));
    if (args.at(-1) === "start") {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), file, "serve"], { stdio: "ignore" });
      child.unref();
    } else if (args.at(-1) === "stop") {
      await fetch("http://127.0.0.1:" + port + "/shutdown", { headers: { Authorization: "Bearer " + key } });
      log({ stopped: port });
    } else {
      assert.deepEqual(args, ["serve"]);
      const ask = async auth => {
        const res = await fetch(bridge + "/chat/completions", { method: "POST",
          headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json" },
          body: JSON.stringify({ model: "memory", messages: [{ role: "system", content: "只提取事实" },
            { role: "user", content: "核对并归纳" }], response_format: { type: "json_object" } }) });
        const value = await res.json();
        log({ bridgeCode: res.status, response: value.choices?.[0]?.message.content });
      };
      await ask("invalid");
      await ask(token);
      log({ serving: process.pid });
      const docs = new Map();
      const service = createServer(async (req,res) => {
        if (req.headers.authorization !== "Bearer " + key && !flag("public")) {
          log({ denied: req.url });
          res.writeHead(401).end(); return;
        }
        log({ path: req.url, method: req.method });
        if (req.url === "/shutdown") { res.end("ok"); service.close(); return; }
        if (req.url === "/health") { res.end('{"status":"healthy"}'); return; }
        if (req.url === "/v1/version") {
          res.end(JSON.stringify({ api_version: "1.3.0", features: { llm_trace: e.HINDSIGHT_API_LLM_TRACE_ENABLED !== "false" } }));
          return;
        }
        if (req.url === "/v1/default/banks") { res.end('{"banks":[]}'); return; }
        const [,bank,resource,id] = req.url.split("/banks/").at(-1).match(/^([^/]+)(?:\/([^/]+)(?:\/([^/]+).*)?)?$/);
        if (flag("derived") && req.method === "POST" && (id === "recall" || resource === "reflect" || resource === "consolidate")) {
          let text = "";
          for await (const chunk of req) text += chunk;
          const data = text ? JSON.parse(text) : {};
          const facts = [...docs.values()].filter(doc => doc.bank_id === bank).map(doc => ({
            type: "observation", text: "整理证据：" + doc.original_text, document_id: doc.id,
          }));
          log({ derived: id ?? resource, bank, data });
          if (id === "recall") res.end(JSON.stringify({ results: facts }));
          else if (resource === "reflect") res.end(JSON.stringify({ text: facts.map(fact => fact.text).join("\n"), based_on: { observation: facts } }));
          else res.end('{"success":true}');
          return;
        }
        if (flag("derived") && !resource && req.method === "DELETE") {
          for (const [key, doc] of docs) if (doc.bank_id === bank) docs.delete(key);
          res.end('{}'); return;
        }
        if (resource === "memories" && req.method === "POST") {
          let text = "";
          for await (const chunk of req) text += chunk;
          const { items: [item], operation_id } = JSON.parse(text);
          docs.set(item.document_id, { id: item.document_id, bank_id: bank, original_text: item.content });
          res.end(JSON.stringify({ operation_id })); return;
        }
        if (resource === "operations") {
          res.end(JSON.stringify({ operation_id: id, success: true, operation_type: "retain", status: "completed" })); return;
        }
        if (resource === "documents") {
          if (req.method === "DELETE") {
            if (flag("hold-delete")) { res.writeHead(503).end('{}'); return; }
            docs.delete(id);
          }
          if (!docs.has(id)) { res.writeHead(404).end(); return; }
          res.end(JSON.stringify(docs.get(id))); return;
        }
        res.end("{}");
      });
      service.listen(port, "127.0.0.1");
      setTimeout(() => process.exit(4), 20000).unref();
    }
  }
}
