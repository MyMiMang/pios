import { useEffect, useRef, useState } from "react";
import type { RoleId, RoutineInput, RoutineSchedule, RoutineView } from "@pios/contracts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { ControlledStepList } from "./ControlledStepList.tsx";
import { ChevronDownIcon } from "./Icons.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

export interface RoutineRoleOption {
  readonly id: RoleId;
  readonly label: string;
}

interface PickerOption {
  readonly value: string;
  readonly label: string;
}

function CustomOptionPicker({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly PickerOption[];
  readonly onChange: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const current = options.find(o => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="custom-picker-wrap" ref={wrapRef}>
      <button
        type="button"
        className="custom-picker-btn"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <span className="custom-picker-label">{current?.label ?? ""}</span>
        <ChevronDownIcon />
      </button>
      {open && (
        <div className="custom-picker-menu scroller" role="listbox" aria-label={label}>
          {options.map(opt => (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={opt.value === value}
              className={`custom-picker-item${opt.value === value ? " is-selected" : ""}`}
              onClick={() => {
                onChange(opt.value);
                setOpen(false);
              }}
            >
              <span>{opt.label}</span>
              {opt.value === value && <span aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface RoutinesSectionProps {
  readonly phase3: Phase3Actions;
  readonly roleOptions: readonly RoutineRoleOption[];
  readonly onOpenExtChannels?: (() => void) | undefined;
  readonly defaultFormOpen?: boolean | undefined;
  /** 仅限离线单元测试检验运行历史展开态；生产入口严禁传 true。 */
  readonly defaultHistoryExpanded?: boolean | undefined;
  /** 仅限离线单元测试检验运行历史“展开全部”态；默认 false。 */
  readonly defaultHistoryShowAll?: boolean | undefined;
}

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatScheduleText(schedule: RoutineSchedule): string {
  if (schedule.kind === "interval") {
    if (schedule.everyMinutes % 60 === 0 && schedule.everyMinutes >= 60) {
      return `每 ${schedule.everyMinutes / 60} 小时`;
    }
    return `每 ${schedule.everyMinutes} 分钟`;
  }
  if (schedule.kind === "daily") {
    return `每天 ${pad2(schedule.hour)}:${pad2(schedule.minute)}`;
  }
  const day = WEEKDAY_LABELS[schedule.weekday] ?? "周一";
  return `每${day} ${pad2(schedule.hour)}:${pad2(schedule.minute)}`;
}

function formatShortTime(ts: number | null): string {
  if (!ts) return "未排期";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "未排期";
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function parseTimeStr(hhmm: string): { readonly hour: number; readonly minute: number } {
  const [hRaw, mRaw] = hhmm.split(":");
  const hour = Math.max(0, Math.min(23, Number(hRaw) || 0));
  const minute = Math.max(0, Math.min(59, Number(mRaw) || 0));
  return { hour, minute };
}

export function RoutinesSection({
  phase3,
  roleOptions,
  onOpenExtChannels,
  defaultFormOpen = false,
  defaultHistoryExpanded = false,
  defaultHistoryShowAll = false,
}: RoutinesSectionProps) {
  const { refreshRoutines, refreshExtChannels } = phase3;
  const [formOpen, setFormOpen] = useState(defaultFormOpen);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [schedKind, setSchedKind] = useState<RoutineSchedule["kind"]>("daily");
  const [everyMinutesDraft, setEveryMinutesDraft] = useState("30");
  const [timeStr, setTimeStr] = useState("09:00");
  const [weekday, setWeekday] = useState(1);
  const [targetRoleId, setTargetRoleId] = useState<string>("");
  const [notifyChannelId, setNotifyChannelId] = useState<string>("");
  const [formErr, setFormErr] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  useEffect(() => {
    void refreshRoutines();
    void refreshExtChannels();
  }, [refreshRoutines, refreshExtChannels]);

  const openCreate = () => {
    setEditingId(null);
    setName("");
    setPrompt("");
    setSchedKind("daily");
    setEveryMinutesDraft("30");
    setTimeStr("09:00");
    setWeekday(1);
    setTargetRoleId("");
    setNotifyChannelId("");
    setFormErr(null);
    setFormOpen(true);
  };

  const openEdit = (rt: RoutineView) => {
    setEditingId(rt.id);
    setName(rt.name);
    setPrompt(rt.prompt);
    setSchedKind(rt.schedule.kind);
    if (rt.schedule.kind === "interval") {
      setEveryMinutesDraft(String(rt.schedule.everyMinutes));
    } else if (rt.schedule.kind === "daily") {
      setTimeStr(`${pad2(rt.schedule.hour)}:${pad2(rt.schedule.minute)}`);
    } else {
      setWeekday(rt.schedule.weekday);
      setTimeStr(`${pad2(rt.schedule.hour)}:${pad2(rt.schedule.minute)}`);
    }
    setTargetRoleId(rt.targetRoleId ?? "");
    setNotifyChannelId(rt.notifyChannelId ?? "");
    setFormErr(null);
    setFormOpen(true);
  };

  const handleSave = async () => {
    const cleanName = name.trim();
    const cleanPrompt = prompt.trim();
    if (!cleanName) {
      setFormErr("请先填写定时任务名称。");
      return;
    }
    if (!cleanPrompt) {
      setFormErr("请填写到点要执行的指令内容。");
      return;
    }
    let schedule: RoutineSchedule;
    if (schedKind === "interval") {
      const rawMins = everyMinutesDraft.trim();
      const mins = /^\d+$/.test(rawMins) ? Number(rawMins) : Number.NaN;
      if (!Number.isSafeInteger(mins) || mins < 5 || mins > 10080) {
        setFormErr("间隔分钟数需在 5 到 10080 分钟之间。");
        return;
      }
      schedule = { kind: "interval", everyMinutes: mins };
    } else if (schedKind === "daily") {
      const { hour, minute } = parseTimeStr(timeStr);
      schedule = { kind: "daily", hour, minute };
    } else {
      const { hour, minute } = parseTimeStr(timeStr);
      schedule = { kind: "weekly", weekday, hour, minute };
    }

    setFormErr(null);
    const input: RoutineInput = {
      ...(editingId ? { id: editingId } : {}),
      name: cleanName,
      prompt: cleanPrompt,
      schedule,
      targetRoleId: targetRoleId ? (targetRoleId as RoleId) : null,
      notifyChannelId: notifyChannelId || null,
    };
    const res = await phase3.saveRoutine(input);
    if (res.ok) {
      setFormOpen(false);
      setEditingId(null);
    } else {
      setFormErr(res.message);
    }
  };

  const busy = phase3.routineBusyKey !== null;
  const roleLabelById = new Map(roleOptions.map(r => [r.id, r.label]));
  const channelNameById = new Map(phase3.extChannels.map(c => [c.id, c.name]));

  return (
    <section className="set-card" id="settings-routines-card" data-settings-routines="true">
      <div className="set-card-title">
        <span className="set-title-inline">
          <span>定时任务（{phase3.routines.length}）</span>
          <SettingHelpTip
            label="定时任务说明"
            text="到点自动安排派司或指定小组成员处理例行事项，需要时可自动推送到外部渠道。"
          />
        </span>
        <button
          type="button"
          id="btn-routine-new"
          className={`btn btn-sm${formOpen ? "" : " btn-soft"}`}
          onClick={() => (formOpen ? setFormOpen(false) : openCreate())}
        >
          {formOpen ? "收起表单" : "+ 新建定时任务"}
        </button>
      </div>

      {!formOpen && phase3.extChannels.length === 0 && (
        <div className="routine-ext-guide" data-routine-ext-channel-guide="true">
          <span>还没有外部通知渠道，定时结果目前仅保存在应用内。</span>
          {onOpenExtChannels && (
            <button
              type="button"
              className="btn btn-sm btn-soft"
              data-routine-open-ext-channels="true"
              onClick={onOpenExtChannels}
            >
              去添加飞书 / Telegram / Webhook 提醒 →
            </button>
          )}
        </div>
      )}

      {formOpen && (
        <div className="inline-form-box" data-routine-form="true">
          <strong style={{ fontSize: 13.5 }}>
            {editingId ? "编辑定时任务" : "新建定时任务"}
          </strong>
          <label className="field-label">
            <span>任务名称</span>
            <input
              type="text"
              id="input-routine-name"
              className="text-input"
              maxLength={120}
              value={name}
              placeholder="例如：每日晨间汇总"
              onChange={e => setName(e.target.value)}
            />
          </label>
          <label className="field-label">
            <span>到点执行的指令</span>
            <textarea
              id="input-routine-prompt"
              className="text-input text-area"
              rows={3}
              value={prompt}
              placeholder="例如：汇总昨天完成的交付文件与今天待办，简明列成 3 点。"
              onChange={e => setPrompt(e.target.value)}
            />
          </label>

          <div className="field-label">
            <span>执行周期</span>
            <div className="seg-group" role="group" aria-label="定时周期类型">
              <button type="button" className="seg-btn" aria-pressed={schedKind === "interval"} onClick={() => setSchedKind("interval")}>每隔 N 分钟</button>
              <button type="button" className="seg-btn" aria-pressed={schedKind === "daily"} onClick={() => setSchedKind("daily")}>每天</button>
              <button type="button" className="seg-btn" aria-pressed={schedKind === "weekly"} onClick={() => setSchedKind("weekly")}>每周</button>
            </div>
          </div>

          <div className="p3-form-row">
            {schedKind === "interval" ? (
              <label className="field-label" style={{ flex: 1 }}>
                <span>间隔分钟（5–10080）</span>
                <input
                  type="text"
                  inputMode="numeric"
                  className="text-input"
                  value={everyMinutesDraft}
                  placeholder="5–10080"
                  onChange={e => {
                    setEveryMinutesDraft(e.target.value);
                    if (formErr) setFormErr(null);
                  }}
                  onBlur={() => {
                    const raw = everyMinutesDraft.trim();
                    if (!raw) return;
                    const n = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
                    if (!Number.isSafeInteger(n) || n < 5 || n > 10080) {
                      setFormErr("间隔分钟数需在 5 到 10080 分钟之间。");
                    } else {
                      setEveryMinutesDraft(String(n));
                    }
                  }}
                />
              </label>
            ) : (
              <>
                {schedKind === "weekly" && (
                  <div className="field-label" style={{ flex: 1 }}>
                    <span>星期</span>
                    <div className="seg-group" role="group" aria-label="选择星期">
                      {WEEKDAY_LABELS.map((lbl, idx) => (
                        <button
                          key={lbl}
                          type="button"
                          className="seg-btn"
                          aria-pressed={weekday === idx}
                          onClick={() => setWeekday(idx)}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <label className="field-label" style={{ flex: 1 }}>
                  <span>触发时间</span>
                  <input
                    type="time"
                    className="text-input"
                    value={timeStr}
                    onChange={e => setTimeStr(e.target.value)}
                  />
                </label>
              </>
            )}
          </div>

          <div className="p3-form-row">
            <div className="field-label" style={{ flex: 1 }}>
              <span>执行角色（可选）</span>
              <CustomOptionPicker
                label="选择执行角色"
                value={targetRoleId}
                options={[
                  { value: "", label: "派司（默认）" },
                  ...roleOptions.map(opt => ({ value: opt.id, label: opt.label })),
                ]}
                onChange={setTargetRoleId}
              />
            </div>
            <div className="field-label" style={{ flex: 1 }}>
              <span>结果推送渠道（可选）</span>
              <CustomOptionPicker
                label="选择结果推送渠道"
                value={notifyChannelId}
                options={[
                  { value: "", label: "仅保存在应用内" },
                  ...phase3.extChannels.map(ch => ({ value: ch.id, label: ch.name })),
                ]}
                onChange={setNotifyChannelId}
              />
              {phase3.extChannels.length === 0 && (
                <div className="routine-ext-guide" data-routine-ext-channel-guide="true">
                  <span>还没有外部渠道，配置后可自动推送定时结果。</span>
                  {onOpenExtChannels && (
                    <button
                      type="button"
                      className="btn btn-sm btn-soft"
                      data-routine-open-ext-channels="true"
                      onClick={onOpenExtChannels}
                    >
                      去添加飞书 / Telegram / Webhook 提醒 →
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {formErr && <div className="release-warn-box" role="alert">{formErr}</div>}

          <div className="skill-form-foot">
            <button type="button" className="btn btn-sm" onClick={() => setFormOpen(false)}>取消</button>
            <button
              type="button"
              id="btn-routine-save"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => void handleSave()}
            >
              {phase3.routineBusyKey?.startsWith("save:") ? "保存中…" : "保存定时任务"}
            </button>
          </div>
        </div>
      )}

      {phase3.routines.length === 0 ? (
        <div className="notice-box" style={{ textAlign: "center" }}>
          还没有定时任务。需要每天定时汇总或定期巡检时，点右上角「+ 新建定时任务」即可。
        </div>
      ) : (
        <div className="p3-flat-list">
          {phase3.routines.map(rt => {
            const roleLabel = rt.targetRoleId ? roleLabelById.get(rt.targetRoleId) : null;
            const chanLabel = rt.notifyChannelId ? channelNameById.get(rt.notifyChannelId) : null;
            const statusTag = rt.lastStatus === "ok"
              ? { cls: "tag-ok", label: "上次成功" }
              : rt.lastStatus === "error"
                ? { cls: "tag-danger", label: "上次异常" }
                : { cls: "", label: "尚未运行" };
            return (
              <div key={rt.id} className="p3-flat-item" data-routine-id={rt.id}>
                <div className="p3-item-top">
                  <div className="p3-item-info">
                    <div className="p3-item-title-row">
                      <strong>{rt.name}</strong>
                      <span className="tag tag-accent">{formatScheduleText(rt.schedule)}</span>
                      <span className={`tag ${statusTag.cls}`}>{statusTag.label}</span>
                      {roleLabel && <span className="tag">{roleLabel}</span>}
                      {chanLabel && <span className="tag">通知：{chanLabel}</span>}
                    </div>
                    <div className="set-row-desc">
                      {rt.enabled ? `下次运行：${formatShortTime(rt.nextRunAt)}` : "已暂停"}
                      {rt.lastRunAt ? ` · 上次：${formatShortTime(rt.lastRunAt)}` : ""}
                    </div>
                  </div>
                  <div className="p3-item-controls">
                    <button
                      type="button"
                      className="btn btn-sm btn-soft"
                      disabled={busy}
                      onClick={() => void phase3.runRoutineNow(rt.id)}
                    >
                      {phase3.routineBusyKey === `run:${rt.id}` ? "触发中…" : "立即运行"}
                    </button>
                    <button type="button" className="btn btn-sm" disabled={busy} onClick={() => openEdit(rt)}>
                      编辑
                    </button>
                    <button
                      type="button"
                      className="switch-btn"
                      role="switch"
                      aria-checked={rt.enabled}
                      aria-label={`开关定时任务 ${rt.name}`}
                      disabled={busy}
                      onClick={() => void phase3.toggleRoutine(rt.id, !rt.enabled)}
                    />
                    {confirmRemoveId === rt.id ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={busy}
                          onClick={() => {
                            void phase3.removeRoutine(rt.id, rt.name).then(ok => {
                              if (ok) setConfirmRemoveId(null);
                            });
                          }}
                        >
                          确认删除
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => setConfirmRemoveId(null)}>取消</button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-ghost"
                        disabled={busy}
                        onClick={() => setConfirmRemoveId(rt.id)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>

                {rt.history.length > 0 && (
                  <ControlledStepList
                    items={rt.history}
                    getItemKey={(h, i) => `${h.runAt}-${i}`}
                    variant="flat"
                    className="fold-steps p3-mini-fold"
                    itemUnit="条"
                    summary={`最近运行记录（${rt.history.length} 条）`}
                    defaultExpanded={defaultHistoryExpanded}
                    defaultShowAll={defaultHistoryShowAll}
                    dataAttributes={{ "data-routine-history": rt.id }}
                    renderItem={(h, i) => (
                      <div
                        className="csl-plain-step"
                        data-routine-history-index={i}
                        data-routine-history-status={h.status}
                      >
                        <span
                          className={`tt-status-icon ${h.status === "ok" ? "ok" : "error"}`}
                          aria-label={h.status === "ok" ? "成功" : "异常"}
                        >
                          {h.status === "ok" ? "✓" : "!"}
                        </span>
                        <span className="csl-step-time tabular">{formatShortTime(h.runAt)}</span>
                        <span className="csl-step-text">
                          {h.status === "ok" ? "成功" : "异常"}：{h.detail}
                        </span>
                      </div>
                    )}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
