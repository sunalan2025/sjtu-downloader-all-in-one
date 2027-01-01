import type { ScheduleEvent, TodoItem } from '@shared/types'
import { cleanParenthesesInTitle } from '@shared/utils'

export type CountdownTier = 'critical' | 'warning' | 'calm' | 'muted' | 'none'

export interface CountdownBadgeInfo {
  label: string
  tier: CountdownTier
}

export interface FormattedScheduleCardText {
  primaryTitle: string
  secondaryCourse?: string
}

function normalizeDedupToken(raw?: string | null): string {
  if (!raw) return ''
  return cleanParenthesesInTitle(raw)
    .replace(/（[^）]*）|\([^)]*\)/g, '')
    .replace(/\d+班/g, '')
    .replace(/[\s·\-_:：,，。/]+/g, '')
    .trim()
    .toLowerCase()
}

/**
 * 清洗日程/待办展示标题：剥离 [考试]/[作业] 等冗余前缀，提取考试类型并格式化为「类型 · 课程名」，
 * 若主标题已包含课程名则自动省略副标题中的重复课程名，避免双行重复。
 */
export function formatScheduleCardDisplay(input: {
  title?: string | null
  courseName?: string | null
  source?: TodoItem['source'] | 'course' | 'activity'
  examType?: string | null
}): FormattedScheduleCardText {
  const rawTitle = typeof input.title === 'string' ? input.title.trim() : ''
  const rawCourse = typeof input.courseName === 'string' ? input.courseName.trim() : ''
  const cleanCourse = rawCourse ? cleanParenthesesInTitle(rawCourse).trim() || rawCourse : ''

  // 剥离前导方括号标签（如 [考试]、[作业]、[待办]）
  let stripped = rawTitle
    .replace(/^(?:[[【]\s*(?:考试|作业|待办|讲座|活动|课程|DDL)\s*[\]】]\s*)+/i, '')
    .trim()

  if (input.source === 'exam') {
    // 提取尾部括号内的考试类别（如 "(期末考试)"、"（期中随堂考）"）
    let examLabel = typeof input.examType === 'string' ? input.examType.trim() : ''
    const trailingExamMatch = stripped.match(/\s*[（(]([^()（）]*(?:考|测验|答辩)[^()（）]*)[)）]\s*$/)
    if (trailingExamMatch) {
      if (!examLabel) examLabel = trailingExamMatch[1].trim()
      stripped = stripped.slice(0, trailingExamMatch.index).trim()
    }
    const cleanSubject = stripped ? cleanParenthesesInTitle(stripped).trim() || stripped : ''
    const isGenericExamTitle = /^(?:期末|期中|随堂|补考|缓考)?(?:考试|测验)?$/.test(cleanSubject)
    if (!examLabel && isGenericExamTitle && cleanSubject) {
      examLabel = cleanSubject
    }

    const subject = !isGenericExamTitle && cleanSubject ? cleanSubject : cleanCourse
    const primaryTitle =
      examLabel && subject
        ? subject.includes(examLabel)
          ? subject
          : `${examLabel} · ${subject}`
        : subject || examLabel || '考试安排'

    const primaryToken = normalizeDedupToken(primaryTitle)
    const courseToken = normalizeDedupToken(cleanCourse)
    const courseBaseToken = normalizeDedupToken(cleanCourse.split(/\s+/)[0])
    const isCourseAlreadyCovered =
      !courseToken ||
      primaryToken.includes(courseToken) ||
      courseToken.includes(primaryToken) ||
      (courseBaseToken.length >= 2 && primaryToken.includes(courseBaseToken))

    return {
      primaryTitle,
      secondaryCourse: isCourseAlreadyCovered ? undefined : cleanCourse
    }
  }

  // 非考试条目：规范「XX作业-具体名称」为「XX作业 · 具体名称」
  if (stripped) {
    stripped = stripped.replace(/^(.+?作业)\s*[-—–]\s*(.+)$/, '$1 · $2').trim()
  }
  const primaryTitle = stripped || cleanCourse || '未命名日程'
  const primaryToken = normalizeDedupToken(primaryTitle)
  const courseToken = normalizeDedupToken(cleanCourse)
  const courseBaseToken = normalizeDedupToken(cleanCourse.split(/\s+/)[0])
  const isCourseAlreadyCovered =
    !courseToken ||
    primaryToken.includes(courseToken) ||
    (courseBaseToken.length >= 3 && primaryToken.includes(courseBaseToken))

  return {
    primaryTitle,
    secondaryCourse: isCourseAlreadyCovered ? undefined : cleanCourse
  }
}

