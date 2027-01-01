/**
 * 交大官方课表 (calendar.sjtu.edu.cn) 与 Canvas DDL 数据抓取器（统一聚合中枢）
 */
import { BrowserWindow } from 'electron'
import type Electron from 'electron'
import type {
  ScheduleEvent,
  ScheduleWeek,
  ScheduleFetchResult,
  ScheduleFetchProgressPayload,
  JiaowuCourseItem
} from '../../shared/types'
import { getClockRangeFromJc, isWeekInZcd, parseWeekNumber } from '../../shared/schedule-zcd'
import { safeFetch } from '../canvas/safe-fetch'
import { fetchCanvasUpcomingDeadlines, invalidateCanvasScheduleCache } from './canvas-schedule'
import {
  dedupeExamEvents,
  fetchExamEvents,
  fetchExamEventsForTerms,
  tagExamCourseConflicts,
  invalidateExamEventsCache
} from './exam-service'
import { fetchSignedUpActivities, invalidateActivityLogin } from './activity-adapter'
import { fetchJiaowuSchedule, invalidateJiaowuLogin } from './jiaowu-adapter'
import { invalidateStudyAtSjtuLogin } from './study-adapter'
import { snapshotSjtuSessionCookies } from '../auth'
import {
  SSO_LOAD_URL_TIMEOUT_MS,
  SSO_PROBE_TIMEOUT_MS,
  SSO_TOTAL_TIMEOUT_MS,
  execJsBounded,
  loadUrlBounded
} from './sso-window-utils'

// 向后兼容统一重导出子模块 API
export * from './canvas-schedule'
export * from './jiaowu-adapter'
export * from './study-adapter'
export * from './exam-service'
export * from './activity-adapter'
export * from './ics-generator'

const CALENDAR_BASE = 'https://calendar.sjtu.edu.cn'
const CALENDAR_REFERER = 'https://calendar.sjtu.edu.cn/ui/calendar'

let _calendarLoginPromise: Promise<boolean> | null = null
let _calendarSsoDone = false
let _calendarValidatedAt = 0
const SSO_VALIDATION_TTL_MS = 60_000
const _inflightScheduleFetches = new Map<string, Promise<ScheduleFetchResult>>()
const _scheduleProgressSubscribers = new Map<
  string,
  Set<(payload: Omit<ScheduleFetchProgressPayload, 'requestId'>) => void>
>()
const _inflightFastSnapshots = new Map<string, Omit<ScheduleFetchProgressPayload, 'requestId'>>()


/** 注销或重置会话时清除 SSO 状态缓存 */
export function invalidateCalendarLogin(): void {
  _calendarSsoDone = false
  _calendarValidatedAt = 0
  _calendarLoginPromise = null
  _inflightScheduleFetches.clear()
  _scheduleProgressSubscribers.clear()
  _inflightFastSnapshots.clear()
  invalidateJiaowuLogin()
  invalidateStudyAtSjtuLogin()
  invalidateExamEventsCache()
  invalidateActivityLogin()
  invalidateCanvasScheduleCache()
}

/** 探测交我办课表会话是否有效 */
export async function isCalendarSessionValid(ses: Electron.Session): Promise<boolean> {
  try {
    if (!ses?.cookies?.get) return true
    const cookies = await ses.cookies.get({ url: CALENDAR_BASE })
    const hasSession = cookies.some(c => c.name.toUpperCase() === 'JSESSIONID')
    if (!hasSession) {
      return false
    }

    // 轻量探测真实 JSON API（使用 redirect: 'manual' 避免 SPA 壳页 200 误判）
    const resp = await safeFetch(
      ses,
      `${CALENDAR_BASE}/api/calendar/list`,
      {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'application/json, text/plain, */*',
          Referer: CALENDAR_REFERER
        }
      },
      1,
      SSO_PROBE_TIMEOUT_MS
    )

    if (resp.status >= 300 && resp.status < 400) {
      return false
    }
    if (resp.url && (resp.url.includes('jaccount') || resp.url.includes('oauth2') || resp.url.includes('login'))) {
      return false
    }
    const ct = resp.headers?.get?.('content-type') || ''
    if (ct && ct.includes('text/html')) {
      return false
    }
    return resp.ok || resp.status === 200
  } catch {
    return false
  }
}

/** 通过隐藏 BrowserWindow 执行静默 OAuth2 SSO 握手（严禁弹出任何可见窗口） */
async function completeCalendarSso(ses: Electron.Session): Promise<boolean> {
  if (typeof BrowserWindow !== 'function') {
    return true
  }

  const win = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    webPreferences: {
      session: ses,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  })

  if (typeof win.webContents?.setAudioMuted === 'function') {
    win.webContents.setAudioMuted(true)
  }

  try {
    const deadline = Date.now() + SSO_TOTAL_TIMEOUT_MS
    const loginUrl = `${CALENDAR_BASE}/login`
    console.log('[schedule] 加载课表 SSO 登录入口（静默握手）:', loginUrl)

    await loadUrlBounded(win, loginUrl, 'Calendar SSO', SSO_LOAD_URL_TIMEOUT_MS)

    while (Date.now() < deadline) {
      if (win.isDestroyed()) return false
      const currentUrl = win.webContents.getURL() || ''

      // 1. 成功判定：若已回到 calendar 域且已具备 JSESSIONID Cookie
      if (currentUrl.includes('calendar.sjtu.edu.cn')) {
        const cookies = await ses.cookies.get({ url: CALENDAR_BASE }).catch(() => [])
        const hasSession = cookies.some(c => c.name.toUpperCase() === 'JSESSIONID')
        if (hasSession) {
          await new Promise(r => setTimeout(r, 300))
          console.log('[schedule] SSO 握手成功，已获取 calendar.sjtu.edu.cn JSESSIONID')
          return true
        }
      }

      // 2. OAuth2 同意授权页面（如果有确认按钮则自动点击）
      if (currentUrl.includes('oauth2/authorize') || currentUrl.includes('oauth2/approval')) {
        await execJsBounded(
          win,
          `(() => {
            const confirmBtn = document.querySelector('#btn_confirm, button[name="authorized"], input[type="submit"][name="authorized"], .btn-primary');
            if (confirmBtn) { confirmBtn.click(); return true; }
            return false;
          })()`,
          false
        )
      }

      // 3. 真实未登录判定：页面停止加载，且页面停留在 jAccount 登录表单
      if (!win.webContents.isLoading() && currentUrl.includes('jaccount.sjtu.edu.cn')) {
        const hasLoginForm = await execJsBounded(
          win,
          `Boolean(document.querySelector('input[name="user"], input[id="user"], #passwordForm, .login-box'))`,
          false
        )
        if (hasLoginForm) {
          console.log('[schedule] 检测到 jAccount 登录表单，当前会话未登录或已失效')
          return false
        }
      }

      await new Promise(r => setTimeout(r, 300))
    }

    console.warn('[schedule] SSO 握手超时，当前 URL:', win.isDestroyed() ? '' : win.webContents.getURL())
    return false
  } catch (err) {
    console.warn('[schedule] SSO 流程异常:', err)
    return false
  } finally {
    if (!win.isDestroyed()) {
      try {
        win.webContents?.stop()
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          if (!win.isDestroyed()) win.destroy()
        } catch { /* ignore */ }
      }, 500)
    }
  }
}

