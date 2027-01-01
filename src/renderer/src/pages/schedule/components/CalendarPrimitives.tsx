import type React from 'react'
import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JournalMood } from '@shared/types'
import { JOURNAL_MOOD_META } from '@shared/planner-utils'
import {
  CALENDAR_WEEKDAYS_MON_FIRST,
  buildMonthGridCells,
  shiftMonth,
  toLocalDateKey,
  type CalendarDot,
  type CalendarEventChip,
  type CalendarLegendItem
} from '../calendar-utils'
import { getCalendarDaySubLabel, type CalendarDaySubLabel } from '../lunar-utils'
import { SJTU_CALENDAR_MONTHS, resolveCalendarMonthArtwork } from '../calendar-artwork'

export interface CalendarJournalDayMeta {
  hasJournal: boolean
  mood?: JournalMood
}

export interface CalendarDayChipsResult {
  chips: CalendarEventChip[]
  overflowCount: number
  totalCount: number
}

export type ScheduleGranularity = 'week' | 'month' | 'year' | 'semester'

export const VISIBLE_WEEK_ROWS = 6
export const WEEK_ROW_HEIGHT_PX = 76
export const WEEK_BUFFER_ROWS = 10

const MONDAY_EPOCH_UTC_MS = Date.UTC(1970, 0, 5) // 1970-01-05 is Monday
const MS_PER_DAY = 86_400_000
const MS_PER_WEEK = 7 * MS_PER_DAY

export interface ContinuousCalendarDay {
  year: number
  month: number
  day: number
  dateKey: string
}

const weekRowCache = new Map<number, ContinuousCalendarDay[]>()

/** 计算任意公历日期所在的连续周一基准周序号（UTC 精确整数，跨年与夏令时零偏移） */
export function getMondayWeekIndex(year: number, month: number, day: number): number {
  const utcMs = Date.UTC(year, month - 1, day)
  return Math.floor((utcMs - MONDAY_EPOCH_UTC_MS) / MS_PER_WEEK)
}

/** 获取指定月份第 1 天所在的周序号（跨月共享周自然衔接，绝无重复周行） */
export function getMonthStartWeekIndex(year: number, month: number): number {
  return getMondayWeekIndex(year, month, 1)
}

/** 生成指定连续周序号对应的周一至周日 7 天数组（带模块级缓存） */
export function buildWeekRowDays(weekIndex: number): ContinuousCalendarDay[] {
  const cached = weekRowCache.get(weekIndex)
  if (cached) return cached
  const startMs = MONDAY_EPOCH_UTC_MS + weekIndex * MS_PER_WEEK
  const days: ContinuousCalendarDay[] = []
  for (let i = 0; i < 7; i++) {
    const dt = new Date(startMs + i * MS_PER_DAY)
    const y = dt.getUTCFullYear()
    const m = dt.getUTCMonth() + 1
    const d = dt.getUTCDate()
    days.push({
      year: y,
      month: m,
      day: d,
      dateKey: toLocalDateKey(y, m, d)
    })
  }
  if (weekRowCache.size > 600) {
    weekRowCache.clear()
  }
  weekRowCache.set(weekIndex, days)
  return days
}

/**
 * 单格滚轮翻月触发判定：
 * - Windows 实体鼠标滚轮轻滚 1 格（典型 deltaY = ±100，阈值 24）立即触发完整 1 个月平滑切换；
 * - 同向 300ms 冷却吸收触控板惯性余波，反向 120ms 快速响应掉头，连滚 2 下可自然顺延。
 */
export function decideWheelMonthStep(params: {
  accumDeltaY: number
  elapsedSinceLastStepMs: number
  lastDirection: -1 | 0 | 1
  incomingDirection: -1 | 1
}): { step: -1 | 0 | 1; nextAccum: number } {
  const cooldownMs =
    params.lastDirection !== 0 && params.lastDirection !== params.incomingDirection ? 120 : 300
  if (params.elapsedSinceLastStepMs < cooldownMs) {
    return { step: 0, nextAccum: 0 }
  }
  if (Math.abs(params.accumDeltaY) < 24) {
    return { step: 0, nextAccum: params.accumDeltaY }
  }
  return {
    step: params.accumDeltaY > 0 ? 1 : -1,
    nextAccum: 0
  }
}

let preloadedAllMonthArtworks = false
function preloadAllMonthArtworks(): void {
  if (preloadedAllMonthArtworks || typeof Image === 'undefined') return
  preloadedAllMonthArtworks = true
  for (const item of SJTU_CALENDAR_MONTHS) {
    const img = new Image()
    img.decoding = 'async'
    img.src = item.defaultSrc
  }
}

const SCHEDULE_GRANULARITY_OPTIONS: Array<{ key: ScheduleGranularity; label: string }> = [
  { key: 'week', label: '周' },
  { key: 'month', label: '月' },
  { key: 'year', label: '年' },
  { key: 'semester', label: '学期' }
]

/** 日程统一时间粒度分段控制器（周 | 月 | 年 | 学期），全站单一入口 */
export function ScheduleGranularityControl({
  value,
  onChange,
  variant = 'plain',
  className = ''
}: {
  value: ScheduleGranularity
  onChange: (next: ScheduleGranularity) => void
  variant?: 'plain' | 'glass'
  className?: string
}) {
  return (
    <CalendarViewSegmented
      options={SCHEDULE_GRANULARITY_OPTIONS}
      value={value}
      onChange={onChange}
      variant={variant}
      className={className}
    />
  )
}

