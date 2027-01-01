/**
 * Canvas 学业扩展服务 (oc.sjtu.edu.cn)
 *
 * 复用现有 persist:sjtu 会话与 canvasFetch/canvasFetchAll（内置 429 退避、超时保护与同源分页校验），
 * 提供：课程公告、课程成绩与总评（含迟交/缺交标记与教师评语）、讨论区、在线测验、课程页面与站内信。
 * 统一带 3 分钟内存缓存与登出清缓存世代隔离。
 */
import type Electron from 'electron'
import * as cheerio from 'cheerio'
import {
  CANVAS_BASE_URL,
  type CanvasAnnouncementItem,
  type CanvasCourseGradeSummary,
  type CanvasDiscussionItem,
  type CanvasGradeItem,
  type CanvasInboxConversation,
  type CanvasInboxMessage,
  type CanvasPageItem,
  type CanvasQuizItem
} from '../../shared/types'
import { canvasFetch, canvasFetchAll, fetchSyllabusBody, isForbiddenError, CanvasApiError } from './api'

const ACADEMICS_CACHE_TTL_MS = 3 * 60_000
const MAX_CACHE_ENTRIES = 120

let _academicsCacheEpoch = 0
const _cache = new Map<string, { cachedAt: number; value: unknown }>()

export function clearCanvasAcademicsCache(): void {
  _academicsCacheEpoch++
  _cache.clear()
}

function getCached<T>(key: string): T | undefined {
  const hit = _cache.get(key)
  if (!hit) return undefined
  if (Date.now() - hit.cachedAt >= ACADEMICS_CACHE_TTL_MS) {
    _cache.delete(key)
    return undefined
  }
  return hit.value as T
}

function setCached(key: string, value: unknown, startEpoch: number): void {
  if (_academicsCacheEpoch !== startEpoch) return
  if (_cache.has(key)) _cache.delete(key)
  while (_cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = _cache.keys().next().value as string | undefined
    if (oldest === undefined) break
    _cache.delete(oldest)
  }
  _cache.set(key, { cachedAt: Date.now(), value })
}

/** 将 Canvas 富文本 HTML 净化为易读纯文本（移除 script/style/iframe，保留换行） */
export function stripCanvasHtmlToText(html?: string | null, maxChars = 4000): string {
  if (!html || typeof html !== 'string' || !html.trim()) return ''
  try {
    const $ = cheerio.load(html)
    $('script, style, iframe, noscript').remove()
    $('br').replaceWith('\n')
    $('p, div, li, h1, h2, h3, h4, h5, h6, tr').each((_, el) => {
      $(el).append('\n')
    })
    const text = $.text()
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    return text.slice(0, maxChars)
  } catch {
    let cleaned = html
    let prev = ''
    do {
      prev = cleaned
      cleaned = cleaned.replace(/<[^>]+>/g, ' ')
    } while (cleaned !== prev)
    return cleaned.replace(/\s+/g, ' ').trim().slice(0, maxChars)
  }
}

function isUnavailableTabError(err: unknown): boolean {
  if (isForbiddenError(err)) return true
  if (err instanceof CanvasApiError && (err.status === 404 || err.status === 401)) return true
  return false
}

function toSafeCanvasUrl(raw?: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  try {
    const u = new URL(raw.trim(), CANVAS_BASE_URL)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
    return u.toString()
  } catch {
    return undefined
  }
}

