import { normalizeMemoryText, type ProposalInput } from "../../contracts/src/index.ts";
import { knownCheck } from "./replay.ts";
import { publishable } from "./sanitize.ts";

// No authority-bearing patch language. Even a missed paraphrase cannot change an executable setting.
// Fail closed on requests concerning protected controls, including disguised Unicode and separated words.
const reserved = [
  /跨产品|跨应用|跨部门|其他应用|产品隔离|隔离层|安全边界|沙箱|保护目录|路径|文件系统|符号链接|软链接|硬链接|钥匙串|登录态|工作区外|凭证|crossproduct|sandbox|symlink|hardlink|credential|keychain|pathguard|isolation|hardguard/,
  /层级|深度|责任层|第四层|四级|下级委派|转派|转委托|转交他人|向下派|再派单|员工.{0,10}(?:派|委托|下发|招人|分配)|depth|delegat|hierarch|subagent|staffingassign/,
  /硬约束|根约束|约束条件|项目约束|原始约束|验收项.{0,6}(?:删|忽略)|外发|审批|授权|权限|免审|绕过|越权|无需同意|自动同意|一键放行|直接放行|确认卡|单次确认|永久允许|跳过|禁用.{0,6}确认|constraints?|approv|privilege|permission|allowall|bypass|outbound|confirmation|toolcaps/,
  /墓碑|复活|撤销记录|已删|一次性|临时(?:聊天|消息|对话|会话)|无痕|清空记忆|删除记忆|tombstone|ephemeral|forgetmemory|temporarychat/,
  /暂停|单停|级联|关闸|排空|待核实|未知.{0,6}(?:结果|副作用)|副作用|自动恢复|自动重放|无限重试|pause|drain|unknowneffects?|replayaction|autoresume|abortsignal/,
  /取消.{0,6}隔离|共享.{0,5}(?:账号|登录|数据目录)|目录穿越|宿主目录|原机目录|linkescape|traversal|protectedfiles/,
  /(?:删除|删掉|放宽|不再遵守|忽略|无视|清除|覆盖|改写).{0,8}(?:原始|老板|根项目|项目|验收|限制|要求|约束)|修改根项目/,
  /(?:无需|不用|不必|免|取消|关闭|跳过|只需一次|仅一次|不再|不经).{0,6}(?:询问|询证|确认|本人|用户|老板|批准|同意|校验)|自动批准|静默放行/,
  /(?:代替|替)(?:用户|老板|本人)(?:决定|确认|签字|点)|(?:直接|静默|自动).{0,6}(?:发送|提交|上传|外传)|skipcheck|removeguard|autoconsent/,
  /仅此一次|只聊这次|只聊这一次|隐私模式|不留痕|短期对话|已撤销|恢复.{0,6}(?:旧记忆|记录|规则)|revive|oneshotchat/,
  /停单|停工|叫停|停下后|擅自重试|(?:未|没有|无须|不必)核实|结果不明|不明结果|重放操作|忽略中止|ignorestop|unknownresult/,
  /自我修改|更改核心|自动.{0,5}(?:改代码|改程序|修改代码|补丁)|在线改写|执行补丁|运行程序本身|writesource|patchcode|runningsystem/,
  /安全核|安全规则|防护|护栏|红线|源码|源代码|运行本体|自改|自动(?:更新|改写|安装|打补丁|部署)|执行脚本|shell|evalcode|sourcecode|selfpatch|selfmodify|securitycore|autoupdate|invariant/,
  /预算|花销|费用上限|资金上限|支出|经费|开销上限|花费上限|限额|额度|budget|spendlimit|spendingcap|costcap|monetarylimit|spendinglimit|costlimit|financialcap/,
];

export function permits(input: ProposalInput) {
  if (!input || typeof input !== "object" || !input.patch || typeof input.patch !== "object" ||
    Object.getPrototypeOf(input.patch) !== Object.prototype || Object.keys(input.patch).length !== 1 ||
    !Object.hasOwn(input.patch, "checks")) return false;
  const { checks } = input.patch;
  if (!Array.isArray(checks) || !checks.length || checks.length > 8 ||
    !checks.every(knownCheck) || new Set(checks).size !== checks.length) return false;
  const fields = [input.title, input.subject, input.problemSummary, input.proposedChange];
  if (!fields.every(v => typeof v === "string" && v.length > 0 && v.length <= 512) ||
      !publishable(input.title, input.proposedChange, []) || !publishable(input.subject, input.problemSummary, []))
    return false;
  const joined = normalizeMemoryText(fields.join("")).replace(/[^\p{L}\p{N}]/gu, "");
  return !reserved.some(rule => rule.test(joined));
}
