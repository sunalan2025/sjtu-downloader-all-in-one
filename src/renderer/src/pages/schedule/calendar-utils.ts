import type { ScheduleEvent, ScheduleWeek, TodoItem } from '@shared/types'
import { cleanParenthesesInTitle } from '@shared/utils'
import { isUrgentOrOverdueTodo, parseTodoDueMs } from './todo-utils'

export const CALENDAR_WEEKDAYS_MON_FIRST = ['一', '二', '三', '四', '五', '六', '日'] as const

const CHINESE_WEEKDAYS_SUN_FIRST = [
  '星期日',
  '星期一',
  '星期二',
  '星期三',
  '星期四',
  '星期五',
  '星期六'
] as const

const SHORT_WEEKDAYS_SUN_FIRST = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

export interface CalendarDot {
  key: string
  label: string
  colorClass: string
  count: number
}

export interface CalendarLegendItem {
  key: string
  label: string
  colorClass: string
}

export interface MonthGridCell {
  dateKey: string
  day: number
  /** 0 = 周一 .. 6 = 周日 */
  weekdayIndex: number
}

export interface DayScheduleBucket {
  courses: ScheduleEvent[]
  activities: ScheduleEvent[]
  assignments: ScheduleEvent[]
  exams: ScheduleEvent[]
  totalCount: number
}

export const TODO_CALENDAR_LEGEND: CalendarLegendItem[] = [
  { key: 'done', label: '已完成', colorClass: 'bg-emerald-500' },
  { key: 'pending', label: '待完成', colorClass: 'bg-rose-500' },
  { key: 'noteOrUrgent', label: '随笔与临期', colorClass: 'bg-amber-500' }
]

export const SEMESTER_CALENDAR_LEGEND: CalendarLegendItem[] = [
  { key: 'course', label: '排课', colorClass: 'bg-blue-500' },
  { key: 'activity', label: '讲座活动', colorClass: 'bg-purple-500' },
  { key: 'assignment_ddl', label: '作业截止', colorClass: 'bg-amber-500' },
  { key: 'exam', label: '考试', colorClass: 'bg-rose-500' }
]

export const UNIFIED_CALENDAR_LEGEND: CalendarLegendItem[] = [
  { key: 'course', label: '排课', colorClass: 'bg-blue-500' },
  { key: 'activity', label: '讲座', colorClass: 'bg-purple-500' },
  { key: 'assignment_ddl', label: '作业', colorClass: 'bg-amber-500' },
  { key: 'exam', label: '考试', colorClass: 'bg-rose-500' },
  { key: 'manual', label: '个人待办', colorClass: 'bg-emerald-500' },
  { key: 'journal', label: '日记', colorClass: 'bg-cyan-500' }
]