/**
 * 计算右侧倒计时胶囊的展示文案与紧迫度分级：
 * - critical: 已逾期或 ≤3 天（高对比暖红/橙）
 * - warning: 4–7 天（柔和琥珀/暖红）
 * - calm: >7 天（浅蓝或中性浅灰）
 * - muted: 考试已结束
 */
export function getCountdownTier(
  dueAt?: string,
  now = Date.now(),
  source?: TodoItem['source']
): CountdownBadgeInfo {
  const dueMs = parseTodoDueMs(dueAt)
  if (dueMs === null) return { label: '', tier: 'none' }

  const base = formatTodoCountdown(dueAt, now, source)
  const diffMs = dueMs - now
  if (diffMs < 0) {
    return source === 'exam'
      ? { label: base.label, tier: 'muted' }
      : { label: base.label, tier: 'critical' }
  }

  const remainingDays = diffMs / 86_400_000
  if (remainingDays <= 3) return { label: base.label, tier: 'critical' }
  if (remainingDays <= 7) return { label: base.label, tier: 'warning' }
  return { label: base.label, tier: 'calm' }
}

/**
 * 解析截止日期字符串为毫秒时间戳；兼容 "YYYY-MM-DD HH:mm" 与 ISO-8601。
 */
export function parseTodoDueMs(dueAt?: string): number | null {
  if (!dueAt) return null
  const trimmed = dueAt.trim()
  if (!trimmed) return null
  // 纯日期字符串按本地当日 23:59:59.999 解析，避免 JS 默认按 UTC 零点解析造成早 8 小时过期
  const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (dateOnly) {
    const year = Number(dateOnly[1])
    const month = Number(dateOnly[2])
    const day = Number(dateOnly[3])
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return new Date(year, month - 1, day, 23, 59, 59, 999).getTime()
    }
    return null
  }
  const normalized = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T')
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : null
}

/**
 * 格式化剩余或逾期时长，供待办看板展示。
 * 考试条目时间已过时直接归为「已结束」，绝不标红为「已逾期」。
 */
export function formatTodoCountdown(
  dueAt?: string,
  now = Date.now(),
  source?: TodoItem['source']
): {
  label: string
  urgency: 'overdue' | 'soon' | 'normal' | 'none'
} {
  const dueMs = parseTodoDueMs(dueAt)
  if (dueMs === null) return { label: '无截止时间', urgency: 'none' }
  const diffMs = dueMs - now
  if (diffMs < 0) {
    if (source === 'exam') {
      return { label: '已结束', urgency: 'none' }
    }
    const hoursAgo = Math.max(1, Math.floor(Math.abs(diffMs) / 3_600_000))
    const label = hoursAgo >= 24 ? `已逾期 ${Math.floor(hoursAgo / 24)} 天` : `已逾期 ${hoursAgo} 小时`
    return { label, urgency: 'overdue' }
  }
  const mins = Math.max(1, Math.floor(diffMs / 60_000))
  if (mins < 60) return { label: `剩余 ${mins} 分钟`, urgency: 'soon' }
  const hours = Math.floor(diffMs / 3_600_000)
  if (hours < 24) return { label: `剩余 ${hours} 小时`, urgency: 'soon' }
  const days = Math.floor(hours / 24)
  return { label: `剩余 ${days} 天`, urgency: days <= 2 ? 'soon' : 'normal' }
}

