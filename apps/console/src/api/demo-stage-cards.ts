import type { RoleId, SegmentId, StageCard, UtcMillis } from "@pios/contracts";
import type { StageCardsListQuery, StageCardsTransport } from "./stage-cards-client.ts";

const DEMO_SEG = "seg-1" as SegmentId;
const DEMO_ROLE = "role-gm" as RoleId;

const PROTO_HTML = `<div class="demo-card">
  <div class="demo-head">
    <strong>客户跟进状态切换原型</strong>
    <div class="demo-tabs" role="tablist">
      <button type="button" class="demo-tab is-on" data-tab="todo">待跟进 (2)</button>
      <button type="button" class="demo-tab" data-tab="done">已收口 (2)</button>
    </div>
  </div>
  <div class="demo-list" id="demo-list"></div>
  <div class="demo-foot">
    <span class="demo-tip" id="demo-tip">点击条目右侧按钮可把跟进意见填入聊天框</span>
  </div>
</div>`;

const PROTO_CSS = `.demo-card{padding:14px;display:flex;flex-direction:column;gap:12px}
.demo-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.demo-tabs{display:inline-flex;gap:4px;padding:3px;border-radius:8px;background:var(--bg-soft);border:1px solid var(--border-hairline)}
.demo-tab{border:0;background:transparent;color:var(--text-secondary);padding:4px 10px;border-radius:6px;cursor:pointer;font-size:12px}
.demo-tab.is-on{background:var(--bg-surface);color:var(--text-primary);font-weight:600}
.demo-list{display:flex;flex-direction:column;gap:8px}
.demo-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:var(--r-md);background:var(--bg-surface);border:1px solid var(--border-hairline)}
.demo-row-main{display:flex;flex-direction:column;gap:2px;min-width:0}
.demo-row-sub{font-size:12px;color:var(--text-secondary)}
.demo-btn{border:1px solid var(--border-default);background:var(--bg-soft);color:var(--text-primary);padding:4px 10px;border-radius:var(--r-sm);cursor:pointer;font-size:12px;white-space:nowrap}
.demo-btn:hover{background:var(--bg-active)}
.demo-foot{font-size:12px;color:var(--text-tertiary)}`;

const PROTO_JS = `const data = {
  todo: [
    { name: "华东区续约报价复核", sub: "等待最终折扣阶梯确认", msg: "请帮我把「华东区续约报价」改成 9 折阶梯并重新算一遍毛利。" },
    { name: "新客上线培训排期", sub: "周四下午 15:00 暂定", msg: "请把「新客上线培训」改到周五上午 10:00，并通知客户联系人。" }
  ],
  done: [
    { name: "季度复盘一页纸", sub: "已发给客户负责人确认", msg: "请基于「季度复盘一页纸」再整理一版 3 分钟口头汇报要点。" },
    { name: "合同隐私条款核对", sub: "法务已确认无异议", msg: "请把已核对的「合同隐私条款」归档到本项目知识沉淀。" }
  ]
};
const list = document.getElementById("demo-list");
const tip = document.getElementById("demo-tip");
let current = "todo";
function render() {
  list.textContent = "";
  for (const item of data[current]) {
    const row = document.createElement("div"); row.className = "demo-row";
    const main = document.createElement("div"); main.className = "demo-row-main";
    const title = document.createElement("strong"); title.textContent = item.name;
    const sub = document.createElement("span"); sub.className = "demo-row-sub"; sub.textContent = item.sub;
    const btn = document.createElement("button"); btn.type = "button"; btn.className = "demo-btn"; btn.textContent = "填入指令";
    btn.addEventListener("click", () => {
      if (window.piosStage && window.piosStage.sendToChat(item.msg, "来自微原型")) {
        tip.textContent = "已把「" + item.name + "」的意见填入下方输入框";
      }
    });
    main.append(title, sub); row.append(main, btn); list.append(row);
  }
}
document.querySelectorAll(".demo-tab").forEach(btn => {
  btn.addEventListener("click", () => {
    current = btn.dataset.tab || "todo";
    document.querySelectorAll(".demo-tab").forEach(b => b.classList.toggle("is-on", b === btn));
    render();
  });
});
render();`;

