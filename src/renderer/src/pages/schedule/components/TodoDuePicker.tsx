import { useEffect, useMemo, useRef, useState } from 'react'
import { useClickOutside } from '../../../hooks/useClickOutside'
import {
  CALENDAR_WEEKDAYS_MON_FIRST,
  buildMonthGridCells,
  getTodayLocalDateKey,
  parseDateKeyParts,
  shiftMonth
} from '../calendar-utils'

const TIME_PRESETS = ['08:00', '12:00', '18:00', '23:59']

function parseLocalDateTimeParts(val: string): { dateStr: string; timeStr: string } {
  const m = val.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/)
  if (m) return { dateStr: m[1], timeStr: m[2] }
  return { dateStr: '', timeStr: '23:59' }
}

function formatDuePillLabel(val: string, contextDateKey?: string): string {
  const { dateStr, timeStr } = parseLocalDateTimeParts(val)
  if (!dateStr) return '无截止日期'
  if (contextDateKey && dateStr === contextDateKey) return timeStr
  const parts = parseDateKeyParts(dateStr)
  if (!parts) return timeStr
  return `${parts.month}月${parts.day}日 ${timeStr}`
}

export interface TodoDuePickerProps {
  value: string
  contextDateKey: string
  onChange: (val: string) => void
}

export function TodoDuePicker({ value, contextDateKey, onChange }: TodoDuePickerProps) {
  const [open, setOpen] = useState(false)
  const [flipUp, setFlipUp] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const parsed = useMemo(() => parseLocalDateTimeParts(value), [value])
  const todayYmd = getTodayLocalDateKey()
  const initialParts = useMemo(
    () =>
      parseDateKeyParts(parsed.dateStr || contextDateKey || todayYmd) || {
        year: new Date().getFullYear(),
        month: new Date().getMonth() + 1,
        day: new Date().getDate()
      },
    [parsed.dateStr, contextDateKey, todayYmd]
  )

  const [viewYear, setViewYear] = useState(initialParts.year)
  const [viewMonth, setViewMonth] = useState(initialParts.month)
  const [selectedTime, setSelectedTime] = useState(parsed.timeStr || '23:59')

  useClickOutside(containerRef, () => setOpen(false), { enabled: open })

  useEffect(() => {
    if (!open) return
    const targetParts = parseDateKeyParts(parsed.dateStr || contextDateKey || todayYmd)
    if (targetParts) {
      setViewYear(targetParts.year)
      setViewMonth(targetParts.month)
    }
    setSelectedTime(parsed.timeStr || '23:59')

    const rect = triggerRef.current?.getBoundingClientRect()
    if (rect && typeof window !== 'undefined') {
      setFlipUp(window.innerHeight - rect.bottom < 340 && rect.top > 340)
    }
  }, [open, parsed.dateStr, parsed.timeStr, contextDateKey, todayYmd])

  const calendarCells = useMemo(
    () => buildMonthGridCells(viewYear, viewMonth, false),
    [viewYear, viewMonth]
  )

  const activeDateStr = parsed.dateStr

  const selectDate = (ymd: string, timeOverride?: string): void => {
    const t = timeOverride || selectedTime || '23:59'
    setSelectedTime(t)
    onChange(`${ymd}T${t}`)
  }

  const updateTime = (nextTime: string): void => {
    const valid = /^\d{2}:\d{2}$/.test(nextTime) ? nextTime : '23:59'
    setSelectedTime(valid)
    const targetDate = activeDateStr || contextDateKey || todayYmd
    onChange(`${targetDate}T${valid}`)
  }

  const stepMonth = (delta: number): void => {
    const shifted = shiftMonth(viewYear, viewMonth, delta)
    setViewYear(shifted.year)
    setViewMonth(shifted.month)
  }

  const quickDates = useMemo(() => {
    const now = new Date()
    const tonight = getTodayLocalDateKey(now.getTime())
    const tomorrow = getTodayLocalDateKey(now.getTime() + 86_400_000)
    const contextParts = parseDateKeyParts(contextDateKey)
    const items = [
      { label: '选中日 23:59', ymd: contextDateKey || tonight, time: '23:59' },
      { label: '今晚 23:59', ymd: tonight, time: '23:59' },
      { label: '明天 23:59', ymd: tomorrow, time: '23:59' }
    ]
    if (!contextParts || contextDateKey === tonight || contextDateKey === tomorrow) {
      return items.slice(1)
    }
    return items
  }, [contextDateKey])

  const displayLabel = formatDuePillLabel(value, contextDateKey)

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
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="调整截止日期与时间，也可设为无截止日期"
        className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-2xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
          value
            ? 'border-accent/30 bg-accent/8 text-accent hover:bg-accent/14'
            : 'border-bd bg-surface-1 text-text-3 hover:text-text-1 hover:border-bd-strong'
        }`}
      >
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
        <span className="tabular-nums">{displayLabel}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="选择待办时间"
          className={`absolute right-0 ${
            flipUp ? 'bottom-full mb-2' : 'top-full mt-2'
          } w-72 rounded-2xl border border-bd-strong bg-surface-1 p-3.5 shadow-2xl z-50 space-y-3`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1">
              {quickDates.map(q => (
                <button
                  key={`${q.label}-${q.ymd}`}
                  type="button"
                  onClick={() => {
                    selectDate(q.ymd, q.time)
                    setOpen(false)
                  }}
                  className="rounded-lg border border-bd bg-surface-2/70 px-2 py-1 text-3xs font-medium text-text-2 hover:border-accent/40 hover:text-accent cursor-pointer transition-colors"
                >
                  {q.label}
                </button>
              ))}
            </div>
            {value && (
              <button
                type="button"
                onClick={() => {
                  onChange('')
                  setOpen(false)
                }}
                className="rounded-lg px-2 py-1 text-3xs text-text-3 hover:bg-surface-2 hover:text-text-1 cursor-pointer shrink-0"
              >
                无日期
              </button>
            )}
          </div>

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
              {viewYear} 年 {viewMonth} 月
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

          <div className="grid grid-cols-7 gap-1 text-center">
            {CALENDAR_WEEKDAYS_MON_FIRST.map(w => (
              <div key={w} className="py-1 text-3xs font-medium text-text-4 select-none">
                {w}
              </div>
            ))}
            {calendarCells.map((cell, idx) => {
              if (!cell) return <div key={`empty-${idx}`} />
              const isSelected = cell.dateKey === activeDateStr
              const isToday = cell.dateKey === todayYmd
              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  onClick={() => selectDate(cell.dateKey)}
                  className={`flex h-8 w-full items-center justify-center rounded-lg text-xs tabular-nums transition-colors cursor-pointer ${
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
              className="rounded-lg bg-accent px-2.5 py-1 text-2xs font-semibold text-white hover:bg-accent/90 cursor-pointer"
            >
              确定
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
