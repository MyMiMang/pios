import assert from "node:assert/strict";
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { removePrivateTempDir } from "../packages/platform/src/root.ts";
import { windowsCliEnv } from "../packages/runtime/src/cli-child.ts";
import { probeText } from "../packages/runtime/src/cli-process.ts";
import { probeAntigravity } from "../packages/runtime/src/cli-probe.ts";
import { fixture } from "./support.ts";

const failure = (code: string) => Object.assign(new Error(code), { code });
const retryOptions = (maxRetries: number) => ({ recursive: true, force: true, maxRetries, retryDelay: 100 });

test("临时目录先验权再删除；首次十次重试，已不存在时不调用删除", t => {
  const { root } = fixture(t);
  mkdirSync(root);
  const stamp = statSync(root);
  let verified = 0, removed = 0;
  const clean = () => removePrivateTempDir(root, stamp, () => { verified++; }, {
    remove(path, options) {
      assert.equal(verified, 1);
      assert.equal(path, root);
      assert.deepEqual(options, retryOptions(10));
      removed++;
      rmSync(path, options);
    },
  });
  clean(); clean();
  assert.equal(verified, 2);
  assert.equal(removed, 1);
  assert(!existsSync(root));
});

for (const code of ["EBUSY", "EPERM", "ENOTEMPTY"]) {
  test(`Windows ${code} 不覆盖业务结果，仅延后重验一次，第二次仍锁定不再排队`, t => {
    const { root } = fixture(t);
    mkdirSync(root);
    const actions: unknown[] = [], scheduled: (() => void)[] = [];
    function operation() {
      try { return "success"; }
      finally {
        removePrivateTempDir(root, statSync(root), () => { actions.push("verify"); }, {
          platform: "win32", schedule: fn => { scheduled.push(fn); },
          remove(_path, opts) { actions.push(opts); throw failure(code); },
        });
      }
    }
    assert.equal(operation(), "success");
    assert.equal(scheduled.length, 1);
    scheduled[0]!();
    assert.deepEqual(actions, ["verify", retryOptions(10), "verify", retryOptions(5)]);
    assert.equal(scheduled.length, 1);
  });
}

test("延迟清理遇到目录替换、消失或写锁失效绝不再删", t => {
  const { testBase } = fixture(t);
  for (const change of ["replacement", "gone", "writer"]) {
    const dir = join(testBase, change);
    mkdirSync(dir);
    const stamp = statSync(dir);
    let verified = 0, attempts = 0;
    const scheduled: (() => void)[] = [];
    removePrivateTempDir(dir, stamp, () => {
      if (++verified > 1 && change === "writer") throw Error("Inactive writer");
    }, { platform: "win32", schedule: fn => { scheduled.push(fn); },
      remove() { attempts++; throw failure("EPERM"); } });
    if (change !== "writer") renameSync(dir, dir + "-old");
    if (change === "replacement") mkdirSync(dir);
    scheduled[0]!();
    assert.equal(verified, 2);
    assert.equal(attempts, 1);
  }
});

test("验权失败、身份不匹配、非瞬态错误和非 Windows 锁错均不吞错", t => {
  const { root } = fixture(t);
  mkdirSync(root);
  const stamp = statSync(root);
  for (const platform of ["win32", "linux", "darwin"] as const) {
    const reject = () => assert.fail("不应重试");
    const opts = { platform, schedule: reject, remove: reject };
    const security = failure("EPERM");
    assert.throws(() => removePrivateTempDir(root, stamp, () => { throw security; }, opts), e => e === security);
    for (const field of ["dev", "ino"] as const) {
      assert.throws(() => removePrivateTempDir(root, { ...stamp, [field]: -1 }, () => {}, opts), /Replaced/);
    }
    for (const code of platform === "win32" ? ["EIO", "EACCES"] : ["EBUSY", "EIO"]) {
      const error = failure(code);
      assert.throws(() => removePrivateTempDir(root, stamp, () => {}, { ...opts, remove() { throw error; } }), e => e === error);
    }
  }
});

test("Windows CLI 仅继承系统白名单，主目录严格来自隔离 profile", () => {
  const host = { SystemRoot: "D:\\Win", ProgramFiles: "D:\\Program Files", USERNAME: "fixture",
    USERPROFILE: "C:\\Users\\example", HOMEDRIVE: "C:", HOMEPATH: "\\Users\\example", APPDATA: "host", LOCALAPPDATA: "host",
    HTTP_PROXY: "ignored", OPENAI_API_KEY: "ignored", NODE_OPTIONS: "ignored", PATH: "ignored" };
  const { vars, systemDir } = windowsCliEnv({ USERPROFILE: "E:\\isolated\\home" }, host);
  assert.equal(systemDir, "D:\\Win\\System32");
  assert.deepEqual(vars, { SystemRoot: "D:\\Win", WINDIR: "D:\\Win", SystemDrive: "D:", OS: "Windows_NT",
    COMSPEC: "D:\\Win\\System32\\cmd.exe", PATHEXT: ".COM;.EXE;.BAT;.CMD", HOMEDRIVE: "E:", HOMEPATH: "\\isolated\\home",
    ProgramFiles: host.ProgramFiles, USERNAME: host.USERNAME });
  for (const SystemRoot of ["", "relative", "C:\\Win;Z:\\fake", "D:\\Win\\..\\other"]) {
    const safe = windowsCliEnv({}, { ...host, SystemRoot });
    assert.equal(safe.systemDir, "C:\\Windows\\System32");
    assert.equal(safe.vars.HOMEPATH, undefined);
    assert.equal(safe.vars.HOMEDRIVE, undefined);
  }
});

function child(cwd: string, script: string) {
  const env = process.platform === "win32" ? windowsCliEnv({ USERPROFILE: cwd }).vars : {};
  return { file: process.execPath, cwd, env, args: ["-e", script] };
}
const status = `process.stdout.write(Buffer.from([0xd6,0xd0,0xce,0xc4,10])); console.log('Signed in as: user@example.invalid')`;
test("probeText 容忍 CP936 字节且保留后续英文状态", async t => {
  const text = await probeText(child(fixture(t).testBase, status), AbortSignal.timeout(10000));
  assert.match(text, /\uFFFD.*\nSigned in as: user@example.invalid/);
});

test("Windows 完整探测先握手再读取三个命令，冒号身份可识别；未登录提前结束，额度刷新不握手", async t => {
  const { testBase } = fixture(t);
  for (const mode of ["full", "absent", "quota"]) {
    const calls: string[] = [];
    const scripts: Record<string, string> = {
      acp: `require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        const {method,id} = JSON.parse(line);
        const result = method === 'initialize' ? {protocolVersion:1} : {sessionId:'test',loggedIn:${mode !== "absent"}};
        console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
      })`,
      models: `console.log('gemini-test')`, "login --status": status, "usage --json": `console.log('{}')`,
    };
    const pending = probeAntigravity(flags => {
      const key = flags.join(" "); calls.push(key);
      return child(testBase, scripts[key]!);
    }, AbortSignal.timeout(35000), { quotaOnly: mode === "quota" }, 20000, "win32");
    const initial = [...calls];
    const result = await pending;
    assert.deepEqual(initial, mode === "quota" ? ["login --status", "usage --json"] : ["acp"]);
    if (mode === "absent") {
      assert.deepEqual(calls, ["acp"]);
      assert.equal(result.loggedIn, false);
    } else {
      if (mode === "full") assert.deepEqual(calls, ["acp", "models", "login --status", "usage --json"]);
      assert.equal(result.identity, "user@example.invalid");
    }
  }
});