/** 查询一门或多门 Canvas 课程的近期公告（默认回溯 180 天，避免 Canvas 默认仅返 14 天） */
export async function fetchCanvasAnnouncements(
  ses: Electron.Session,
  courseIds: number[],
  opts?: {
    startDate?: string
    endDate?: string
    courseNameById?: Record<number, string>
    forceRefresh?: boolean
  }
): Promise<CanvasAnnouncementItem[]> {
  const validIds = Array.from(
    new Set(courseIds.map(n => Number(n)).filter(n => Number.isFinite(n) && n > 0))
  ).sort((a, b) => a - b)
  if (validIds.length === 0) return []

  const defaultStart = new Date(Date.now() - 180 * 86400_000).toISOString().slice(0, 10)
  const startDate = opts?.startDate?.trim() || defaultStart
  const endDate = opts?.endDate?.trim() || new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10)
  const cacheKey = `ann:${validIds.join(',')}:${startDate}:${endDate}`
  if (!opts?.forceRefresh) {
    const hit = getCached<CanvasAnnouncementItem[]>(cacheKey)
    if (hit) return hit
  }

  const startEpoch = _academicsCacheEpoch
  const results: CanvasAnnouncementItem[] = []
  // 每批最多 20 门课程，避免 URL 过长
  for (let i = 0; i < validIds.length; i += 20) {
    const chunk = validIds.slice(i, i + 20)
    const qs = new URLSearchParams()
    for (const id of chunk) qs.append('context_codes[]', `course_${id}`)
    qs.set('start_date', startDate)
    qs.set('end_date', endDate)
    qs.set('per_page', '50')
    try {
      const rows = await canvasFetchAll<Record<string, unknown>>(ses, `/announcements?${qs.toString()}`, undefined, 10)
      for (const raw of rows) {
        const ctxCode = String(raw.context_code || '')
        const m = /^course_(\d+)$/.exec(ctxCode)
        const cid = m ? Number(m[1]) : chunk[0]
        const author = raw.author as { display_name?: string } | undefined
        const rawAtts = Array.isArray(raw.attachments) ? (raw.attachments as Array<Record<string, unknown>>) : []
        results.push({
          id: Number(raw.id || 0),
          courseId: cid,
          ...(opts?.courseNameById?.[cid] ? { courseName: opts.courseNameById[cid] } : {}),
          title: String(raw.title || '无标题公告').trim(),
          messageText: stripCanvasHtmlToText(typeof raw.message === 'string' ? raw.message : '', 3000),
          postedAt: String(raw.posted_at || raw.created_at || ''),
          authorName:
            (typeof raw.user_name === 'string' && raw.user_name.trim()) ||
            (typeof author?.display_name === 'string' && author.display_name.trim()) ||
            undefined,
          htmlUrl: toSafeCanvasUrl(raw.html_url || raw.url),
          ...(rawAtts.length > 0
            ? {
                attachments: rawAtts
                  .map(a => ({
                    id: Number(a.id || 0),
                    displayName: String(a.display_name || a.filename || '附件').trim(),
                    url: toSafeCanvasUrl(a.url) || '',
                    ...(typeof a.size === 'number' ? { size: a.size } : {})
                  }))
                  .filter(a => Boolean(a.url))
              }
            : {})
        })
      }
    } catch (err) {
      if (!isUnavailableTabError(err)) throw err
    }
  }

  results.sort((a, b) => (b.postedAt || '').localeCompare(a.postedAt || ''))
  setCached(cacheKey, results, startEpoch)
  return results
}

function parseCourseScoreEntry(raw: Record<string, unknown>): CanvasCourseGradeSummary | null {
  const courseId = Number(raw.id || 0)
  const courseName = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!courseId || !courseName) return null
  const termObj = raw.term as { name?: string } | undefined
  const enrollments = Array.isArray(raw.enrollments)
    ? (raw.enrollments as Array<Record<string, unknown>>)
    : []
  const studentEnr =
    enrollments.find(e => String(e.type || '').toLowerCase() === 'student') || enrollments[0]
  const pickNum = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null
  const pickStr = (v: unknown): string | null =>
    typeof v === 'string' && v.trim() ? v.trim() : null

  return {
    courseId,
    courseName,
    ...(termObj?.name ? { term: termObj.name } : {}),
    currentScore: pickNum(studentEnr?.computed_current_score),
    finalScore: pickNum(studentEnr?.computed_final_score),
    currentGrade: pickStr(studentEnr?.computed_current_grade),
    finalGrade: pickStr(studentEnr?.computed_final_grade)
  }
}

