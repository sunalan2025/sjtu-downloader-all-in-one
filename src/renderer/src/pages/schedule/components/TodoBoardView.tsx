import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/shallow'
import type { ScheduleEvent, SchedulePartialSource, ScheduleWeek, TodoItem } from '@shared/types'
import { isSafeExternalUrl } from '@shared/utils'
import { useAppStore } from '../../../store/app'
import {
  buildDateSearchAliases,
  buildScheduleEventSearchText,
  matchesMultiTermQuery,
  openExternalSafe
} from '../schedule-helpers'
import {
  buildMergedTodoItems,
  formatScheduleCardDisplay,
  getCountdownTier,
  isUrgentOrOverdueTodo,
  parseTodoDueMs,
  type CountdownTier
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
  formatYearPartialSyncHint,
  getDayEventChips,
  getImportantUpcomingItems,
  getTodayLocalDateKey,
  getUnifiedDaySummary,
  mergeCalendarEvents,
  needsYearBackfillForView,
  parseDateKeyParts,
  parseLocalDateKey,
  pickBestDefaultDateKey,
  shiftMonth,
  shouldSkipYearBackfillFetch,
  type YearFetchState
} from '../calendar-utils'
import { hasJournalContent } from '@shared/planner-utils'
import {
  MonthCalendarCard,
  YearCalendarGrid,
  type CalendarDayChipsResult
} from './CalendarPrimitives'
import { CalendarArtworkModal } from './CalendarArtworkModal'
import { AssignmentStatusBadge, LockDeadlineBadge } from './ScheduleBadges'

export interface TodoBoardViewProps {
  events: ScheduleEvent[]
  weeks?: ScheduleWeek[]
  searchQuery?: string
  refreshNonce?: number
  calendarScale?: 'month' | 'year'
  onCalendarScaleChange?: (scale: 'month' | 'year') => void
  handleOpenCourseModal?: (title: string) => void
}

const NOOP = (): void => {}
const EMPTY_DOTS: ReturnType<typeof getUnifiedDaySummary>['dots'] = []

function formatTimeRange(startTime?: string, endTime?: string): string {
  const s = extractLocalTimeText(startTime)
  const e = extractLocalTimeText(endTime)
  if (s && e && s !== e) return `${s} - ${e}`
  return s || ''
}

function getCountdownBadgeClasses(tier: CountdownTier): string {
  switch (tier) {
    case 'critical':
      return 'border-rose-200 bg-rose-100 text-rose-800 dark:border-rose-800/60 dark:bg-rose-950/80 dark:text-rose-200'
    case 'warning':
      return 'border-amber-200 bg-amber-100 text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/75 dark:text-amber-200'
    case 'calm':
      return 'border-sky-200 bg-sky-100 text-sky-800 dark:border-sky-800/50 dark:bg-sky-950/70 dark:text-sky-200'
    case 'muted':
    default:
      return 'border-bd bg-surface-2 text-text-3'
  }
}

function ScheduleTypeBadge({
  kind
}: {
  kind: 'exam' | 'canvas' | 'manual' | 'course' | 'activity'
}) {
  if (kind === 'exam') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-rose-500/14 px-1.5 py-0.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
        <svg viewBox="0 0 16 16" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2.2l5.2 2.4L8 7 2.8 4.6 8 2.2z" />
          <path d="M4.2 6.2v3.3c0 1.2 1.7 2.3 3.8 2.3s3.8-1.1 3.8-2.3V6.2" />
        </svg>
        <span>考试</span>
      </span>
    )
  }
  if (kind === 'manual') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-500/14 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
        <svg viewBox="0 0 16 16" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="8" cy="8" r="5.5" />
          <path d="M5.7 8.1l1.5 1.5 3.1-3.2" />
        </svg>
        <span>待办</span>
      </span>
    )
  }
  if (kind === 'activity') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-purple-500/14 px-1.5 py-0.5 text-[11px] font-semibold text-purple-700 dark:text-purple-300">
        <svg viewBox="0 0 16 16" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2.5l1.6 3.3 3.6.5-2.6 2.5.6 3.6L8 10.7l-3.2 1.7.6-3.6-2.6-2.5 3.6-.5L8 2.5z" />
        </svg>
        <span>讲座</span>
      </span>
    )
  }
  if (kind === 'course') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-blue-500/14 px-1.5 py-0.5 text-[11px] font-semibold text-blue-700 dark:text-blue-300">
        <svg viewBox="0 0 16 16" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 4h8.5a2 2 0 0 1 2 2v7.5H4.5a2 2 0 0 1-2-2V4z" />
          <path d="M5.5 7.2h4.5M5.5 9.8h3" />
        </svg>
        <span>课程</span>
      </span>
    )
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
      <svg viewBox="0 0 16 16" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="2.5" width="10" height="11" rx="1.5" />
        <path d="M5.5 6h5M5.5 9h3.5" />
      </svg>
      <span>作业</span>
    </span>
  )
}

