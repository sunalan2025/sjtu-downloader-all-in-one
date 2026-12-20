import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/shallow'
import type { ScheduleEvent, ScheduleWeek, TodoItem } from '@shared/types'
import { isSafeExternalUrl } from '@shared/utils'
import { useAppStore } from '../../../store/app'
import {
  buildDateSearchAliases,
  buildScheduleEventSearchText,
  matchesMultiTermQuery
} from '../schedule-helpers'
import {
  buildMergedTodoItems,
  formatTodoCountdown,
  isUrgentOrOverdueTodo
} from '../todo-utils'
import {
  UNIFIED_CALENDAR_LEGEND,
  bucketScheduleEventsByDate,
  bucketTodosByDate,
  clearYearFetchStates,
  extractLocalTimeText,
  findMatchingWeekTitle,
  formatChineseDateMeta,
  formatShortCourseTitle,
  getImportantUpcomingItems,
  getTodayLocalDateKey,
  getUnifiedDaySummary,
  parseDateKeyParts,
  parseLocalDateKey,
  pickBestDefaultDateKey,
  shiftMonth,
  shouldSkipYearBackfillFetch,
  type YearFetchState
} from '../calendar-utils'
import { hasJournalContent } from '@shared/planner-utils'
import {
  CalendarViewSegmented,
  MonthCalendarCard,
  YearCalendarGrid
} from './CalendarPrimitives'
import { AssignmentStatusBadge, LockDeadlineBadge } from './ScheduleBadges'

export interface TodoBoardViewProps {
  events: ScheduleEvent[]
  weeks?: ScheduleWeek[]
  searchQuery?: string
  refreshNonce?: number
  handleOpenCourseModal?: (title: string) => void
}

const NOOP = (): void => {}

function formatTimeRange(startTime?: string, endTime?: string): string {
  const s = extractLocalTimeText(startTime)
  const e = extractLocalTimeText(endTime)
  if (s && e && s !== e) return `${s} - ${e}`
  return s || ''
}