/** 查询全局课程总评或单门课程各项作业得分、迟交/缺交标记与教师评语 */
export async function fetchCanvasGrades(
  ses: Electron.Session,
  courseId?: number,
  opts?: { forceRefresh?: boolean }
): Promise<CanvasCourseGradeSummary[]> {
  const hasCourse = typeof courseId === 'number' && Number.isFinite(courseId) && courseId > 0
  const cacheKey = hasCourse ? `grades:course:${courseId}` : 'grades:all'
  if (!opts?.forceRefresh) {
    const hit = getCached<CanvasCourseGradeSummary[]>(cacheKey)
    if (hit) return hit
  }

  const startEpoch = _academicsCacheEpoch

  if (!hasCourse) {
    const rawCourses = await canvasFetchAll<Record<string, unknown>>(
      ses,
      '/courses?per_page=100&include[]=total_scores&include[]=term&enrollment_state[]=active&enrollment_state[]=completed',
      undefined,
      10
    )
    const summaries = rawCourses
      .map(parseCourseScoreEntry)
      .filter((c): c is CanvasCourseGradeSummary => c !== null)
    setCached(cacheKey, summaries, startEpoch)
    return summaries
  }

  const [courseMetaRes, assignmentsRes] = await Promise.allSettled([
    canvasFetch<Record<string, unknown>>(
      ses,
      `/courses/${courseId}?include[]=total_scores&include[]=term`
    ),
    canvasFetchAll<Record<string, unknown>>(
      ses,
      `/courses/${courseId}/assignments?include[]=submission&include[]=submission_comments&per_page=100`,
      undefined,
      10
    )
  ])

  const summary: CanvasCourseGradeSummary =
    courseMetaRes.status === 'fulfilled'
      ? parseCourseScoreEntry(courseMetaRes.value) || {
          courseId,
          courseName: `课程 #${courseId}`
        }
      : { courseId, courseName: `课程 #${courseId}` }

  const rawAssignments = assignmentsRes.status === 'fulfilled' ? assignmentsRes.value : []
  const items: CanvasGradeItem[] = rawAssignments.map(raw => {
    const sub = (raw.submission && typeof raw.submission === 'object'
      ? raw.submission
      : {}) as Record<string, unknown>
    const rawComments = Array.isArray(sub.submission_comments)
      ? (sub.submission_comments as Array<Record<string, unknown>>)
      : []
    const comments = rawComments
      .map(c => ({
        authorName: typeof c.author_name === 'string' ? c.author_name.trim() : undefined,
        comment: typeof c.comment === 'string' ? c.comment.trim() : '',
        createdAt: typeof c.created_at === 'string' ? c.created_at : undefined
      }))
      .filter(c => Boolean(c.comment))

    return {
      assignmentId: Number(raw.id || 0),
      name: String(raw.name || '未命名作业').trim(),
      ...(typeof raw.due_at === 'string' && raw.due_at ? { dueAt: raw.due_at } : {}),
      ...(typeof raw.points_possible === 'number' && Number.isFinite(raw.points_possible)
        ? { pointsPossible: raw.points_possible }
        : {}),
      score: typeof sub.score === 'number' && Number.isFinite(sub.score) ? sub.score : null,
      grade: typeof sub.grade === 'string' && sub.grade.trim() ? sub.grade.trim() : null,
      ...(typeof sub.submitted_at === 'string' && sub.submitted_at ? { submittedAt: sub.submitted_at } : {}),
      ...(typeof sub.workflow_state === 'string' ? { workflowState: sub.workflow_state } : {}),
      late: sub.late === true,
      missing: sub.missing === true,
      ...(comments.length > 0 ? { comments } : {}),
      htmlUrl: toSafeCanvasUrl(raw.html_url)
    }
  })

  const out: CanvasCourseGradeSummary[] = [{ ...summary, items }]
  setCached(cacheKey, out, startEpoch)
  return out
}