/** 统一风格分段切换器（支持常规底色与毛玻璃态，供周/月/年/学期粒度切换共用） */
export function CalendarViewSegmented<T extends string>({
  options,
  value,
  onChange,
  variant = 'plain',
  className = ''
}: {
  options: Array<{ key: T; label: string }>
  value: T
  onChange: (key: T) => void
  variant?: 'plain' | 'glass'
  className?: string
}) {
  const isGlass = variant === 'glass'
  return (
    <div
      role="group"
      aria-label="视图粒度切换"
      className={`inline-flex items-center rounded-xl p-0.5 select-none ${
        isGlass ? 'cal-canopy-pill' : 'bg-surface-3 p-1 shadow-2xs'
      } ${className}`}
    >
      {options.map(opt => {
        const active = opt.key === value
        return (
          <button
            key={opt.key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.key)}
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-all cursor-pointer whitespace-nowrap ${
              active
                ? 'bg-surface-1 text-text-1 shadow-2xs font-semibold'
                : 'text-text-2 hover:text-text-1'
            }`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

/** 底部图例栏（支持零模糊清晰底胶囊与右下角对齐，适配细线月历底栏与年历底栏） */
export function CalendarLegendBar({
  items,
  leftSlot,
  rightSlot,
  frosted = false,
  align = 'left',
  className = ''
}: {
  items: CalendarLegendItem[]
  leftSlot?: React.ReactNode
  rightSlot?: React.ReactNode
  frosted?: boolean
  align?: 'left' | 'right'
  className?: string
}) {
  if (frosted) {
    const pill = (
      <div
        className={`cal-legend-pill inline-flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-1 text-xs font-medium text-text-1 shadow-2xs ${
          align === 'right' ? 'ml-auto' : ''
        }`}
      >
        {items.map(item => (
          <span key={item.key} className="inline-flex items-center gap-1.5">
            <span className={`h-2 w-2 rounded-full ${item.colorClass}`} aria-hidden="true" />
            <span>{item.label}</span>
          </span>
        ))}
      </div>
    )
    return (
      <div className={`flex flex-wrap items-center justify-between gap-2.5 select-none ${className}`}>
        {leftSlot && <div className="shrink-0">{leftSlot}</div>}
        {pill}
        {rightSlot && <div className="shrink-0">{rightSlot}</div>}
      </div>
    )
  }

  return (
    <div
      className={`mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-bd pt-3.5 text-xs text-text-2 select-none ${className}`}
    >
      {leftSlot && <div className="shrink-0">{leftSlot}</div>}
      <div
        className={`flex flex-wrap items-center gap-x-4 gap-y-1.5 ${
          align === 'right' ? 'ml-auto' : ''
        }`}
      >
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

/** 统一风格日历导航按钮组（今天 / 上一周期 / 下一周期，支持水平 ‹ › 与垂直 ↑ ↓ 方向） */
export function CalendarNavButtons({
  onGoToday,
  onPrev,
  onNext,
  prevLabel,
  nextLabel,
  todayLabel = '今天',
  variant = 'plain',
  orientation = 'horizontal'
}: {
  onGoToday: () => void
  onPrev: () => void
  onNext: () => void
  prevLabel: string
  nextLabel: string
  todayLabel?: string
  variant?: 'plain' | 'glass'
  orientation?: 'horizontal' | 'vertical'
}) {
  const isGlass = variant === 'glass'
  const isVertical = orientation === 'vertical'
  const iconBtnCls = isGlass
    ? 'inline-flex h-7 w-7 items-center justify-center rounded-lg text-text-1/90 hover:bg-surface-2/80 hover:text-text-1 transition-colors cursor-pointer'
    : 'inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-2 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer'

  const content = (
    <>
      <button
        type="button"
        onClick={onGoToday}
        className={
          isGlass
            ? 'inline-flex h-7 items-center justify-center rounded-lg px-2 text-xs font-medium text-text-1 hover:bg-surface-2/80 transition-colors cursor-pointer'
            : 'inline-flex h-8 items-center justify-center rounded-lg px-2.5 text-xs font-medium text-text-2 hover:bg-surface-2 hover:text-text-1 transition-colors cursor-pointer'
        }
        title="回到今天"
      >
        {todayLabel}
      </button>
      <button type="button" onClick={onPrev} className={iconBtnCls} title={prevLabel} aria-label={prevLabel}>
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={isVertical ? 'M18 15l-6-6-6 6' : 'M15 18l-6-6 6-6'} />
        </svg>
      </button>
      <button type="button" onClick={onNext} className={iconBtnCls} title={nextLabel} aria-label={nextLabel}>
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={isVertical ? 'M6 9l6 6 6-6' : 'M9 18l6-6-6-6'} />
        </svg>
      </button>
    </>
  )

  if (isGlass) {
    return (
      <div className="cal-canopy-pill inline-flex items-center gap-0.5 rounded-xl p-0.5 select-none">
        {content}
      </div>
    )
  }

  return <div className="inline-flex items-center gap-1 select-none">{content}</div>
}

function CalendarDotsRow({
  dots,
  size = 'md',
  className = ''
}: {
  dots: CalendarDot[]
  size?: 'sm' | 'md'
  className?: string
}) {
  const dotCls = size === 'sm' ? 'h-1.5 w-1.5' : 'h-2 w-2'
  return (
    <span
      className={`flex items-center justify-center ${size === 'sm' ? 'h-2 gap-0.5' : 'h-2.5 gap-1'} ${className}`}
      aria-hidden="true"
    >
      {dots.slice(0, 6).map(dot => (
        <span key={dot.key} className={`${dotCls} rounded-full ${dot.colorClass}`} />
      ))}
    </span>
  )
}

/** 紧凑两道短横线骨架图标，表示当天有纯文字日记随记 */
function JournalLinesMark() {
  return (
    <span className="inline-flex flex-col items-end gap-0.5 opacity-85" aria-hidden="true">
      <span className="h-[2px] w-2.5 rounded-full bg-cyan-500" />
      <span className="h-[2px] w-1.5 rounded-full bg-cyan-500/75" />
    </span>
  )
}

function getChipStyleClass(chip: CalendarEventChip): string {
  if (chip.completed) return 'cal-chip-done line-through'
  switch (chip.kind) {
    case 'exam':
      return 'cal-chip-exam font-semibold'
    case 'assignment':
      return 'cal-chip-assignment font-medium'
    case 'manual':
      return 'cal-chip-manual font-medium'
    case 'activity':
      return 'cal-chip-activity font-medium'
    case 'course':
    default:
      return 'cal-chip-course font-medium'
  }
}

function getLunarSubLabelStyle(
  sub: CalendarDaySubLabel,
  isSelected: boolean,
  isOutside: boolean
): { className: string; style?: React.CSSProperties } {
  if (isOutside) {
    return {
      className: 'font-normal opacity-80',
      style: { color: 'var(--cal-cell-outside-text)' }
    }
  }
  if (isSelected || sub.kind === 'festival') {
    return { className: 'text-accent font-semibold' }
  }
  if (sub.kind === 'solarTerm' || sub.kind === 'lunarMonth') {
    return {
      className: 'font-medium',
      style: { color: 'var(--cal-lunar-text)' }
    }
  }
  return {
    className: 'font-normal',
    style: { color: 'var(--cal-lunar-muted)' }
  }
}

export interface MonthCalendarCardProps {
  year: number
  month: number
  selectedDate: string
  todayDate: string
  onSelectDate: (dateKey: string) => void
  onPrevMonth: () => void
  onNextMonth: () => void
  onShiftMonth?: (delta: number) => void
  onGoToday: () => void
  getDayDots: (dateKey: string) => CalendarDot[]
  getDayChips?: (dateKey: string) => CalendarDayChipsResult | undefined
  getDayJournalMeta?: (dateKey: string) => CalendarJournalDayMeta | undefined
  isDayHighlighted?: (dateKey: string) => boolean
  headerBadge?: string
  legendItems: CalendarLegendItem[]
  onOpenArtworkModal?: (month: number) => void
  className?: string
}

interface CalendarWeekRowProps {
  weekIndex: number
  baseWeekIndex: number
  activeYmKey: string
  isVisibleRow: boolean
  selectedDate: string
  todayDate: string
  onSelectDate: (dateKey: string) => void
  getDayDots: (dateKey: string) => CalendarDot[]
  getDayChips?: (dateKey: string) => CalendarDayChipsResult | undefined
  getDayJournalMeta?: (dateKey: string) => CalendarJournalDayMeta | undefined
  isDayHighlighted?: (dateKey: string) => boolean
}

/**
 * 连续周行长卷中的单周行（周一至周日 7 格，固定 76px 等高，Memo 隔离零冗余重绘）：
 * - 上月末与下月初自然共享同一周行，翻月时该行无变形从底行一路滑到顶行；
 * - 单元格随当前焦点月平滑切换明暗态（transition-colors），下月日期自然由浅变深。
 */
const CalendarWeekRow = memo(function CalendarWeekRow({
  weekIndex,
  baseWeekIndex,
  activeYmKey,
  isVisibleRow,
  selectedDate,
  todayDate,
  onSelectDate,
  getDayDots,
  getDayChips,
  getDayJournalMeta,
  isDayHighlighted
}: CalendarWeekRowProps) {
  const days = buildWeekRowDays(weekIndex)
  const topOffsetPx = (weekIndex - baseWeekIndex) * WEEK_ROW_HEIGHT_PX

  return (
    <div
      aria-hidden={isVisibleRow ? undefined : true}
      className="cal-week-row absolute inset-x-0 top-0 grid grid-cols-7"
      style={{
        height: `${WEEK_ROW_HEIGHT_PX}px`,
        transform: `translate3d(0, ${topOffsetPx}px, 0)`
      }}
    >
      {days.map((cell, colIdx) => {
        const isLastCol = colIdx === 6
        const dividerCls = `${isLastCol ? '' : 'border-r'} border-b`
        const cellYmKey = `${cell.year}-${cell.month}`
        const isOutside = !activeYmKey || cellYmKey !== activeYmKey
        const isToday = cell.dateKey === todayDate
        const isSelected = Boolean(selectedDate) && cell.dateKey === selectedDate
        const dots = getDayDots(cell.dateKey)
        const chipInfo = getDayChips?.(cell.dateKey)
        const journalMeta = getDayJournalMeta?.(cell.dateKey)
        const hasJournal = Boolean(journalMeta?.hasJournal)
        const moodMeta = journalMeta?.mood ? JOURNAL_MOOD_META[journalMeta.mood] : undefined
        const highlighted = isDayHighlighted
          ? isDayHighlighted(cell.dateKey)
          : dots.length > 0 || hasJournal
        const subLabel = getCalendarDaySubLabel(cell.year, cell.month, cell.day)
        const lunarStyle = subLabel
          ? getLunarSubLabelStyle(subLabel, isSelected, isOutside)
          : null

        const dotSummary = dots.map(d => d.label).join(' · ')
        const ariaParts = [`${cell.year}年${cell.month}月${cell.day}日`]
        if (subLabel) ariaParts.push(subLabel.text)
        if (dotSummary) ariaParts.push(dotSummary)
        const ariaLabel = ariaParts.join(' · ')

        const cellSurfaceCls = isSelected
          ? 'cal-hairline-cell-selected text-text-1'
          : isOutside
            ? 'cal-hairline-cell-outside'
            : 'cal-hairline-cell text-text-1'

        const innerContent = (
          <>
            <div className="flex w-full items-center justify-between gap-1">
              <div className="flex items-center gap-1 min-w-0">
                <span
                  className={
                    isToday
                      ? 'inline-flex h-5.5 min-w-5.5 items-center justify-center rounded-full bg-accent px-1 text-xs font-bold leading-none text-white tabular-nums shadow-2xs'
                      : `text-sm tabular-nums leading-none transition-colors duration-300 ${
                          isSelected
                            ? 'font-bold text-accent'
                            : isOutside
                              ? 'font-medium'
                              : 'font-semibold text-text-1'
                        }`
                  }
                >
                  {cell.day}
                </span>
                {subLabel && lunarStyle && (
                  <span
                    className={`truncate text-[10px] leading-none transition-colors duration-300 ${lunarStyle.className}`}
                    style={lunarStyle.style}
                  >
                    {subLabel.text}
                  </span>
                )}
              </div>

              {(moodMeta || hasJournal) && (
                <div className="flex items-center shrink-0">
                  {moodMeta ? (
                    <span className="text-[11px] leading-none" title={`今日心情：${moodMeta.label}`}>
                      {moodMeta.emoji}
                    </span>
                  ) : (
                    <JournalLinesMark />
                  )}
                </div>
              )}
            </div>

            {!isOutside && chipInfo && chipInfo.chips.length > 0 ? (
              <>
                <div className="cal-cell-chips w-full flex-col gap-0.5 mt-0.5 min-w-0">
                  {chipInfo.chips.map(chip => (
                    <span
                      key={chip.id}
                      className={`block w-full truncate rounded-[5px] pl-1.5 pr-1 py-[1.5px] text-left text-[10px] leading-[1.3] ${getChipStyleClass(
                        chip
                      )}`}
                    >
                      {chip.label}
                    </span>
                  ))}
                  {chipInfo.overflowCount > 0 && (
                    <span
                      className="block text-left px-1 text-[9px] font-semibold leading-tight tabular-nums"
                      style={{ color: 'var(--cal-lunar-text)' }}
                    >
                      +{chipInfo.overflowCount}
                    </span>
                  )}
                </div>
                <CalendarDotsRow dots={dots} size="md" className="cal-cell-dots" />
              </>
            ) : (
              <CalendarDotsRow dots={dots} size="md" className={isOutside ? 'opacity-55' : ''} />
            )}
          </>
        )

        if (!isVisibleRow) {
          return (
            <div
              key={cell.dateKey}
              className={`relative flex h-full min-h-0 w-full flex-col justify-between p-1.5 sm:p-2 transition-colors duration-300 select-none ${dividerCls} ${cellSurfaceCls} ${
                !highlighted && isDayHighlighted ? 'opacity-40' : ''
              }`}
            >
              {innerContent}
            </div>
          )
        }

        return (
          <button
            key={cell.dateKey}
            type="button"
            onClick={() => onSelectDate(cell.dateKey)}
            aria-pressed={isSelected}
            aria-current={isToday ? 'date' : undefined}
            aria-label={ariaLabel}
            title={ariaLabel}
            className={`group relative flex h-full min-h-0 w-full flex-col justify-between p-1.5 sm:p-2 transition-colors duration-300 cursor-pointer select-none focus:outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70 ${dividerCls} ${cellSurfaceCls} ${
              !highlighted && isDayHighlighted ? 'opacity-40' : ''
            }`}
          >
            {innerContent}
          </button>
        )
      })}
    </div>
  )
})

interface OutgoingHeaderSnapshot {
  seq: number
  direction: 'next' | 'prev'
  year: number
  month: number
  monthPadded: string
  englishName: string
  shortPoem: string
  src: string
  canopyPosition: string
}

/**
 * 统一全站「连续周行长卷」月日历卡片（Apple Calendar × Windows 11 日历 × 12 段宣纸溶图）：
 * - 顶部 12 段缓动 `mask-image` 宣纸画卷原地柔和交叉淡换，月标与行楷题词自然抹除淡出再淡入落笔；
 * - 星期栏（一～日）、右上控件与底部图例纹丝不动；
 * - 中间日期区为固定 6 行等高（6 × 76px）连续周行长卷，跨月共享周无缝相连；
 * - 鼠标滚轮轻拨 1 格即以纯 GPU `translate3d`（560ms 先加速后缓停）完整滑过整月，连滚无缝顺延且零卡顿。
 */
export const MonthCalendarCard = memo(function MonthCalendarCard({
  year,
  month,
  selectedDate,
  todayDate,
  onSelectDate,
  onPrevMonth,
  onNextMonth,
  onShiftMonth,
  onGoToday,
  getDayDots,
  getDayChips,
  getDayJournalMeta,
  isDayHighlighted,
  headerBadge,
  legendItems,
  onOpenArtworkModal,
  className = ''
}: MonthCalendarCardProps) {
  const [displayYm, setDisplayYm] = useState(() => ({ year, month }))
  const [baseWeekIndex, setBaseWeekIndex] = useState(() => getMonthStartWeekIndex(year, month))
  const [instantJump, setInstantJump] = useState(false)
  const [flipSeq, setFlipSeq] = useState(0)
  const [flipDirection, setFlipDirection] = useState<'none' | 'next' | 'prev'>('none')
  const [outgoing, setOutgoing] = useState<OutgoingHeaderSnapshot | null>(null)

  const cardRef = useRef<HTMLElement>(null)
  const displayYmRef = useRef(displayYm)
  displayYmRef.current = displayYm
  const lastPropYmRef = useRef({ year, month })
  const seqRef = useRef(0)
  const pendingParentDeltaRef = useRef(0)
  const parentSyncTimerRef = useRef<number | null>(null)
  const wheelAccumRef = useRef(0)
  const lastWheelRawAtRef = useRef(0)
  const lastWheelStepAtRef = useRef(0)
  const lastWheelDirRef = useRef<-1 | 0 | 1>(0)

  const onSelectDateRef = useRef(onSelectDate)
  const onPrevMonthRef = useRef(onPrevMonth)
  const onNextMonthRef = useRef(onNextMonth)
  const onShiftMonthRef = useRef(onShiftMonth)
  onSelectDateRef.current = onSelectDate
  onPrevMonthRef.current = onPrevMonth
  onNextMonthRef.current = onNextMonth
  onShiftMonthRef.current = onShiftMonth

  // 预解码全部 12 张离线月度 WebP 画卷，确保任意月份交叉淡入零解码卡顿
  useEffect(() => {
    preloadAllMonthArtworks()
  }, [])

  const flushParentDelta = useCallback(() => {
    if (parentSyncTimerRef.current !== null) {
      window.clearTimeout(parentSyncTimerRef.current)
      parentSyncTimerRef.current = null
    }
    const delta = pendingParentDeltaRef.current
    if (delta === 0) return
    pendingParentDeltaRef.current = 0
    lastPropYmRef.current = displayYmRef.current
    startTransition(() => {
      if (onShiftMonthRef.current) {
        onShiftMonthRef.current(delta)
        return
      }
      const stepFn = delta > 0 ? onNextMonthRef.current : onPrevMonthRef.current
      for (let i = 0; i < Math.abs(delta); i++) {
        stepFn()
      }
    })
  }, [])

  const transitionToMonth = useCallback(
    (nextYear: number, nextMonth: number, emitToParent: boolean) => {
      const prev = displayYmRef.current
      if (prev.year === nextYear && prev.month === nextMonth) return

      const prevStartWeek = getMonthStartWeekIndex(prev.year, prev.month)
      const nextStartWeek = getMonthStartWeekIndex(nextYear, nextMonth)
      const direction: 'next' | 'prev' =
        nextYear * 12 + nextMonth >= prev.year * 12 + prev.month ? 'next' : 'prev'
      const isFarJump = Math.abs(nextStartWeek - prevStartWeek) > 18

      const prevArt = resolveCalendarMonthArtwork(prev.month)
      const nextSeq = ++seqRef.current

      displayYmRef.current = { year: nextYear, month: nextMonth }
      setDisplayYm({ year: nextYear, month: nextMonth })
      setFlipDirection(direction)
      setFlipSeq(nextSeq)
      setOutgoing({
        seq: nextSeq,
        direction,
        year: prev.year,
        month: prev.month,
        monthPadded: prevArt.monthPadded,
        englishName: prevArt.englishName,
        shortPoem: prevArt.shortPoem,
        src: prevArt.src,
        canopyPosition: prevArt.canopyPosition
      })

      if (isFarJump) {
        setInstantJump(true)
        setBaseWeekIndex(nextStartWeek)
      } else {
        setInstantJump(false)
      }

      if (emitToParent) {
        const monthStep = (nextYear - prev.year) * 12 + (nextMonth - prev.month)
        pendingParentDeltaRef.current += monthStep
        if (parentSyncTimerRef.current !== null) {
          window.clearTimeout(parentSyncTimerRef.current)
        }
        // 等 560ms GPU 平移完全落稳后再异步同步外部状态，滚动全程不阻塞主线程
        parentSyncTimerRef.current = window.setTimeout(() => {
          flushParentDelta()
        }, 580)
      }
    },
    [flushParentDelta]
  )

  const stepDisplayMonth = useCallback(
    (delta: -1 | 1) => {
      const cur = displayYmRef.current
      const next = shiftMonth(cur.year, cur.month, delta)
      transitionToMonth(next.year, next.month, true)
    },
    [transitionToMonth]
  )

  // 响应外部受控年月变更（如点击「今天」、从年日历下钻、或点击跨月日期）
  useEffect(() => {
    const lastProp = lastPropYmRef.current
    if (year === lastProp.year && month === lastProp.month) return
    lastPropYmRef.current = { year, month }
    if (year === displayYmRef.current.year && month === displayYmRef.current.month) return
    pendingParentDeltaRef.current = 0
    if (parentSyncTimerRef.current !== null) {
      window.clearTimeout(parentSyncTimerRef.current)
      parentSyncTimerRef.current = null
    }
    transitionToMonth(year, month, false)
  }, [year, month, transitionToMonth])

  // 远距瞬跳后下一帧恢复平滑过渡
  useEffect(() => {
    if (!instantJump) return
    const raf = window.requestAnimationFrame(() => setInstantJump(false))
    return () => window.cancelAnimationFrame(raf)
  }, [instantJump])

  // 清理淡出的旧月标与旧画卷快照
  useEffect(() => {
    if (!outgoing) return
    const timer = window.setTimeout(() => {
      setOutgoing(cur => (cur && cur.seq === outgoing.seq ? null : cur))
    }, 640)
    return () => window.clearTimeout(timer)
  }, [outgoing])

  useEffect(() => {
    return () => {
      if (parentSyncTimerRef.current !== null) {
        window.clearTimeout(parentSyncTimerRef.current)
        parentSyncTimerRef.current = null
      }
    }
  }, [])

  // 非被动滚轮监听：鼠标轻滚 1 格即刻触发完整 560ms 连续周行翻月，并阻止外层误滚
  useEffect(() => {
    const el = cardRef.current
    if (!el) return

    const handleWheel = (e: WheelEvent): void => {
      if (e.ctrlKey || e.metaKey) return
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      if (e.deltaY === 0) return

      e.preventDefault()

      const now = performance.now()
      const normalizedDeltaY =
        e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY
      const incomingDir: -1 | 1 = normalizedDeltaY > 0 ? 1 : -1

      if (
        now - lastWheelRawAtRef.current > 180 ||
        (wheelAccumRef.current !== 0 && Math.sign(wheelAccumRef.current) !== incomingDir)
      ) {
        wheelAccumRef.current = 0
      }
      lastWheelRawAtRef.current = now
      wheelAccumRef.current += normalizedDeltaY

      const elapsed = lastWheelStepAtRef.current > 0 ? now - lastWheelStepAtRef.current : 9999
      const decision = decideWheelMonthStep({
        accumDeltaY: wheelAccumRef.current,
        elapsedSinceLastStepMs: elapsed,
        lastDirection: lastWheelDirRef.current,
        incomingDirection: incomingDir
      })
      wheelAccumRef.current = decision.nextAccum

      if (decision.step !== 0) {
        lastWheelStepAtRef.current = now
        lastWheelDirRef.current = decision.step
        stepDisplayMonth(decision.step)
      }
    }

    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', handleWheel)
    }
  }, [stepDisplayMonth])

  const stableSelectDate = useCallback((dateKey: string) => {
    if (parentSyncTimerRef.current !== null) {
      window.clearTimeout(parentSyncTimerRef.current)
      parentSyncTimerRef.current = null
    }
    pendingParentDeltaRef.current = 0
    onSelectDateRef.current(dateKey)
  }, [])

  const handlePrevClick = useCallback(() => stepDisplayMonth(-1), [stepDisplayMonth])
  const handleNextClick = useCallback(() => stepDisplayMonth(1), [stepDisplayMonth])
  const handleGoTodayClick = useCallback(() => {
    pendingParentDeltaRef.current = 0
    if (parentSyncTimerRef.current !== null) {
      window.clearTimeout(parentSyncTimerRef.current)
      parentSyncTimerRef.current = null
    }
    const parts = todayDate.split('-').map(Number)
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      lastPropYmRef.current = { year: parts[0], month: parts[1] }
      transitionToMonth(parts[0], parts[1], false)
    }
    onGoToday()
  }, [onGoToday, todayDate, transitionToMonth])

  const activeStartWeek = getMonthStartWeekIndex(displayYm.year, displayYm.month)
  const activeArtwork = useMemo(
    () => resolveCalendarMonthArtwork(displayYm.month),
    [displayYm.month]
  )
  const poemChars = useMemo(() => Array.from(activeArtwork.shortPoem), [activeArtwork.shortPoem])
  const activeYmKey = `${displayYm.year}-${displayYm.month}`
  const trackOffsetPx = -(activeStartWeek - baseWeekIndex) * WEEK_ROW_HEIGHT_PX

  const weekIndices = useMemo(() => {
    const start = activeStartWeek - WEEK_BUFFER_ROWS
    const end = activeStartWeek + VISIBLE_WEEK_ROWS - 1 + WEEK_BUFFER_ROWS
    const list: number[] = []
    for (let w = start; w <= end; w++) list.push(w)
    return list
  }, [activeStartWeek])

  const headerInCls =
    flipDirection === 'next'
      ? 'cal-header-wipe-in-next'
      : flipDirection === 'prev'
        ? 'cal-header-wipe-in-prev'
        : ''

  const headerOutCls =
    outgoing?.direction === 'prev' ? 'cal-header-wipe-out-prev' : 'cal-header-wipe-out-next'

  const viewportHeightPx = VISIBLE_WEEK_ROWS * WEEK_ROW_HEIGHT_PX - 1

  return (
    <section
      ref={cardRef}
      aria-label={`${displayYm.year}年${displayYm.month}月日历`}
      className={`cal-month-container cal-art-card relative flex flex-col overflow-hidden rounded-xl border border-bd ${className}`}
      style={
        {
          '--cal-ambient-rgb': activeArtwork.ambientRgb,
          '--cal-brush-base-delay': flipSeq > 0 ? '140ms' : '0ms',
          '--cal-brush-step': '48ms',
          '--cal-brush-dur': '380ms'
        } as React.CSSProperties
      }
    >
      {/* 底层：整卡 12 段缓动 mask-image 宣纸溶图（原地 600ms 柔滑交叉淡换，零色彩断层、零模糊） */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
        {outgoing && (
          <img
            key={`art-out-${outgoing.seq}`}
            src={outgoing.src}
            alt=""
            decoding="async"
            className="cal-artwork-masked cal-art-fade-out absolute inset-0 h-full w-full object-cover"
            style={{ objectPosition: outgoing.canopyPosition }}
          />
        )}
        <img
          key={`art-in-${displayYm.year}-${displayYm.month}-${flipSeq}`}
          src={activeArtwork.src}
          alt=""
          decoding="async"
          className={`cal-artwork-masked absolute inset-0 h-full w-full object-cover ${
            flipSeq > 0 ? 'cal-art-fade-in' : ''
          }`}
          style={{
            objectPosition: activeArtwork.canopyPosition,
            opacity: 'var(--cal-backdrop-opacity)'
          }}
        />
      </div>

      {/* 顶部固定高度月标与行楷题词区（116px）：月标自然抹除淡出淡入，右上按钮纹丝不动 */}
      <div className="relative z-10 flex h-[116px] shrink-0 items-center justify-between gap-3 px-4 py-3">
        <div className="relative min-w-0 flex-1 h-full flex flex-col justify-end">
          {/* 旧月标与旧题词自然抹除淡出层 */}
          {outgoing && (
            <div
              key={`hdr-out-${outgoing.seq}`}
              aria-hidden="true"
              className={`${headerOutCls} pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-1.5`}
            >
              <div className="flex flex-wrap items-baseline gap-2.5">
                <span className="cal-serif-display text-[36px] leading-none font-normal tracking-tight text-text-1 tabular-nums">
                  {outgoing.monthPadded}
                </span>
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold tracking-[0.16em] uppercase text-text-2 leading-tight">
                    {outgoing.englishName}
                  </div>
                  <div className="text-sm font-semibold tracking-tight text-text-1 whitespace-nowrap leading-snug">
                    {outgoing.year}年 {outgoing.month}月
                  </div>
                </div>
              </div>
              <p className="cal-poem-calligraphy m-0 truncate text-[15px] leading-snug text-text-1 max-w-[360px]">
                {outgoing.shortPoem}
              </p>
            </div>
          )}

          {/* 新月标淡入 + 行楷逐字书写层 */}
          <div className="flex flex-col gap-1.5">
            <div
              key={`hdr-in-${displayYm.year}-${displayYm.month}-${flipSeq}`}
              className={`flex flex-wrap items-baseline gap-2.5 ${headerInCls}`}
            >
              <span className="cal-serif-display text-[36px] leading-none font-normal tracking-tight text-text-1 tabular-nums">
                {activeArtwork.monthPadded}
              </span>
              <div className="min-w-0">
                <div className="text-[11px] font-semibold tracking-[0.16em] uppercase text-text-2 leading-tight">
                  {activeArtwork.englishName}
                </div>
                <h3 className="text-sm font-semibold tracking-tight text-text-1 whitespace-nowrap leading-snug">
                  {displayYm.year}年 {displayYm.month}月
                </h3>
              </div>
              {headerBadge && displayYm.year === year && displayYm.month === month && (
                <span className="cal-canopy-pill truncate rounded-lg px-2 py-0.5 text-[11px] font-medium text-text-1">
                  {headerBadge}
                </span>
              )}
            </div>

            <p
              key={`poem-${displayYm.year}-${displayYm.month}-${flipSeq}`}
              aria-label={activeArtwork.shortPoem}
              className="cal-poem-calligraphy m-0 truncate text-[15px] leading-snug text-text-1 max-w-[360px] min-h-[22px]"
            >
              {poemChars.map((ch, idx) => (
                <span
                  key={`${idx}-${ch}`}
                  aria-hidden="true"
                  className="cal-brush-char"
                  style={{ '--char-index': idx } as React.CSSProperties}
                >
                  {ch === ' ' ? '\u00A0' : ch}
                </span>
              ))}
            </p>
          </div>
        </div>

        {/* 右侧固定控件：本月画卷 + 上下翻月按钮 */}
        <div className="flex flex-col items-end justify-between self-stretch shrink-0 gap-1.5">
          {onOpenArtworkModal ? (
            <button
              type="button"
              onClick={() => onOpenArtworkModal(displayYm.month)}
              aria-label="本月画卷"
              title="查看本月完整画卷与月度短诗"
              className="cal-canopy-pill inline-flex h-[30px] items-center gap-1 rounded-xl px-2.5 text-xs font-medium text-text-2 hover:text-text-1 transition-colors cursor-pointer"
            >
              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <circle cx="9" cy="10" r="1.5" />
                <path d="M21 16l-5-5-4 4-2-2-5 5" />
              </svg>
              <span className="whitespace-nowrap">本月画卷</span>
            </button>
          ) : (
            <span aria-hidden="true" />
          )}

          <CalendarNavButtons
            onGoToday={handleGoTodayClick}
            onPrev={handlePrevClick}
            onNext={handleNextClick}
            prevLabel="上一月 (滚轮向上)"
            nextLabel="下一月 (滚轮向下)"
            variant="glass"
            orientation="vertical"
          />
        </div>
      </div>

      {/* 固定星期表头（一 二 三 四 五 六 日）：翻月时纹丝不动，无顶边硬切线 */}
      <div className="cal-hairline-grid relative z-10 grid shrink-0 grid-cols-7 border-b text-center select-none">
        {CALENDAR_WEEKDAYS_MON_FIRST.map(day => (
          <div
            key={day}
            className="py-1.5 text-xs font-semibold"
            style={{ color: 'var(--cal-weekday-text)' }}
          >
            {day}
          </div>
        ))}
      </div>

      {/* 固定 6 行等高连续周行视窗：仅中间日期长卷做纯 GPU translate3d 平滑滚动，跨月日期自然连贯 */}
      <div
        className="cal-week-viewport relative z-10 w-full overflow-hidden"
        style={{ height: `${viewportHeightPx}px` }}
      >
        <div
          className={`cal-week-track relative w-full ${instantJump ? 'cal-week-track-instant' : ''}`}
          style={{ transform: `translate3d(0, ${trackOffsetPx}px, 0)` }}
        >
          {weekIndices.map(weekIndex => {
            const isVisibleRow =
              weekIndex >= activeStartWeek && weekIndex < activeStartWeek + VISIBLE_WEEK_ROWS
            const rowDays = buildWeekRowDays(weekIndex)
            const rowTouchesActiveMonth = rowDays.some(
              d => d.year === displayYm.year && d.month === displayYm.month
            )
            const rowContainsSelected =
              isVisibleRow && Boolean(selectedDate) && rowDays.some(d => d.dateKey === selectedDate)

            return (
              <CalendarWeekRow
                key={weekIndex}
                weekIndex={weekIndex}
                baseWeekIndex={baseWeekIndex}
                activeYmKey={rowTouchesActiveMonth ? activeYmKey : ''}
                isVisibleRow={isVisibleRow}
                selectedDate={rowContainsSelected ? selectedDate : ''}
                todayDate={todayDate}
                onSelectDate={stableSelectDate}
                getDayDots={getDayDots}
                getDayChips={getDayChips}
                getDayJournalMeta={getDayJournalMeta}
                isDayHighlighted={isDayHighlighted}
              />
            )
          })}
        </div>
      </div>

      {/* 固定底栏：左侧滚轮翻月提示，右下角安放高对比分类图例 */}
      <div className="cal-footer-bar cal-hairline-grid relative z-20 border-t px-3.5 py-2.5">
        <CalendarLegendBar
          items={legendItems}
          frosted
          align="right"
          leftSlot={
            <span
              className="inline-flex items-center gap-1.5 text-[11px] font-medium"
              style={{ color: 'var(--cal-lunar-muted)' }}
            >
              <svg
                viewBox="0 0 16 16"
                className="h-3.5 w-3.5 shrink-0 opacity-80"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="4.5" y="2" width="7" height="12" rx="3.5" />
                <path d="M8 4.8v2.4" />
              </svg>
              <span>滚轮上下翻月</span>
            </span>
          }
        />
      </div>
    </section>
  )
})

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
  activeMonthToScroll?: number | null
  headerStatusText?: string
  className?: string
}

/** 3 列 × 4 行紧凑年日历卡片（每张小月卡整卡铺满当月交大四季宣纸溶图，风格与月日历一脉相承） */
export const YearCalendarGrid = memo(function YearCalendarGrid({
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
  activeMonthToScroll,
  headerStatusText,
  className = ''
}: YearCalendarGridProps) {
  const currentYmPrefix = todayDate.slice(0, 7)
  const monthRefs = useRef<Record<number, HTMLDivElement | null>>({})
  const yearMonthsCells = useMemo(
    () =>
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(month => ({
        month,
        cells: buildMonthGridCells(year, month, false),
        monthPrefix: toLocalDateKey(year, month, 1).slice(0, 7)
      })),
    [year]
  )

  useEffect(() => {
    if (!activeMonthToScroll || typeof HTMLElement === 'undefined') return
    const target = monthRefs.current[activeMonthToScroll]
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [activeMonthToScroll, year])

  return (
    <section aria-label={`${year}年日历`} className={`pt-1 pb-2 ${className}`}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h3 className="cal-serif-display text-xl font-normal tracking-tight text-text-1 tabular-nums">
            {year}年
          </h3>
          {headerStatusText && (
            <span className="rounded-lg bg-surface-2 px-2.5 py-0.5 text-xs text-text-2">
              {headerStatusText}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <CalendarNavButtons
            onGoToday={onGoToday}
            onPrev={onPrevYear}
            onNext={onNextYear}
            prevLabel="上一年"
            nextLabel="下一年"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {yearMonthsCells.map(({ month, cells, monthPrefix }) => {
          const isCurrentMonth = monthPrefix === currentYmPrefix
          const artwork = resolveCalendarMonthArtwork(month)

          return (
            <div
              key={`${year}-${month}`}
              ref={el => {
                monthRefs.current[month] = el
              }}
              style={
                {
                  backgroundColor: 'var(--cal-card-bg)',
                  '--cal-ambient-rgb': artwork.ambientRgb
                } as React.CSSProperties
              }
              className={`group relative overflow-hidden rounded-xl border transition-colors ${
                isCurrentMonth
                  ? 'border-accent/65 ring-1 ring-accent/20'
                  : 'border-bd hover:border-bd-strong'
              }`}
            >
              {/* 整张小月卡高清无模糊原画满铺 + 12 段缓动宣纸溶图（无 48px 硬切线，从顶贯通到底） */}
              <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
                <img
                  src={artwork.src}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="cal-year-artwork-masked h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                  style={{
                    objectPosition: artwork.canopyPosition,
                    opacity: 'var(--cal-backdrop-opacity)'
                  }}
                />
              </div>

              <button
                type="button"
                onClick={() => onSelectMonth(year, month)}
                title={`切换到 ${year}年${month}月 月视图`}
                className="relative z-10 flex h-12 w-full items-center justify-between px-3 text-left cursor-pointer"
              >
                <span className="inline-flex items-baseline gap-1.5">
                  <span className="cal-serif-display text-lg font-normal leading-none text-text-1 tabular-nums">
                    {artwork.monthPadded}
                  </span>
                  <span className="text-xs font-semibold text-text-1 group-hover:text-accent transition-colors">
                    {month}月
                  </span>
                </span>

                <span className="inline-flex items-center gap-1">
                  {isCurrentMonth && (
                    <span className="cal-canopy-pill rounded px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                      本月
                    </span>
                  )}
                  <span className="text-xs text-text-2 opacity-70 group-hover:opacity-100 group-hover:text-accent transition-opacity">
                    ›
                  </span>
                </span>
              </button>

              <div className="relative z-10 px-2.5 pb-2.5 pt-1">
                <div
                  className="mb-1 grid grid-cols-7 text-center text-[11px] font-medium select-none"
                  style={{ color: 'var(--cal-lunar-muted)' }}
                >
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
            </div>
          )
        })}
      </div>

      <CalendarLegendBar items={legendItems} align="right" />
    </section>
  )
})
