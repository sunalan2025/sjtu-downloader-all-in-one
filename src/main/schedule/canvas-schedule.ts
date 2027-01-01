import type Electron from 'electron'
import type { ScheduleEvent } from '../../shared/types'
import { safeFetch } from '../canvas/safe-fetch'
import { ensureCanvasLogin } from '../canvas/orchestrator'
import { normalizeCanvasUrl } from '../../shared/utils'

const CANVAS_BASE = 'https://oc.sjtu.edu.cn'
const COMPLETED_ASSIGNMENTS_CACHE_TTL_MS = 5 * 60 * 1000
const MAX_COMPLETED_ASSIGNMENTS_CACHE_ENTRIES = 80

const _completedCourseAssignmentsCache = new Map<number, { events: ScheduleEvent[]; time: number }>()
let _canvasScheduleCacheEpoch = 0

function writeCompletedAssignmentsCache(courseId: number, events: ScheduleEvent[]): void {
  const now = Date.now()
  for (const [k, v] of _completedCourseAssignmentsCache) {
    if (now - v.time >= COMPLETED_ASSIGNMENTS_CACHE_TTL_MS) {
      _completedCourseAssignmentsCache.delete(k)
    }
  }
  if (_completedCourseAssignmentsCache.has(courseId)) {
    _completedCourseAssignmentsCache.delete(courseId)
  }
  while (_completedCourseAssignmentsCache.size >= MAX_COMPLETED_ASSIGNMENTS_CACHE_ENTRIES) {
    const oldestKey = _completedCourseAssignmentsCache.keys().next().value
    if (oldestKey === undefined) break
    _completedCourseAssignmentsCache.delete(oldestKey)
  }
  _completedCourseAssignmentsCache.set(courseId, { events, time: now })
}

/** 清除已完成课程的作业 DDL 缓存（退出登录或手动刷新时调用） */
export function invalidateCanvasScheduleCache(): void {
  _canvasScheduleCacheEpoch++
  _completedCourseAssignmentsCache.clear()
}

export interface CanvasDeadlineFetchOptions {
  includeCompleted?: boolean
  startDate?: string
  endDate?: string
}

interface RawCanvasCourseTerm {
  start_at?: string | null
  end_at?: string | null
}

interface RawCanvasCourse {
  id: number
  name?: string
  course_code?: string
  title?: string
  access_restricted_by_date?: boolean
  term?: RawCanvasCourseTerm | null
}

/** 判定 Canvas 课程学期是否与指定 [startDate, endDate] 存在交集（缺失 term 日期的课程保守保留） */
export function doesCanvasCourseOverlapRange(
  term: RawCanvasCourseTerm | null | undefined,
  startDate?: string,
  endDate?: string
): boolean {
  if (!startDate || !endDate) return true
  const startRaw = term?.start_at ? String(term.start_at).trim() : ''
  const endRaw = term?.end_at ? String(term.end_at).trim() : ''
  if (!startRaw && !endRaw) return true
  const minYmd = startDate.slice(0, 10)
  const maxYmd = endDate.slice(0, 10)
  const termStart = startRaw ? formatToLocalDateTime(startRaw).slice(0, 10) : ''
  const termEnd = endRaw ? formatToLocalDateTime(endRaw).slice(0, 10) : ''
  if (termStart && !/^\d{4}-\d{2}-\d{2}$/.test(termStart)) return true
  if (termEnd && !/^\d{4}-\d{2}-\d{2}$/.test(termEnd)) return true
  if (termStart && termStart > maxYmd) return false
  if (termEnd && termEnd < minYmd) return false
  return true
}

/** 判断是否为 Canvas 未发布课程 2 键存根对象（如 { id, access_restricted_by_date: true }） */
export function isRestrictedCanvasCourseStub(item: unknown): boolean {
  if (!item || typeof item !== 'object') return true
  const c = item as RawCanvasCourse
  if (!c.id) return true
  return !(c.name || c.course_code)
}