/** 查询单门课程的讨论区主题（403/404 时静默返回空数组） */
export async function fetchCanvasDiscussions(
  ses: Electron.Session,
  courseId: number,
  opts?: { forceRefresh?: boolean }
): Promise<CanvasDiscussionItem[]> {
  if (!Number.isFinite(courseId) || courseId <= 0) return []
  const cacheKey = `disc:${courseId}`
  if (!opts?.forceRefresh) {
    const hit = getCached<CanvasDiscussionItem[]>(cacheKey)
    if (hit) return hit
  }
  const startEpoch = _academicsCacheEpoch
  try {
    const rows = await canvasFetchAll<Record<string, unknown>>(
      ses,
      `/courses/${courseId}/discussion_topics?per_page=50`,
      undefined,
      5
    )
    const items: CanvasDiscussionItem[] = rows
      .filter(r => r.is_announcement !== true)
      .map(r => {
        const author = r.author as { display_name?: string } | undefined
        return {
          id: Number(r.id || 0),
          courseId,
          title: String(r.title || '无标题讨论').trim(),
          messageText: stripCanvasHtmlToText(typeof r.message === 'string' ? r.message : '', 2000),
          authorName:
            (typeof r.user_name === 'string' && r.user_name.trim()) ||
            (typeof author?.display_name === 'string' && author.display_name.trim()) ||
            undefined,
          postedAt: typeof r.posted_at === 'string' ? r.posted_at : undefined,
          lastReplyAt: typeof r.last_reply_at === 'string' ? r.last_reply_at : undefined,
          replyCount: Number(r.discussion_subentry_count || 0) || 0,
          pinned: r.pinned === true,
          locked: r.locked === true,
          htmlUrl: toSafeCanvasUrl(r.html_url)
        }
      })
    items.sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1
      return (b.lastReplyAt || b.postedAt || '').localeCompare(a.lastReplyAt || a.postedAt || '')
    })
    setCached(cacheKey, items, startEpoch)
    return items
  } catch (err) {
    if (isUnavailableTabError(err)) {
      setCached(cacheKey, [], startEpoch)
      return []
    }
    throw err
  }
}

/** 查询单门课程的在线测验列表（403/404 时静默返回空数组） */
export async function fetchCanvasQuizzes(
  ses: Electron.Session,
  courseId: number,
  opts?: { forceRefresh?: boolean }
): Promise<CanvasQuizItem[]> {
  if (!Number.isFinite(courseId) || courseId <= 0) return []
  const cacheKey = `quiz:${courseId}`
  if (!opts?.forceRefresh) {
    const hit = getCached<CanvasQuizItem[]>(cacheKey)
    if (hit) return hit
  }
  const startEpoch = _academicsCacheEpoch
  try {
    const rows = await canvasFetchAll<Record<string, unknown>>(
      ses,
      `/courses/${courseId}/quizzes?per_page=50`,
      undefined,
      5
    )
    const items: CanvasQuizItem[] = rows.map(r => ({
      id: Number(r.id || 0),
      courseId,
      title: String(r.title || '未命名测验').trim(),
      descriptionText: stripCanvasHtmlToText(typeof r.description === 'string' ? r.description : '', 1500) || undefined,
      questionCount: typeof r.question_count === 'number' ? r.question_count : undefined,
      pointsPossible: typeof r.points_possible === 'number' ? r.points_possible : undefined,
      dueAt: typeof r.due_at === 'string' && r.due_at ? r.due_at : undefined,
      unlockAt: typeof r.unlock_at === 'string' && r.unlock_at ? r.unlock_at : undefined,
      lockAt: typeof r.lock_at === 'string' && r.lock_at ? r.lock_at : undefined,
      timeLimit: typeof r.time_limit === 'number' ? r.time_limit : null,
      htmlUrl: toSafeCanvasUrl(r.html_url)
    }))
    setCached(cacheKey, items, startEpoch)
    return items
  } catch (err) {
    if (isUnavailableTabError(err)) {
      setCached(cacheKey, [], startEpoch)
      return []
    }
    throw err
  }
}

/** 查询单门课程的课程页面列表（403/404 时静默返回空数组） */
export async function fetchCanvasPages(
  ses: Electron.Session,
  courseId: number,
  opts?: { forceRefresh?: boolean }
): Promise<CanvasPageItem[]> {
  if (!Number.isFinite(courseId) || courseId <= 0) return []
  const cacheKey = `pages:${courseId}`
  if (!opts?.forceRefresh) {
    const hit = getCached<CanvasPageItem[]>(cacheKey)
    if (hit) return hit
  }
  const startEpoch = _academicsCacheEpoch
  try {
    const rows = await canvasFetchAll<Record<string, unknown>>(
      ses,
      `/courses/${courseId}/pages?per_page=50`,
      undefined,
      5
    )
    const items: CanvasPageItem[] = rows
      .filter(r => r.published !== false)
      .map(r => ({
        pageId: typeof r.page_id === 'number' ? r.page_id : undefined,
        url: String(r.url || '').trim(),
        title: String(r.title || '未命名页面').trim(),
        updatedAt: typeof r.updated_at === 'string' ? r.updated_at : undefined,
        published: r.published !== false,
        frontPage: r.front_page === true,
        htmlUrl: toSafeCanvasUrl(r.html_url)
      }))
      .filter(p => Boolean(p.url))
    setCached(cacheKey, items, startEpoch)
    return items
  } catch (err) {
    if (isUnavailableTabError(err)) {
      setCached(cacheKey, [], startEpoch)
      return []
    }
    throw err
  }
}

