import type { ScheduleEvent, TodoItem } from '@shared/types'

/**
 * 解析截止日期字符串为毫秒时间戳；兼容 "YYYY-MM-DD HH:mm" 与 ISO-8601。
 */
export function parseTodoDueMs(dueAt?: string): number | null {
  if (!dueAt) return null
  const normalized = dueAt.trim().includes('T') ? dueAt.trim() : dueAt.trim().replace(' ', 'T')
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