/** 辅助将时间转为本地 YYYY-MM-DD HH:mm 格式 */
function formatToLocalDateTime(timeStr: string): string {
  try {
    const d = new Date(timeStr)
    if (isNaN(d.getTime())) return timeStr
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  } catch {
    return timeStr
  }
}

/** 从 Canvas 获取即将到期的待办/作业 DDL（降级保底） */
async function fetchCanvasUpcomingEventsFallback(
  ses: Electron.Session
): Promise<ScheduleEvent[]> {
  try {
    const url = `${CANVAS_BASE}/api/v1/users/self/upcoming_events`
    const resp = await safeFetch(
      ses,
      url,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Referer: `${CANVAS_BASE}/`
        }
      },
      1,
      8_000
    )

    if (!resp.ok) return []

    const items = (await resp.json()) as Array<{
      id: number | string
      title?: string
      name?: string
      start_at?: string
      end_at?: string
      due_at?: string
      lock_at?: string
      context_name?: string
      html_url?: string
      description?: string
      points_possible?: number | null
      submission?: {
        workflow_state?: string
        score?: number | null
        grade?: string | null
        submitted_at?: string | null
        attempt?: number | null
        late?: boolean
        missing?: boolean
      } | null
      assignment?: {
        id?: number
        title?: string
        name?: string
        due_at?: string | null
        lock_at?: string | null
        end_at?: string | null
        start_at?: string | null
        points_possible?: number | null
        submission?: {
          workflow_state?: string
          score?: number | null
          grade?: string | null
          submitted_at?: string | null
          attempt?: number | null
          late?: boolean
          missing?: boolean
        } | null
      }
    }>

    if (!Array.isArray(items)) return []

    const now = Date.now()
    return items
      .filter(item => {
        const isPureEvent = (item as { type?: string }).type === 'event' && !item.assignment && !item.due_at && !item.lock_at
        if (isPureEvent) return false
        return Boolean(item.end_at || item.start_at || item.due_at || item.lock_at || item.assignment?.due_at || item.assignment?.lock_at)
      })
      .map(item => {
        const assignment = item.assignment
        const dueTime = item.due_at || assignment?.due_at || ''
        const lockTime = item.lock_at || assignment?.lock_at || ''
        const rawTime = dueTime || lockTime || item.end_at || item.start_at || ''
        const isLockAtDeadline = !dueTime && Boolean(lockTime)
        const localTime = rawTime ? formatToLocalDateTime(rawTime) : ''
        const normalizedUrl = normalizeCanvasUrl(item.html_url)

        const sub = item.submission || assignment?.submission
        const ws = sub?.workflow_state
        const isSubmitted =
          ws === 'submitted' ||
          ws === 'graded' ||
          ws === 'pending_review' ||
          Boolean(sub?.submitted_at) ||
          (typeof sub?.attempt === 'number' && sub.attempt > 0)

        let subStatus: 'submitted' | 'unsubmitted' | 'graded' | 'missing'
        if (ws === 'graded') {
          subStatus = 'graded'
        } else if (isSubmitted) {
          subStatus = 'submitted'
        } else if (sub?.missing === true) {
          subStatus = 'missing'
        } else if (rawTime && new Date(rawTime).getTime() < now) {
          subStatus = 'missing'
        } else {
          subStatus = 'unsubmitted'
        }

        return {
          id: `canvas-ddl-${item.id}`,
          title: item.title || item.name || assignment?.title || assignment?.name || '未命名作业',
          startTime: localTime,
          endTime: localTime,
          type: 'assignment_ddl' as const,
          courseName: item.context_name,
          description: normalizedUrl ? `作业链接: ${normalizedUrl}` : item.description,
          htmlUrl: normalizedUrl || undefined,
          pointsPossible: item.points_possible ?? assignment?.points_possible,
          score: sub?.score,
          submissionStatus: subStatus,
          isLockAtDeadline
        }
      })
  } catch {
    return []
  }
}