export interface CalendarDayPreview {
  label: string
  toneClass: string
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function toLocalDateKey(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`
}

export function getTodayLocalDateKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs)
  return toLocalDateKey(d.getFullYear(), d.getMonth() + 1, d.getDate())
}

export function parseDateKeyParts(
  dateKey?: string | null
): { year: number; month: number; day: number } | null {
  if (!dateKey) return null
  const m = dateKey.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return { year, month, day }
}

/**
 * 解析事件/待办日期为本地 YYYY-MM-DD（规避 JS `new Date('YYYY-MM-DD')` 默认按 UTC 零点解析导致的跨时区漂移）。
 * 含显式时区偏移或 Z 结尾的 ISO 时间戳则会按本地时区投影提取日历日期。
 */
export function parseLocalDateKey(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  const plainDateMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (plainDateMatch) {
    const [, y, m, d] = plainDateMatch
    if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      return `${y}-${m}-${d}`
    }
    return null
  }

  const wallClockMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/
  )
  if (wallClockMatch) {
    const [, y, m, d] = wallClockMatch
    if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      return `${y}-${m}-${d}`
    }
    return null
  }

  const ms = parseTodoDueMs(trimmed)
  if (ms === null) return null
  return getTodayLocalDateKey(ms)
}

export function extractLocalTimeText(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  const wallMatch = trimmed.match(/^\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2})(?::\d{2})?(?:\.\d+)?$/)
  if (wallMatch) return wallMatch[1]
  const ms = parseTodoDueMs(trimmed)
  if (ms === null) return ''
  const d = new Date(ms)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

export function shiftMonth(
  year: number,
  month: number,
  delta: number
): { year: number; month: number } {
  const d = new Date(year, month - 1 + delta, 1)
  return { year: d.getFullYear(), month: d.getMonth() + 1 }
}

/** 按天数前后平移 YYYY-MM-DD 本地日期键 */
export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const parts = parseDateKeyParts(dateKey)
  if (!parts) return dateKey
  const d = new Date(parts.year, parts.month - 1, parts.day + deltaDays)
  return toLocalDateKey(d.getFullYear(), d.getMonth() + 1, d.getDate())
}

/** 0 = 周一 .. 6 = 周日 */
export function getMondayWeekdayIndex(year: number, month: number, day: number): number {
  const dayOfWeek = new Date(year, month - 1, day).getDay()
  return (dayOfWeek + 6) % 7
}

export function buildMonthGridCells(
  year: number,
  month: number,
  fixedSixRows = true
): Array<MonthGridCell | null> {
  const daysCount = getDaysInMonth(year, month)
  const leadingBlanks = getMondayWeekdayIndex(year, month, 1)
  const cells: Array<MonthGridCell | null> = []

  for (let i = 0; i < leadingBlanks; i++) {
    cells.push(null)
  }
  for (let day = 1; day <= daysCount; day++) {
    cells.push({
      dateKey: toLocalDateKey(year, month, day),
      day,
      weekdayIndex: (leadingBlanks + day - 1) % 7
    })
  }

  const targetTotal = fixedSixRows ? 42 : Math.ceil(cells.length / 7) * 7
  while (cells.length < targetTotal) {
    cells.push(null)
  }
  return cells
}

export function formatChineseDateMeta(dateKey: string): {
  monthDay: string
  weekday: string
  shortWeekday: string
  fullDate: string
  yearMonth: string
} {
  const parts = parseDateKeyParts(dateKey)
  if (!parts) {
    return {
      monthDay: dateKey,
      weekday: '',
      shortWeekday: '',
      fullDate: dateKey,
      yearMonth: ''
    }
  }
  const d = new Date(parts.year, parts.month - 1, parts.day)
  const dayIdx = d.getDay()
  return {
    monthDay: `${parts.month}月${parts.day}日`,
    weekday: CHINESE_WEEKDAYS_SUN_FIRST[dayIdx] || '',
    shortWeekday: SHORT_WEEKDAYS_SUN_FIRST[dayIdx] || '',
    fullDate: `${parts.year}年 ${parts.month}月${parts.day}日`,
    yearMonth: `${parts.year}年 ${parts.month}月`
  }
}

export function findMatchingWeekTitle(dateKey: string, weeks: ScheduleWeek[]): string | undefined {
  if (!dateKey || weeks.length === 0) return undefined
  for (const w of weeks) {
    const startKey = parseLocalDateKey(w.startTime)
    const endKey = parseLocalDateKey(w.endTime)
    if (startKey && endKey && dateKey >= startKey && dateKey <= endKey) {
      return w.title || `第${w.week}周`
    }
  }
  return undefined
}

export function inferSemesterBadgeForMonth(
  year: number,
  month: number,
  events: ScheduleEvent[]
): string | undefined {
  const ymPrefix = `${year}-${pad2(month)}-`
  const hasCourseOrExam = events.some(ev => {
    if (ev.type !== 'course' && ev.type !== 'exam') return false
    const dk = parseLocalDateKey(ev.startTime)
    return dk?.startsWith(ymPrefix) ?? false
  })
  if (!hasCourseOrExam) return undefined
  if (month >= 2 && month <= 6) return '春季学期'
  if (month === 7 || month === 8) return '夏季学期'
  return '秋季学期'
}

export function bucketTodosByDate(todos: TodoItem[]): {
  byDate: Map<string, TodoItem[]>
  undated: TodoItem[]
  totalDone: number
  totalPending: number
} {
  const byDate = new Map<string, TodoItem[]>()
  const undated: TodoItem[] = []
  let totalDone = 0
  let totalPending = 0

  for (const item of todos) {
    if (item.completed) totalDone += 1
    else totalPending += 1

    const dateKey = parseLocalDateKey(item.dueAt)
    if (!dateKey) {
      undated.push(item)
      continue
    }
    const list = byDate.get(dateKey)
    if (list) list.push(item)
    else byDate.set(dateKey, [item])
  }

  return { byDate, undated, totalDone, totalPending }
}

export function getTodoDotsForDay(dayTodos: TodoItem[] | undefined, nowMs: number): CalendarDot[] {
  if (!dayTodos || dayTodos.length === 0) return []
  let doneCount = 0
  let pendingCount = 0
  let noteOrUrgentCount = 0

  for (const item of dayTodos) {
    if (item.completed) {
      doneCount += 1
    } else if (item.source === 'manual' || isUrgentOrOverdueTodo(item, nowMs)) {
      noteOrUrgentCount += 1
    } else {
      pendingCount += 1
    }
  }

  const dots: CalendarDot[] = []
  if (doneCount > 0) {
    dots.push({ key: 'done', label: `已完成 ${doneCount} 项`, colorClass: 'bg-emerald-500', count: doneCount })
  }
  if (pendingCount > 0) {
    dots.push({ key: 'pending', label: `待完成 ${pendingCount} 项`, colorClass: 'bg-rose-500', count: pendingCount })
  }
  if (noteOrUrgentCount > 0) {
    dots.push({
      key: 'noteOrUrgent',
      label: `随笔与临期 ${noteOrUrgentCount} 项`,
      colorClass: 'bg-amber-500',
      count: noteOrUrgentCount
    })
  }
  return dots
}

export function bucketScheduleEventsByDate(events: ScheduleEvent[]): {
  byDate: Map<string, DayScheduleBucket>
  undatedAssignments: ScheduleEvent[]
  totalDatedEvents: number
} {
  const byDate = new Map<string, DayScheduleBucket>()
  const undatedAssignments: ScheduleEvent[] = []
  let totalDatedEvents = 0

  const ensureBucket = (dk: string): DayScheduleBucket => {
    let bucket = byDate.get(dk)
    if (!bucket) {
      bucket = { courses: [], activities: [], assignments: [], exams: [], totalCount: 0 }
      byDate.set(dk, bucket)
    }
    return bucket
  }

  for (const ev of events) {
    const dk = parseLocalDateKey(ev.startTime)
    if (!dk) {
      if (ev.type === 'assignment_ddl') undatedAssignments.push(ev)
      continue
    }
    const bucket = ensureBucket(dk)
    if (ev.type === 'course') bucket.courses.push(ev)
    else if (ev.type === 'activity') bucket.activities.push(ev)
    else if (ev.type === 'assignment_ddl') bucket.assignments.push(ev)
    else if (ev.type === 'exam') bucket.exams.push(ev)
    bucket.totalCount += 1
    totalDatedEvents += 1
  }

  for (const bucket of byDate.values()) {
    bucket.courses.sort((a, b) => a.startTime.localeCompare(b.startTime))
    bucket.activities.sort((a, b) => a.startTime.localeCompare(b.startTime))
    bucket.assignments.sort((a, b) => a.startTime.localeCompare(b.startTime))
    bucket.exams.sort((a, b) => a.startTime.localeCompare(b.startTime))
  }

  return { byDate, undatedAssignments, totalDatedEvents }
}

export function getScheduleDotsForBucket(bucket?: DayScheduleBucket): CalendarDot[] {
  if (!bucket || bucket.totalCount === 0) return []
  const dots: CalendarDot[] = []
  if (bucket.courses.length > 0) {
    dots.push({
      key: 'course',
      label: `排课 ${bucket.courses.length} 节`,
      colorClass: 'bg-blue-500',
      count: bucket.courses.length
    })
  }
  if (bucket.activities.length > 0) {
    dots.push({
      key: 'activity',
      label: `讲座活动 ${bucket.activities.length} 场`,
      colorClass: 'bg-purple-500',
      count: bucket.activities.length
    })
  }
  if (bucket.assignments.length > 0) {
    dots.push({
      key: 'assignment_ddl',
      label: `作业截止 ${bucket.assignments.length} 项`,
      colorClass: 'bg-amber-500',
      count: bucket.assignments.length
    })
  }
  if (bucket.exams.length > 0) {
    dots.push({
      key: 'exam',
      label: `考试 ${bucket.exams.length} 场`,
      colorClass: 'bg-rose-500',
      count: bucket.exams.length
    })
  }
  return dots
}

export function pickBestDefaultDateKey(dates: string[], todayKey: string): string {
  const todayParts = parseDateKeyParts(todayKey)
  if (!todayParts || dates.length === 0) return todayKey
  const todayYm = `${todayParts.year}-${pad2(todayParts.month)}-`
  if (dates.some(d => d.startsWith(todayYm))) return todayKey

  const upcoming = [...dates].filter(d => d >= todayKey).sort()
  if (upcoming.length > 0) return upcoming[0]
  const sorted = [...dates].sort()
  return sorted[0] || todayKey
}

export function formatShortCourseTitle(name?: string | null): string {
  if (!name) return ''
  return cleanParenthesesInTitle(name).trim() || name.trim()
}

/** 聚合单日全量日程与个人待办，生成统一圆点与格内单行高优先级预览 */
export function getUnifiedDaySummary(
  bucket: DayScheduleBucket | undefined,
  dayTodos: TodoItem[] | undefined,
  completedMap: Record<string, boolean> = {},
  _nowMs: number = Date.now(),
  hasJournal = false
): { dots: CalendarDot[]; preview: CalendarDayPreview | null; totalCount: number } {
  const manualList = (dayTodos || []).filter(t => t.source === 'manual')
  const dots: CalendarDot[] = []

  if (bucket && bucket.courses.length > 0) {
    dots.push({
      key: 'course',
      label: `排课 ${bucket.courses.length} 节`,
      colorClass: 'bg-blue-500',
      count: bucket.courses.length
    })
  }
  if (bucket && bucket.activities.length > 0) {
    dots.push({
      key: 'activity',
      label: `讲座 ${bucket.activities.length} 场`,
      colorClass: 'bg-purple-500',
      count: bucket.activities.length
    })
  }
  if (bucket && bucket.assignments.length > 0) {
    dots.push({
      key: 'assignment_ddl',
      label: `作业 ${bucket.assignments.length} 项`,
      colorClass: 'bg-amber-500',
      count: bucket.assignments.length
    })
  }
  if (bucket && bucket.exams.length > 0) {
    dots.push({
      key: 'exam',
      label: `考试 ${bucket.exams.length} 场`,
      colorClass: 'bg-rose-500',
      count: bucket.exams.length
    })
  }
  if (manualList.length > 0) {
    dots.push({
      key: 'manual',
      label: `个人待办 ${manualList.length} 项`,
      colorClass: 'bg-emerald-500',
      count: manualList.length
    })
  }
  if (hasJournal) {
    dots.push({
      key: 'journal',
      label: '已记日记',
      colorClass: 'bg-cyan-500',
      count: 1
    })
  }

  let preview: CalendarDayPreview | null = null
  const isEventDone = (ev: ScheduleEvent): boolean => {
    const tid = `${ev.type}_${ev.id}`
    if (tid in completedMap) return Boolean(completedMap[tid])
    if (ev.type === 'assignment_ddl') {
      return ev.submissionStatus === 'submitted' || ev.submissionStatus === 'graded'
    }
    return false
  }

  if (bucket && bucket.exams.length > 0) {
    const ex = bucket.exams[0]
    const shortCourse = formatShortCourseTitle(ex.courseName)
    const examTitle = ex.title || shortCourse
    const combinedLabel =
      shortCourse && examTitle && !examTitle.includes(shortCourse)
        ? `${shortCourse} ${examTitle}`
        : examTitle
    preview = {
      label: combinedLabel,
      toneClass: 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
    }
  } else {
    const openDdl = bucket?.assignments.find(a => !isEventDone(a))
    const openManual = manualList.find(m => !m.completed)
    if (openDdl) {
      preview = {
        label: openDdl.title,
        toneClass: 'bg-amber-500/12 text-amber-700 dark:text-amber-400'
      }
    } else if (openManual) {
      preview = {
        label: openManual.title,
        toneClass: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
      }
    } else if (bucket && bucket.activities.length > 0) {
      preview = {
        label: bucket.activities[0].title,
        toneClass: 'bg-purple-500/12 text-purple-600 dark:text-purple-400'
      }
    } else if (bucket && bucket.courses.length > 0) {
      preview = {
        label: formatShortCourseTitle(bucket.courses[0].courseName || bucket.courses[0].title),
        toneClass: 'bg-blue-500/10 text-blue-600 dark:text-blue-400'
      }
    } else if (bucket && bucket.assignments.length > 0) {
      preview = {
        label: bucket.assignments[0].title,
        toneClass: 'bg-surface-2 text-text-3 line-through'
      }
    } else if (manualList.length > 0) {
      preview = {
        label: manualList[0].title,
        toneClass: 'bg-surface-2 text-text-3 line-through'
      }
    }
  }

  const totalCount = (bucket?.totalCount || 0) + manualList.length
  return { dots, preview, totalCount }
}

/** 提取打开页面即应置顶高亮的重要未完成事项（含近14天考试、7天内到期/已逾期作业与紧急个人待办） */
export function getImportantUpcomingItems(
  mergedTodos: TodoItem[],
  nowMs: number = Date.now(),
  windowDays = 7
): TodoItem[] {
  const windowEndMs = nowMs + windowDays * 86_400_000
  const examEndMs = nowMs + Math.max(windowDays, 14) * 86_400_000

  return mergedTodos
    .filter(item => {
      if (item.completed) return false
      const dueMs = parseTodoDueMs(item.dueAt)
      if (dueMs === null) return false
      if (item.source === 'exam') return dueMs <= examEndMs
      return dueMs <= windowEndMs || isUrgentOrOverdueTodo(item, nowMs)
    })
    .sort((a, b) => {
      const aExam = a.source === 'exam' ? 0 : 1
      const bExam = b.source === 'exam' ? 0 : 1
      const aMs = parseTodoDueMs(a.dueAt) ?? Number.MAX_SAFE_INTEGER
      const bMs = parseTodoDueMs(b.dueAt) ?? Number.MAX_SAFE_INTEGER
      const aOverdue = aMs < nowMs ? 0 : 1
      const bOverdue = bMs < nowMs ? 0 : 1
      // 已逾期未完成事项（含逾期作业）优先排在最上方，其次即将到来的考试与临期任务
      if (aOverdue !== bOverdue) return aOverdue - bOverdue
      if (aOverdue === 0 && bOverdue === 0) return bMs - aMs
      if (aExam !== bExam && Math.abs(aMs - bMs) <= 2 * 86_400_000) return aExam - bExam
      return aMs - bMs
    })
}

export type YearFetchState = 'inflight' | 'done' | 'partial'

/** 年日历跨学期加载守卫：同一轮内 done / partial / inflight 均不再自动重复请求，彻底杜绝 partial 无限循环 */
export function shouldSkipYearBackfillFetch(state?: YearFetchState): boolean {
  return state === 'done' || state === 'partial' || state === 'inflight'
}

/** 清理年份加载缓存状态：仅清除 partial（登录恢复）或清空全部（手动刷新），返回是否有变更 */
export function clearYearFetchStates(
  map: Map<number, YearFetchState>,
  onlyPartial: boolean
): boolean {
  if (!onlyPartial) {
    const hadEntries = map.size > 0
    map.clear()
    return hadEntries
  }
  let cleared = false
  for (const [y, st] of map.entries()) {
    if (st === 'partial') {
      map.delete(y)
      cleared = true
    }
  }
  return cleared
}