/** 确保课表 SSO 登录完成 */
export async function ensureCalendarLoggedIn(ses: Electron.Session): Promise<boolean> {
  if (_calendarSsoDone) {
    if (Date.now() - _calendarValidatedAt < SSO_VALIDATION_TTL_MS) return true
    if (await isCalendarSessionValid(ses)) {
      _calendarValidatedAt = Date.now()
      return true
    }
    _calendarSsoDone = false
    _calendarValidatedAt = 0
  }
  if (_calendarLoginPromise) return _calendarLoginPromise

  _calendarLoginPromise = (async () => {
    try {
      if (await isCalendarSessionValid(ses)) {
        _calendarSsoDone = true
        _calendarValidatedAt = Date.now()
        return true
      }

      // 预检：检查是否具备有效 jAccount 会话 Cookie
      if (ses?.cookies?.get) {
        const jaCookies = await ses.cookies.get({ domain: 'jaccount.sjtu.edu.cn' }).catch(() => [])
        const hasJaSession = jaCookies.some(c => c.name !== 'JATrustCookie' && c.name.length > 0)
        if (!hasJaSession) {
          console.log('[schedule] 无有效 jAccount 会话，跳过静默 SSO')
          return false
        }
      }

      console.log('[schedule] 触发 calendar.sjtu.edu.cn SSO（隐藏窗口）…')
      const ok = await completeCalendarSso(ses)
      if (ok) {
        _calendarSsoDone = true
        _calendarValidatedAt = Date.now()
        void snapshotSjtuSessionCookies(ses).catch(() => {})
        return true
      }
      return false
    } finally {
      _calendarLoginPromise = null
    }
  })()

  return _calendarLoginPromise
}

/** 计算默认学期查询时间窗口（若未指定，默认覆盖本学期前后约 5 个月） */
export function getDefaultSemesterDateRange(): { startDate: string; endDate: string } {
  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth() + 1 // 1-12

  // 秋季学期：9 月 ~ 次年 1 月底（避免次年 2 月底春季预选排课混入当前秋季学期）
  // 春季学期：2 月 ~ 7 月
  // 夏季学期：7 月 ~ 8 月
  let startYear = year
  let startMonth = 9
  let endYear = year + 1
  let endMonth = 1

  if (month >= 2 && month <= 6) {
    startMonth = 2
    endYear = year
    endMonth = 7
  } else if (month >= 7 && month <= 8) {
    startMonth = 7
    endYear = year
    endMonth = 8
  } else if (month === 1) {
    startYear = year - 1
    startMonth = 9
    endYear = year
    endMonth = 1
  }

  const startMonthStr = String(startMonth).padStart(2, '0')
  const endMonthStr = String(endMonth).padStart(2, '0')
  const lastDayOfEndMonth = String(new Date(endYear, endMonth, 0).getDate()).padStart(2, '0')

  return {
    startDate: `${startYear}-${startMonthStr}-01 00:00`,
    endDate: `${endYear}-${endMonthStr}-${lastDayOfEndMonth} 23:59`
  }
}

