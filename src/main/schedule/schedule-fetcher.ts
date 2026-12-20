/**
 * 交大官方课表 (calendar.sjtu.edu.cn) 与 Canvas DDL 数据抓取器（统一聚合中枢）
 */
import { BrowserWindow } from 'electron'
import type Electron from 'electron'
import type {
  ScheduleEvent,
  ScheduleWeek,
  ScheduleFetchResult,
  JiaowuCourseItem
} from '../../shared/types'
import { getClockRangeFromJc, isWeekInZcd, parseWeekNumber } from '../../shared/schedule-zcd'
import { safeFetch } from '../canvas/safe-fetch'
import { fetchCanvasUpcomingDeadlines } from './canvas-schedule'
import { fetchExamEvents, tagExamCourseConflicts, invalidateExamEventsCache } from './exam-service'
import { fetchJiaowuSchedule, invalidateJiaowuLogin } from './jiaowu-adapter'
import { invalidateStudyAtSjtuLogin } from './study-adapter'
import { snapshotSjtuSessionCookies } from '../auth'

// 向后兼容统一重导出子模块 API
export * from './canvas-schedule'
export * from './jiaowu-adapter'
export * from './study-adapter'
export * from './exam-service'
export * from './ics-generator'

const CALENDAR_BASE = 'https://calendar.sjtu.edu.cn'
const CALENDAR_REFERER = 'https://calendar.sjtu.edu.cn/ui/calendar'

let _calendarLoginPromise: Promise<boolean> | null = null
let _calendarSsoDone = false
const _inflightScheduleFetches = new Map<string, Promise<ScheduleFetchResult>>()


