import { useEffect, useState } from "react";
import type {
  ProactiveCreateInput, ProactiveDecision, ProactiveDeliveryView, ProactiveEventKind,
  ProactiveItemView, ProactiveStatus, ProactiveTriggerSpec, RoutineSchedule,
} from "@pios/contracts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { isImeEvent } from "../utils/ime.ts";
import { ControlledStepList } from "./ControlledStepList.tsx";

interface ProactiveRemindersSectionProps {
  readonly phase3: Phase3Actions;
  /** 仅限离线单元测试预设初始展开状态，生产入口保持默认 false。 */
  readonly defaultFormOpen?: boolean | undefined;
  readonly defaultPolicyExpanded?: boolean | undefined;
  readonly defaultDeliveriesExpanded?: boolean | undefined;
}

type CreateMode = "time" | "event";
type EventRuleChoice = ProactiveEventKind | "mission_idle";

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const QUICK_WHEN_PRESETS = ["30分钟后", "1小时后", "明天 09:00", "明天下午3点"] as const;
const RESCHEDULE_PRESETS = ["1小时后", "明天 09:00", "明天 15:00"] as const;
const EVENT_CHOICES: readonly { readonly id: EventRuleChoice; readonly label: string }[] = [
  { id: "mission.completed", label: "项目结项时" },
  { id: "task.failed", label: "有任务失败时" },
  { id: "mission.stalled", label: "项目卡住时" },
  { id: "mission_idle", label: "项目超时没动时" },
];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatShortTime(ts: number | null): string {
  if (!ts) return "待条件触发";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "待条件触发";
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatMinuteOfDay(mins: number): string {
  const safe = ((Math.trunc(mins) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(safe / 60))}:${pad2(safe % 60)}`;
}

function parseMinuteOfDay(raw: string): number | null {
  const m = /^(\d{1,2})\s*[:：]\s*(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(min) || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function stepMinuteText(raw: string, deltaMinutes: number, fallback: number): string {
  const base = parseMinuteOfDay(raw) ?? fallback;
  return formatMinuteOfDay(base + deltaMinutes);
}

function formatRecurring(schedule: RoutineSchedule): string {
  if (schedule.kind === "interval") {
    return schedule.everyMinutes % 60 === 0 && schedule.everyMinutes >= 60
      ? `每 ${schedule.everyMinutes / 60} 小时`
      : `每 ${schedule.everyMinutes} 分钟`;
  }
  if (schedule.kind === "daily") return `每天 ${pad2(schedule.hour)}:${pad2(schedule.minute)}`;
  return `每${WEEKDAY_LABELS[schedule.weekday] ?? "周一"} ${pad2(schedule.hour)}:${pad2(schedule.minute)}`;
}

function formatTriggerBadge(trigger: ProactiveTriggerSpec): string {
  if (trigger.kind === "once") return "一次性时间";
  if (trigger.kind === "recurring") return `重复 · ${formatRecurring(trigger.schedule)}`;
  if (trigger.kind === "event") {
    if (trigger.eventKind === "mission.completed") return "项目结项";
    if (trigger.eventKind === "task.failed") return "任务失败";
    return "项目卡住";
  }
  return `闲置 ${trigger.idleMinutes} 分钟`;
}

function formatTriggerDetail(item: ProactiveItemView): string {
  const { trigger, nextFireAt, firedAt } = item;
  if (trigger.kind === "once") {
    const base = nextFireAt ? `下次提醒：${formatShortTime(nextFireAt)}` : `原定时间：${formatShortTime(trigger.fireAt)}`;
    return firedAt ? `${base} · 触发于 ${formatShortTime(firedAt)}` : base;
  }
  if (trigger.kind === "recurring") {
    const base = `${formatRecurring(trigger.schedule)}${nextFireAt ? ` · 下次提醒：${formatShortTime(nextFireAt)}` : ""}`;
    return firedAt ? `${base} · 上次触发：${formatShortTime(firedAt)}` : base;
  }
  if (trigger.kind === "event") {
    const cond = trigger.eventKind === "mission.completed"
      ? "项目结项时自动检查"
      : trigger.eventKind === "task.failed"
        ? "任务失败时自动检查"
        : "项目卡住时自动检查";
    return firedAt ? `${cond} · 触发于 ${formatShortTime(firedAt)}` : cond;
  }
  const cond = `项目超过 ${trigger.idleMinutes} 分钟无进展时自动检查`;
  return firedAt ? `${cond} · 触发于 ${formatShortTime(firedAt)}` : cond;
}

function formatStatusTag(status: ProactiveStatus): { readonly label: string; readonly cls: string } {
  if (status === "pending") return { label: "待提醒", cls: "tag-accent" };
  if (status === "snoozed") return { label: "已改期", cls: "tag-warn" };
  if (status === "fired") return { label: "已提醒", cls: "tag-ok" };
  if (status === "silenced") return { label: "已静默", cls: "" };
  return { label: "已取消", cls: "" };
}

function formatDecisionTag(decision: ProactiveDecision): { readonly label: string; readonly cls: string } {
  if (decision === "speak") return { label: "已发言", cls: "is-speak" };
  if (decision === "merged") return { label: "已合并", cls: "is-speak" };
  if (decision === "reschedule") return { label: "已改期", cls: "is-warn" };
  if (decision === "deferred") return { label: "已推迟", cls: "is-warn" };
  return { label: "已静默", cls: "is-muted" };
}

export function ProactiveRemindersSection({
  phase3,
  defaultFormOpen = false,
  defaultPolicyExpanded = false,
  defaultDeliveriesExpanded = false,
}: ProactiveRemindersSectionProps) {
  const items: readonly ProactiveItemView[] = Array.isArray(phase3.proactiveItems) ? phase3.proactiveItems : [];
  const deliveries: readonly ProactiveDeliveryView[] = Array.isArray(phase3.proactiveDeliveries) ? phase3.proactiveDeliveries : [];
  const filter = phase3.proactiveFilter ?? "active";
  const policy = phase3.proactivePolicy ?? null;
  const busyKey = phase3.proactiveBusyKey ?? null;
  const refreshProactive = phase3.refreshProactive;

  const [formOpen, setFormOpen] = useState(defaultFormOpen);
  const [createMode, setCreateMode] = useState<CreateMode>("time");
  const [title, setTitle] = useState("");
  const [whenText, setWhenText] = useState("");
  const [body, setBody] = useState("");
  const [eventChoice, setEventChoice] = useState<EventRuleChoice>("mission.completed");
  const [idleMinutesText, setIdleMinutesText] = useState("60");
  const [formErr, setFormErr] = useState<string | null>(null);

  const [rescheduleId, setRescheduleId] = useState<string | null>(null);
  const [rescheduleText, setRescheduleText] = useState("");
  const [rescheduleErr, setRescheduleErr] = useState<string | null>(null);

  const [policyExpanded, setPolicyExpanded] = useState(defaultPolicyExpanded);
  const [quietEnabled, setQuietEnabled] = useState(policy?.quietHoursEnabled ?? true);
  const [quietStartText, setQuietStartText] = useState(formatMinuteOfDay(policy?.quietStartMinute ?? 1380));
  const [quietEndText, setQuietEndText] = useState(formatMinuteOfDay(policy?.quietEndMinute ?? 480));
  const [maxPerHourText, setMaxPerHourText] = useState(String(policy?.maxPerHour ?? 3));
  const [maxPerDayText, setMaxPerDayText] = useState(String(policy?.maxPerDay ?? 12));
  const [cooldownText, setCooldownText] = useState(String(policy?.cooldownMinutes ?? 30));
  const [policyErr, setPolicyErr] = useState<string | null>(null);

  useEffect(() => {
    if (typeof refreshProactive === "function") void refreshProactive();
  }, [refreshProactive]);

  useEffect(() => {
    if (!policy) return;
    setQuietEnabled(policy.quietHoursEnabled);
    setQuietStartText(formatMinuteOfDay(policy.quietStartMinute));
    setQuietEndText(formatMinuteOfDay(policy.quietEndMinute));
    setMaxPerHourText(String(policy.maxPerHour));
    setMaxPerDayText(String(policy.maxPerDay));
    setCooldownText(String(policy.cooldownMinutes));
  }, [policy]);

  const resetForm = () => {
    setTitle("");
    setWhenText("");
    setBody("");
    setEventChoice("mission.completed");
    setIdleMinutesText("60");
    setFormErr(null);
  };

  const handleCreate = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setFormErr("请先填写要提醒的事项内容。");
      return;
    }
    const cleanBody = body.trim() || cleanTitle;
    let input: ProactiveCreateInput;
    if (createMode === "time") {
      const cleanWhen = whenText.trim();
      if (!cleanWhen) {
        setFormErr("请填写提醒时间，例如「明天下午3点」或「30分钟后」。");
        return;
      }
      input = { title: cleanTitle, body: cleanBody, whenText: cleanWhen };
    } else if (eventChoice === "mission_idle") {
      const mins = /^\d+$/.test(idleMinutesText.trim()) ? Number(idleMinutesText.trim()) : Number.NaN;
      if (!Number.isSafeInteger(mins) || mins < 1 || mins > 10080) {
        setFormErr("闲置分钟数请填写 1 到 10080 之间的整数。");
        return;
      }
      input = {
        title: cleanTitle,
        body: cleanBody,
        trigger: { kind: "condition", conditionKind: "mission_idle", missionId: null, idleMinutes: mins },
      };
    } else {
      input = {
        title: cleanTitle,
        body: cleanBody,
        trigger: { kind: "event", eventKind: eventChoice, missionId: null, departmentId: null },
      };
    }
    setFormErr(null);
    if (typeof phase3.createProactiveItem !== "function") return;
    const res = await phase3.createProactiveItem(input);
    if (res.ok) {
      resetForm();
      setFormOpen(false);
    } else {
      setFormErr(res.message);
    }
  };

  const handleReschedule = async (item: ProactiveItemView, overrideWhen?: string) => {
    const cleanWhen = (overrideWhen ?? rescheduleText).trim();
    if (!cleanWhen) {
      setRescheduleErr("请输入新的提醒时间，例如「1小时后」或「明天 09:00」。");
      return;
    }
    setRescheduleErr(null);
    if (typeof phase3.rescheduleProactiveItem !== "function") return;
    const res = await phase3.rescheduleProactiveItem({
      id: item.id,
      expectedRev: item.rev,
      whenText: cleanWhen,
      reason: `改期至 ${cleanWhen}`,
    });
    if (res.ok) {
      setRescheduleId(null);
      setRescheduleText("");
    } else {
      setRescheduleErr(res.message);
    }
  };

  const handleSavePolicy = async () => {
    const startMin = parseMinuteOfDay(quietStartText);
    const endMin = parseMinuteOfDay(quietEndText);
    if (startMin === null || endMin === null) {
      setPolicyErr("静默起止时间请按 24 小时制填写，例如 23:00 和 08:00。");
      return;
    }
    const perHour = /^\d+$/.test(maxPerHourText.trim()) ? Number(maxPerHourText.trim()) : Number.NaN;
    const perDay = /^\d+$/.test(maxPerDayText.trim()) ? Number(maxPerDayText.trim()) : Number.NaN;
    const cooldown = /^\d+$/.test(cooldownText.trim()) ? Number(cooldownText.trim()) : Number.NaN;
    if (!Number.isSafeInteger(perHour) || perHour < 1 || perHour > 50) {
      setPolicyErr("每小时上限需在 1 到 50 之间。");
      return;
    }
    if (!Number.isSafeInteger(perDay) || perDay < 1 || perDay > 200) {
      setPolicyErr("每日上限需在 1 到 200 之间。");
      return;
    }
    if (!Number.isSafeInteger(cooldown) || cooldown < 1 || cooldown > 1440) {
      setPolicyErr("同类冷却时间需在 1 到 1440 分钟之间。");
      return;
    }
    setPolicyErr(null);
    if (typeof phase3.saveProactivePolicy !== "function") return;
    const res = await phase3.saveProactivePolicy({
      quietHoursEnabled: quietEnabled,
      quietStartMinute: startMin,
      quietEndMinute: endMin,
      maxPerHour: perHour,
      maxPerDay: perDay,
      cooldownMinutes: cooldown,
    });
    if (!res.ok) setPolicyErr(res.message);
  };

  const titleByItemId = new Map(items.map(it => [it.id, it.title]));
  const policySummary = policy
    ? `${policy.quietHoursEnabled ? `静默 ${formatMinuteOfDay(policy.quietStartMinute)}–${formatMinuteOfDay(policy.quietEndMinute)}` : "未开静默"} · ${policy.maxPerHour}次/时 · ${policy.maxPerDay}次/日 · 冷却${policy.cooldownMinutes}分`
    : "静默时段与打扰上限";

  return (
    <section className="set-card" id="settings-proactive-card" data-settings-proactive="true">
      <div className="set-card-title">
        <span>主动提醒（{items.length}）</span>
        <div className="proactive-head-actions">
          <div className="seg-group" role="tablist" aria-label="提醒筛选">
            <button
              type="button"
              role="tab"
              className="seg-btn"
              aria-selected={filter === "active"}
              onClick={() => {
                if (typeof phase3.changeProactiveFilter === "function") void phase3.changeProactiveFilter("active");
              }}
            >
              待提醒
            </button>
            <button
              type="button"
              role="tab"
              className="seg-btn"
              aria-selected={filter === "all"}
              onClick={() => {
                if (typeof phase3.changeProactiveFilter === "function") void phase3.changeProactiveFilter("all");
              }}
            >
              全部记录
            </button>
          </div>
          <button
            type="button"
            id="btn-proactive-new"
            className={`btn btn-sm${formOpen ? "" : " btn-soft"}`}
            onClick={() => {
              if (formOpen) {
                setFormOpen(false);
              } else {
                resetForm();
                setFormOpen(true);
              }
            }}
          >
            {formOpen ? "收起表单" : "+ 新建提醒"}
          </button>
        </div>
      </div>

      <div className="set-row-desc" style={{ marginTop: -4 }}>
        到点或项目有变化时先判断是否值得打扰，再主动来找你；平时零消耗，不会写入长期记忆。
      </div>

      {formOpen && (
        <div className="inline-form-box" data-proactive-form="true">
          <div className="field-label">
            <span>提醒方式</span>
            <div className="seg-group" role="group" aria-label="提醒触发方式">
              <button
                type="button"
                className="seg-btn"
                aria-pressed={createMode === "time"}
                onClick={() => { setCreateMode("time"); setFormErr(null); }}
              >
                按时间提醒
              </button>
              <button
                type="button"
                className="seg-btn"
                aria-pressed={createMode === "event"}
                onClick={() => { setCreateMode("event"); setFormErr(null); }}
              >
                按项目事件提醒
              </button>
            </div>
          </div>

          <label className="field-label">
            <span>提醒标题</span>
            <input
              type="text"
              id="input-proactive-title"
              className="text-input"
              maxLength={120}
              value={title}
              placeholder={createMode === "time" ? "例如：交下月房租、给客户发方案" : "例如：项目结项后提醒我验收"}
              onChange={e => { setTitle(e.target.value); if (formErr) setFormErr(null); }}
              onKeyDown={e => {
                if (e.key === "Enter" && !isImeEvent(e)) {
                  e.preventDefault();
                  void handleCreate();
                }
              }}
            />
          </label>

          {createMode === "time" ? (
            <div className="field-label">
              <span>提醒时间</span>
              <input
                type="text"
                id="input-proactive-when"
                className="text-input"
                maxLength={120}
                value={whenText}
                placeholder="明天下午3点、30分钟后、周五10:00"
                onChange={e => { setWhenText(e.target.value); if (formErr) setFormErr(null); }}
                onKeyDown={e => {
                  if (e.key === "Enter" && !isImeEvent(e)) {
                    e.preventDefault();
                    void handleCreate();
                  }
                }}
              />
              <div className="proactive-quick-chips" role="group" aria-label="快捷时间">
                {QUICK_WHEN_PRESETS.map(preset => (
                  <button
                    key={preset}
                    type="button"
                    className="proactive-chip"
                    onClick={() => { setWhenText(preset); if (formErr) setFormErr(null); }}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              <div className="field-label">
                <span>触发条件</span>
                <div className="seg-group proactive-event-group" role="group" aria-label="项目事件条件">
                  {EVENT_CHOICES.map(choice => (
                    <button
                      key={choice.id}
                      type="button"
                      className="seg-btn"
                      aria-pressed={eventChoice === choice.id}
                      onClick={() => { setEventChoice(choice.id); if (formErr) setFormErr(null); }}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
              </div>
              {eventChoice === "mission_idle" && (
                <label className="field-label">
                  <span>超过多少分钟无进展后提醒（1–10080）</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    className="text-input"
                    value={idleMinutesText}
                    placeholder="60"
                    onChange={e => { setIdleMinutesText(e.target.value); if (formErr) setFormErr(null); }}
                  />
                </label>
              )}
            </>
          )}

          <label className="field-label">
            <span>补充说明（选填）</span>
            <textarea
              id="input-proactive-body"
              className="text-input text-area"
              rows={2}
              value={body}
              placeholder="选填，比如到点时要顺便提醒你核对的细节。"
              onChange={e => setBody(e.target.value)}
            />
          </label>

          {formErr && <div className="notice-box warn">{formErr}</div>}

          <div className="p3-item-controls">
            <button
              type="button"
              id="btn-proactive-save"
              className="btn btn-sm btn-primary"
              disabled={busyKey === "create"}
              onClick={() => void handleCreate()}
            >
              {busyKey === "create" ? "保存中…" : "保存提醒"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => { setFormOpen(false); setFormErr(null); }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <div className="set-row-desc" data-proactive-empty="true">
          {filter === "active"
            ? "当前没有待触发的主动提醒。在聊天里直接说「明天下午3点提醒我…」，或点右上角新建。"
            : "暂无主动提醒历史记录。"}
        </div>
      ) : (
        <div className="p3-flat-list" data-proactive-list="true">
          {items.map(item => {
            const statusTag = formatStatusTag(item.status);
            const active = item.status === "pending" || item.status === "snoozed";
            const isEditingReschedule = rescheduleId === item.id;
            const itemBusy = busyKey === `reschedule:${item.id}` || busyKey === `cancel:${item.id}`;
            return (
              <div
                key={item.id}
                className="p3-flat-item"
                data-proactive-item={item.id}
                data-proactive-status={item.status}
              >
                <div className="p3-item-top">
                  <div className="p3-item-info">
                    <div className="p3-item-title-row">
                      <strong>{item.title}</strong>
                      <span className="tag">{formatTriggerBadge(item.trigger)}</span>
                      <span className={`tag ${statusTag.cls}`}>{statusTag.label}</span>
                    </div>
                    {item.body && item.body !== item.title && (
                      <div className="proactive-item-body">{item.body}</div>
                    )}
                    <div className="set-row-desc tabular">
                      {formatTriggerDetail(item)}
                      {item.lastDecisionReason && (
                        <span className="proactive-item-reason">
                          {" · "}
                          {item.lastDecision ? `${formatDecisionTag(item.lastDecision).label}：` : ""}
                          {item.lastDecisionReason}
                        </span>
                      )}
                    </div>
                  </div>
                  {active && (
                    <div className="p3-item-controls">
                      <button
                        type="button"
                        className="btn btn-sm btn-soft"
                        disabled={itemBusy}
                        onClick={() => {
                          if (isEditingReschedule) {
                            setRescheduleId(null);
                            setRescheduleErr(null);
                          } else {
                            setRescheduleId(item.id);
                            setRescheduleText("");
                            setRescheduleErr(null);
                          }
                        }}
                      >
                        {isEditingReschedule ? "收起" : "改期"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-ghost"
                        disabled={itemBusy}
                        onClick={() => {
                          if (typeof phase3.cancelProactiveItem === "function") {
                            void phase3.cancelProactiveItem(item.id, item.rev, item.title);
                          }
                        }}
                      >
                        {busyKey === `cancel:${item.id}` ? "取消中…" : "取消"}
                      </button>
                    </div>
                  )}
                </div>

                {active && isEditingReschedule && (
                  <div className="proactive-reschedule-bar fold-panel-enter" data-proactive-reschedule={item.id}>
                    <div className="proactive-quick-chips" role="group" aria-label="快捷改期">
                      {RESCHEDULE_PRESETS.map(preset => (
                        <button
                          key={preset}
                          type="button"
                          className="proactive-chip"
                          disabled={itemBusy}
                          onClick={() => void handleReschedule(item, preset)}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                    <div className="proactive-reschedule-row">
                      <input
                        type="text"
                        className="text-input proactive-reschedule-input"
                        value={rescheduleText}
                        placeholder="或输入新时间，如：今晚8点、后天上午10点"
                        onChange={e => { setRescheduleText(e.target.value); if (rescheduleErr) setRescheduleErr(null); }}
                        onKeyDown={e => {
                          if (e.key === "Enter" && !isImeEvent(e)) {
                            e.preventDefault();
                            void handleReschedule(item);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={itemBusy}
                        onClick={() => void handleReschedule(item)}
                      >
                        {busyKey === `reschedule:${item.id}` ? "改期中…" : "确认改期"}
                      </button>
                    </div>
                    {rescheduleErr && <div className="notice-box warn">{rescheduleErr}</div>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="proactive-disclosure" data-proactive-policy-box="true">
        <button
          type="button"
          className="proactive-disclosure-trigger"
          aria-expanded={policyExpanded}
          onClick={() => setPolicyExpanded(v => !v)}
        >
          <span className="proactive-disclosure-title">防打扰与静默时段</span>
          <span className="proactive-disclosure-meta tabular">
            <span>{policySummary}</span>
            <span className={`tt-chevron${policyExpanded ? " is-open" : ""}`} aria-hidden="true">▸</span>
          </span>
        </button>

        {policyExpanded && (
          <div className="proactive-disclosure-body fold-panel-enter" data-proactive-policy-form="true">
            <div className="set-row">
              <div>
                <div className="set-row-name">开启静默时段</div>
                <div className="set-row-desc">静默时段内非紧急提醒会自动推迟，不打断休息。</div>
              </div>
              <button
                type="button"
                className="switch-btn"
                role="switch"
                aria-checked={quietEnabled}
                aria-label="开启静默时段"
                onClick={() => setQuietEnabled(v => !v)}
              />
            </div>

            <div className="proactive-policy-grid">
              <div className="field-label">
                <span>静默开始（24小时制）</span>
                <div className="proactive-time-stepper">
                  <button
                    type="button"
                    className="btn btn-sm proactive-stepper-btn"
                    aria-label="静默开始提前30分钟"
                    disabled={!quietEnabled}
                    onClick={() => setQuietStartText(v => stepMinuteText(v, -30, 1380))}
                  >
                    −
                  </button>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={5}
                    className="text-input proactive-time-input tabular"
                    value={quietStartText}
                    disabled={!quietEnabled}
                    placeholder="23:00"
                    onChange={e => { setQuietStartText(e.target.value); if (policyErr) setPolicyErr(null); }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm proactive-stepper-btn"
                    aria-label="静默开始推迟30分钟"
                    disabled={!quietEnabled}
                    onClick={() => setQuietStartText(v => stepMinuteText(v, 30, 1380))}
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="field-label">
                <span>静默结束（24小时制）</span>
                <div className="proactive-time-stepper">
                  <button
                    type="button"
                    className="btn btn-sm proactive-stepper-btn"
                    aria-label="静默结束提前30分钟"
                    disabled={!quietEnabled}
                    onClick={() => setQuietEndText(v => stepMinuteText(v, -30, 480))}
                  >
                    −
                  </button>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={5}
                    className="text-input proactive-time-input tabular"
                    value={quietEndText}
                    disabled={!quietEnabled}
                    placeholder="08:00"
                    onChange={e => { setQuietEndText(e.target.value); if (policyErr) setPolicyErr(null); }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm proactive-stepper-btn"
                    aria-label="静默结束推迟30分钟"
                    disabled={!quietEnabled}
                    onClick={() => setQuietEndText(v => stepMinuteText(v, 30, 480))}
                  >
                    +
                  </button>
                </div>
              </div>
            </div>

            <div className="proactive-policy-grid proactive-policy-limits">
              <label className="field-label">
                <span>每小时上限（1–50）</span>
                <input
                  type="text"
                  inputMode="numeric"
                  className="text-input tabular"
                  value={maxPerHourText}
                  onChange={e => { setMaxPerHourText(e.target.value); if (policyErr) setPolicyErr(null); }}
                />
              </label>
              <label className="field-label">
                <span>每日上限（1–200）</span>
                <input
                  type="text"
                  inputMode="numeric"
                  className="text-input tabular"
                  value={maxPerDayText}
                  onChange={e => { setMaxPerDayText(e.target.value); if (policyErr) setPolicyErr(null); }}
                />
              </label>
              <label className="field-label">
                <span>同类冷却分钟（1–1440）</span>
                <input
                  type="text"
                  inputMode="numeric"
                  className="text-input tabular"
                  value={cooldownText}
                  onChange={e => { setCooldownText(e.target.value); if (policyErr) setPolicyErr(null); }}
                />
              </label>
            </div>

            {policyErr && <div className="notice-box warn">{policyErr}</div>}

            <div className="p3-item-controls">
              <button
                type="button"
                id="btn-proactive-policy-save"
                className="btn btn-sm btn-primary"
                disabled={busyKey === "policy"}
                onClick={() => void handleSavePolicy()}
              >
                {busyKey === "policy" ? "保存中…" : "保存防打扰设置"}
              </button>
            </div>
          </div>
        )}
      </div>

      {deliveries.length > 0 && (
        <ControlledStepList
          items={deliveries}
          getItemKey={d => d.id}
          variant="flat"
          className="fold-steps p3-mini-fold"
          itemUnit="条"
          summary={`最近触发与判断记录（${deliveries.length} 条）`}
          defaultExpanded={defaultDeliveriesExpanded}
          dataAttributes={{ "data-proactive-deliveries": "true" }}
          renderItem={d => {
            const tag = formatDecisionTag(d.action);
            const itemTitle = titleByItemId.get(d.itemId);
            return (
              <div className="csl-plain-step" data-proactive-delivery-action={d.action}>
                <span className={`proactive-delivery-tag ${tag.cls}`}>{tag.label}</span>
                <span className="csl-step-time tabular">{formatShortTime(d.createdAt)}</span>
                <span className="csl-step-text">
                  {itemTitle ? `「${itemTitle}」` : ""}
                  {d.reason}
                </span>
              </div>
            );
          }}
        />
      )}
    </section>
  );
}