/** 从 calendar.sjtu.edu.cn 抓取学期排课与校历周次信息 */
export async function fetchCalendarEvents(
  ses: Electron.Session,
  startDate?: string,
  endDate?: string
): Promise<{ events: ScheduleEvent[]; weeks: ScheduleWeek[]; currentWeek?: string; semesterTitle?: string }> {
  const loggedIn = await ensureCalendarLoggedIn(ses)
  if (!loggedIn) {
    throw new Error('NEED_LOGIN')
  }

  // 1. 尝试探测用户的日历列表以区分“课程”“会议/讲座”与“私人”
  let courseCalendarId: string | null = null
  let meetingCalendarId: string | null = null
  let privateCalendarId: string | null = null
  try {
    const calListResp = await safeFetch(
      ses,
      `${CALENDAR_BASE}/api/calendar/list`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Referer: CALENDAR_REFERER
        }
      },
      1,
      SSO_PROBE_TIMEOUT_MS
    )
    if (calListResp.ok) {
      const listData = (await calListResp.json()) as {
        data?: {
          my?: Array<{ id: string; name: string }>
        }
      }
      const myCals = listData.data?.my || []
      for (const c of myCals) {
        if (c.name === '课程') courseCalendarId = c.id
        else if (c.name === '会议') meetingCalendarId = c.id
        else if (c.name === '私人' || c.name === '个人') privateCalendarId = c.id
      }
    }
  } catch {
    // 忽略日历列表获取失败，继续走通用规则探测
  }

  const range = (startDate && endDate) ? { startDate, endDate } : getDefaultSemesterDateRange()
  const url = `https://calendar.sjtu.edu.cn/api/event/list?startDate=${encodeURIComponent(range.startDate)}&endDate=${encodeURIComponent(range.endDate)}&weekly=true&ids=`
  const reqHeaders = {
    Accept: 'application/json, text/plain, */*',
    Referer: CALENDAR_REFERER,
    'X-Requested-With': 'XMLHttpRequest'
  }

  let resp = await safeFetch(
    ses,
    url,
    {
      method: 'GET',
      redirect: 'manual',
      headers: reqHeaders
    },
    2,
    10_000
  )

  if (resp.status === 401 || resp.status === 403 || (resp.status >= 300 && resp.status < 400)) {
    _calendarSsoDone = false
    _calendarValidatedAt = 0
    const reauthed = await ensureCalendarLoggedIn(ses)
    if (reauthed) {
      resp = await safeFetch(
        ses,
        url,
        {
          method: 'GET',
          redirect: 'manual',
          headers: reqHeaders
        },
        2,
        10_000
      )
    }
  }

  if (!resp.ok) {
    if (resp.status === 401 || resp.status === 403 || (resp.status >= 300 && resp.status < 400)) {
      throw new Error('NEED_LOGIN')
    }
    throw new Error(`calendar.sjtu.edu.cn 返回 HTTP ${resp.status}`)
  }

  const json = (await resp.json()) as {
    data?: {
      schoolCalendar?: {
        title?: string
        weeks?: Array<{
          week: string
          weekEn?: string
          title?: string
          titleEn?: string
          startTime: string
          endTime: string
        }>
      }
      events?: Array<{
        eventId: string
        calendarId?: string
        claimIcon?: boolean
        title: string
        titleEn?: string
        location?: string
        startTime: string
        endTime: string
        recurrence?: number
        allDay?: boolean
        description?: string
      }>
    }
  }

  const rawEvents = json.data?.events || []
  const rawWeeks = json.data?.schoolCalendar?.weeks || []

  // 2. 映射事件并严格区分「教务排课」与「个人日历/学术讲座/校园活动」
  const events: ScheduleEvent[] = rawEvents.map(e => {
    let eventType: 'course' | 'activity' = 'course'
    let calendarName = '课程'

    if (courseCalendarId && e.calendarId === courseCalendarId) {
      eventType = 'course'
      calendarName = '教务排课'
    } else if (
      (privateCalendarId && e.calendarId === privateCalendarId) ||
      (courseCalendarId && e.calendarId && e.calendarId !== courseCalendarId) ||
      (meetingCalendarId && e.calendarId === meetingCalendarId) ||
      e.eventId.startsWith('ACTIVITY') ||
      e.claimIcon === true ||
      e.recurrence === 0
    ) {
      eventType = 'activity'
      calendarName =
        privateCalendarId && e.calendarId === privateCalendarId
          ? '个人日历'
          : meetingCalendarId && e.calendarId === meetingCalendarId
            ? '学术讲座/会议'
            : '第二课堂/活动'
    }

    let teacher: string | undefined
    if (e.description) {
      const m = e.description.match(/(?:教师|任课教师|任课老师|Teacher)\s*[:：]\s*([^\s;,\n]+)/i)
      if (m) teacher = m[1]
    }
    return {
      id: e.eventId,
      title: e.title,
      titleEn: e.titleEn,
      location: e.location || '',
      startTime: e.startTime,
      endTime: e.endTime,
      type: eventType,
      allDay: !!e.allDay,
      teacher,
      description: e.description,
      calendarName
    }
  })

  // 2.5 对同日同时段同课名的重复排课条目语义合并（如双师/合班思政大课返回两条不同 eventId 的完全同课记录）
  const dedupedEvents: ScheduleEvent[] = []
  const courseIndexByKey = new Map<string, number>()
  for (const ev of events) {
    if (ev.type !== 'course' || !ev.startTime) {
      dedupedEvents.push(ev)
      continue
    }
    const normTitle = (ev.courseName || ev.title || '').trim().toLowerCase().replace(/\s+/g, '')
    const startKey = ev.startTime.trim().slice(0, 16)
    const endKey = (ev.endTime || '').trim().slice(0, 16)
    const dedupeKey = `${normTitle}|${startKey}|${endKey}`
    const existingIdx = courseIndexByKey.get(dedupeKey)
    if (existingIdx !== undefined) {
      const prev = dedupedEvents[existingIdx]
      const mergedTeacher =
        prev.teacher && ev.teacher && !prev.teacher.includes(ev.teacher)
          ? `${prev.teacher} / ${ev.teacher}`
          : prev.teacher || ev.teacher
      dedupedEvents[existingIdx] = {
        ...prev,
        location: prev.location || ev.location,
        teacher: mergedTeacher,
        description: prev.description || ev.description
      }
      continue
    }
    courseIndexByKey.set(dedupeKey, dedupedEvents.length)
    dedupedEvents.push(ev)
  }

  // 3. 周次严格按时间升序排序并去重
  const sortedRawWeeks = [...rawWeeks].sort((a, b) => a.startTime.localeCompare(b.startTime))
  const seenWeeks = new Set<string>()
  const weeks: ScheduleWeek[] = []

  for (const w of sortedRawWeeks) {
    const key = `${w.startTime}_${w.endTime}_${w.week}`
    if (!seenWeeks.has(key)) {
      seenWeeks.add(key)
      weeks.push({
        week: w.week,
        weekEn: w.weekEn,
        title: w.title || '',
        titleEn: w.titleEn,
        startTime: w.startTime,
        endTime: w.endTime
      })
    }
  }

  // 4. 计算当前真实周次与学期名称（杜绝因 weeks[0] 散列首项为寒假而误报“寒假”）
  const now = Date.now()
  const currentWeekObj = weeks.find(w => {
    try {
      const s = new Date(w.startTime.replace(/-/g, '/')).getTime()
      const e = new Date(w.endTime.replace(/-/g, '/')).getTime()
      return now >= s && now <= e
    } catch {
      return false
    }
  })

  const currentWeek = currentWeekObj?.week || weeks[0]?.week

  // 判定当前学期标题：优先以 json.data?.schoolCalendar?.title 为准（若非“寒假”），其次当前周
  let semesterTitle = json.data?.schoolCalendar?.title
  if (!semesterTitle || semesterTitle.includes('寒假') || semesterTitle.includes('暑假')) {
    semesterTitle = currentWeekObj?.title
  }
  if (!semesterTitle) {
    // 其次优先寻找包含“学期”且不含“假”的活跃学期
    const activeTermWeek = weeks.find(w => w.title && !w.title.includes('假'))
    semesterTitle = activeTermWeek?.title || weeks[0]?.title || '秋季学期'
  }

  // 5. 未显式指定日期窗口时，按当前活跃学期教学周过滤课程事件（避免次学期预选课混入当前学期）
  const hasExplicitRange = Boolean(startDate && endDate)
  const activeRegularWeeks = weeks.filter(
    w => !w.title?.includes('假') && (!semesterTitle || w.title === semesterTitle)
  )
  const scopedEvents =
    !hasExplicitRange && activeRegularWeeks.length > 0
      ? dedupedEvents.filter(ev => {
          if (ev.type !== 'course' || !ev.startTime) return true
          const dk = ev.startTime.slice(0, 10)
          return activeRegularWeeks.some(
            w => dk >= w.startTime.slice(0, 10) && dk <= w.endTime.slice(0, 10)
          )
        })
      : dedupedEvents

  return { events: scopedEvents, weeks, currentWeek, semesterTitle }
}