export function TodoBoardView({
  events,
  weeks = [],
  searchQuery = '',
  refreshNonce = 0,
  handleOpenCourseModal = NOOP
}: TodoBoardViewProps) {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const todayKey = useMemo(() => getTodayLocalDateKey(nowMs), [nowMs])
  const todayParts = useMemo(
    () => parseDateKeyParts(todayKey) || { year: 2026, month: 12, day: 18 },
    [todayKey]
  )

  const {
    auth,
    manualTodos,
    todoCompletedIds,
    journalByDate,
    selectedScheduleDate,
    setSelectedScheduleDate,
    toggleTodoCompleted,
    removeManualTodo
  } = useAppStore(
    useShallow(s => ({
      auth: s.auth,
      manualTodos: s.manualTodos,
      todoCompletedIds: s.todoCompletedIds,
      journalByDate: s.journalByDate,
      selectedScheduleDate: s.selectedScheduleDate,
      setSelectedScheduleDate: s.setSelectedScheduleDate,
      toggleTodoCompleted: s.toggleTodoCompleted,
      removeManualTodo: s.removeManualTodo
    }))
  )

  const [calendarScale, setCalendarScale] = useState<'month' | 'year'>('month')
  const [selectedDate, setSelectedDateState] = useState(() => selectedScheduleDate || todayKey)
  const setSelectedDate = useCallback(
    (dk: string): void => {
      setSelectedDateState(dk)
      setSelectedScheduleDate(dk)
    },
    [setSelectedScheduleDate]
  )
  const [viewYear, setViewYear] = useState(todayParts.year)
  const [viewMonth, setViewMonth] = useState(todayParts.month)

  // 当全局搜索或 Copilot 跳转指定了目标日期时自动聚焦定位
  useEffect(() => {
    if (!selectedScheduleDate) return
    const parts = parseDateKeyParts(selectedScheduleDate)
    if (!parts) return
    setSelectedDateState(prev => (prev === selectedScheduleDate ? prev : selectedScheduleDate))
    setViewYear(parts.year)
    setViewMonth(parts.month)
  }, [selectedScheduleDate])
  const [expandAllImportant, setExpandAllImportant] = useState(false)
  const [yearEventsCache, setYearEventsCache] = useState<Record<number, ScheduleEvent[]>>({})
  const [yearFetchStatus, setYearFetchStatus] = useState<Record<number, 'done' | 'partial'>>({})
  const [yearWeeksCache, setYearWeeksCache] = useState<Record<number, ScheduleWeek[]>>({})
  const [loadingYear, setLoadingYear] = useState<number | null>(null)
  const [yearFetchEpoch, setYearFetchEpoch] = useState(0)
  const fetchedYearStateRef = useRef<Map<number, YearFetchState>>(new Map())
  const prevLoggedInRef = useRef(Boolean(auth?.loggedIn))

  const resetYearCacheAndRetry = useCallback((onlyPartial: boolean) => {
    const changed = clearYearFetchStates(fetchedYearStateRef.current, onlyPartial)
    if (onlyPartial) {
      if (!changed) return
      setYearFetchStatus(prev => {
        const next: Record<number, 'done' | 'partial'> = {}
        for (const [k, v] of Object.entries(prev)) {
          if (v !== 'partial') next[Number(k)] = v
        }
        return next
      })
    } else {
      setYearEventsCache({})
      setYearFetchStatus({})
      setYearWeeksCache({})
    }
    setYearFetchEpoch(e => e + 1)
  }, [])

  useEffect(() => {
    if (!refreshNonce) return
    resetYearCacheAndRetry(false)
  }, [refreshNonce, resetYearCacheAndRetry])

  // 当登录状态由未登录恢复为已登录时，自动重试之前因未认证而仅部分同步的年份
  useEffect(() => {
    const isNowLoggedIn = Boolean(auth?.loggedIn)
    if (!prevLoggedInRef.current && isNowLoggedIn) {
      resetYearCacheAndRetry(true)
    }
    prevLoggedInRef.current = isNowLoggedIn
  }, [auth?.loggedIn, resetYearCacheAndRetry])

  // 响应 AI 助手触发的课表刷新指令
  useEffect(() => {
    const onCopilotRefresh = (e: Event): void => {
      const detail = (e as CustomEvent<{ target?: string }>).detail
      if (detail?.target === 'schedule') {
        resetYearCacheAndRetry(false)
      }
    }
    window.addEventListener('app:copilot-refresh', onCopilotRefresh)
    return () => window.removeEventListener('app:copilot-refresh', onCopilotRefresh)
  }, [resetYearCacheAndRetry])

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 60_000)
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') setNowMs(Date.now())
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearInterval(t)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  // 切换到「年日历」或翻看非当前学期所在月份/年份时，按需拉取该公历年完整 1~12 月数据并缓存；
  // 使用 ref 状态守卫确保每个公历年同轮至多请求一次（即便 partial 也绝不陷入无限重试死循环）
  const needsFullYearData = calendarScale === 'year' || viewYear !== todayParts.year || viewMonth < 9
  useEffect(() => {
    const stateMap = fetchedYearStateRef.current
    if (!needsFullYearData) return
    if (shouldSkipYearBackfillFetch(stateMap.get(viewYear))) return
    if (typeof window === 'undefined' || !window.api?.schedule?.fetchEvents) return

    let cancelled = false
    stateMap.set(viewYear, 'inflight')
    setLoadingYear(viewYear)
    void window.api.schedule
      .fetchEvents({
        startDate: `${viewYear}-01-01 00:00`,
        endDate: `${viewYear}-12-31 23:59`
      })
      .then(res => {
        if (cancelled) return
        if (!res.ok) {
          stateMap.set(viewYear, 'partial')
          setYearFetchStatus(prev => ({ ...prev, [viewYear]: 'partial' }))
          return
        }
        const status: 'done' | 'partial' = res.partial ? 'partial' : 'done'
        stateMap.set(viewYear, status)
        setYearEventsCache(prev => ({ ...prev, [viewYear]: res.events || [] }))
        setYearFetchStatus(prev => ({ ...prev, [viewYear]: status }))
        if (res.weeks && res.weeks.length > 0) {
          setYearWeeksCache(prev => ({ ...prev, [viewYear]: res.weeks || [] }))
        }
      })
      .catch(() => {
        if (cancelled) return
        stateMap.set(viewYear, 'partial')
        setYearFetchStatus(prev => ({ ...prev, [viewYear]: 'partial' }))
      })
      .finally(() => {
        if (cancelled && stateMap.get(viewYear) === 'inflight') {
          stateMap.delete(viewYear)
        }
        if (!cancelled) setLoadingYear(curr => (curr === viewYear ? null : curr))
      })

    return () => {
      cancelled = true
      if (stateMap.get(viewYear) === 'inflight') {
        stateMap.delete(viewYear)
      }
    }
  }, [needsFullYearData, viewYear, yearFetchEpoch])

  const combinedEvents = useMemo(() => {
    const extra = yearEventsCache[viewYear]
    if (!extra || extra.length === 0) return events
    const seen = new Set(events.map(e => `${e.id}_${e.startTime}`))
    const merged = [...events]
    for (const ev of extra) {
      const k = `${ev.id}_${ev.startTime}`
      if (!seen.has(k)) {
        seen.add(k)
        merged.push(ev)
      }
    }
    return merged
  }, [events, yearEventsCache, viewYear])

  const combinedWeeks = useMemo(() => {
    const extra = yearWeeksCache[viewYear]
    if (!extra || extra.length === 0) return weeks
    const seen = new Set(weeks.map(w => `${w.startTime}_${w.week}`))
    const merged = [...weeks]
    for (const w of extra) {
      const k = `${w.startTime}_${w.week}`
      if (!seen.has(k)) {
        seen.add(k)
        merged.push(w)
      }
    }
    return merged
  }, [weeks, yearWeeksCache, viewYear])

  const isSearching = searchQuery.trim().length > 0
  const visibleEvents = useMemo(() => {
    const q = searchQuery.trim()
    if (!q) return combinedEvents
    return combinedEvents.filter(ev => matchesMultiTermQuery(buildScheduleEventSearchText(ev), q))
  }, [combinedEvents, searchQuery])

  const mergedTodos = useMemo(
    () => buildMergedTodoItems(events, manualTodos, todoCompletedIds, nowMs),
    [events, manualTodos, todoCompletedIds, nowMs]
  )

  const filteredTodos = useMemo(() => {
    const q = searchQuery.trim()
    if (!q) return mergedTodos
    return mergedTodos.filter(i => {
      const sourceLabel =
        i.source === 'exam' ? '考试' : i.source === 'manual' ? '个人 待办 随笔' : 'canvas 作业 ddl'
      const statusLabel = i.completed
        ? '已完成 已结束'
        : isUrgentOrOverdueTodo(i, nowMs)
          ? '未完成 临期 逾期'
          : '未完成'
      const hay = `${i.title} ${i.courseName || ''} ${buildDateSearchAliases(i.dueAt)} ${sourceLabel} ${statusLabel}`
      return matchesMultiTermQuery(hay, q)
    })
  }, [mergedTodos, searchQuery, nowMs])

  const { byDate: eventsByDate } = useMemo(
    () => bucketScheduleEventsByDate(visibleEvents),
    [visibleEvents]
  )
  const { byDate: todosByDate } = useMemo(
    () => bucketTodosByDate(filteredTodos),
    [filteredTodos]
  )

  // 置顶近期重要事项：近14天考试、7天内到期/已逾期未交作业与紧急待办
  const importantItems = useMemo(
    () => getImportantUpcomingItems(mergedTodos, nowMs, 7),
    [mergedTodos, nowMs]
  )
  const displayedImportantItems = expandAllImportant ? importantItems : importantItems.slice(0, 4)

  const allDatedKeys = useMemo(() => {
    const s = new Set<string>()
    for (const k of eventsByDate.keys()) s.add(k)
    for (const k of todosByDate.keys()) s.add(k)
    return Array.from(s)
  }, [eventsByDate, todosByDate])

  useEffect(() => {
    if (isSearching || allDatedKeys.length === 0) return
    const todayYm = todayKey.slice(0, 7)
    const coversToday =
      allDatedKeys.some(k => k.startsWith(todayYm)) ||
      Boolean(findMatchingWeekTitle(todayKey, weeks))
    if (coversToday) return

    const best = pickBestDefaultDateKey(allDatedKeys, todayKey)
    const p = parseDateKeyParts(best)
    if (p) {
      setSelectedDate(best)
      setViewYear(p.year)
      setViewMonth(p.month)
    }
  }, [allDatedKeys, weeks, todayKey, isSearching, setSelectedDate])

  const selectedDateMeta = useMemo(() => formatChineseDateMeta(selectedDate), [selectedDate])
  const selectedWeekTitle = useMemo(
    () => findMatchingWeekTitle(selectedDate, combinedWeeks),
    [selectedDate, combinedWeeks]
  )
  const selectedBucket = useMemo(() => eventsByDate.get(selectedDate), [eventsByDate, selectedDate])

  const mergedDayTodoMap = useMemo(() => {
    const m = new Map<string, TodoItem>()
    for (const t of mergedTodos) m.set(t.id, t)
    return m
  }, [mergedTodos])

  const dayUnifiedTasks = useMemo(() => {
    const result: Array<{
      todo: TodoItem
      event?: ScheduleEvent
      kind: 'exam' | 'canvas' | 'manual'
    }> = []
    const seenIds = new Set<string>()

    if (selectedBucket) {
      for (const ex of selectedBucket.exams) {
        const tid = `exam_${ex.id}`
        seenIds.add(tid)
        const mapped = mergedDayTodoMap.get(tid) || {
          id: tid,
          title: ex.title || formatShortCourseTitle(ex.courseName),
          courseName: ex.courseName,
          dueAt: ex.startTime,
          source: 'exam' as const,
          completed: Boolean(todoCompletedIds[tid]),
          createdAt: 0,
          url: ex.htmlUrl
        }
        result.push({ todo: mapped, event: ex, kind: 'exam' })
      }
      for (const a of selectedBucket.assignments) {
        const tid = `assignment_ddl_${a.id}`
        seenIds.add(tid)
        const mapped = mergedDayTodoMap.get(tid) || {
          id: tid,
          title: a.title,
          courseName: a.courseName,
          dueAt: a.startTime,
          source: 'canvas' as const,
          completed:
            tid in todoCompletedIds
              ? Boolean(todoCompletedIds[tid])
              : a.submissionStatus === 'submitted' || a.submissionStatus === 'graded',
          createdAt: 0,
          url: a.htmlUrl
        }
        result.push({ todo: mapped, event: a, kind: 'canvas' })
      }
    }

    for (const t of todosByDate.get(selectedDate) || []) {
      if (!seenIds.has(t.id)) {
        seenIds.add(t.id)
        result.push({ todo: t, kind: t.source })
      }
    }
    return result
  }, [selectedBucket, mergedDayTodoMap, todosByDate, selectedDate, todoCompletedIds])

  const handleSelectDate = (dateKey: string): void => {
    setSelectedDate(dateKey)
    const parts = parseDateKeyParts(dateKey)
    if (parts) {
      setViewYear(parts.year)
      setViewMonth(parts.month)
    }
  }

  const handleSelectMonthDrilldown = (year: number, month: number): void => {
    setViewYear(year)
    setViewMonth(month)
    setCalendarScale('month')
    if (year === todayParts.year && month === todayParts.month) {
      setSelectedDate(todayKey)
    } else {
      const monthPrefix = `${year}-${String(month).padStart(2, '0')}-`
      const firstDate = allDatedKeys.filter(k => k.startsWith(monthPrefix)).sort()[0]
      setSelectedDate(firstDate || `${monthPrefix}01`)
    }
  }

  const handleGoToday = (): void => {
    setSelectedDate(todayKey)
    setViewYear(todayParts.year)
    setViewMonth(todayParts.month)
  }

  const handleStepMonth = (delta: number): void => {
    const next = shiftMonth(viewYear, viewMonth, delta)
    setViewYear(next.year)
    setViewMonth(next.month)
  }

  const dayItemCount =
    (selectedBucket?.courses.length || 0) +
    (selectedBucket?.activities.length || 0) +
    dayUnifiedTasks.length

  const searchMatchesCount =
    visibleEvents.length +
    filteredTodos.filter(t => t.source === 'manual').length

  // 日历底部右侧内嵌 [月日历 | 年日历] 切换，彻底移除顶部独立外框
  const bottomScaleSwitch = (
    <CalendarViewSegmented
      options={[
        { key: 'month', label: '月日历' },
        { key: 'year', label: '年日历' }
      ]}
      value={calendarScale}
      onChange={setCalendarScale}
    />
  )

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
      {/* 左栏（约 60%）：高格月历或 3×4 年历，无外框设计，底部自带图例与月/年切换 */}
      <div className="lg:col-span-7">
        {calendarScale === 'month' ? (
          <MonthCalendarCard
            year={viewYear}
            month={viewMonth}
            selectedDate={selectedDate}
            todayDate={todayKey}
            onSelectDate={handleSelectDate}
            onPrevMonth={() => handleStepMonth(-1)}
            onNextMonth={() => handleStepMonth(1)}
            onGoToday={handleGoToday}
            getDayDots={dk =>
              getUnifiedDaySummary(
                eventsByDate.get(dk),
                todosByDate.get(dk),
                todoCompletedIds,
                nowMs,
                hasJournalContent(journalByDate[dk])
              ).dots
            }
            getDayJournalMeta={dk => {
              const j = journalByDate[dk]
              return hasJournalContent(j) ? { hasJournal: true, mood: j.mood } : undefined
            }}
            isDayHighlighted={
              isSearching
                ? dk =>
                    (eventsByDate.get(dk)?.totalCount || 0) +
                      (todosByDate.get(dk)?.filter(t => t.source === 'manual').length || 0) >
                    0
                : undefined
            }
            headerBadge={
              selectedWeekTitle &&
              selectedDate.startsWith(`${viewYear}-${String(viewMonth).padStart(2, '0')}-`)
                ? selectedWeekTitle
                : undefined
            }
            legendItems={UNIFIED_CALENDAR_LEGEND}
            bottomSwitchSlot={bottomScaleSwitch}
          />
        ) : (
          <YearCalendarGrid
            year={viewYear}
            selectedDate={selectedDate}
            todayDate={todayKey}
            onSelectDate={handleSelectDate}
            onSelectMonth={handleSelectMonthDrilldown}
            onPrevYear={() => setViewYear(y => y - 1)}
            onNextYear={() => setViewYear(y => y + 1)}
            onGoToday={handleGoToday}
            getDayDots={dk =>
              getUnifiedDaySummary(
                eventsByDate.get(dk),
                todosByDate.get(dk),
                todoCompletedIds,
                nowMs,
                hasJournalContent(journalByDate[dk])
              ).dots
            }
            legendItems={UNIFIED_CALENDAR_LEGEND}
            bottomSwitchSlot={bottomScaleSwitch}
            activeMonthToScroll={viewYear === todayParts.year ? todayParts.month : null}
            headerStatusText={
              loadingYear === viewYear
                ? `正在同步 ${viewYear} 年往期校历与课表…`
                : yearFetchStatus[viewYear] === 'partial'
                  ? '部分往期课表暂未同步（需先完成交大登录）'
                  : undefined
            }
          />
        )}
      </div>

      {/* 右栏（约 40%）：细竖线分隔，重要事项优先置顶 + 当日明细与无边框快速录入 */}
      <aside
        aria-label="重要事项与当日待办详情"
        className="lg:col-span-5 lg:border-l lg:border-bd lg:pl-6 pt-1 flex flex-col gap-5"
      >
        {/* 1. 打开即见：近期重要事项置顶高亮区（考试 / 临期作业 / 紧急待办） */}
        {!isSearching && importantItems.length > 0 && (
          <section aria-label="近期重要事项" className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-500" aria-hidden="true" />
                <h3 className="text-base font-bold text-text-1">近期重要事项</h3>
                <span className="rounded-md bg-rose-500/12 px-2 py-0.5 text-xs font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                  {importantItems.length}
                </span>
              </div>
              {importantItems.length > 4 && (
                <button
                  type="button"
                  onClick={() => setExpandAllImportant(v => !v)}
                  className="text-xs font-medium text-accent hover:underline cursor-pointer"
                >
                  {expandAllImportant ? '收起' : `查看全部 (${importantItems.length})`}
                </button>
              )}
            </div>

            <div className="space-y-2">
              {displayedImportantItems.map(item => {
                const cd = formatTodoCountdown(item.dueAt, nowMs, item.source)
                const itemDateKey = parseLocalDateKey(item.dueAt)
                const timeStr = extractLocalTimeText(item.dueAt)
                const isExamOrOverdue = item.source === 'exam' || cd.urgency === 'overdue'

                return (
                  <div
                    key={`important-${item.id}`}
                    className="relative flex items-start gap-2.5 overflow-hidden rounded-xl border border-bd bg-surface-2 p-3 pl-3.5 transition-colors hover:border-bd-strong"
                  >
                    <span
                      aria-hidden="true"
                      className={`absolute left-0 top-2 bottom-2 w-1 rounded-r ${
                        isExamOrOverdue ? 'bg-rose-500' : 'bg-amber-500'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => toggleTodoCompleted(item.id)}
                      aria-label={`标记 ${item.title} 为已完成`}
                      className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-bd-strong bg-surface-1 hover:border-accent cursor-pointer"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-[15px] font-semibold text-text-1 leading-snug break-words">
                        {item.title}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-text-2">
                        <span
                          className={`rounded-md px-1.5 py-0.5 font-semibold ${
                            item.source === 'exam'
                              ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                              : item.source === 'manual'
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                : 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {item.source === 'exam' ? '考试' : item.source === 'manual' ? '个人' : '作业'}
                        </span>
                        {item.courseName && (
                          <span className="truncate max-w-[140px]">
                            {formatShortCourseTitle(item.courseName)}
                          </span>
                        )}
                        {itemDateKey && (
                          <button
                            type="button"
                            onClick={() => handleSelectDate(itemDateKey)}
                            className="font-mono text-accent hover:underline cursor-pointer tabular-nums"
                            title="点击在日历中定位该日期"
                          >
                            {formatChineseDateMeta(itemDateKey).monthDay} {timeStr}
                          </button>
                        )}
                        {cd.label && (
                          <span
                            className={`rounded-md px-2 py-0.5 font-bold ${
                              cd.urgency === 'overdue'
                                ? 'bg-rose-500/18 text-rose-600 dark:text-rose-400'
                                : 'bg-amber-500/18 text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {cd.label}
                          </span>
                        )}
                      </div>
                    </div>
                    {item.url && isSafeExternalUrl(item.url) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (item.url) void window.api.openExternal(item.url)
                        }}
                        title="在浏览器打开"
                        className="shrink-0 rounded-lg p-1 text-xs font-medium text-accent hover:bg-surface-2 cursor-pointer"
                      >
                        ↗
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        )}

        {/* 2. 选中日期详情与无框快速录入 */}
        <section aria-label="选中日期详情" className="space-y-3.5">
          <div className="flex items-center justify-between gap-2 border-t border-bd pt-4 first:border-t-0 first:pt-0">
            {isSearching ? (
              <div>
                <h3 className="text-lg font-bold text-text-1">
                  搜索匹配（“{searchQuery.trim()}”）
                </h3>
                <p className="mt-0.5 text-xs text-text-2">共找到 {searchMatchesCount} 项日程与待办</p>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <h3 className="text-lg font-bold text-text-1 whitespace-nowrap">
                  {selectedDateMeta.monthDay}
                </h3>
                <span className="text-sm font-medium text-text-2 whitespace-nowrap">
                  {selectedDateMeta.weekday}
                  {selectedWeekTitle ? ` · ${selectedWeekTitle}` : ''}
                </span>
                {selectedDate === todayKey && (
                  <span className="rounded-md bg-accent/12 px-2 py-0.5 text-xs font-semibold text-accent">
                    今天
                  </span>
                )}
              </div>
            )}

            <span className="rounded-lg bg-surface-2 px-2.5 py-0.5 text-xs font-semibold text-text-2 tabular-nums shrink-0">
              {isSearching ? `${searchMatchesCount} 项` : `${dayItemCount} 项`}
            </span>
          </div>

          {/* 当日日程明细列表（大字号高对比） */}
          <div className="space-y-4">
            {isSearching ? (
              searchMatchesCount === 0 ? (
                <p className="py-6 text-center text-sm text-text-3">
                  未找到匹配“{searchQuery.trim()}”的课程、活动或待办
                </p>
              ) : (
                <div className="divide-y divide-bd">
                  {filteredTodos.map(item => {
                    const itemDk = parseLocalDateKey(item.dueAt)
                    const timeStr = extractLocalTimeText(item.dueAt)
                    return (
                      <div key={item.id} className="flex items-start gap-2.5 py-3">
                        <button
                          type="button"
                          onClick={() => toggleTodoCompleted(item.id)}
                          aria-label={item.completed ? `标记 ${item.title} 为未完成` : `标记 ${item.title} 为已完成`}
                          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border cursor-pointer ${
                            item.completed
                              ? 'border-emerald-500 bg-emerald-500 text-white'
                              : 'border-bd-strong bg-surface-1'
                          }`}
                        >
                          {item.completed && <span className="text-xs">✓</span>}
                        </button>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div
                            className={`text-[15px] font-semibold break-words ${
                              item.completed ? 'line-through text-text-3' : 'text-text-1'
                            }`}
                          >
                            {item.title}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-text-2">
                            {item.courseName && <span>{formatShortCourseTitle(item.courseName)}</span>}
                            {itemDk && (
                              <button
                                type="button"
                                onClick={() => handleSelectDate(itemDk)}
                                className="text-accent hover:underline cursor-pointer tabular-nums"
                              >
                                {formatChineseDateMeta(itemDk).monthDay} {timeStr}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                  {visibleEvents
                    .filter(ev => ev.type === 'course' || ev.type === 'activity')
                    .slice(0, 20)
                    .map(ev => {
                      const evDk = parseLocalDateKey(ev.startTime)
                      return (
                        <div key={ev.id} className="flex items-start justify-between gap-2 py-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="text-[15px] font-semibold text-text-1 truncate">
                              {formatShortCourseTitle(ev.courseName || ev.title)}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-text-2">
                              <span>{ev.type === 'activity' ? '讲座' : '排课'}</span>
                              {ev.location && <span>📍 {ev.location}</span>}
                              {evDk && (
                                <button
                                  type="button"
                                  onClick={() => handleSelectDate(evDk)}
                                  className="text-accent hover:underline cursor-pointer tabular-nums"
                                >
                                  {formatChineseDateMeta(evDk).monthDay}{' '}
                                  {formatTimeRange(ev.startTime, ev.endTime)}
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                </div>
              )
            ) : dayItemCount === 0 ? (
              <div className="py-6 text-center text-sm text-text-3">
                当天暂无排课、活动或待办，可点击右下角「+」添加
              </div>
            ) : (
              <>
                {selectedBucket && selectedBucket.courses.length > 0 && (
                  <section aria-label="今日课程" className="space-y-1.5">
                    <div className="flex items-center justify-between text-sm font-bold text-text-1">
                      <span className="inline-flex items-center gap-2">
                        <span className="h-2.5 w-2.5 rounded-full bg-blue-500" aria-hidden="true" />
                        <span>今日课程</span>
                      </span>
                      <span className="text-xs font-medium text-text-3 tabular-nums">
                        {selectedBucket.courses.length} 节
                      </span>
                    </div>
                    <div className="divide-y divide-bd">
                      {selectedBucket.courses.map(ev => (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => handleOpenCourseModal(ev.courseName || ev.title)}
                          className="flex w-full items-start justify-between gap-3 py-2.5 text-left group cursor-pointer"
                          title="点击查看课程全学期课表与作业明细"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="text-[15px] font-semibold text-text-1 group-hover:text-accent transition-colors truncate">
                              {formatShortCourseTitle(ev.courseName || ev.title)}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-3 text-xs font-medium text-text-2">
                              {ev.location && <span>📍 {ev.location}</span>}
                              {ev.teacher && <span>👤 {ev.teacher}</span>}
                            </div>
                          </div>
                          <span className="shrink-0 text-xs font-mono font-semibold text-accent tabular-nums pt-0.5">
                            {formatTimeRange(ev.startTime, ev.endTime)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {selectedBucket && selectedBucket.activities.length > 0 && (
                  <section aria-label="讲座活动" className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between text-sm font-bold text-text-1">
                      <span className="inline-flex items-center gap-2">
                        <span className="h-2.5 w-2.5 rounded-full bg-purple-500" aria-hidden="true" />
                        <span>讲座活动</span>
                      </span>
                      <span className="text-xs font-medium text-text-3 tabular-nums">
                        {selectedBucket.activities.length} 场
                      </span>
                    </div>
                    <div className="divide-y divide-bd">
                      {selectedBucket.activities.map(ev => (
                        <div key={ev.id} className="flex items-start justify-between gap-3 py-2.5">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="text-[15px] font-semibold text-text-1 break-words">
                              {ev.title}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-3 text-xs font-medium text-text-2">
                              <span className="font-mono text-purple-600 dark:text-purple-400">
                                {formatTimeRange(ev.startTime, ev.endTime)}
                              </span>
                              {ev.location && <span>📍 {ev.location}</span>}
                            </div>
                          </div>
                          {ev.htmlUrl && isSafeExternalUrl(ev.htmlUrl) && (
                            <button
                              type="button"
                              onClick={() => {
                                if (ev.htmlUrl) void window.api.openExternal(ev.htmlUrl)
                              }}
                              className="shrink-0 text-xs font-semibold text-accent hover:underline cursor-pointer"
                            >
                              详情 ↗
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {dayUnifiedTasks.length > 0 && (
                  <section aria-label="作业与待办" className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between text-sm font-bold text-text-1">
                      <span className="inline-flex items-center gap-2">
                        <span className="h-2.5 w-2.5 rounded-full bg-amber-500" aria-hidden="true" />
                        <span>作业与待办</span>
                      </span>
                      <span className="text-xs font-medium text-text-3 tabular-nums">
                        {dayUnifiedTasks.length} 项
                      </span>
                    </div>
                    <div className="divide-y divide-bd">
                      {dayUnifiedTasks.map(({ todo, event, kind }) => {
                        const cd = formatTodoCountdown(todo.dueAt, nowMs, kind)
                        const timeText =
                          kind === 'exam' && event
                            ? formatTimeRange(event.startTime, event.endTime)
                            : extractLocalTimeText(todo.dueAt)
                        const linkUrl = todo.url || event?.htmlUrl

                        return (
                          <div
                            key={todo.id}
                            className={`flex items-start gap-2.5 py-2.5 transition-opacity ${
                              todo.completed ? 'opacity-60' : ''
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => toggleTodoCompleted(todo.id)}
                              aria-label={
                                todo.completed
                                  ? `标记 ${todo.title} 为未完成`
                                  : `标记 ${todo.title} 为已完成`
                              }
                              aria-pressed={todo.completed}
                              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors cursor-pointer ${
                                todo.completed
                                  ? 'border-emerald-500 bg-emerald-500 text-white'
                                  : 'border-bd-strong hover:border-accent bg-surface-1'
                              }`}
                            >
                              {todo.completed && (
                                <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <path d="M3.5 8.5L6.5 11.5L12.5 4.5" />
                                </svg>
                              )}
                            </button>

                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`text-[15px] leading-snug break-words ${
                                    todo.completed ? 'line-through text-text-3 font-medium' : 'font-semibold text-text-1'
                                  }`}
                                >
                                  {todo.title}
                                </span>
                                {kind === 'canvas' && event && (
                                  <>
                                    <AssignmentStatusBadge
                                      status={event.submissionStatus}
                                      score={event.score}
                                    />
                                    {event.isLockAtDeadline && <LockDeadlineBadge compact />}
                                  </>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-text-2">
                                <span
                                  className={`rounded-md px-1.5 py-0.5 font-semibold ${
                                    kind === 'exam'
                                      ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                                      : kind === 'manual'
                                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                                        : 'bg-amber-500/12 text-amber-700 dark:text-amber-400'
                                  }`}
                                >
                                  {kind === 'exam' ? '考试' : kind === 'manual' ? '个人' : '作业'}
                                </span>
                                {todo.courseName && (
                                  <span className="truncate max-w-[140px]">
                                    {formatShortCourseTitle(todo.courseName)}
                                  </span>
                                )}
                                {timeText && <span className="font-mono tabular-nums">{timeText}</span>}
                                {event?.location && <span>📍 {event.location}</span>}
                                {!todo.completed && cd.label && (
                                  <span
                                    className={`rounded-md px-2 py-0.5 font-bold ${
                                      cd.urgency === 'overdue'
                                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                                        : cd.urgency === 'soon'
                                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                                          : 'bg-surface-2 text-text-2'
                                    }`}
                                  >
                                    {cd.label}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-1 shrink-0 pt-0.5">
                              {linkUrl && isSafeExternalUrl(linkUrl) && (
                                <button
                                  type="button"
                                  onClick={() => void window.api.openExternal(linkUrl)}
                                  title="在浏览器打开"
                                  aria-label={`打开 ${todo.title} 链接`}
                                  className="rounded-lg p-1 text-xs font-medium text-accent hover:bg-surface-2 cursor-pointer"
                                >
                                  ↗
                                </button>
                              )}
                              {kind === 'manual' && (
                                <button
                                  type="button"
                                  onClick={() => removeManualTodo(todo.id)}
                                  title="删除此条个人待办"
                                  aria-label={`删除 ${todo.title}`}
                                  className="rounded-lg p-1 text-xs text-text-4 hover:bg-rose-500/10 hover:text-rose-500 cursor-pointer"
                                >
                                  ✕
                                </button>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        </section>
      </aside>
    </div>
  )
}