/** 从 Canvas 获取全景作业 DDL 及真实提交状态（方案 3 深度遍历；支持 includeCompleted 按需回填往期课程作业） */
export async function fetchCanvasUpcomingDeadlines(
  ses: Electron.Session,
  options?: CanvasDeadlineFetchOptions
): Promise<ScheduleEvent[]> {
  try {
    // 关键：确保 Canvas OIDC SSO 握手完成并落盘 _normandy_session
    await ensureCanvasLogin().catch(() => false)

    const includeCompleted = Boolean(options?.includeCompleted)
    const startDate = options?.startDate
    const endDate = options?.endDate

    // 1. 获取用户课程列表（并发获取收藏夹、活跃课程；显式区间查询时附带已结课课程）
    const courseMap = new Map<number, { id: number; name?: string; title?: string; isCompleted?: boolean }>()

    const addCourses = (rawList: unknown, isCompleted = false) => {
      if (!Array.isArray(rawList)) return
      for (const item of rawList) {
        if (isRestrictedCanvasCourseStub(item)) continue
        const c = item as RawCanvasCourse
        if (!doesCanvasCourseOverlapRange(c.term, startDate, endDate)) continue
        if (!courseMap.has(c.id)) {
          courseMap.set(c.id, {
            id: c.id,
            name: c.name || c.course_code || c.title || `Course ${c.id}`,
            title: c.name || c.title || c.course_code,
            isCompleted
          })
        }
      }
    }

    const parseNextLink = (linkHeader: string | null): string | null => {
      if (!linkHeader) return null
      for (const part of linkHeader.split(',')) {
        const m = part.match(/<([^>]+)>\s*;\s*rel="next"/i)
        if (m?.[1]) return m[1]
      }
      return null
    }

    const fetchPaginatedJson = async <T>(firstUrl: string, maxPages = 10, timeoutMs = 10_000): Promise<T[]> => {
      const results: T[] = []
      let nextUrl: string | null = firstUrl
      let page = 0
      while (nextUrl && page < maxPages) {
        page++
        const resp = await safeFetch(
          ses,
          nextUrl,
          {
            method: 'GET',
            headers: { Accept: 'application/json', Referer: `${CANVAS_BASE}/` }
          },
          2,
          timeoutMs
        )
        if (!resp.ok) break
        const data = await resp.json().catch(() => [])
        if (Array.isArray(data)) results.push(...(data as T[]))
        nextUrl = typeof resp.headers?.get === 'function' ? parseNextLink(resp.headers.get('link')) : null
      }
      return results
    }

    const startedAt = Date.now()
    const [favCourses, activeCourses, completedCourses] = await Promise.all([
      fetchPaginatedJson<unknown>(`${CANVAS_BASE}/api/v1/users/self/favorites/courses?per_page=100`).catch(() => []),
      fetchPaginatedJson<unknown>(`${CANVAS_BASE}/api/v1/courses?enrollment_state=active&per_page=100&include[]=term`).catch(() => []),
      includeCompleted
        ? fetchPaginatedJson<unknown>(`${CANVAS_BASE}/api/v1/courses?enrollment_state=completed&per_page=100&include[]=term`, 10, 12_000).catch(() => [])
        : Promise.resolve([])
    ])

    addCourses(favCourses, false)
    addCourses(activeCourses, false)
    addCourses(completedCourses, true)

    const courses = Array.from(courseMap.values())
    if (includeCompleted) {
      console.log(
        `[schedule] 开始抓取 Canvas 作业 DDL（含已结课课程）courses=${courses.length} completed=${courses.filter(c => c.isCompleted).length}`
      )
    }

    if (courses.length === 0) {
      return includeCompleted ? [] : await fetchCanvasUpcomingEventsFallback(ses)
    }

    // 2. 有界并发（最多 4 门课同时）+ Link 分页拉取每门课程的全部作业（P1-06 / P2-14）
    const now = Date.now()
    const epoch = _canvasScheduleCacheEpoch
    const ASSIGNMENT_CONCURRENCY = 4
    const allNested: ScheduleEvent[][] = []
    let cursor = 0
    const workers = Array.from({ length: Math.min(ASSIGNMENT_CONCURRENCY, courses.length) }, async () => {
      while (cursor < courses.length) {
        const course = courses[cursor++]
        if (course.isCompleted) {
          const cached = _completedCourseAssignmentsCache.get(course.id)
          if (cached && now - cached.time < COMPLETED_ASSIGNMENTS_CACHE_TTL_MS) {
            allNested.push(cached.events.map(e => ({ ...e })))
            continue
          }
        }
        try {
          const url = `${CANVAS_BASE}/api/v1/courses/${course.id}/assignments?include[]=submission&per_page=100`
          const assignments = await fetchPaginatedJson<{
            id: number
            title?: string
            name?: string
            description?: string
            due_at?: string | null
            lock_at?: string | null
            end_at?: string | null
            start_at?: string | null
            html_url?: string
            points_possible?: number | null
            submission?: {
              workflow_state?: string
              score?: number | null
              grade?: string | null
              submitted_at?: string | null
              attempt?: number | null
              late?: boolean
              missing?: boolean
            } | null
          }>(url, 10, course.isCompleted ? 12_000 : undefined)

          if (assignments.length === 0) {
            if (course.isCompleted && epoch === _canvasScheduleCacheEpoch) {
              writeCompletedAssignmentsCache(course.id, [])
            }
            continue
          }

          const mapped = assignments.map(a => {
            const dueTime = a.due_at || a.end_at || a.start_at || ''
            const lockTime = a.lock_at || ''
            const rawTime = dueTime || lockTime
            const isLockAtDeadline = !dueTime && Boolean(lockTime)
            const localTime = rawTime ? formatToLocalDateTime(rawTime) : ''

            const sub = a.submission
            const ws = sub?.workflow_state
            const isSubmitted =
              ws === 'submitted' ||
              ws === 'graded' ||
              ws === 'pending_review' ||
              Boolean(sub?.submitted_at) ||
              (typeof sub?.attempt === 'number' && sub.attempt > 0)

            let subStatus: 'submitted' | 'unsubmitted' | 'graded' | 'missing'
            if (ws === 'graded') {
              subStatus = 'graded'
            } else if (isSubmitted) {
              subStatus = 'submitted'
            } else if (sub?.missing === true) {
              subStatus = 'missing'
            } else if (rawTime && new Date(rawTime).getTime() < now) {
              subStatus = 'missing'
            } else {
              subStatus = 'unsubmitted'
            }

            const rawUrl = a.html_url || (course.id && a.id ? `${CANVAS_BASE}/courses/${course.id}/assignments/${a.id}` : undefined)
            const normalizedUrl = normalizeCanvasUrl(rawUrl)

            return {
              id: `canvas-ddl-${a.id}`,
              title: a.name || a.title || '未命名作业',
              startTime: localTime,
              endTime: localTime,
              type: 'assignment_ddl' as const,
              courseName: course.name || course.title,
              description: a.description,
              htmlUrl: normalizedUrl || undefined,
              pointsPossible: a.points_possible,
              score: a.submission?.score,
              submissionStatus: subStatus,
              isLockAtDeadline
            }
          })

          if (course.isCompleted && epoch === _canvasScheduleCacheEpoch) {
            writeCompletedAssignmentsCache(course.id, mapped)
          }
          allNested.push(mapped.map(e => ({ ...e })))
        } catch (err) {
          console.warn(`[schedule] 获取课程 ${course.name || course.id} 作业失败:`, err)
        }
      }
    })

    await Promise.all(workers)
    const flatAssignments = allNested.flat()
    if (includeCompleted) {
      console.log(
        `[schedule] Canvas 作业 DDL 抓取完成 courses=${courses.length} assignments=${flatAssignments.length} (${Date.now() - startedAt}ms)`
      )
    }
    if (flatAssignments.length > 0) {
      return flatAssignments
    }

    return includeCompleted ? [] : await fetchCanvasUpcomingEventsFallback(ses)
  } catch (err) {
    console.warn('[schedule] 获取 Canvas 全景作业异常，降级回退:', err)
    return options?.includeCompleted ? [] : await fetchCanvasUpcomingEventsFallback(ses)
  }
}