/** 将校历周次标题与起始日期映射为教务网 (xnm, xqm) 参数 */
export function mapWeekToJiaowuTerm(
  weekTitle: string,
  startDate: string
): { xnm: string; xqm: '3' | '12' | '16' } | null {
  if (!weekTitle || weekTitle.includes('假')) return null
  const m = startDate.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  if (weekTitle.includes('秋')) {
    return { xnm: String(month >= 8 ? year : year - 1), xqm: '3' }
  }
  if (weekTitle.includes('春')) {
    return { xnm: String(year - 1), xqm: '12' }
  }
  if (weekTitle.includes('夏') || weekTitle.includes('暑')) {
    return { xnm: String(year - 1), xqm: '16' }
  }
  return null
}

function getMondayOnOrAfter(year: number, month: number, day: number): Date {
  const d = new Date(year, month - 1, day)
  const offset = (8 - d.getDay()) % 7
  return new Date(year, month - 1, day + offset)
}

function formatYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function getApproxTermDescriptor(
  xnm: number,
  xqm: '3' | '12' | '16'
): {
  xnm: string
  xqm: '3' | '12' | '16'
  spanStart: string
  spanEnd: string
  probeStart: string
  probeEnd: string
} {
  if (xqm === '3') {
    return {
      xnm: String(xnm),
      xqm: '3',
      spanStart: `${xnm}-09-01`,
      spanEnd: `${xnm + 1}-01-31`,
      probeStart: `${xnm}-10-12 00:00`,
      probeEnd: `${xnm}-10-18 23:59`
    }
  }
  if (xqm === '12') {
    return {
      xnm: String(xnm),
      xqm: '12',
      spanStart: `${xnm + 1}-02-15`,
      spanEnd: `${xnm + 1}-07-05`,
      probeStart: `${xnm + 1}-04-13 00:00`,
      probeEnd: `${xnm + 1}-04-19 23:59`
    }
  }
  return {
    xnm: String(xnm),
    xqm: '16',
    spanStart: `${xnm + 1}-06-25`,
    spanEnd: `${xnm + 1}-08-25`,
    probeStart: `${xnm + 1}-07-13 00:00`,
    probeEnd: `${xnm + 1}-07-19 23:59`
  }
}

/** 枚举与指定日期窗口存在交集的所有 SJTU 教务学期 (xnm, xqm)，按从新到旧排序 */
export function enumerateOverlappingJiaowuTerms(
  startDate: string,
  endDate: string
): Array<{
  xnm: string
  xqm: '3' | '12' | '16'
  spanStart: string
  spanEnd: string
  probeStart: string
  probeEnd: string
}> {
  const minYmd = String(startDate || '').slice(0, 10)
  const maxYmd = String(endDate || '').slice(0, 10)
  const m1 = minYmd.match(/^(\d{4})-/)
  const m2 = maxYmd.match(/^(\d{4})-/)
  if (!m1 || !m2) return []
  const startY = Number(m1[1])
  const endY = Number(m2[1])
  const candidates: ReturnType<typeof getApproxTermDescriptor>[] = []

  // xnm 学年跨 xnm 年 9 月至 xnm+1 年 8 月，因此从 endY 倒序至 startY - 1
  for (let xnm = endY; xnm >= startY - 1; xnm--) {
    for (const xqm of ['16', '12', '3'] as const) {
      const desc = getApproxTermDescriptor(xnm, xqm)
      if (desc.spanEnd >= minYmd && desc.spanStart <= maxYmd) {
        candidates.push(desc)
      }
    }
  }
  return candidates
}

/** 当官方校历未保留更早学期周次归档时，按交大校历惯例推算各周起止周一（仅作兜底） */
export function synthesizeFallbackTermWeeks(xnm: string, xqm: '3' | '12' | '16'): ScheduleWeek[] {
  const y = Number(xnm)
  if (!Number.isFinite(y) || y < 2000) return []
  const totalWeeks = xqm === '16' ? 6 : 18
  const title = xqm === '3' ? '秋季学期' : xqm === '12' ? '春季学期' : '夏季学期'
  const week1Monday =
    xqm === '3'
      ? getMondayOnOrAfter(y, 9, 11)
      : xqm === '12'
        ? getMondayOnOrAfter(y + 1, 2, 23)
        : getMondayOnOrAfter(y + 1, 6, 29)

  const weeks: ScheduleWeek[] = []
  for (let w = 1; w <= totalWeeks; w++) {
    const mon = new Date(week1Monday.getFullYear(), week1Monday.getMonth(), week1Monday.getDate() + (w - 1) * 7)
    const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6)
    weeks.push({
      week: `第${w}周`,
      weekEn: `Week ${w}`,
      title,
      startTime: `${formatYmd(mon)} 00:00`,
      endTime: `${formatYmd(sun)} 23:59`
    })
  }
  return weeks
}