export function createDemoStageCards(): readonly StageCard[] {
  const now = 1_766_620_800_000 as UtcMillis;
  const base = { segmentId: DEMO_SEG, missionId: null, messageId: null, roleId: DEMO_ROLE, revision: 1, focus: false };
  return [
    {
      ...base, id: "demo-compare-models", kind: "comparison", roleTitle: "派司",
      title: "主力执行模型方案对比", subtitle: "面向复杂代码重构与长文审核的实测对照",
      createdAt: now, updatedAt: now,
      spec: {
        recommendedColumn: "claude-opus",
        verdict: "复杂改造首选方案 A（稳定一次过审），日常批量整理可搭配方案 C 降本。",
        columns: [
          { key: "claude-opus", label: "方案 A · 深度推理", align: "right", emphasis: true },
          { key: "gpt-5-4", label: "方案 B · 均衡主力", align: "right" },
          { key: "gemini-fast", label: "方案 C · 轻量快跑", align: "right" },
        ],
        rows: [
          {
            id: "pass-rate", label: "复杂任务一次通过率", group: "质量表现",
            cells: {
              "claude-opus": { text: "94.2%", tone: "good", sortValue: 94.2, note: "多文件联动稳定" },
              "gpt-5-4": { text: "90.8%", tone: "accent", sortValue: 90.8 },
              "gemini-fast": { text: "81.5%", tone: "warn", sortValue: 81.5 },
            },
          },
          {
            id: "offline", label: "离线安全规则遵循", group: "质量表现",
            cells: {
              "claude-opus": { text: "完全达标", tone: "good", sortValue: 100 },
              "gpt-5-4": { text: "完全达标", tone: "good", sortValue: 100 },
              "gemini-fast": { text: "完全达标", tone: "good", sortValue: 100 },
            },
          },
          {
            id: "latency", label: "首字响应耗时", group: "效率与成本",
            cells: {
              "claude-opus": { text: "2.4s", tone: "neutral", sortValue: 2.4 },
              "gpt-5-4": { text: "1.9s", tone: "good", sortValue: 1.9 },
              "gemini-fast": { text: "0.9s", tone: "good", sortValue: 0.9, note: "最快" },
            },
          },
          {
            id: "cost", label: "千次任务估算成本", group: "效率与成本",
            cells: {
              "claude-opus": { text: "¥ 380", tone: "warn", sortValue: 380 },
              "gpt-5-4": { text: "¥ 260", tone: "neutral", sortValue: 260 },
              "gemini-fast": { text: "¥ 85", tone: "good", sortValue: 85 },
            },
          },
        ],
      },
    },
    {
      ...base, id: "demo-chart-delivery", kind: "chart", roleTitle: "研发组长",
      title: "本周团队交付效率与缓存命中", subtitle: "按工作日统计交付项与一次过审数",
      createdAt: (now - 10_000) as UtcMillis, updatedAt: (now - 10_000) as UtcMillis,
      spec: {
        chartType: "bar", unit: "项",
        categories: ["周一", "周二", "周三", "周四", "周五"],
        series: [
          { id: "delivered", label: "完成交付", tone: "accent", values: [4, 6, 5, 7, 6] },
          { id: "first_pass", label: "一次过审", tone: "good", values: [3, 5, 5, 6, 6] },
        ],
        metrics: [
          { label: "本周总交付", value: "28 项", delta: "+18%", tone: "good" },
          { label: "缓存命中率", value: "84.6%", delta: "+6.2%", tone: "accent" },
          { label: "平均返工", value: "0.14 次", delta: "-42%", tone: "good" },
        ],
        note: "口径：仅统计通过静态守卫与回归测试的正式交付项。",
      },
    },
    {
      ...base, id: "demo-interactive-release", kind: "interactive", roleTitle: "发布管家",
      title: "版本发布参数推演与核对单", subtitle: "调整灰度策略与并行工时，实时测算上线耗时与稳妥度",
      createdAt: (now - 20_000) as UtcMillis, updatedAt: (now - 20_000) as UtcMillis,
      spec: {
        summary: "调好以下参数后，点击底部按钮即可把确认后的方案直接发给当前对话。",
        submitLabel: "把发布方案发给对话",
        controls: [
          { id: "canary_on", kind: "toggle", label: "先走灰度放量", description: "先切 10% 观察 15 分钟再全量", defaultValue: true },
          {
            id: "rollout_pace", kind: "segment", label: "放量节奏", defaultValue: "2",
            options: [{ value: "1", label: "快速" }, { value: "2", label: "稳健" }, { value: "3", label: "保守" }],
          },
          { id: "concurrency", kind: "slider", label: "并行验证通道", min: 1, max: 6, step: 1, unit: "路", defaultValue: 3 },
          { id: "budget_hours", kind: "number", label: "总工作量估算", min: 1, max: 24, step: 1, unit: "小时", defaultValue: 6 },
          {
            id: "release_gates", kind: "checklist", label: "上线前必核项",
            items: [
              { id: "g_tests", label: "核心回归测试全绿", checked: true },
              { id: "g_bundle", label: "前端主包体积达标", checked: true },
              { id: "g_rollback", label: "回滚预案已确认", note: "保留上一版制品", checked: false },
            ],
          },
        ],
        outputs: [
          { id: "est_min", label: "预计验证耗时", formula: "round(budget_hours * 60 / max(1, concurrency))", unit: "分钟", precision: 0, tone: "accent" },
          { id: "safe_idx", label: "上线稳妥度", formula: "min(100, round(55 + canary_on * 15 + rollout_pace * 5 + release_gates * 5))", unit: "分", precision: 0, tone: "good" },
        ],
      },
    },
    {
      ...base, id: "demo-proto-card", kind: "prototype", roleTitle: "前端设计",
      title: "客户看板状态切换微原型", subtitle: "纯离线交互原型，支持一键回填指令草稿",
      createdAt: (now - 30_000) as UtcMillis, updatedAt: (now - 30_000) as UtcMillis,
      spec: {
        viewport: "auto", summary: "演示离线沙箱交互、深浅主题联动与原型向对话回填草稿。",
        html: PROTO_HTML, css: PROTO_CSS, js: PROTO_JS,
      },
    },
  ];
}

export function createDemoStageCardsTransport(): StageCardsTransport & { reset(): void } {
  let cards: StageCard[] = [...createDemoStageCards()];
  return {
    async list(query?: StageCardsListQuery) {
      let out = [...cards];
      if (query?.segmentId) out = out.filter(c => !c.segmentId || c.segmentId === query.segmentId);
      if (query?.missionId) out = out.filter(c => c.missionId === query.missionId);
      if (query?.limit && query.limit > 0) out = out.slice(0, query.limit);
      return out;
    },
    async remove(cardId: string) {
      const before = cards.length;
      cards = cards.filter(c => c.id !== cardId);
      return { removed: cards.length < before, cardId };
    },
    async sandbox(cardId: string) {
      const card = cards.find(c => c.id === cardId);
      return { cardId, revision: card?.revision ?? 1, url: "", expiresAt: (Date.now() + 600_000) as UtcMillis };
    },
    reset() { cards = [...createDemoStageCards()]; },
  };
}