export function TodoBoardView({
  events,
  weeks = [],
  searchQuery = '',
  refreshNonce = 0,
  calendarScale: controlledScale,
  onCalendarScaleChange,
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

  const [artworkModalMonth, setArtworkModalMonth] = useState<number | null>(null)

  const [internalScale, setInternalScale] = useState<'month' | 'year'>('month')
  const calendarScale = controlledScale ?? internalScale
  const setCalendarScale = useCallback(
    (next: 'month' | 'year') => {
      setInternalScale(next)
      onCalendarScaleChange?.(next)
    },
    [onCalendarScaleChange]
  )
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
  const [yearPartialSources, setYearPartialSources] = useState<Record<number, SchedulePartialSource[]>>({})
  const [yearWeeksCache, setYearWeeksCache] = useState<Record<number, ScheduleWeek[]>>({})
  const [loadingYear, setLoadingYear] = useState<number | null>(null)
  const [yearFetchEpoch, setYearFetchEpoch] = useState(0)
  const fetchedYearStateRef = useRef<Map<number, YearFetchState>>(new Map())
  const yearReqSeqRef = useRef(0)
  const activeYearReqIdRef = useRef<string | null>(null)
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
      setYearPartialSources(prev => {
        const next: Record<number, SchedulePartialSource[]> = {}
        for (const [k, v] of Object.entries(prev)) {
          if (fetchedYearStateRef.current.has(Number(k))) next[Number(k)] = v
        }
        return next
      })
    } else {
      activeYearReqIdRef.current = null
      setYearEventsCache({})
      setYearFetchStatus({})
      setYearPartialSources({})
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
  const needsFullYearData = needsYearBackfillForView(
    calendarScale,
    viewYear,
    viewMonth,
    todayParts.year,
    todayParts.month
  )
  useEffect(() => {
    const stateMap = fetchedYearStateRef.current
    if (!needsFullYearData) return
    if (shouldSkipYearBackfillFetch(stateMap.get(viewYear))) return
    if (typeof window === 'undefined' || !window.api?.schedule?.fetchEvents) return

    let cancelled = false
    let sawPartial = false
    const seenPartialSources = new Set<SchedulePartialSource>()
    const requestId = `yr-${viewYear}-${++yearReqSeqRef.current}`
    activeYearReqIdRef.current = requestId
    stateMap.set(viewYear, 'inflight')
    setLoadingYear(viewYear)

    const mergeWeeksList = (existing: ScheduleWeek[], incoming: ScheduleWeek[]): ScheduleWeek[] => {
      if (incoming.length === 0) return existing
      const seen = new Set(existing.map(w => `${w.startTime}_${w.week}`))
      let next: ScheduleWeek[] | null = null
      for (const w of incoming) {
        const k = `${w.startTime}_${w.week}`
        if (seen.has(k)) continue
        seen.add(k)
        if (!next) next = [...existing]
        next.push(w)
      }
      return next ?? existing
    }

    const unsubscribe = window.api.schedule.onEventsProgress?.(payload => {
      if (cancelled || activeYearReqIdRef.current !== requestId || payload.requestId !== requestId) {
        return
      }
      if (payload.events && payload.events.length > 0) {
        const incomingEvents = payload.events
        setYearEventsCache(prev => ({
          ...prev,
          [viewYear]: mergeCalendarEvents(prev[viewYear] || [], incomingEvents)
        }))
      }
      if (payload.weeks && payload.weeks.length > 0) {
        const incomingWeeks = payload.weeks
        setYearWeeksCache(prev => ({
          ...prev,
          [viewYear]: mergeWeeksList(prev[viewYear] || [], incomingWeeks)
        }))
      }
      if (payload.partial) {
        sawPartial = true
        if (Array.isArray(payload.partialSources)) {
          for (const src of payload.partialSources) seenPartialSources.add(src)
          const snapshot = Array.from(seenPartialSources)
          setYearPartialSources(prev => ({ ...prev, [viewYear]: snapshot }))
        }
        setYearFetchStatus(prev => (prev[viewYear] === 'done' ? prev : { ...prev, [viewYear]: 'partial' }))
      }
    })

    void window.api.schedule
      .fetchEvents({
        startDate: `${viewYear}-01-01 00:00`,
        endDate: `${viewYear}-12-31 23:59`,
        requestId
      })
      .then(res => {
        if (cancelled || activeYearReqIdRef.current !== requestId) return
        if (!res.ok) {
          stateMap.set(viewYear, 'partial')
          setYearFetchStatus(prev => ({ ...prev, [viewYear]: 'partial' }))
          setYearPartialSources(prev => ({
            ...prev,
            [viewYear]: res.error === 'NEED_LOGIN' ? ['calendar'] : []
          }))
          return
        }
        if (Array.isArray(res.partialSources)) {
          for (const src of res.partialSources) seenPartialSources.add(src)
        }
        const status: 'done' | 'partial' = sawPartial || res.partial ? 'partial' : 'done'
        stateMap.set(viewYear, status)
        setYearEventsCache(prev => ({
          ...prev,
          [viewYear]: mergeCalendarEvents(prev[viewYear] || [], res.events || [])
        }))
        setYearFetchStatus(prev => ({ ...prev, [viewYear]: status }))
        setYearPartialSources(prev => {
          if (status === 'done') {
            const next = { ...prev }
            delete next[viewYear]
            return next
          }
          return { ...prev, [viewYear]: Array.from(seenPartialSources) }
        })
        if (res.weeks && res.weeks.length > 0) {
          const incomingWeeks = res.weeks
          setYearWeeksCache(prev => ({
            ...prev,
            [viewYear]: mergeWeeksList(prev[viewYear] || [], incomingWeeks)
          }))
        }
      })
      .catch(() => {
        if (cancelled || activeYearReqIdRef.current !== requestId) return
        stateMap.set(viewYear, 'partial')
        setYearFetchStatus(prev => ({ ...prev, [viewYear]: 'partial' }))
      })
      .finally(() => {
        unsubscribe?.()
        if (activeYearReqIdRef.current === requestId) {
          activeYearReqIdRef.current = null
        }
        if (cancelled && stateMap.get(viewYear) === 'inflight') {
          stateMap.delete(viewYear)
        }
        if (!cancelled) setLoadingYear(curr => (curr === viewYear ? null : curr))
      })

    return () => {
      cancelled = true
      unsubscribe?.()
      if (activeYearReqIdRef.current === requestId) {
        activeYearReqIdRef.current = null
      }
      if (stateMap.get(viewYear) === 'inflight') {
        stateMap.delete(viewYear)
      }
    }
  }, [needsFullYearData, viewYear, yearFetchEpoch])

  // 当前学期待办仅用于「近期重要事项」，避免往期未交作业或已结束考试干扰置顶提醒
  const mergedTodos = useMemo(
    () => buildMergedTodoItems(events, manualTodos, todoCompletedIds, nowMs),
    [events, manualTodos, todoCompletedIds, nowMs]
  )

  // 合并历史事件（仅用于日历圆点、右侧详情与搜索），绝不进入「近期重要事项」
  const combinedEvents = useMemo(
    () => mergeCalendarEvents(events, yearEventsCache[viewYear]),
    [events, yearEventsCache, viewYear]
  )

  const combinedTodos = useMemo(
    () =>
      combinedEvents === events
        ? mergedTodos
        : buildMergedTodoItems(combinedEvents, manualTodos, todoCompletedIds, nowMs),
    [combinedEvents, events, mergedTodos, manualTodos, todoCompletedIds, nowMs]
  )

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

  const searchTodosBase = isSearching ? combinedTodos : mergedTodos
  const filteredTodos = useMemo(() => {
    const q = searchQuery.trim()
    if (!q) return mergedTodos
    return searchTodosBase.filter(i => {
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
  }, [mergedTodos, searchTodosBase, searchQuery, nowMs])

  const { byDate: eventsByDate } = useMemo(
    () => bucketScheduleEventsByDate(visibleEvents),
    [visibleEvents]
  )
  const { byDate: todosByDate } = useMemo(
    () => bucketTodosByDate(filteredTodos),
    [filteredTodos]
  )

  // 置顶近期重要事项：仅基于当前学期 mergedTodos，绝不混入历史考试/往期作业
  const importantItems = useMemo(
    () => getImportantUpcomingItems(mergedTodos, nowMs, 7),
    [mergedTodos, nowMs]
  )

  // 建立 todoId -> 原始 ScheduleEvent 索引，用于补充考场地点与考试类别
  const eventByTodoId = useMemo(() => {
    const map = new Map<string, ScheduleEvent>()
    for (const ev of combinedEvents) {
      if (ev.type === 'exam' || ev.type === 'assignment_ddl') {
        map.set(`${ev.type}_${ev.id}`, ev)
      }
    }
    return map
  }, [combinedEvents])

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
    for (const t of combinedTodos) m.set(t.id, t)
    return m
  }, [combinedTodos])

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
        const exEndMs = parseTodoDueMs(ex.endTime || ex.startTime)
        const exEnded = exEndMs !== null && exEndMs < nowMs
        const mapped = mergedDayTodoMap.get(tid) || {
          id: tid,
          title: ex.title || formatShortCourseTitle(ex.courseName),
          courseName: ex.courseName,
          dueAt: ex.startTime,
          source: 'exam' as const,
          completed: tid in todoCompletedIds ? Boolean(todoCompletedIds[tid]) : exEnded,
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
  }, [selectedBucket, mergedDayTodoMap, todosByDate, selectedDate, todoCompletedIds, nowMs])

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

  const dayDotsMap = useMemo(() => {
    const m = new Map<string, typeof EMPTY_DOTS>()
    const keys = new Set<string>()
    for (const k of eventsByDate.keys()) keys.add(k)
    for (const k of todosByDate.keys()) keys.add(k)
    for (const [k, entry] of Object.entries(journalByDate)) {
      if (hasJournalContent(entry)) keys.add(k)
    }
    for (const dk of keys) {
      const hasJournal = hasJournalContent(journalByDate[dk])
      const dots = getUnifiedDaySummary(
        eventsByDate.get(dk),
        todosByDate.get(dk),
        todoCompletedIds,
        undefined,
        hasJournal
      ).dots
      if (dots.length > 0) m.set(dk, dots)
    }
    return m
  }, [eventsByDate, todosByDate, todoCompletedIds, journalByDate])

  const dayChipsMap = useMemo(() => {
    const m = new Map<string, CalendarDayChipsResult>()
    const keys = new Set<string>()
    for (const k of eventsByDate.keys()) keys.add(k)
    for (const k of todosByDate.keys()) keys.add(k)
    for (const dk of keys) {
      const info = getDayEventChips(eventsByDate.get(dk), todosByDate.get(dk), todoCompletedIds, 2)
      if (info.chips.length > 0) m.set(dk, info)
    }
    return m
  }, [eventsByDate, todosByDate, todoCompletedIds])

  const getDayDots = useCallback(
    (dk: string) => dayDotsMap.get(dk) ?? EMPTY_DOTS,
    [dayDotsMap]
  )

  const getDayChips = useCallback(
    (dk: string) => dayChipsMap.get(dk),
    [dayChipsMap]
  )

  const getDayJournalMeta = useCallback(
    (dk: string) => {
      const j = journalByDate[dk]
      return hasJournalContent(j) ? { hasJournal: true, mood: j.mood } : undefined
    },
    [journalByDate]
  )

  const isDayHighlighted = useMemo(
    () =>
      isSearching
        ? (dk: string) =>
            (eventsByDate.get(dk)?.totalCount || 0) +
              (todosByDate.get(dk)?.filter(t => t.source === 'manual').length || 0) >
            0
        : undefined,
    [isSearching, eventsByDate, todosByDate]
  )

  const matchedCourseActivityEvents = useMemo(
    () => visibleEvents.filter(ev => ev.type === 'course' || ev.type === 'activity'),
    [visibleEvents]
  )

  const dayItemCount =
    (selectedBucket?.courses.length || 0) +
    (selectedBucket?.activities.length || 0) +
    dayUnifiedTasks.length

  const searchMatchesCount = filteredTodos.length + matchedCourseActivityEvents.length

  // 动态空间分配：选中日期无日程时，将多余纵向空间让给上方「近期重要事项」（默认展开至 8 条）
  const defaultImportantLimit = !isSearching && dayItemCount === 0 ? 8 : 4
  const displayedImportantItems = expandAllImportant
    ? importantItems
    : importantItems.slice(0, defaultImportantLimit)

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
      {/* 左栏（约 60%）：高清透画细线网格月历或 3×4 年历，粒度切换已固定在顶栏中央 */}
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
            onShiftMonth={handleStepMonth}
            onGoToday={handleGoToday}
            getDayDots={getDayDots}
            getDayChips={getDayChips}
            getDayJournalMeta={getDayJournalMeta}
            isDayHighlighted={isDayHighlighted}
            headerBadge={
              selectedWeekTitle &&
              selectedDate.startsWith(`${viewYear}-${String(viewMonth).padStart(2, '0')}-`)
                ? selectedWeekTitle
                : undefined
            }
            legendItems={UNIFIED_CALENDAR_LEGEND}
            onOpenArtworkModal={setArtworkModalMonth}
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
            getDayDots={getDayDots}
            legendItems={UNIFIED_CALENDAR_LEGEND}
            activeMonthToScroll={viewYear === todayParts.year ? todayParts.month : null}
            headerStatusText={
              loadingYear === viewYear
                ? `正在同步 ${viewYear} 年往期校历与课表…`
                : yearFetchStatus[viewYear] === 'partial'
                  ? formatYearPartialSyncHint(yearPartialSources[viewYear], Boolean(auth?.loggedIn))
                  : undefined
            }
          />
        )}
      </div>

      {/* 右栏（约 40%）：Flex 纵向动态空间分配 + 清晰两行结构 + 右对齐紧迫度分级倒计时 */}
      <aside
        aria-label="重要事项与当日待办详情"
        className="lg:col-span-5 lg:border-l lg:border-bd lg:pl-6 pt-1 flex flex-col gap-5"
      >
        {/* 1. 打开即见：近期重要事项置顶高亮区（考试 / 临期作业 / 紧急待办） */}
        {!isSearching && importantItems.length > 0 && (
          <section aria-label="近期重要事项" className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-rose-500" aria-hidden="true" />
                <h3 className="text-[15px] font-bold text-text-1">近期重要事项</h3>
                <span className="rounded-md bg-rose-500/12 px-2 py-0.5 text-xs font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                  {importantItems.length}
                </span>
              </div>
              {importantItems.length > defaultImportantLimit && (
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
                const cd = getCountdownTier(item.dueAt, nowMs, item.source)
                const itemDateKey = parseLocalDateKey(item.dueAt)
                const timeStr = extractLocalTimeText(item.dueAt)
                const linkedEv = eventByTodoId.get(item.id)
                const display = formatScheduleCardDisplay({
                  title: item.title,
                  courseName: item.courseName,
                  source: item.source,
                  examType: linkedEv?.examType
                })
                const isCheckable = item.source === 'canvas' || item.source === 'manual'
                const barColorCls =
                  item.source === 'exam'
                    ? 'bg-rose-500'
                    : item.source === 'manual'
                      ? 'bg-emerald-500'
                      : 'bg-amber-500'

                return (
                  <div
                    key={`important-${item.id}`}
                    className="relative flex items-center gap-3 overflow-hidden rounded-xl border border-bd bg-surface-1 px-3.5 py-2.5 pl-4 shadow-2xs transition-colors hover:border-bd-strong"
                  >
                    <span
                      aria-hidden="true"
                      className={`absolute left-0 top-2 bottom-2 w-[3.5px] rounded-r ${barColorCls}`}
                    />

                    {isCheckable && (
                      <button
                        type="button"
                        onClick={() => toggleTodoCompleted(item.id)}
                        aria-label={`标记 ${display.primaryTitle} 为已完成`}
                        className="flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-md border border-bd-strong bg-surface-1 hover:border-accent transition-colors cursor-pointer"
                      />
                    )}

                    <div className="min-w-0 flex-1 space-y-1">
                      {/* 第一行：类型图标胶囊 + 清洗去重后的主标题 */}
                      <div className="flex items-center gap-2 min-w-0">
                        <ScheduleTypeBadge kind={item.source} />
                        <span className="truncate text-[14px] font-semibold text-text-1 leading-snug" title={display.primaryTitle}>
                          {display.primaryTitle}
                        </span>
                      </div>

                      {/* 第二行：去重后的次要元数据（仅未包含在标题中的课程名、时间与考场） */}
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-text-2">
                        {display.secondaryCourse && (
                          <span className="truncate max-w-[140px]">{display.secondaryCourse}</span>
                        )}
                        {itemDateKey && (
                          <button
                            type="button"
                            onClick={() => handleSelectDate(itemDateKey)}
                            className="font-mono text-text-2 hover:text-accent hover:underline cursor-pointer tabular-nums"
                            title="点击在日历中定位该日期"
                          >
                            {formatChineseDateMeta(itemDateKey).monthDay} {timeStr}
                          </button>
                        )}
                        {linkedEv?.location && (
                          <span className="truncate max-w-[150px] text-text-3">{linkedEv.location}</span>
                        )}
                      </div>
                    </div>

                    {/* 右侧垂直居中：3 级紧迫度倒计时胶囊 + 外链入口 */}
                    <div className="flex shrink-0 items-center gap-1.5 self-center">
                      {cd.label && cd.tier !== 'none' && (
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap tabular-nums ${getCountdownBadgeClasses(
                            cd.tier
                          )}`}
                        >
                          {cd.label}
                        </span>
                      )}
                      {item.url && isSafeExternalUrl(item.url) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (item.url) openExternalSafe(item.url)
                          }}
                          title="在浏览器打开"
                          aria-label={`打开 ${display.primaryTitle} 链接`}
                          className="rounded-lg p-1 text-xs font-medium text-text-3 hover:bg-surface-2 hover:text-accent cursor-pointer"
                        >
                          ↗
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )}

        {/* 2. 选中日期当日日程详情（无日程时自动收紧为空状态条，把空间让给上方重要事项） */}
        <section aria-label="选中日期详情" className="space-y-3">
          <div className="flex items-center justify-between gap-2 border-t border-bd pt-4 first:border-t-0 first:pt-0">
            {isSearching ? (
              <div>
                <h3 className="text-base font-bold text-text-1">
                  搜索匹配（“{searchQuery.trim()}”）
                </h3>
                <p className="mt-0.5 text-xs text-text-2">共找到 {searchMatchesCount} 项日程与待办</p>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <h3 className="text-base font-bold text-text-1 whitespace-nowrap">
                  {selectedDateMeta.monthDay}
                </h3>
                <span className="text-xs font-medium text-text-2 whitespace-nowrap">
                  {selectedDateMeta.weekday}
                  {selectedWeekTitle ? ` · ${selectedWeekTitle}` : ''}
                </span>
                {selectedDate === todayKey && (
                  <span className="rounded-md bg-accent/12 px-2 py-0.5 text-[11px] font-semibold text-accent">
                    今天
                  </span>
                )}
              </div>
            )}

            <span className="rounded-lg bg-surface-2 px-2 py-0.5 text-xs font-semibold text-text-2 tabular-nums shrink-0">
              {isSearching ? `${searchMatchesCount} 项` : `${dayItemCount} 项`}
            </span>
          </div>

          <div className="space-y-3.5">
            {isSearching ? (
              searchMatchesCount === 0 ? (
                <p className="py-5 text-center text-xs text-text-3">
                  未找到匹配“{searchQuery.trim()}”的课程、活动或待办
                </p>
              ) : (
                <div className="space-y-2">
                  {filteredTodos.map(item => {
                    const itemDk = parseLocalDateKey(item.dueAt)
                    const timeStr = extractLocalTimeText(item.dueAt)
                    const linkedEv = eventByTodoId.get(item.id)
                    const display = formatScheduleCardDisplay({
                      title: item.title,
                      courseName: item.courseName,
                      source: item.source,
                      examType: linkedEv?.examType
                    })
                    const isCheckable = item.source === 'canvas' || item.source === 'manual'
                    return (
                      <div key={item.id} className="flex items-center gap-2.5 rounded-xl border border-bd bg-surface-1 px-3 py-2.5">
                        {isCheckable && (
                          <button
                            type="button"
                            onClick={() => toggleTodoCompleted(item.id)}
                            aria-label={item.completed ? `标记 ${display.primaryTitle} 为未完成` : `标记 ${display.primaryTitle} 为已完成`}
                            className={`flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-md border cursor-pointer ${
                              item.completed
                                ? 'border-emerald-500 bg-emerald-500 text-white'
                                : 'border-bd-strong bg-surface-1'
                            }`}
                          >
                            {item.completed && <span className="text-[11px]">✓</span>}
                          </button>
                        )}
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2 min-w-0">
                            <ScheduleTypeBadge kind={item.source} />
                            <span
                              className={`truncate text-[14px] font-semibold ${
                                item.completed ? 'line-through text-text-3' : 'text-text-1'
                              }`}
                            >
                              {display.primaryTitle}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-text-2">
                            {display.secondaryCourse && <span>{display.secondaryCourse}</span>}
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
                  {matchedCourseActivityEvents.slice(0, 20).map(ev => {
                    const evDk = parseLocalDateKey(ev.startTime)
                    const display = formatScheduleCardDisplay({
                      title: ev.courseName || ev.title,
                      source: ev.type === 'activity' ? 'activity' : 'course'
                    })
                    return (
                      <div key={`${ev.id}_${ev.startTime}`} className="flex items-center justify-between gap-2 rounded-xl border border-bd bg-surface-1 px-3 py-2.5">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2 min-w-0">
                            <ScheduleTypeBadge kind={ev.type === 'activity' ? 'activity' : 'course'} />
                            <span className="truncate text-[14px] font-semibold text-text-1">
                              {display.primaryTitle}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-text-2">
                            {ev.location && <span>{ev.location}</span>}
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
              <div className="rounded-xl border border-bd bg-surface-2/40 px-3.5 py-3 text-xs text-text-3">
                当天暂无日程安排
              </div>
            ) : (
              <>
                {selectedBucket && selectedBucket.courses.length > 0 && (
                  <section aria-label="今日课程" className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold text-text-2">
                      <span className="inline-flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full bg-blue-500" aria-hidden="true" />
                        <span>今日课程</span>
                      </span>
                      <span className="tabular-nums text-text-3">{selectedBucket.courses.length} 节</span>
                    </div>
                    <div className="space-y-1.5">
                      {selectedBucket.courses.map(ev => (
                        <button
                          key={`${ev.id}_${ev.startTime}`}
                          type="button"
                          onClick={() => handleOpenCourseModal(ev.courseName || ev.title)}
                          className="relative flex w-full items-center justify-between gap-3 overflow-hidden rounded-xl border border-bd bg-surface-1 px-3.5 py-2.5 pl-4 text-left group hover:border-bd-strong transition-colors cursor-pointer"
                          title="点击查看课程全学期课表与作业明细"
                        >
                          <span aria-hidden="true" className="absolute left-0 top-2 bottom-2 w-[3.5px] rounded-r bg-blue-500" />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-2 min-w-0">
                              <ScheduleTypeBadge kind="course" />
                              <span className="truncate text-[14px] font-semibold text-text-1 group-hover:text-accent transition-colors">
                                {formatShortCourseTitle(ev.courseName || ev.title)}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2.5 text-xs text-text-2">
                              {ev.location && <span>{ev.location}</span>}
                              {ev.teacher && <span className="text-text-3">{ev.teacher}</span>}
                            </div>
                          </div>
                          <span className="shrink-0 font-mono text-xs font-semibold text-accent tabular-nums">
                            {formatTimeRange(ev.startTime, ev.endTime)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {selectedBucket && selectedBucket.activities.length > 0 && (
                  <section aria-label="讲座活动" className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold text-text-2">
                      <span className="inline-flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full bg-purple-500" aria-hidden="true" />
                        <span>讲座活动</span>
                      </span>
                      <span className="tabular-nums text-text-3">{selectedBucket.activities.length} 场</span>
                    </div>
                    <div className="space-y-1.5">
                      {selectedBucket.activities.map(ev => (
                        <div
                          key={`${ev.id}_${ev.startTime}`}
                          className="relative flex items-center justify-between gap-3 overflow-hidden rounded-xl border border-bd bg-surface-1 px-3.5 py-2.5 pl-4"
                        >
                          <span aria-hidden="true" className="absolute left-0 top-2 bottom-2 w-[3.5px] rounded-r bg-purple-500" />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-2 min-w-0">
                              <ScheduleTypeBadge kind="activity" />
                              <span className="truncate text-[14px] font-semibold text-text-1">
                                {ev.title}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2.5 text-xs text-text-2">
                              <span className="font-mono text-purple-600 dark:text-purple-400 tabular-nums">
                                {formatTimeRange(ev.startTime, ev.endTime)}
                              </span>
                              {ev.location && <span>{ev.location}</span>}
                            </div>
                          </div>
                          {ev.htmlUrl && isSafeExternalUrl(ev.htmlUrl) && (
                            <button
                              type="button"
                              onClick={() => {
                                if (ev.htmlUrl) openExternalSafe(ev.htmlUrl)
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
                  <section aria-label="作业与待办" className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold text-text-2">
                      <span className="inline-flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden="true" />
                        <span>考试与待办</span>
                      </span>
                      <span className="tabular-nums text-text-3">{dayUnifiedTasks.length} 项</span>
                    </div>
                    <div className="space-y-1.5">
                      {dayUnifiedTasks.map(({ todo, event, kind }) => {
                        const cd = getCountdownTier(todo.dueAt, nowMs, kind)
                        const timeText =
                          kind === 'exam' && event
                            ? formatTimeRange(event.startTime, event.endTime)
                            : extractLocalTimeText(todo.dueAt)
                        const linkUrl = todo.url || event?.htmlUrl
                        const display = formatScheduleCardDisplay({
                          title: todo.title,
                          courseName: todo.courseName,
                          source: kind,
                          examType: event?.examType
                        })
                        const isCheckable = kind === 'canvas' || kind === 'manual'
                        const barColorCls =
                          kind === 'exam'
                            ? 'bg-rose-500'
                            : kind === 'manual'
                              ? 'bg-emerald-500'
                              : 'bg-amber-500'

                        return (
                          <div
                            key={todo.id}
                            className={`relative flex items-center gap-2.5 overflow-hidden rounded-xl border border-bd bg-surface-1 px-3.5 py-2.5 pl-4 transition-opacity ${
                              todo.completed && isCheckable ? 'opacity-65' : ''
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`absolute left-0 top-2 bottom-2 w-[3.5px] rounded-r ${barColorCls}`}
                            />

                            {isCheckable && (
                              <button
                                type="button"
                                onClick={() => toggleTodoCompleted(todo.id)}
                                aria-label={
                                  todo.completed
                                    ? `标记 ${display.primaryTitle} 为未完成`
                                    : `标记 ${display.primaryTitle} 为已完成`
                                }
                                aria-pressed={todo.completed}
                                className={`flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-md border transition-colors cursor-pointer ${
                                  todo.completed
                                    ? 'border-emerald-500 bg-emerald-500 text-white'
                                    : 'border-bd-strong hover:border-accent bg-surface-1'
                                }`}
                              >
                                {todo.completed && (
                                  <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M3.5 8.5L6.5 11.5L12.5 4.5" />
                                  </svg>
                                )}
                              </button>
                            )}

                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <ScheduleTypeBadge kind={kind} />
                                <span
                                  className={`truncate text-[14px] leading-snug ${
                                    todo.completed && isCheckable
                                      ? 'line-through text-text-3 font-medium'
                                      : 'font-semibold text-text-1'
                                  }`}
                                  title={display.primaryTitle}
                                >
                                  {display.primaryTitle}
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
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-text-2">
                                {display.secondaryCourse && (
                                  <span className="truncate max-w-[140px]">{display.secondaryCourse}</span>
                                )}
                                {timeText && <span className="font-mono tabular-nums">{timeText}</span>}
                                {event?.location && <span className="text-text-3">{event.location}</span>}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5 self-center">
                              {!(todo.completed && isCheckable) && cd.label && cd.tier !== 'none' && (
                                <span
                                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap tabular-nums ${getCountdownBadgeClasses(
                                    cd.tier
                                  )}`}
                                >
                                  {cd.label}
                                </span>
                              )}
                              {linkUrl && isSafeExternalUrl(linkUrl) && (
                                <button
                                  type="button"
                                  onClick={() => openExternalSafe(linkUrl)}
                                  title="在浏览器打开"
                                  aria-label={`打开 ${display.primaryTitle} 链接`}
                                  className="rounded-lg p-1 text-xs font-medium text-text-3 hover:bg-surface-2 hover:text-accent cursor-pointer"
                                >
                                  ↗
                                </button>
                              )}
                              {kind === 'manual' && (
                                <button
                                  type="button"
                                  onClick={() => removeManualTodo(todo.id)}
                                  title="删除此条个人待办"
                                  aria-label={`删除 ${display.primaryTitle}`}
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

      <CalendarArtworkModal
        open={artworkModalMonth !== null}
        month={artworkModalMonth ?? viewMonth}
        year={viewYear}
        onChangeMonth={setArtworkModalMonth}
        onClose={() => setArtworkModalMonth(null)}
      />
    </div>
  )
}