/** 读取单篇课程页面的正文内容 */
export async function fetchCanvasPageDetail(
  ses: Electron.Session,
  courseId: number,
  pageUrl: string,
  opts?: { forceRefresh?: boolean }
): Promise<CanvasPageItem | null> {
  const cleanSlug = (pageUrl || '').trim()
  if (!Number.isFinite(courseId) || courseId <= 0 || !cleanSlug || cleanSlug.includes('..') || /[\\/]/.test(cleanSlug)) {
    return null
  }
  const cacheKey = `page:${courseId}:${cleanSlug}`
  if (!opts?.forceRefresh) {
    const hit = getCached<CanvasPageItem>(cacheKey)
    if (hit) return hit
  }
  const startEpoch = _academicsCacheEpoch
  try {
    const raw = await canvasFetch<Record<string, unknown>>(
      ses,
      `/courses/${courseId}/pages/${encodeURIComponent(cleanSlug)}`
    )
    const item: CanvasPageItem = {
      pageId: typeof raw.page_id === 'number' ? raw.page_id : undefined,
      url: String(raw.url || cleanSlug),
      title: String(raw.title || cleanSlug).trim(),
      updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : undefined,
      published: raw.published !== false,
      frontPage: raw.front_page === true,
      bodyText: stripCanvasHtmlToText(typeof raw.body === 'string' ? raw.body : '', 8000),
      htmlUrl: toSafeCanvasUrl(raw.html_url)
    }
    setCached(cacheKey, item, startEpoch)
    return item
  } catch (err) {
    if (isUnavailableTabError(err)) return null
    throw err
  }
}

/** 查询 Canvas 站内信与作业评语消息列表 */
export async function fetchCanvasInbox(
  ses: Electron.Session,
  opts?: {
    scope?: 'inbox' | 'unread' | 'starred' | 'sent' | 'archived'
    limit?: number
    forceRefresh?: boolean
  }
): Promise<{ conversations: CanvasInboxConversation[]; unreadCount: number }> {
  const scope = opts?.scope || 'inbox'
  const limit = Math.max(1, Math.min(50, Math.floor(opts?.limit || 30)))
  const cacheKey = `inbox:${scope}:${limit}`
  if (!opts?.forceRefresh) {
    const hit = getCached<{ conversations: CanvasInboxConversation[]; unreadCount: number }>(cacheKey)
    if (hit) return hit
  }
  const startEpoch = _academicsCacheEpoch
  const qs = new URLSearchParams({ per_page: String(limit) })
  if (scope !== 'inbox') qs.set('scope', scope)
  const rows = await canvasFetchAll<Record<string, unknown>>(ses, `/conversations?${qs.toString()}`, undefined, 2)
  const conversations: CanvasInboxConversation[] = rows.slice(0, limit).map(r => {
    const rawParticipants = Array.isArray(r.participants)
      ? (r.participants as Array<{ name?: string; full_name?: string }>)
      : []
    const participants = rawParticipants
      .map(p => (p.name || p.full_name || '').trim())
      .filter(Boolean)
    const wf = String(r.workflow_state || 'read')
    const workflowState: 'unread' | 'read' | 'archived' =
      wf === 'unread' ? 'unread' : wf === 'archived' ? 'archived' : 'read'
    return {
      id: Number(r.id || 0),
      subject: String(r.subject || '（无主题）').trim(),
      lastMessage: String(r.last_message || r.last_authored_message || '').trim(),
      lastMessageAt:
        (typeof r.last_message_at === 'string' && r.last_message_at) ||
        (typeof r.last_authored_message_at === 'string' && r.last_authored_message_at) ||
        undefined,
      workflowState,
      messageCount: Number(r.message_count || 1) || 1,
      contextName: typeof r.context_name === 'string' && r.context_name.trim() ? r.context_name.trim() : undefined,
      participants,
      starred: r.starred === true
    }
  })
  const unreadCount = conversations.filter(c => c.workflowState === 'unread').length
  const out = { conversations, unreadCount }
  setCached(cacheKey, out, startEpoch)
  return out
}

