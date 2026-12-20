import type React from 'react'
import { useEffect, useRef } from 'react'
import type { JournalMood } from '@shared/types'
import { JOURNAL_MOOD_META } from '@shared/planner-utils'
import {
  CALENDAR_WEEKDAYS_MON_FIRST,
  buildMonthGridCells,
  toLocalDateKey,
  type CalendarDot,
  type CalendarLegendItem
} from '../calendar-utils'

export interface CalendarJournalDayMeta {
  hasJournal: boolean
  mood?: JournalMood
}

/** 全站统一风格的玻璃分段切换器（与 ScheduleHeaderBar 一致，且 SSR 零警告） */
export function CalendarViewSegmented<T extends string>({
  options,
  value,
  onChange,
  className = ''
}: {
  options: Array<{ key: T; label: string }>
  value: T
  onChange: (key: T) => void
  className?: string
}) {
  return (
    <div
      role="group"
      className={`inline-flex items-center rounded-xl bg-surface-3 p-1 shadow-2xs select-none ${className}`}
    >
      {options.map(opt => {
        const active = opt.key === value
        return (
          <button
            key={opt.key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.key)}
            className={`rounded-lg px-3.5 py-1 text-xs font-medium transition-all cursor-pointer whitespace-nowrap ${
              active
                ? 'bg-surface-1 text-text-1 shadow-2xs font-semibold'
                : 'text-text-3 hover:text-text-1'
            }`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

/** 底部图例 + 月/年切换同排脚栏（与整体卡片风格对齐） */
export function CalendarLegendBar({
  items,
  rightSlot,
  className = ''
}: {
  items: CalendarLegendItem[]
  rightSlot?: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={`mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-bd pt-3.5 text-xs text-text-2 select-none ${className}`}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {items.map(item => (
          <span key={item.key} className="inline-flex items-center gap-1.5">
            <span className={`h-2 w-2 rounded-full ${item.colorClass}`} aria-hidden="true" />
            <span>{item.label}</span>
          </span>
        ))}
      </div>
      {rightSlot && <div className="shrink-0 ml-auto">{rightSlot}</div>}
    </div>
  )
}

/** 统一风格日历导航按钮组（今天 / 上一周期 / 下一周期） */
export function CalendarNavButtons({
  onGoToday,
  onPrev,
  onNext,
  prevLabel,
  nextLabel,
  todayLabel = '今天'
}: {
  onGoToday: () => void
  onPrev: () => void
  onNext: () => void
  prevLabel: string
  nextLabel: string
  todayLabel?: string
}) {
  const iconBtnCls =
    'inline-flex h-8 w-8 items-center justify-center rounded-xl border border-bd bg-surface-1 text-text-2 hover:bg-surface-2 hover:text-text-1 hover:border-bd-strong transition-colors cursor-pointer shadow-2xs'
  return (
    <div className="inline-flex items-center gap-1.5 select-none">
      <button
        type="button"
        onClick={onGoToday}
        className="inline-flex h-8 items-center justify-center rounded-xl border border-bd bg-surface-1 px-3 text-xs font-medium text-text-2 hover:bg-surface-2 hover:text-text-1 hover:border-bd-strong transition-colors cursor-pointer shadow-2xs"
        title="回到今天"
      >
        {todayLabel}
      </button>
      <button type="button" onClick={onPrev} className={iconBtnCls} title={prevLabel} aria-label={prevLabel}>
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M15 18l-6-6 6-6" />
        </svg>
      </button>
      <button type="button" onClick={onNext} className={iconBtnCls} title={nextLabel} aria-label={nextLabel}>
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 18l6-6-6-6" />
        </svg>
      </button>
    </div>
  )
}

function CalendarDotsRow({ dots, size = 'md' }: { dots: CalendarDot[]; size?: 'sm' | 'md' }) {
  const dotCls = size === 'sm' ? 'h-1.5 w-1.5' : 'h-2 w-2'
  return (
    <span className={`flex items-center justify-center ${size === 'sm' ? 'h-2 gap-0.5' : 'h-3 gap-1'}`} aria-hidden="true">
      {dots.slice(0, 6).map(dot => (
        <span key={dot.key} className={`${dotCls} rounded-full ${dot.colorClass}`} />
      ))}
    </span>
  )
}

/** 紧凑两道短横线骨架图标（借鉴 memos DayMark），表示当天有纯文字日记随记 */
function JournalLinesMark() {
  return (
    <span className="inline-flex flex-col items-end gap-0.5 opacity-80" aria-hidden="true">
      <span className="h-[2px] w-3 rounded-full bg-cyan-500" />
      <span className="h-[2px] w-2 rounded-full bg-cyan-500/75" />
    </span>
  )
}

export interface MonthCalendarCardProps {
  year: number
  month: number
  selectedDate: string
  todayDate: string
  onSelectDate: (dateKey: string) => void
  onPrevMonth: () => void
  onNextMonth: () => void
  onGoToday: () => void
  getDayDots: (dateKey: string) => CalendarDot[]
  getDayJournalMeta?: (dateKey: string) => CalendarJournalDayMeta | undefined
  isDayHighlighted?: (dateKey: string) => boolean
  headerBadge?: string
  legendItems: CalendarLegendItem[]
  bottomSwitchSlot?: React.ReactNode
  className?: string
}

/** 统一全站等宽高正方形纯圆点月日历卡片（aspect-square 比例协调，格角展示心情/随记微标与柔和底色提示） */
export function MonthCalendarCard({
  year,
  month,
  selectedDate,
  todayDate,
  onSelectDate,
  onPrevMonth,
  onNextMonth,
  onGoToday,
  getDayDots,
  getDayJournalMeta,
  isDayHighlighted,
  headerBadge,
  legendItems,
  bottomSwitchSlot,
  className = ''
}: MonthCalendarCardProps) {
  const cells = buildMonthGridCells(year, month, true)

  return (
    <section
      aria-label={`${year}年${month}月日历`}
      className={`rounded-2xl border border-bd bg-surface-1 p-5 shadow-2xs ${className}`}
    >
      {/* 卡片顶栏 */}
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <h3 className="text-lg font-bold tracking-tight text-text-1 whitespace-nowrap">
            {year}年 {month}月
          </h3>
          {headerBadge && (
            <span className="truncate rounded-lg bg-surface-2 px-2.5 py-0.5 text-xs font-medium text-text-2">
              {headerBadge}
            </span>
          )}
        </div>

        <CalendarNavButtons
          onGoToday={onGoToday}
          onPrev={onPrevMonth}
          onNext={onNextMonth}
          prevLabel="上一月"
          nextLabel="下一月"
        />
      </div>

      {/* 周一至周日表头 */}
      <div className="mb-2 grid grid-cols-7 gap-2 text-center select-none">
        {CALENDAR_WEEKDAYS_MON_FIRST.map(day => (
          <div key={day} className="py-1 text-xs font-semibold text-text-3">
            {day}
          </div>
        ))}
      </div>

      {/* 等宽高正方形日历格（aspect-square 与宽度持平，绝不拉高空洞） */}
      <div className="grid grid-cols-7 grid-rows-6 gap-2">
        {cells.map((cell, idx) => {
          if (!cell) {
            return <div key={`blank-${idx}`} aria-hidden="true" className="aspect-square min-h-[64px]" />
          }
          const isToday = cell.dateKey === todayDate
          const isSelected = cell.dateKey === selectedDate
          const dots = getDayDots(cell.dateKey)
          const journalMeta = getDayJournalMeta?.(cell.dateKey)
          const hasJournal = Boolean(journalMeta?.hasJournal)
          const moodMeta = journalMeta?.mood ? JOURNAL_MOOD_META[journalMeta.mood] : undefined
          const highlighted = isDayHighlighted ? isDayHighlighted(cell.dateKey) : dots.length > 0 || hasJournal
          const dotSummary = dots.map(d => d.label).join(' · ')
          const ariaLabel = dotSummary ? `${year}年${month}月${cell.day}日：${dotSummary}` : `${year}年${month}月${cell.day}日`

          return (
            <button
              key={cell.dateKey}
              type="button"
              onClick={() => onSelectDate(cell.dateKey)}
              aria-pressed={isSelected}
              aria-current={isToday ? 'date' : undefined}
              aria-label={ariaLabel}
              title={ariaLabel}
              className={`group relative flex aspect-square min-h-[64px] w-full flex-col items-center justify-between rounded-xl border p-2 transition-all cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${
                isSelected && isToday
                  ? 'border-accent bg-accent/15 text-accent shadow-2xs'
                  : isSelected
                    ? 'border-accent bg-accent/10 text-accent shadow-2xs'
                    : isToday
                      ? 'border-accent bg-accent/5 text-accent hover:bg-accent/10'
                      : hasJournal
                        ? 'border-cyan-500/30 bg-cyan-500/5 text-text-1 hover:bg-cyan-500/10 hover:border-cyan-500/45'
                        : 'border-bd bg-surface-1 text-text-1 hover:bg-surface-2 hover:border-bd-strong'
              } ${!highlighted && isDayHighlighted ? 'opacity-40' : ''}`}
            >
              <div className="flex w-full items-start justify-between gap-1">
                <span
                  className={`text-sm sm:text-base tabular-nums leading-none ${
                    isToday || isSelected ? 'font-bold' : 'font-semibold'
                  }`}
                >
                  {cell.day}
                </span>

                <div className="flex items-center gap-1 shrink-0">
                  {moodMeta ? (
                    <span className="text-xs leading-none" title={`今日心情：${moodMeta.label}`}>
                      {moodMeta.emoji}
                    </span>
                  ) : hasJournal ? (
                    <JournalLinesMark />
                  ) : null}
                  {isToday && (
                    <span className="rounded bg-accent px-1 py-0.5 text-[10px] font-bold leading-none text-white">
                      今
                    </span>
                  )}
                </div>
              </div>

              <CalendarDotsRow dots={dots} size="md" />
            </button>
          )
        })}
      </div>

      <CalendarLegendBar items={legendItems} rightSlot={bottomSwitchSlot} />
    </section>
  )
}

export interface YearCalendarGridProps {
  year: number
  selectedDate: string
  todayDate: string
  onSelectDate: (dateKey: string) => void
  onSelectMonth: (year: number, month: number) => void
  onPrevYear: () => void
  onNextYear: () => void
  onGoToday: () => void
  getDayDots: (dateKey: string) => CalendarDot[]
  legendItems: CalendarLegendItem[]
  bottomSwitchSlot?: React.ReactNode
  activeMonthToScroll?: number | null
  headerStatusText?: string
  className?: string
}

/** 3 列 × 4 行紧凑年日历卡片（支持跨月/跨年历史数据加载状态提示与底部月/年切换） */
export function YearCalendarGrid({
  year,
  selectedDate,
  todayDate,
  onSelectDate,
  onSelectMonth,
  onPrevYear,
  onNextYear,
  onGoToday,
  getDayDots,
  legendItems,
  bottomSwitchSlot,
  activeMonthToScroll,
  headerStatusText,
  className = ''
}: YearCalendarGridProps) {
  const months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
  const currentYmPrefix = todayDate.slice(0, 7)
  const monthRefs = useRef<Record<number, HTMLDivElement | null>>({})

  useEffect(() => {
    if (!activeMonthToScroll || typeof HTMLElement === 'undefined') return
    const target = monthRefs.current[activeMonthToScroll]
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [activeMonthToScroll, year])

  return (
    <section
      aria-label={`${year}年日历`}
      className={`rounded-2xl border border-bd bg-surface-1 p-5 shadow-2xs ${className}`}
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h3 className="text-lg font-bold tracking-tight text-text-1">{year}年</h3>
          {headerStatusText && (
            <span className="rounded-lg bg-surface-2 px-2.5 py-0.5 text-xs text-text-2">
              {headerStatusText}
            </span>
          )}
        </div>
        <CalendarNavButtons
          onGoToday={onGoToday}
          onPrev={onPrevYear}
          onNext={onNextYear}
          prevLabel="上一年"
          nextLabel="下一年"
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {months.map(month => {
          const cells = buildMonthGridCells(year, month, true)
          const monthPrefix = toLocalDateKey(year, month, 1).slice(0, 7)
          const isCurrentMonth = monthPrefix === currentYmPrefix

          return (
            <div
              key={`${year}-${month}`}
              ref={el => {
                monthRefs.current[month] = el
              }}
              className={`rounded-xl border p-3 transition-colors ${
                isCurrentMonth
                  ? 'border-accent bg-accent/5'
                  : 'border-bd bg-base hover:border-bd-strong'
              }`}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onSelectMonth(year, month)}
                  className="group inline-flex items-center gap-1 text-sm font-bold text-text-1 hover:text-accent transition-colors cursor-pointer"
                  title={`切换到 ${year}年${month}月 月日历`}
                >
                  <span>{month}月</span>
                  <span className="text-xs text-text-3 opacity-0 group-hover:opacity-100 transition-opacity">
                    ›
                  </span>
                </button>
                {isCurrentMonth && (
                  <span className="rounded bg-accent/12 px-1.5 py-0.5 text-[11px] font-semibold text-accent">
                    本月
                  </span>
                )}
              </div>

              <div className="mb-1 grid grid-cols-7 text-center text-[11px] font-medium text-text-4 select-none">
                {CALENDAR_WEEKDAYS_MON_FIRST.map(w => (
                  <span key={w} className="py-0.5">
                    {w}
                  </span>
                ))}
              </div>

              <div className="grid grid-cols-7 grid-rows-6 gap-0.5">
                {cells.map((cell, idx) => {
                  if (!cell) {
                    return <div key={`m${month}-blank-${idx}`} aria-hidden="true" className="h-8.5" />
                  }
                  const isToday = cell.dateKey === todayDate
                  const isSelected = cell.dateKey === selectedDate
                  const dots = getDayDots(cell.dateKey)
                  const summary = dots.map(d => d.label).join(' · ')
                  const ariaLabel = summary
                    ? `${year}年${month}月${cell.day}日：${summary}`
                    : `${year}年${month}月${cell.day}日`

                  return (
                    <button
                      key={cell.dateKey}
                      type="button"
                      onClick={() => onSelectDate(cell.dateKey)}
                      aria-pressed={isSelected}
                      aria-current={isToday ? 'date' : undefined}
                      aria-label={ariaLabel}
                      title={ariaLabel}
                      className={`flex h-8.5 w-full flex-col items-center justify-center gap-0.5 rounded-lg text-xs tabular-nums transition-colors cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${
                        isSelected && isToday
                          ? 'bg-accent text-white font-bold shadow-2xs'
                          : isSelected
                            ? 'bg-accent/15 border border-accent text-accent font-bold'
                            : isToday
                              ? 'border border-accent text-accent font-bold hover:bg-accent/10'
                              : 'text-text-1 font-medium hover:bg-surface-2'
                      }`}
                    >
                      <span className="leading-none">{cell.day}</span>
                      <CalendarDotsRow dots={dots} size="sm" />
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>

      <CalendarLegendBar items={legendItems} rightSlot={bottomSwitchSlot} />
    </section>
  )
}