/** 注销或重置会话时清除 SSO 状态缓存 */
export function invalidateCalendarLogin(): void {
  _calendarSsoDone = false
  _calendarLoginPromise = null
  _inflightScheduleFetches.clear()
  invalidateJiaowuLogin()
  invalidateStudyAtSjtuLogin()
  invalidateExamEventsCache()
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
    const resp = await safeFetch(ses, `${CALENDAR_BASE}/api/calendar/list`, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'application/json, text/plain, */*',
        Referer: CALENDAR_REFERER
      }
    })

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
    const loginUrl = `${CALENDAR_BASE}/login`
    console.log('[schedule] 加载课表 SSO 登录入口（静默握手）:', loginUrl)

    await win.loadURL(loginUrl).catch(err => {
      console.warn('[schedule] SSO loadURL 抛出异常（重定向跳转通常会抛错，可忽略）:', err)
    })

    const deadline = Date.now() + 15_000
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
        try {
          await win.webContents.executeJavaScript(`
            (() => {
              const confirmBtn = document.querySelector('#btn_confirm, button[name="authorized"], input[type="submit"][name="authorized"], .btn-primary');
              if (confirmBtn) {
                confirmBtn.click();
                return true;
              }
              return false;
            })()
          `).catch(() => {})
        } catch { /* ignore */ }
      }

      // 3. 真实未登录判定：页面停止加载，且页面停留在 jAccount 登录表单
      if (!win.webContents.isLoading() && currentUrl.includes('jaccount.sjtu.edu.cn')) {
        try {
          const hasLoginForm = await win.webContents.executeJavaScript(`
            Boolean(document.querySelector('input[name="user"], input[id="user"], #passwordForm, .login-box'))
          `).catch(() => false)
          if (hasLoginForm) {
            console.log('[schedule] 检测到 jAccount 登录表单，当前会话未登录或已失效')
            return false
          }
        } catch { /* ignore */ }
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
    if (await isCalendarSessionValid(ses)) return true
    _calendarSsoDone = false
  }
  if (_calendarLoginPromise) return _calendarLoginPromise

  _calendarLoginPromise = (async () => {
    try {
      if (await isCalendarSessionValid(ses)) {
        _calendarSsoDone = true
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
    const calListResp = await safeFetch(ses, `${CALENDAR_BASE}/api/calendar/list`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Referer: CALENDAR_REFERER
      }
    })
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

  let resp = await safeFetch(ses, url, {
    method: 'GET',
    redirect: 'manual',
    headers: reqHeaders
  })

  if (resp.status === 401 || resp.status === 403 || (resp.status >= 300 && resp.status < 400)) {
    _calendarSsoDone = false
    const reauthed = await ensureCalendarLoggedIn(ses)
    if (reauthed) {
      resp = await safeFetch(ses, url, {
        method: 'GET',
        redirect: 'manual',
        headers: reqHeaders
      })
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
      ? events.filter(ev => {
          if (ev.type !== 'course' || !ev.startTime) return true
          const dk = ev.startTime.slice(0, 10)
          return activeRegularWeeks.some(
            w => dk >= w.startTime.slice(0, 10) && dk <= w.endTime.slice(0, 10)
          )
        })
      : events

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
  const filledTerms: string[] = []
  const allEvents: ScheduleEvent[] = []
  const allExtraWeeks: ScheduleWeek[] = []

  for (const t of missingTerms) {
    if (enrollmentYear !== null && Number(t.xnm) < enrollmentYear) {
      continue
    }
    try {
      const res = await fetchJiaowuSchedule(ses, t.xnm, t.xqm)
      if (res.studentGrade) {
        const gradeYear = parseInt(res.studentGrade, 10)
        if (!Number.isNaN(gradeYear) && gradeYear >= 2000 && gradeYear <= 2035) {
          enrollmentYear = gradeYear
          if (Number(t.xnm) < gradeYear) continue
        }
      }
      if (!res.ok) {
        hadAuthOrTransientFailure = true
        if (res.error === 'NEED_LOGIN') {
          break
        }
        continue
      }
      if (res.courses.length === 0) continue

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

  console.log(
    `[schedule] 年日历跨学期补全: 候选=${missingTerms.map(t => `${t.xnm}_${t.xqm}`).join(',')}, 补全=[${filledTerms.join(',')}], 新增排课=${allEvents.length}${hadAuthOrTransientFailure ? ' (部分未认证)' : ''}`
  )

  return { events: allEvents, extraWeeks: allExtraWeeks, partial: hadAuthOrTransientFailure }
}

export async function fetchAllScheduleEvents(
  ses: Electron.Session,
  options?: { startDate?: string; endDate?: string }
): Promise<ScheduleFetchResult> {
  const dedupeKey = `${options?.startDate || ''}|${options?.endDate || ''}`
  const existing = _inflightScheduleFetches.get(dedupeKey)
  if (existing) return existing

  const task = (async (): Promise<ScheduleFetchResult> => {
  try {
    let calError: string | null = null
    const [calRes, ddlEvents, examEvents] = await Promise.all([
      fetchCalendarEvents(ses, options?.startDate, options?.endDate).catch(err => {
        const msg = err instanceof Error ? err.message : String(err)
        calError = msg
        console.warn('[schedule] 拉取交我办课表失败:', msg)
        return { events: [], weeks: [], currentWeek: undefined, semesterTitle: undefined }
      }),
      fetchCanvasUpcomingDeadlines(ses).catch(() => []),
      fetchExamEvents(ses).catch(err => {
        console.warn('[schedule] 拉取考试日程失败:', err)
        return []
      })
    ])

    if (calError === 'NEED_LOGIN') {
      return {
        ok: false,
        events: [],
        error: 'NEED_LOGIN'
      }
    }

    // 当显式传入跨学期/全年区间且校历已清空往期「课程」日历或缺少往期校历周次时，自动从教务网 (i.sjtu.edu.cn) 补全所有已修学期每日排课
    let backfilledCourses: ScheduleEvent[] = []
    let mergedWeeks = calRes.weeks
    let partialBackfill = false
    if (options?.startDate && options?.endDate) {
      const backfill = await backfillMissingCourseEventsFromJiaowu(
        ses,
        calRes.weeks,
        calRes.events,
        options.startDate,
        options.endDate
      )
      backfilledCourses = backfill.events
      mergedWeeks = mergeScheduleWeeks(calRes.weeks, backfill.extraWeeks)
      partialBackfill = backfill.partial
    }

    let combinedCalEvents = calRes.events
    if (backfilledCourses.length > 0) {
      const seenCourseSlot = new Set(
        calRes.events
          .filter(ev => ev.type === 'course')
          .map(ev => `${ev.title}|${ev.startTime}`)
      )
      const dedupedBackfill = backfilledCourses.filter(
        ev => !seenCourseSlot.has(`${ev.title}|${ev.startTime}`)
      )
      combinedCalEvents = [...calRes.events, ...dedupedBackfill]
    }

    // 为考试事件标注与日常排课的时段冲突
    tagExamCourseConflicts(examEvents, combinedCalEvents)

    const allEvents = [...combinedCalEvents, ...ddlEvents, ...examEvents]

    return {
      ok: true,
      events: allEvents,
      weeks: mergedWeeks,
      currentWeek: calRes.currentWeek,
      semesterTitle: calRes.semesterTitle,
      ...(partialBackfill ? { partial: true } : {})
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
    _inflightScheduleFetches.delete(dedupeKey)
  }
}