/** 读取单条站内信会话的完整消息记录（GET /api/v1/conversations/:id） */
export async function fetchCanvasConversationDetail(
  ses: Electron.Session,
  conversationId: number,
  opts?: { forceRefresh?: boolean }
): Promise<CanvasInboxConversation | null> {
  if (!Number.isFinite(conversationId) || conversationId <= 0) return null
  const cacheKey = `conv:${conversationId}`
  if (!opts?.forceRefresh) {
    const hit = getCached<CanvasInboxConversation>(cacheKey)
    if (hit) return hit
  }
  const startEpoch = _academicsCacheEpoch
  try {
    const r = await canvasFetch<Record<string, unknown>>(ses, `/conversations/${conversationId}`)
    const rawParticipants = Array.isArray(r.participants)
      ? (r.participants as Array<{ id?: number; name?: string; full_name?: string }>)
      : []
    const participantNameById = new Map<number, string>()
    const participants: string[] = []
    for (const p of rawParticipants) {
      const name = (p.name || p.full_name || '').trim()
      if (name) participants.push(name)
      if (typeof p.id === 'number' && name) participantNameById.set(p.id, name)
    }
    const rawMessages = Array.isArray(r.messages) ? (r.messages as Array<Record<string, unknown>>) : []
    const messages: CanvasInboxMessage[] = rawMessages.map(m => {
      const authorId = typeof m.author_id === 'number' ? m.author_id : undefined
      return {
        id: Number(m.id || 0),
        authorId,
        authorName: authorId !== undefined ? participantNameById.get(authorId) : undefined,
        createdAt: typeof m.created_at === 'string' ? m.created_at : undefined,
        body: String(m.body || '').trim()
      }
    })
    const wf = String(r.workflow_state || 'read')
    const workflowState: 'unread' | 'read' | 'archived' =
      wf === 'unread' ? 'unread' : wf === 'archived' ? 'archived' : 'read'
    const detail: CanvasInboxConversation = {
      id: Number(r.id || conversationId),
      subject: String(r.subject || '（无主题）').trim(),
      lastMessage: String(r.last_message || messages[0]?.body || '').trim(),
      lastMessageAt: typeof r.last_message_at === 'string' ? r.last_message_at : messages[0]?.createdAt,
      workflowState,
      messageCount: Number(r.message_count || messages.length || 1) || 1,
      contextName: typeof r.context_name === 'string' && r.context_name.trim() ? r.context_name.trim() : undefined,
      participants,
      starred: r.starred === true,
      messages
    }
    setCached(cacheKey, detail, startEpoch)
    return detail
  } catch (err) {
    if (isUnavailableTabError(err)) return null
    throw err
  }
}

/** 读取单门 Canvas 课程教学大纲纯文本（3 分钟缓存） */
export async function fetchCanvasSyllabus(
  ses: Electron.Session,
  courseId: number,
  opts?: { forceRefresh?: boolean }
): Promise<{ text: string; htmlUrl: string }> {
  const htmlUrl = `${CANVAS_BASE_URL}/courses/${courseId}/assignments/syllabus`
  if (!Number.isFinite(courseId) || courseId <= 0) return { text: '', htmlUrl }
  const cacheKey = `syllabus:${courseId}`
  if (!opts?.forceRefresh) {
    const hit = getCached<{ text: string; htmlUrl: string }>(cacheKey)
    if (hit) return hit
  }
  const startEpoch = _academicsCacheEpoch
  try {
    const html = await fetchSyllabusBody(ses, courseId)
    const out = { text: stripCanvasHtmlToText(html, 8000), htmlUrl }
    setCached(cacheKey, out, startEpoch)
    return out
  } catch (err) {
    if (isUnavailableTabError(err)) return { text: '', htmlUrl }
    throw err
  }
}