/**
 * 合并来自课表/Canvas DDL/考试与个人手动录入的待办列表，按未完成→临期升序→无截止→已完成/已结束排序。
 * 已过结束时间的考试自动归为已结束（不再出现在未完成与逾期清单中）。
 */
export function buildMergedTodoItems(
  events: ScheduleEvent[],
  manualTodos: TodoItem[],
  completedIds: Record<string, boolean>,
  now = Date.now()
): TodoItem[] {
  const derived: TodoItem[] = []
  const seen = new Set<string>()

  for (const ev of events) {
    if (ev.type !== 'assignment_ddl' && ev.type !== 'exam') continue
    const id = `${ev.type}_${ev.id}`
    if (seen.has(id)) continue
    seen.add(id)
    const isExam = ev.type === 'exam'
    const submitted = ev.submissionStatus === 'submitted' || ev.submissionStatus === 'graded'
    const examEndMs = isExam ? parseTodoDueMs(ev.endTime || ev.startTime) : null
    const examEnded = isExam && examEndMs !== null && examEndMs < now
    const isCompleted = id in completedIds ? Boolean(completedIds[id]) : (isExam ? examEnded : submitted)
    derived.push({
      id,
      title: ev.title,
      courseName: ev.courseName,
      dueAt: ev.startTime || ev.endTime,
      source: isExam ? 'exam' : 'canvas',
      completed: isCompleted,
      createdAt: 0,
      url: ev.htmlUrl,
      submitted
    })
  }

  const all = [...manualTodos, ...derived]
  return all.sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1
    const aMs = parseTodoDueMs(a.dueAt)
    const bMs = parseTodoDueMs(b.dueAt)
    if (aMs !== null && bMs !== null) return aMs - bMs
    if (aMs !== null) return -1
    if (bMs !== null) return 1
    return (b.createdAt || 0) - (a.createdAt || 0)
  })
}

/**
 * 判断待办项是否处于「临期或逾期」视图范围（未完成且处于 48h 临期或已逾期；考试已结束不计入逾期）。
 */
export function isUrgentOrOverdueTodo(item: TodoItem, now = Date.now()): boolean {
  if (item.completed) return false
  const cd = formatTodoCountdown(item.dueAt, now, item.source)
  return cd.urgency === 'soon' || cd.urgency === 'overdue'
}

/**
 * 统计处于临期窗口内（默认 48 小时内）或已逾期 24h 内且尚未完成的待办数（供顶栏角标使用，已结束考试不计入）。
 */
export function getUrgentTodoCount(items: TodoItem[], hoursAhead = 48, now = Date.now()): number {
  const horizonMs = now + hoursAhead * 3_600_000
  const recentPastMs = now - 24 * 3_600_000
  let count = 0
  for (const item of items) {
    if (item.completed) continue
    const dueMs = parseTodoDueMs(item.dueAt)
    if (dueMs === null) continue
    if (item.source === 'exam' && dueMs < now) continue
    if (dueMs <= horizonMs && dueMs >= recentPastMs) {
      count++
    }
  }
  return count
}

export function todoNotifyKey(item: TodoItem): string {
  return `${item.id}::${item.dueAt || ''}`
}

/**
 * 筛选需要弹出桌面系统提醒的待办（尚未完成、距离截止在提醒窗口内、且未提醒过）。
 */
export function pickPendingDueNotifications(
  items: TodoItem[],
  notifiedKeys: Record<string, number>,
  hoursBefore = 24,
  now = Date.now()
): TodoItem[] {
  const windowMs = Math.max(1, hoursBefore) * 3_600_000
  const out: TodoItem[] = []
  for (const item of items) {
    if (item.completed) continue
    const dueMs = parseTodoDueMs(item.dueAt)
    if (dueMs === null) continue
    const remaining = dueMs - now
    if (remaining > 0 && remaining <= windowMs) {
      if (!notifiedKeys[todoNotifyKey(item)]) {
        out.push(item)
      }
    }
  }
  return out
}
