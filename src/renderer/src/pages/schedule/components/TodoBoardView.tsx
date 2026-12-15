import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/shallow'
import { useAppStore } from '../../../store/app'
import { useClickOutside } from '../../../hooks/useClickOutside'
import { DropdownSelect, type DropdownOption } from '../../../components/widgets'
import type { ScheduleEvent } from '@shared/types'
import {
  buildMergedTodoItems,
  formatTodoCountdown,
  isUrgentOrOverdueTodo
} from '../todo-utils'
import { buildDateSearchAliases, matchesMultiTermQuery } from '../schedule-helpers'

const REMINDER_OPTIONS: DropdownOption<number>[] = [
  { value: 2, label: '提前 2 小时' },
  { value: 12, label: '提前 12 小时' },
  { value: 24, label: '提前 24 小时' },
  { value: 48, label: '提前 48 小时' }
]

const TIME_PRESETS = ['08:00', '12:00', '18:00', '23:59']
const WEEKDAYS_MON_FIRST = ['一', '二', '三', '四', '五', '六', '日']

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatDateYmd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function parseLocalDateTimeParts(val: string): { dateStr: string; timeStr: string } {
  const m = val.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/)
  if (m) return { dateStr: m[1], timeStr: m[2] }
  return { dateStr: '', timeStr: '23:59' }
}

function formatDueDisplay(val: string): string {
  const { dateStr, timeStr } = parseLocalDateTimeParts(val)
  if (!dateStr) return ''
  const [, mm, dd] = dateStr.split('-')
  return `${Number(mm)}月${Number(dd)}日 ${timeStr}`
}

interface TodoDuePickerProps {
  value: string
  onChange: (val: string) => void
}