/** 结合教务排课条目与校历周次周一日期，还原每日具体日期时间排课事件 */
export function expandJiaowuCoursesToDateEvents(
  courses: JiaowuCourseItem[],
  termWeeks: ScheduleWeek[],
  xnm: string,
  xqm: string,
  rangeStartDate?: string,
  rangeEndDate?: string
): ScheduleEvent[] {
  const result: ScheduleEvent[] = []
  const seen = new Set<string>()
  const minYmd = rangeStartDate ? rangeStartDate.slice(0, 10) : ''
  const maxYmd = rangeEndDate ? rangeEndDate.slice(0, 10) : ''

  for (const w of termWeeks) {
    const mondayStr = (w.startTime || '').slice(0, 10)
    const parts = mondayStr.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (!parts) continue
    const baseY = Number(parts[1])
    const baseM = Number(parts[2])
    const baseD = Number(parts[3])
    const weekNum = parseWeekNumber(w.week, w.weekEn)
    if (weekNum === null) continue

    for (const c of courses) {
      if (!c.kcmc) continue
      const xqj = parseInt(c.xqj, 10)
      if (!(xqj >= 1 && xqj <= 7)) continue
      if (!isWeekInZcd(weekNum, c.zcd)) continue

      const dayDate = new Date(baseY, baseM - 1, baseD + (xqj - 1))
      const dateStr = `${dayDate.getFullYear()}-${String(dayDate.getMonth() + 1).padStart(2, '0')}-${String(dayDate.getDate()).padStart(2, '0')}`
      if (minYmd && dateStr < minYmd) continue
      if (maxYmd && dateStr > maxYmd) continue

      const clocks = getClockRangeFromJc(c.jc)
      const dedupeKey = `${c.kcmc}|${dateStr}|${clocks.start}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)

      result.push({
        id: `jw-${xnm}-${xqm}-${c.kch || c.kcmc}-${dateStr}-${clocks.start}`,
        title: c.kcmc,
        courseName: c.kcmc,
        location: c.cdmc || '',
        teacher: c.xm || undefined,
        startTime: `${dateStr} ${clocks.start}`,
        endTime: `${dateStr} ${clocks.end}`,
        type: 'course',
        weekInfo: w.week,
        description: c.zcd ? `教务排课 · ${c.zcd}` : undefined,
        calendarName: '往期教务排课'
      })
    }
  }
  return result
}

function mergeScheduleWeeks(base: ScheduleWeek[], extra: ScheduleWeek[]): ScheduleWeek[] {
  if (extra.length === 0) return base
  const seen = new Set<string>()
  const out: ScheduleWeek[] = []
  for (const w of [...base, ...extra]) {
    const k = `${w.startTime}_${w.endTime}_${w.week}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push(w)
  }
  return out.sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''))
}

async function backfillMissingCourseEventsFromJiaowu(
  ses: Electron.Session,
  weeks: ScheduleWeek[],
  calEvents: ScheduleEvent[],
  startDate?: string,
  endDate?: string
): Promise<{ events: ScheduleEvent[]; extraWeeks: ScheduleWeek[]; partial: boolean }> {
  const termBuckets = new Map<
    string,
    {
      xnm: string
      xqm: '3' | '12' | '16'
      weeks: ScheduleWeek[]
      spanStart?: string
      spanEnd?: string
      probeStart?: string
      probeEnd?: string
    }
  >()

  for (const w of weeks) {
    const mapped = mapWeekToJiaowuTerm(w.title, w.startTime)
    if (!mapped) continue
    const key = `${mapped.xnm}_${mapped.xqm}`
    let bucket = termBuckets.get(key)
    if (!bucket) {
      bucket = { ...mapped, weeks: [] }
      termBuckets.set(key, bucket)
    }
    bucket.weeks.push(w)
  }

  if (startDate && endDate) {
    for (const term of enumerateOverlappingJiaowuTerms(startDate, endDate)) {
      const key = `${term.xnm}_${term.xqm}`
      const existing = termBuckets.get(key)
      if (!existing) {
        termBuckets.set(key, {
          xnm: term.xnm,
          xqm: term.xqm,
          weeks: [],
          spanStart: term.spanStart,
          spanEnd: term.spanEnd,
          probeStart: term.probeStart,
          probeEnd: term.probeEnd
        })
      } else {
        existing.spanStart = term.spanStart
        existing.spanEnd = term.spanEnd
        existing.probeStart = term.probeStart
        existing.probeEnd = term.probeEnd
      }
    }
  }

  const missingTerms: Array<NonNullable<ReturnType<typeof termBuckets.get>>> = []
  for (const bucket of termBuckets.values()) {
    const starts = bucket.weeks.map(w => w.startTime.slice(0, 10)).sort()
    const ends = bucket.weeks.map(w => w.endTime.slice(0, 10)).sort()
    const minStart = starts[0] || bucket.spanStart
    const maxEnd = ends[ends.length - 1] || bucket.spanEnd
    const calCoursesInTerm =
      minStart && maxEnd
        ? calEvents.filter(ev => {
            if (ev.type !== 'course' || !ev.startTime) return false
            const dk = ev.startTime.slice(0, 10)
            return dk >= minStart && dk <= maxEnd
          }).length
        : 0
    // 常规长学期若日历仅在边界周偶有少量零星课程（如夏季学期首周落入春季末周区间），仍按缺失整学期回填
    const minSyncedThreshold = bucket.xqm === '16' ? 1 : 6
    if (calCoursesInTerm < minSyncedThreshold) {
      missingTerms.push(bucket)
    }
  }

  if (missingTerms.length === 0) return { events: [], extraWeeks: [], partial: false }

  // 从新学期到旧学期依次查询，一旦拿到入学年级 (studentGrade) 即跳过入学前的空学期
  missingTerms.sort((a, b) => {
    const yDiff = Number(b.xnm) - Number(a.xnm)
    if (yDiff !== 0) return yDiff
    const order = (q: string) => (q === '16' ? 3 : q === '12' ? 2 : 1)
    return order(b.xqm) - order(a.xqm)
  })

  let enrollmentYear: number | null = null
  let hadAuthOrTransientFailure = false
  let authFailed = false
  const filledTerms: string[] = []
  const allEvents: ScheduleEvent[] = []
  const allExtraWeeks: ScheduleWeek[] = []

  const processTerm = async (t: (typeof missingTerms)[number]): Promise<void> => {
    if (authFailed) return
    if (enrollmentYear !== null && Number(t.xnm) < enrollmentYear) {
      return
    }
    try {
      const res = await fetchJiaowuSchedule(ses, t.xnm, t.xqm)
      if (res.studentGrade) {
        const gradeYear = parseInt(res.studentGrade, 10)
        if (!Number.isNaN(gradeYear) && gradeYear >= 2000 && gradeYear <= 2035) {
          enrollmentYear = enrollmentYear === null ? gradeYear : Math.min(enrollmentYear, gradeYear)
          if (Number(t.xnm) < gradeYear) return
        }
      }
      if (!res.ok) {
        hadAuthOrTransientFailure = true
        if (res.error === 'NEED_LOGIN') {
          authFailed = true
        }
        return
      }
      if (res.courses.length === 0) return

      let termWeeks = t.weeks
      const minExpectedWeeks = t.xqm === '16' ? 2 : 4
      if (termWeeks.length < minExpectedWeeks && t.probeStart && t.probeEnd) {
        try {
          const probeCal = await fetchCalendarEvents(ses, t.probeStart, t.probeEnd)
          const matchedWeeks = probeCal.weeks.filter(w => {
            const m = mapWeekToJiaowuTerm(w.title, w.startTime)
            return m && m.xnm === t.xnm && m.xqm === t.xqm
          })
          if (matchedWeeks.length > termWeeks.length) {
            termWeeks = mergeScheduleWeeks(termWeeks, matchedWeeks)
            allExtraWeeks.push(...matchedWeeks)
          }
        } catch {
          /* ignore per-term calendar probe failure and use fallback weeks */
        }
      }

      if (termWeeks.length === 0) {
        const fallbackWeeks = synthesizeFallbackTermWeeks(t.xnm, t.xqm)
        termWeeks = fallbackWeeks
        allExtraWeeks.push(...fallbackWeeks)
      }

      const expanded = expandJiaowuCoursesToDateEvents(
        res.courses,
        termWeeks,
        t.xnm,
        t.xqm,
        startDate,
        endDate
      )
      if (expanded.length > 0) {
        filledTerms.push(`${t.xnm}_${t.xqm}:${expanded.length}`)
      }
      allEvents.push(...expanded)
    } catch {
      hadAuthOrTransientFailure = true
    }
  }

  // 先探测最新学期以尽快获取 studentGrade 与登录态，随后对剩余学期有界并发（3 路）补全
  await processTerm(missingTerms[0])
  if (!authFailed && missingTerms.length > 1) {
    const remaining = missingTerms.slice(1).filter(t => enrollmentYear === null || Number(t.xnm) >= enrollmentYear)
    const BACKFILL_CONCURRENCY = 3
    let cursor = 0
    await Promise.all(
      Array.from({ length: Math.min(BACKFILL_CONCURRENCY, remaining.length) }, async () => {
        while (!authFailed && cursor < remaining.length) {
          const term = remaining[cursor++]
          await processTerm(term)
        }
      })
    )
  }

  console.log(
    `[schedule] 年日历跨学期补全: 候选=${missingTerms.map(t => `${t.xnm}_${t.xqm}`).join(',')}, 补全=[${filledTerms.join(',')}], 新增排课=${allEvents.length}${hadAuthOrTransientFailure ? ' (部分未认证)' : ''}`
  )

  return { events: allEvents, extraWeeks: allExtraWeeks, partial: hadAuthOrTransientFailure }
}