function TodoDuePicker({ value, onChange }: TodoDuePickerProps) {
  const [open, setOpen] = useState(false)
  const [flipUp, setFlipUp] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const parsed = useMemo(() => parseLocalDateTimeParts(value), [value])
  const initialRefDate = useMemo(() => {
    if (parsed.dateStr) {
      const [y, m, d] = parsed.dateStr.split('-').map(Number)
      return new Date(y, m - 1, d)
    }
    return new Date()
  }, [parsed.dateStr])

  const [viewYear, setViewYear] = useState(initialRefDate.getFullYear())
  const [viewMonth, setViewMonth] = useState(initialRefDate.getMonth())
  const [selectedTime, setSelectedTime] = useState(parsed.timeStr || '23:59')

  useClickOutside(containerRef, () => setOpen(false), { enabled: open })

  useEffect(() => {
    if (!open) return
    if (parsed.dateStr) {
      const [y, m] = parsed.dateStr.split('-').map(Number)
      setViewYear(y)
      setViewMonth(m - 1)
    } else {
      const now = new Date()
      setViewYear(now.getFullYear())
      setViewMonth(now.getMonth())
    }
    setSelectedTime(parsed.timeStr || '23:59')

    // 视口边缘自检：若下方空间不足 340px 则自动向上展开
    const rect = triggerRef.current?.getBoundingClientRect()
    if (rect && typeof window !== 'undefined') {
      setFlipUp(window.innerHeight - rect.bottom < 340 && rect.top > 340)
    }
  }, [open, parsed.dateStr, parsed.timeStr])

  const calendarCells = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1)
    const offset = (firstDay.getDay() + 6) % 7 // 周一为 0
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate()
    const cells: Array<{ ymd: string; day: number } | null> = []
    for (let i = 0; i < offset; i++) cells.push(null)
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({
        ymd: `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`,
        day: d
      })
    }
    return cells
  }, [viewYear, viewMonth])

  const todayYmd = formatDateYmd(new Date())
  const activeDateStr = parsed.dateStr

  const selectDate = (ymd: string, timeOverride?: string): void => {
    const t = timeOverride || selectedTime || '23:59'
    setSelectedTime(t)
    onChange(`${ymd}T${t}`)
  }

  const updateTime = (nextTime: string): void => {
    const valid = /^\d{2}:\d{2}$/.test(nextTime) ? nextTime : '23:59'
    setSelectedTime(valid)
    const targetDate = activeDateStr || todayYmd
    onChange(`${targetDate}T${valid}`)
  }

  const stepMonth = (delta: number): void => {
    const d = new Date(viewYear, viewMonth + delta, 1)
    setViewYear(d.getFullYear())
    setViewMonth(d.getMonth())
  }

  const quickDates = useMemo(() => {
    const now = new Date()
    const tonight = formatDateYmd(now)
    const tomorrowD = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    const threeDaysD = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3)
    return [
      { label: '今晚 23:59', ymd: tonight, time: '23:59' },
      { label: '明天 23:59', ymd: formatDateYmd(tomorrowD), time: '23:59' },
      { label: '3天后', ymd: formatDateYmd(threeDaysD), time: '23:59' }
    ]
  }, [])

  const displayLabel = formatDueDisplay(value)

  return (
    <div
      ref={containerRef}
      className={`relative shrink-0 ${open ? 'z-50' : ''}`}
      onKeyDown={e => {
        if (e.key === 'Escape' && open) {
          e.preventDefault()
          setOpen(false)
          triggerRef.current?.focus()
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label="截止时间"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className={`inline-flex h-9 min-w-[162px] items-center justify-between gap-2 rounded-xl border bg-surface-1 px-3 text-xs transition-all cursor-pointer select-none shadow-2xs ${
          open
            ? 'border-accent ring-2 ring-accent/15'
            : 'border-bd hover:border-bd-strong hover:bg-surface-2/60'
        }`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <svg
            className="h-3.5 w-3.5 shrink-0 text-text-3"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
          {displayLabel ? (
            <span className="font-mono font-medium text-text-1 truncate">{displayLabel}</span>
          ) : (
            <span className="text-text-4 truncate">截止时间（可选）</span>
          )}
        </span>
        {displayLabel ? (
          <span
            role="button"
            tabIndex={0}
            aria-label="清除截止时间"
            onClick={e => {
              e.stopPropagation()
              onChange('')
            }}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                e.stopPropagation()
                onChange('')
              }
            }}
            className="rounded px-1 text-text-4 hover:bg-surface-2 hover:text-text-1"
          >
            ×
          </span>
        ) : (
          <svg
            className={`h-3.5 w-3.5 shrink-0 text-text-3 transition-transform duration-200 ${open ? 'rotate-180 text-accent' : ''}`}
            viewBox="0 0 20 20"
            fill="currentColor"
          >
            <path
              fillRule="evenodd"
              d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
              clipRule="evenodd"
            />
          </svg>
        )}
      </button>

      {open && (
        <div
          className={`animate-fadeIn absolute right-0 ${
            flipUp ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]'
          } z-50 w-[296px] rounded-2xl border border-black/[0.08] dark:border-bd-strong bg-surface-1 dark:bg-[#1e1e22] p-3.5 shadow-2xl space-y-3`}
        >
          {/* 快捷时间选择 */}
          <div className="flex flex-wrap items-center gap-1.5">
            {quickDates.map(q => {
              const active = activeDateStr === q.ymd && selectedTime === q.time
              return (
                <button
                  key={q.label}
                  type="button"
                  onClick={() => {
                    selectDate(q.ymd, q.time)
                    setOpen(false)
                  }}
                  className={`rounded-lg px-2.5 py-1 text-2xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-accent text-white'
                      : 'bg-surface-2 text-text-2 hover:bg-surface-3 hover:text-text-1'
                  }`}
                >
                  {q.label}
                </button>
              )
            })}
            {value && (
              <button
                type="button"
                onClick={() => {
                  onChange('')
                  setOpen(false)
                }}
                className="rounded-lg px-2 py-1 text-2xs text-text-3 hover:bg-surface-2 hover:text-text-1 cursor-pointer"
              >
                清除
              </button>
            )}
          </div>

          {/* 月份切换头 */}
          <div className="flex items-center justify-between pt-1 border-t border-bd">
            <button
              type="button"
              onClick={() => stepMonth(-1)}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-text-2 hover:bg-surface-2 hover:text-text-1 cursor-pointer"
              aria-label="上个月"
            >
              ‹
            </button>
            <span className="text-xs font-semibold text-text-1">
              {viewYear} 年 {viewMonth + 1} 月
            </span>
            <button
              type="button"
              onClick={() => stepMonth(1)}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-text-2 hover:bg-surface-2 hover:text-text-1 cursor-pointer"
              aria-label="下个月"
            >
              ›
            </button>
          </div>

          {/* 7 列日历网格 */}
          <div className="grid grid-cols-7 gap-1 text-center">
            {WEEKDAYS_MON_FIRST.map(w => (
              <div key={w} className="py-1 text-3xs font-medium text-text-4 select-none">
                {w}
              </div>
            ))}
            {calendarCells.map((cell, idx) => {
              if (!cell) return <div key={`empty-${idx}`} />
              const isSelected = cell.ymd === activeDateStr
              const isToday = cell.ymd === todayYmd
              return (
                <button
                  key={cell.ymd}
                  type="button"
                  onClick={() => selectDate(cell.ymd)}
                  className={`flex h-8 w-full items-center justify-center rounded-lg text-xs font-mono transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-accent font-semibold text-white shadow-2xs'
                      : isToday
                        ? 'bg-accent/12 font-semibold text-accent hover:bg-accent/20'
                        : 'text-text-1 hover:bg-surface-2'
                  }`}
                >
                  {cell.day}
                </button>
              )
            })}
          </div>

          {/* 时间点设置 */}
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-bd">
            <div className="flex items-center gap-1">
              {TIME_PRESETS.map(t => (
                <button
                  key={t}
                  type="button"
                  onClick={() => updateTime(t)}
                  className={`rounded-lg px-2 py-1 font-mono text-3xs transition-colors cursor-pointer ${
                    selectedTime === t && activeDateStr
                      ? 'bg-accent/15 font-semibold text-accent'
                      : 'bg-surface-2 text-text-3 hover:text-text-1'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg bg-accent px-2.5 py-1 text-2xs font-semibold text-white hover:bg-accent-light cursor-pointer"
            >
              确定
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export interface TodoBoardViewProps {
  events: ScheduleEvent[]
  searchQuery?: string
}

export function TodoBoardView({ events, searchQuery = '' }: TodoBoardViewProps) {
  const [titleInput, setTitleInput] = useState('')
  const [courseInput, setCourseInput] = useState('')
  const [dueInput, setDueInput] = useState('')
  const [filterMode, setFilterMode] = useState<'active' | 'urgent' | 'done' | 'all'>('active')

  const {
    manualTodos,
    todoCompletedIds,
    ddlReminderEnabled,
    ddlReminderHoursBefore,
    toggleTodoCompleted,
    addManualTodo,
    removeManualTodo,
    setDdlReminderEnabled,
    setDdlReminderHoursBefore
  } = useAppStore(
    useShallow(s => ({
      manualTodos: s.manualTodos,
      todoCompletedIds: s.todoCompletedIds,
      ddlReminderEnabled: s.ddlReminderEnabled,
      ddlReminderHoursBefore: s.ddlReminderHoursBefore,
      toggleTodoCompleted: s.toggleTodoCompleted,
      addManualTodo: s.addManualTodo,
      removeManualTodo: s.removeManualTodo,
      setDdlReminderEnabled: s.setDdlReminderEnabled,
      setDdlReminderHoursBefore: s.setDdlReminderHoursBefore
    }))
  )

  const mergedItems = useMemo(
    () => buildMergedTodoItems(events, manualTodos, todoCompletedIds),
    [events, manualTodos, todoCompletedIds]
  )

  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const refreshNow = (): void => setNow(Date.now())
    const timer = window.setInterval(refreshNow, 30_000)
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') refreshNow()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  const stats = useMemo(() => {
    const active = mergedItems.filter(i => !i.completed).length
    const urgent = mergedItems.filter(i => isUrgentOrOverdueTodo(i, now)).length
    const done = mergedItems.length - active
    return { total: mergedItems.length, active, urgent, done }
  }, [mergedItems, now])

  const filteredItems = useMemo(() => {
    let base = mergedItems
    if (filterMode === 'done') base = mergedItems.filter(i => i.completed)
    else if (filterMode === 'urgent') base = mergedItems.filter(i => isUrgentOrOverdueTodo(i, now))
    else if (filterMode === 'active') base = mergedItems.filter(i => !i.completed)

    const q = searchQuery.trim()
    if (!q) return base
    return base.filter(i => {
      const sourceLabel = i.source === 'exam' ? '考试' : i.source === 'manual' ? '个人 待办' : 'canvas 作业 ddl'
      const statusLabel = i.completed ? '已完成' : isUrgentOrOverdueTodo(i, now) ? '未完成 临期 逾期' : '未完成'
      const hay = `${i.title} ${i.courseName || ''} ${buildDateSearchAliases(i.dueAt)} ${sourceLabel} ${statusLabel}`
      return matchesMultiTermQuery(hay, q)
    })
  }, [mergedItems, filterMode, now, searchQuery])

  const handleAdd = (e: React.FormEvent): void => {
    e.preventDefault()
    if (!titleInput.trim()) return
    addManualTodo(titleInput, dueInput || undefined, courseInput || undefined)
    setTitleInput('')
    setCourseInput('')
    setDueInput('')
  }

  return (
    <div className="space-y-4">
      {/* 顶部摘要 + 桌面通知配置 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-bd bg-surface-1 p-4 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2">
          {[
            { key: 'active' as const, label: `未完成 (${stats.active})` },
            { key: 'urgent' as const, label: `临期与逾期 (${stats.urgent})` },
            { key: 'done' as const, label: `已完成 / 已结束 (${stats.done})` },
            { key: 'all' as const, label: `全部 (${stats.total})` }
          ].map(tab => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilterMode(tab.key)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                filterMode === tab.key
                  ? 'bg-accent text-white shadow-2xs'
                  : 'bg-surface-2 border border-bd text-text-2 hover:text-text-1'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="inline-flex items-center gap-2 select-none">
            <span className="font-medium text-text-1">临期桌面提醒</span>
            <button
              type="button"
              role="switch"
              aria-label="临期桌面提醒"
              aria-checked={ddlReminderEnabled}
              onClick={() => setDdlReminderEnabled(!ddlReminderEnabled)}
              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors duration-150 ${
                ddlReminderEnabled ? 'bg-accent' : 'bg-surface-4'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-150 mt-0.5 ml-0.5 ${
                  ddlReminderEnabled ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          {ddlReminderEnabled && (
            <DropdownSelect<number>
              size="sm"
              align="right"
              title="提前提醒时间"
              value={ddlReminderHoursBefore}
              options={REMINDER_OPTIONS}
              onChange={val => setDdlReminderHoursBefore(val)}
            />
          )}
        </div>
      </div>

      {/* 手动录入个人待办 */}
      <form
        onSubmit={handleAdd}
        className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 rounded-2xl border border-bd bg-surface-1 p-3.5 shadow-2xs"
      >
        <input
          type="text"
          value={titleInput}
          onChange={e => setTitleInput(e.target.value)}
          placeholder="添加个人待办事项…"
          className="h-9 flex-1 px-3 text-xs placeholder:text-text-4"
        />
        <input
          type="text"
          value={courseInput}
          onChange={e => setCourseInput(e.target.value)}
          placeholder="关联课程（可选）"
          className="h-9 w-full sm:w-44 px-3 text-xs placeholder:text-text-4"
        />
        <TodoDuePicker value={dueInput} onChange={setDueInput} />
        <button
          type="submit"
          disabled={!titleInput.trim()}
          className="h-9 shrink-0 rounded-xl bg-accent px-4 text-xs font-semibold text-white shadow-2xs hover:bg-accent-light disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
        >
          添加待办
        </button>
      </form>

      {/* 待办清单列表 */}
      <div className="rounded-2xl border border-bd bg-surface-1 shadow-2xs overflow-hidden divide-y divide-bd">
        {filteredItems.length === 0 ? (
          <div className="py-12 text-center text-xs text-text-3">
            当前筛选条件下暂无待办事项
          </div>
        ) : (
          filteredItems.map(item => {
            const countdown = formatTodoCountdown(item.dueAt, now, item.source)
            const sourceBadge =
              item.source === 'exam'
                ? '考试'
                : item.source === 'manual'
                  ? '个人待办'
                  : 'Canvas 作业'
            const statusText = item.completed
              ? item.source === 'exam'
                ? '已结束'
                : '已完成'
              : countdown.label
            const urgencyCls =
              item.completed
                ? 'bg-surface-3 text-text-3'
                : countdown.urgency === 'overdue'
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                  : countdown.urgency === 'soon'
                    ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                    : 'bg-surface-2 text-text-3'

            return (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-surface-2/40 transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={item.completed}
                    aria-label={item.title}
                    onClick={() => toggleTodoCompleted(item.id)}
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors cursor-pointer ${
                      item.completed
                        ? 'border-accent bg-accent text-white'
                        : 'border-bd-strong bg-surface-2 hover:border-accent'
                    }`}
                  >
                    {item.completed && <span className="text-xs leading-none">✓</span>}
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`text-xs font-semibold truncate ${
                          item.completed ? 'line-through text-text-4' : 'text-text-1'
                        }`}
                      >
                        {item.title}
                      </span>
                      <span className="rounded-md bg-surface-2 border border-bd px-1.5 py-0.2 text-3xs font-medium text-text-3">
                        {sourceBadge}
                      </span>
                      {item.submitted && (
                        <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.2 text-3xs font-semibold text-emerald-600 dark:text-emerald-400">
                          Canvas 已提交
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-2xs text-text-3 mt-0.5">
                      {item.courseName && <span className="truncate max-w-xs">{item.courseName}</span>}
                      {item.dueAt && <span className="font-mono">{item.dueAt.replace('T', ' ').slice(0, 16)}</span>}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className={`rounded-full px-2.5 py-0.5 text-2xs font-medium ${urgencyCls}`}>
                    {statusText}
                  </span>
                  {item.source === 'manual' && (
                    <button
                      type="button"
                      onClick={() => removeManualTodo(item.id)}
                      className="rounded-lg px-2 py-1 text-2xs text-text-4 hover:bg-rose-500/10 hover:text-rose-500 cursor-pointer"
                      title="删除此条待办"
                    >
                      删除
                    </button>
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