function isEventWithinRange(ev: ScheduleEvent, startDate: string, endDate: string): boolean {
  const minYmd = startDate.slice(0, 10)
  const maxYmd = endDate.slice(0, 10)
  const evStart = (ev.startTime || '').slice(0, 10)
  const evEnd = (ev.endTime || ev.startTime || '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(evStart)) return false
  return evEnd >= minYmd && evStart <= maxYmd
}

function buildActivityDedupeKey(ev: Pick<ScheduleEvent, 'title' | 'startTime'>): string {
  const title = String(ev.title || '').replace(/\s+/g, '').trim().toLowerCase()
  const slot = String(ev.startTime || '').slice(0, 16)
  return `${title}|${slot}`
}

export interface ScheduleSourceTimeouts {
  calendarMs?: number
  currentExamsMs?: number
  termExamsMs?: number
  assignmentsMs?: number
  activitiesMs?: number
}

const DEFAULT_SOURCE_TIMEOUTS: Required<ScheduleSourceTimeouts> = {
  calendarMs: 12_000,
  currentExamsMs: 12_000,
  termExamsMs: 15_000,
  assignmentsMs: 20_000,
  activitiesMs: 16_000
}

async function withSourceTimeout<T>(
  label: string,
  promise: Promise<T>,
  ms: number,
  fallback: T
): Promise<{ value: T; timedOut: boolean }> {
  const t0 = Date.now()
  let timer: ReturnType<typeof setTimeout> | null = null
  let timedOut = false
  try {
    const value = await Promise.race([
      promise,
      new Promise<T>(resolve => {
        timer = setTimeout(() => {
          timedOut = true
          console.warn(`[schedule] 数据源超时熔断: ${label} (${ms}ms)`)
          resolve(fallback)
        }, ms)
      })
    ])
    if (!timedOut && Date.now() - t0 > 500) {
      console.log(`[schedule] 数据源完成: ${label} (${Date.now() - t0}ms)`)
    }
    return { value, timedOut }
  } catch (err) {
    console.warn(`[schedule] 数据源异常: ${label}:`, err instanceof Error ? err.message : String(err))
    return { value: fallback, timedOut }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function fetchAllScheduleEvents(
  ses: Electron.Session,
  options?: { startDate?: string; endDate?: string; _timeouts?: ScheduleSourceTimeouts },
  onProgress?: (payload: Omit<ScheduleFetchProgressPayload, 'requestId'>) => void
): Promise<ScheduleFetchResult> {
  const dedupeKey = `${options?.startDate || ''}|${options?.endDate || ''}`
  if (onProgress) {
    let subs = _scheduleProgressSubscribers.get(dedupeKey)
    if (!subs) {
      subs = new Set()
      _scheduleProgressSubscribers.set(dedupeKey, subs)
    }
    subs.add(onProgress)
  }

  const existing = _inflightScheduleFetches.get(dedupeKey)
  if (existing) {
    const cachedFast = _inflightFastSnapshots.get(dedupeKey)
    if (onProgress && cachedFast) {
      try {
        onProgress(cachedFast)
      } catch {
        /* ignore subscriber error */
      }
    }
    try {
      return await existing
    } finally {
      if (onProgress) {
        _scheduleProgressSubscribers.get(dedupeKey)?.delete(onProgress)
      }
    }
  }

  const emitProgress = (payload: Omit<ScheduleFetchProgressPayload, 'requestId'>): void => {
    if (payload.stage === 'fast') {
      _inflightFastSnapshots.set(dedupeKey, payload)
    }
    const subs = _scheduleProgressSubscribers.get(dedupeKey)
    if (!subs || subs.size === 0) return
    for (const cb of Array.from(subs)) {
      try {
        cb(payload)
      } catch {
        /* ignore subscriber error */
      }
    }
  }

  const hasExplicitRange = Boolean(options?.startDate && options?.endDate)
  const timeouts = { ...DEFAULT_SOURCE_TIMEOUTS, ...(options?._timeouts || {}) }
  const overlappingTerms =
    hasExplicitRange && options?.startDate && options?.endDate
      ? enumerateOverlappingJiaowuTerms(options.startDate, options.endDate)
      : []

  const task = (async (): Promise<ScheduleFetchResult> => {
  try {
    const startedAt = Date.now()
    let calError: string | null = null

    if (!hasExplicitRange) {
      // 默认本学期路径：同样采用两阶段渐进上屏 + 单源超时熔断，交我办课表就绪（~2s）立即推送快轨，作业与考试后台并行合入
      const calPromise = withSourceTimeout(
        'calendar',
        fetchCalendarEvents(ses, options?.startDate, options?.endDate).catch(err => {
          const msg = err instanceof Error ? err.message : String(err)
          calError = msg
          console.warn('[schedule] 拉取交我办课表失败:', msg)
          return { events: [], weeks: [], currentWeek: undefined, semesterTitle: undefined }
        }),
        timeouts.calendarMs,
        { events: [], weeks: [], currentWeek: undefined, semesterTitle: undefined }
      )

      const ddlPromise = withSourceTimeout(
        'canvas-assignments',
        fetchCanvasUpcomingDeadlines(ses).catch(() => []),
        timeouts.assignmentsMs,
        [] as ScheduleEvent[]
      )

      const examPromise = withSourceTimeout(
        'current-exams',
        fetchExamEvents(ses).catch(err => {
          console.warn('[schedule] 拉取考试日程失败:', err)
          return []
        }),
        timeouts.currentExamsMs,
        [] as ScheduleEvent[]
      )

      const calOut = await calPromise
      if (calError === 'NEED_LOGIN') {
        return {
          ok: false,
          events: [],
          error: 'NEED_LOGIN'
        }
      }

      const calRes = calOut.value
      console.log(
        `[schedule] 本学期快轨就绪 events=${calRes.events.length} weeks=${calRes.weeks.length}${calOut.timedOut ? ' (timeout)' : ''} (${Date.now() - startedAt}ms)`
      )
      emitProgress({
        stage: 'fast',
        events: calRes.events,
        weeks: calRes.weeks,
        currentWeek: calRes.currentWeek,
        semesterTitle: calRes.semesterTitle,
        partial: calOut.timedOut || undefined
      })

      const ddlStagePromise = ddlPromise.then(out => {
        emitProgress({
          stage: 'assignments',
          events: out.value,
          partial: out.timedOut || undefined
        })
        return out
      })

      const examStagePromise = examPromise.then(out => {
        tagExamCourseConflicts(out.value, calRes.events)
        emitProgress({
          stage: 'exams',
          events: out.value,
          partial: out.timedOut || undefined
        })
        return out
      })

      const [ddlOut, examOut] = await Promise.all([ddlStagePromise, examStagePromise])
      tagExamCourseConflicts(examOut.value, calRes.events)

      const partialSources: Array<'calendar' | 'courses' | 'exams' | 'assignments' | 'activities'> = []
      if (calOut.timedOut) partialSources.push('calendar')
      if (ddlOut.timedOut) partialSources.push('assignments')
      if (examOut.timedOut) partialSources.push('exams')
      const partial = partialSources.length > 0
      const allEvents = [...calRes.events, ...ddlOut.value, ...examOut.value]
      console.log(
        `[schedule] 本学期全量同步完成 events=${allEvents.length} ddl=${ddlOut.value.length} exams=${examOut.value.length} partial=${partial}${partial ? ` sources=${partialSources.join(',')}` : ''} (${Date.now() - startedAt}ms)`
      )
      emitProgress({
        stage: 'done',
        partial: partial || undefined,
        ...(partial ? { partialSources } : {})
      })

      return {
        ok: true,
        events: allEvents,
        weeks: calRes.weeks,
        currentWeek: calRes.currentWeek,
        semesterTitle: calRes.semesterTitle,
        ...(partial ? { partial: true, partialSources } : {})
      }
    }

    // 显式日期区间（年日历 / 往期月份）：两阶段渐进加载，快轨（日历+考试）先上屏，后台并行补齐往期排课、Canvas 作业与已报名活动
    const startDate = options!.startDate!
    const endDate = options!.endDate!

    const calPromise = withSourceTimeout(
      'calendar',
      fetchCalendarEvents(ses, startDate, endDate).catch(err => {
        const msg = err instanceof Error ? err.message : String(err)
        calError = msg
        console.warn('[schedule] 拉取交我办课表失败:', msg)
        return { events: [], weeks: [], currentWeek: undefined, semesterTitle: undefined }
      }),
      timeouts.calendarMs,
      { events: [], weeks: [], currentWeek: undefined, semesterTitle: undefined }
    )

    const currentExamPromise = withSourceTimeout(
      'current-exams',
      fetchExamEvents(ses).catch(err => {
        console.warn('[schedule] 拉取考试日程失败:', err)
        return []
      }),
      timeouts.currentExamsMs,
      [] as ScheduleEvent[]
    )

    const termExamPromise =
      overlappingTerms.length > 0
        ? withSourceTimeout(
            'term-exams',
            fetchExamEventsForTerms(ses, overlappingTerms).catch(err => {
              console.warn('[schedule] 批量拉取往期考试失败:', err)
              return { events: [], partial: true }
            }),
            timeouts.termExamsMs,
            { events: [] as ScheduleEvent[], partial: true }
          )
        : Promise.resolve({ value: { events: [] as ScheduleEvent[], partial: false }, timedOut: false })

    const ddlPromise = withSourceTimeout(
      'canvas-assignments',
      fetchCanvasUpcomingDeadlines(ses, { includeCompleted: true, startDate, endDate }).catch(() => []),
      timeouts.assignmentsMs,
      [] as ScheduleEvent[]
    )

    const activityPromise = withSourceTimeout(
      'signed-up-activities',
      fetchSignedUpActivities(ses, startDate, endDate).catch(err => {
        console.warn('[schedule] 拉取已报名活动/讲座失败:', err)
        return { events: [], partial: true }
      }),
      timeouts.activitiesMs,
      { events: [] as ScheduleEvent[], partial: true }
    )

    // 快轨完成：立即推送日历 + 考试，不等最慢的 Canvas 作业或活动窗口
    const [calOut, currentExamOut, termExamOut] = await Promise.all([
      calPromise,
      currentExamPromise,
      termExamPromise
    ])

    if (calError === 'NEED_LOGIN') {
      return {
        ok: false,
        events: [],
        error: 'NEED_LOGIN'
      }
    }

    const calRes = calOut.value
    const mergedExams = dedupeExamEvents([...currentExamOut.value, ...termExamOut.value.events]).filter(ev =>
      isEventWithinRange(ev, startDate, endDate)
    )
    tagExamCourseConflicts(mergedExams, calRes.events)

    const partialSourcesSet = new Set<'calendar' | 'courses' | 'exams' | 'assignments' | 'activities'>()
    if (calOut.timedOut) partialSourcesSet.add('calendar')
    if (currentExamOut.timedOut || termExamOut.timedOut || termExamOut.value.partial) {
      partialSourcesSet.add('exams')
    }
    const fastPartialSources = Array.from(partialSourcesSet)

    console.log(
      `[schedule] 年日历快轨就绪 events=${calRes.events.length + mergedExams.length} exams=${mergedExams.length} (${Date.now() - startedAt}ms)`
    )
    emitProgress({
      stage: 'fast',
      events: [...calRes.events, ...mergedExams],
      weeks: calRes.weeks,
      currentWeek: calRes.currentWeek,
      semesterTitle: calRes.semesterTitle,
      partial: fastPartialSources.length > 0 || undefined,
      ...(fastPartialSources.length > 0 ? { partialSources: fastPartialSources } : {})
    })

    // 后台补全 1：往期教务排课（依赖 calRes，但绝不等待 Canvas 作业或活动）
    const courseBackfillPromise = backfillMissingCourseEventsFromJiaowu(
      ses,
      calRes.weeks,
      calRes.events,
      startDate,
      endDate
    )
      .catch(() => ({ events: [] as ScheduleEvent[], extraWeeks: [] as ScheduleWeek[], partial: true }))
      .then(backfill => {
        const seenCourseSlot = new Set(
          calRes.events.filter(ev => ev.type === 'course').map(ev => `${ev.title}|${ev.startTime}`)
        )
        const dedupedBackfill = backfill.events.filter(
          ev => !seenCourseSlot.has(`${ev.title}|${ev.startTime}`)
        )
        const mergedWeeksLocal = mergeScheduleWeeks(calRes.weeks, backfill.extraWeeks)
        emitProgress({
          stage: 'courses',
          events: dedupedBackfill,
          weeks: mergedWeeksLocal,
          partial: backfill.partial || undefined,
          ...(backfill.partial ? { partialSources: ['courses'] } : {})
        })
        return { dedupedBackfill, extraWeeks: backfill.extraWeeks, partial: backfill.partial }
      })

    // 后台补全 2：Canvas 历史+当前作业 DDL
    const ddlStagePromise = ddlPromise.then(out => {
      const filtered = out.value.filter(ev => isEventWithinRange(ev, startDate, endDate))
      emitProgress({
        stage: 'assignments',
        events: filtered,
        partial: out.timedOut || undefined,
        ...(out.timedOut ? { partialSources: ['assignments'] } : {})
      })
      return { events: filtered, timedOut: out.timedOut }
    })

    // 后台补全 3：个人已报名讲座/活动
    const activityStagePromise = activityPromise.then(out => {
      const actPartial = out.timedOut || out.value.partial
      emitProgress({
        stage: 'activities',
        events: out.value.events,
        partial: actPartial || undefined,
        ...(actPartial ? { partialSources: ['activities'] } : {})
      })
      return { events: out.value.events, partial: actPartial }
    })

    const [courseBackfill, ddlStage, activityStage] = await Promise.all([
      courseBackfillPromise,
      ddlStagePromise,
      activityStagePromise
    ])

    if (courseBackfill.partial) partialSourcesSet.add('courses')
    if (ddlStage.timedOut) partialSourcesSet.add('assignments')
    if (activityStage.partial) partialSourcesSet.add('activities')
    const partialSources = Array.from(partialSourcesSet)
    const partialBackfill = partialSources.length > 0
    const mergedWeeks = mergeScheduleWeeks(calRes.weeks, courseBackfill.extraWeeks)
    let combinedCalEvents =
      courseBackfill.dedupedBackfill.length > 0
        ? [...calRes.events, ...courseBackfill.dedupedBackfill]
        : calRes.events

    // 合并个人已报名讲座/活动（按归一化标题 + 分钟级开始时间去重，匹配时补全链接与主办方信息）
    if (activityStage.events.length > 0) {
      const activityIndexByKey = new Map<string, number>()
      combinedCalEvents.forEach((ev, idx) => {
        if (ev.type === 'activity') {
          activityIndexByKey.set(buildActivityDedupeKey(ev), idx)
        }
      })
      const nextCalEvents = [...combinedCalEvents]
      for (const act of activityStage.events) {
        const key = buildActivityDedupeKey(act)
        const existingIdx = activityIndexByKey.get(key)
        if (existingIdx !== undefined) {
          const prev = nextCalEvents[existingIdx]
          nextCalEvents[existingIdx] = {
            ...prev,
            location: prev.location || act.location,
            htmlUrl: prev.htmlUrl || act.htmlUrl,
            description: prev.description
              ? act.description && !prev.description.includes(act.description)
                ? `${prev.description}\n${act.description}`
                : prev.description
              : act.description
          }
        } else {
          activityIndexByKey.set(key, nextCalEvents.length)
          nextCalEvents.push(act)
        }
      }
      combinedCalEvents = nextCalEvents
    }

    // 为考试事件标注与日常排课的时段冲突
    tagExamCourseConflicts(mergedExams, combinedCalEvents)

    const allEvents = [...combinedCalEvents, ...ddlStage.events, ...mergedExams]
    console.log(
      `[schedule] 年日历全量完成 events=${allEvents.length} ddl=${ddlStage.events.length} activities=${activityStage.events.length} partial=${partialBackfill}${partialBackfill ? ` sources=${partialSources.join(',')}` : ''} (${Date.now() - startedAt}ms)`
    )
    emitProgress({
      stage: 'done',
      partial: partialBackfill || undefined,
      ...(partialBackfill ? { partialSources } : {})
    })

    return {
      ok: true,
      events: allEvents,
      weeks: mergedWeeks,
      currentWeek: calRes.currentWeek,
      semesterTitle: calRes.semesterTitle,
      ...(partialBackfill ? { partial: true, partialSources } : {})
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      events: [],
      error: msg
    }
  }
  })()

  _inflightScheduleFetches.set(dedupeKey, task)
  try {
    return await task
  } finally {
    if (_inflightScheduleFetches.get(dedupeKey) === task) {
      _inflightScheduleFetches.delete(dedupeKey)
      _scheduleProgressSubscribers.delete(dedupeKey)
      _inflightFastSnapshots.delete(dedupeKey)
    } else if (onProgress) {
      _scheduleProgressSubscribers.get(dedupeKey)?.delete(onProgress)
    }
  }
}
