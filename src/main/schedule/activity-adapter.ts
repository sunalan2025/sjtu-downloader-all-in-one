import type Electron from 'electron'
import type {
  CampusActivityCategory,
  CampusActivityChannel,
  CampusActivityDiscoveryResult,
  CampusActivityItem,
  ScheduleEvent
} from '../../shared/types'
import { safeFetch } from '../canvas/safe-fetch'

const ACTIVITY_BASE = 'https://activity.sjtu.edu.cn'
const ACTIVITY_HOST = 'activity.sjtu.edu.cn'
const JACCOUNT_HOST = 'jaccount.sjtu.edu.cn'
const ACTIVITY_LOGIN_URL_API = `${ACTIVITY_BASE}/api/v1/login/url`
const ACTIVITY_LOGIN_TOKEN_API = `${ACTIVITY_BASE}/api/v1/login/token`
const ACTIVITY_LIST_PATH = '/api/v1/signUp/activity/list'
const IMPSA_TOKEN_COOKIE_NAME = 'IMPSA-Token'
const PAGE_SIZE = 50
const MAX_PAGES = 10
const CACHE_TTL_MS = 5 * 60 * 1000
const AUTH_FAILURE_COOLDOWN_MS = 45 * 1000
const HTTP_TIMEOUT_MS = 6_000
const MAX_OAUTH_REDIRECT_HOPS = 6

export interface ActivitySignupItem {
  id?: number | string
  activity_id?: number | string
  name?: string
  status?: string
  status_code?: string
  address?: string
  sponsor?: string
  activity_time?: [string?, string?] | string[]
  presenter?: string
}

export interface ActivityFetchResponse {
  code?: number
  data?: ActivitySignupItem[]
  message?: string
  message_key?: string
  total?: number
}

export interface ActivityFetchResult {
  events: ScheduleEvent[]
  partial: boolean
  error?: string
}

const PUBLIC_CACHE_TTL_MS = 3 * 60 * 1000
const PUBLIC_FETCH_TIMEOUT_MS = 8_000

const DEFAULT_CHANNEL_TYPE_ID: Record<CampusActivityChannel, number> = {
  academic: 1,
  dekt: 2,
  xsjj: 24
}

let _activityCache: { events: ScheduleEvent[]; time: number } | null = null
let _inflightActivity: Promise<ActivityFetchResult> | null = null
let _activityTypesCache: { categories: CampusActivityCategory[]; time: number } | null = null
const _publicActivityCache = new Map<string, { res: CampusActivityDiscoveryResult; time: number }>()
let _collectedActivityCache: { items: CampusActivityItem[]; time: number } | null = null
let _cachedBearerToken: { token: string; time: number } | null = null
let _authFailureCooldown: { error: string; time: number } | null = null
let _inflightTokenExchange: Promise<{ token: string | null; error?: string }> | null = null
let _activityCacheEpoch = 0

/** 清除已报名活动、公开活动与 IMPSA-Token 缓存（递增 epoch 防止退出登录或刷新前的在途请求写回旧数据） */
export function invalidateActivityLogin(): void {
  _activityCacheEpoch++
  _activityCache = null
  _inflightActivity = null
  _activityTypesCache = null
  _publicActivityCache.clear()
  _collectedActivityCache = null
  _cachedBearerToken = null
  _authFailureCooldown = null
  _inflightTokenExchange = null
}

/** 构造已报名活动详情页链接（经核验：20220 -> IjIwMjIwIiAg） */
export function buildActivityDetailUrl(activityId: number | string): string {
  const token = Buffer.from(`${JSON.stringify(String(activityId))}  `, 'utf8').toString('base64')
  return `${ACTIVITY_BASE}/activity/detail/${token}`
}

export function isActivityOriginUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).hostname.toLowerCase() === ACTIVITY_HOST
  } catch {
    return false
  }
}

export function isJaccountOriginUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).hostname.toLowerCase() === JACCOUNT_HOST
  } catch {
    return false
  }
}

export function isActivityApiRequestUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)
    return u.hostname.toLowerCase() === ACTIVITY_HOST && u.pathname.startsWith('/api/v1/')
  } catch {
    return false
  }
}

export function isActivityListRequestUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)
    return u.hostname.toLowerCase() === ACTIVITY_HOST && u.pathname === ACTIVITY_LIST_PATH
  } catch {
    return false
  }
}

/** 校验并提取 activity.sjtu.edu.cn/auth?code=... 回调里的 OAuth2 授权码 */
export function extractActivityOAuthCode(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl)
    if (u.hostname.toLowerCase() !== ACTIVITY_HOST) return null
    if (u.pathname !== '/auth' && u.pathname !== '/auth/') return null
    const code = u.searchParams.get('code')?.trim()
    return code || null
  } catch {
    return null
  }
}

function normalizeActivityDateTime(raw?: string): string {
  if (!raw || typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  const m = trimmed.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2})/)
  if (m) {
    return `${m[1]} ${m[2].padStart(5, '0')}`
  }
  const d = trimmed.match(/^(\d{4}-\d{2}-\d{2})/)
  return d ? d[1] : trimmed
}

function isExcludedStatus(item: ActivitySignupItem): boolean {
  const code = String(item.status_code || '').trim().toLowerCase()
  const status = String(item.status || '').trim()
  if (code === 'cancelled' || code === 'not_accepted') return true
  if (status === '已取消' || status === '未录取') return true
  return false
}

/** 将 activity.sjtu.edu.cn 报名列表条目映射为统一的 ScheduleEvent */
export function mapActivitySignupItems(items: ActivitySignupItem[]): ScheduleEvent[] {
  const events: ScheduleEvent[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (isExcludedStatus(item)) continue
    const name = String(item.name || '').trim()
    if (!name) continue
    const timeTuple = Array.isArray(item.activity_time) ? item.activity_time : []
    const startTime = normalizeActivityDateTime(timeTuple[0])
    if (!startTime) continue
    const endTime = normalizeActivityDateTime(timeTuple[1]) || startTime
    const rawActivityId = item.activity_id ?? item.id
    const id = `activity-signup-${rawActivityId ?? `${name}-${startTime}`}`.replace(/\s+/g, '_')
    if (seen.has(id)) continue
    seen.add(id)

    const descParts = [
      item.status ? `报名状态: ${String(item.status).trim()}` : null,
      item.sponsor ? `主办方: ${String(item.sponsor).trim()}` : null,
      item.presenter ? `主讲人: ${String(item.presenter).trim()}` : null
    ].filter(Boolean)

    const htmlUrl =
      item.activity_id !== undefined && item.activity_id !== null && String(item.activity_id).trim() !== ''
        ? buildActivityDetailUrl(item.activity_id)
        : undefined

    events.push({
      id,
      title: name,
      location: item.address ? String(item.address).trim() || undefined : undefined,
      startTime,
      endTime,
      type: 'activity',
      calendarName: '已报名活动/讲座',
      ...(htmlUrl ? { htmlUrl } : {}),
      ...(descParts.length > 0 ? { description: descParts.join('\n') } : {})
    })
  }
  return events.sort((a, b) => a.startTime.localeCompare(b.startTime))
}

function overlapsDateRange(ev: ScheduleEvent, startDate?: string, endDate?: string): boolean {
  if (!startDate || !endDate) return true
  const minYmd = startDate.slice(0, 10)
  const maxYmd = endDate.slice(0, 10)
  const evStart = (ev.startTime || '').slice(0, 10)
  const evEnd = (ev.endTime || ev.startTime || '').slice(0, 10)
  if (!evStart) return false
  return evEnd >= minYmd && evStart <= maxYmd
}

function buildActivityAuthHeaders(token: string | null, referer = `${ACTIVITY_BASE}/`): Record<string, string> {
  return {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN',
    Referer: referer,
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  }
}

/**
 * 纯 HTTP 静默完成 activity.sjtu.edu.cn 的 jAccount OAuth2 鉴权并换取 IMPSA-Token（Bearer Token）：
 * 1) GET /api/v1/login/url 获取 jAccount OAuth2 authorize 地址；
 * 2) 携带已有 jAccount 会话 Cookie 沿安全白名单域名手动跟随 302，截获 /auth?code=...；
 * 3) GET /api/v1/login/token?code=... 换取 IMPSA-Token，并写入内存缓存与会话 Cookie。
 * 彻底替代旧版隐藏 BrowserWindow（从 6.8s 失败降为 ~250ms 稳定直连）。
 */
async function exchangeActivityTokenViaHttp(
  ses: Electron.Session
): Promise<{ token: string | null; error?: string }> {
  const startedAt = Date.now()
  if (ses?.cookies?.get) {
    const jaCookies = await ses.cookies.get({ domain: JACCOUNT_HOST }).catch(() => [])
    const hasJaSession = jaCookies.some(c => c.name !== 'JATrustCookie' && c.name.length > 0)
    if (!hasJaSession) {
      return { token: null, error: 'NEED_LOGIN' }
    }
  }

  try {
    const loginUrlResp = await safeFetch(
      ses,
      ACTIVITY_LOGIN_URL_API,
      { method: 'GET', headers: { Accept: 'application/json, text/plain, */*' } },
      0,
      HTTP_TIMEOUT_MS
    )
    if (!loginUrlResp.ok) {
      return { token: null, error: `LOGIN_URL_HTTP_${loginUrlResp.status}` }
    }
    const loginUrlJson = (await loginUrlResp.json().catch(() => null)) as {
      code?: number
      data?: unknown
    } | null
    const authorizeUrl = typeof loginUrlJson?.data === 'string' ? loginUrlJson.data.trim() : ''
    if (!authorizeUrl || !isJaccountOriginUrl(authorizeUrl)) {
      return { token: null, error: 'INVALID_LOGIN_URL' }
    }

    let currentUrl = authorizeUrl
    let oauthCode: string | null = null
    for (let hop = 0; hop < MAX_OAUTH_REDIRECT_HOPS; hop++) {
      const resp = await safeFetch(
        ses,
        currentUrl,
        {
          method: 'GET',
          redirect: 'manual',
          headers: { Accept: 'text/html,application/xhtml+xml,*/*' }
        },
        0,
        HTTP_TIMEOUT_MS
      )

      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers?.get?.('location')
        if (!loc) break
        const nextUrl = new URL(loc, currentUrl).toString()
        const code = extractActivityOAuthCode(nextUrl)
        if (code) {
          oauthCode = code
          break
        }
        if (!isJaccountOriginUrl(nextUrl) && !isActivityOriginUrl(nextUrl)) {
          return { token: null, error: 'UNEXPECTED_OAUTH_REDIRECT' }
        }
        currentUrl = nextUrl
        continue
      }

      // 停留在 jAccount 登录表单页未重定向，说明 jAccount 会话已失效
      if (isJaccountOriginUrl(currentUrl)) {
        return { token: null, error: 'NEED_LOGIN' }
      }
      const directCode = extractActivityOAuthCode(resp.url || currentUrl)
      if (directCode) oauthCode = directCode
      break
    }

    if (!oauthCode) {
      console.log(`[schedule] activity.sjtu.edu.cn 静默 OAuth2 未获取到授权码 (${Date.now() - startedAt}ms)`)
      return { token: null, error: 'NEED_LOGIN' }
    }

    const tokenResp = await safeFetch(
      ses,
      `${ACTIVITY_LOGIN_TOKEN_API}?code=${encodeURIComponent(oauthCode)}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json, text/plain, */*',
          Referer: `${ACTIVITY_BASE}/auth`
        }
      },
      0,
      HTTP_TIMEOUT_MS
    )
    if (!tokenResp.ok) {
      return { token: null, error: `TOKEN_HTTP_${tokenResp.status}` }
    }
    const tokenJson = (await tokenResp.json().catch(() => null)) as {
      code?: number
      data?: unknown
    } | null
    const token = typeof tokenJson?.data === 'string' ? tokenJson.data.trim() : ''
    if (!token) {
      return { token: null, error: 'EMPTY_TOKEN' }
    }

    console.log(`[schedule] activity.sjtu.edu.cn 静默 OAuth2 换取令牌成功 (${Date.now() - startedAt}ms)`)
    if (ses?.cookies?.set) {
      void ses.cookies
        .set({
          url: ACTIVITY_BASE,
          name: IMPSA_TOKEN_COOKIE_NAME,
          value: token,
          path: '/',
          secure: true
        })
        .catch(() => {})
    }
    return { token }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn('[schedule] activity.sjtu.edu.cn 静默 OAuth2 异常:', msg)
    return { token: null, error: msg }
  }
}

/**
 * 获取有效的 activity.sjtu.edu.cn Bearer Token（优先级：内存缓存 -> 会话 IMPSA-Token Cookie -> 静默 OAuth2 换取），
 * 失败时写入 45s 短时冷却缓存避免切年份重复请求。
 */
export async function ensureActivityBearerToken(
  ses: Electron.Session | null,
  opts?: { forceRefresh?: boolean }
): Promise<{ token: string | null; error?: string }> {
  if (!ses) return { token: null, error: 'NO_SESSION' }

  const now = Date.now()
  if (!opts?.forceRefresh) {
    if (_cachedBearerToken && now - _cachedBearerToken.time < CACHE_TTL_MS) {
      return { token: _cachedBearerToken.token }
    }
    if (_authFailureCooldown && now - _authFailureCooldown.time < AUTH_FAILURE_COOLDOWN_MS) {
      return { token: null, error: _authFailureCooldown.error }
    }
  } else {
    _cachedBearerToken = null
    _authFailureCooldown = null
  }

  if (_inflightTokenExchange) {
    return _inflightTokenExchange
  }

  const startEpoch = _activityCacheEpoch
  let job: Promise<{ token: string | null; error?: string }> | null = null
  job = (async () => {
    // 1) 优先复用已有 IMPSA-Token Cookie（免去 OAuth2 往返）
    if (!opts?.forceRefresh && ses?.cookies?.get) {
      const cookies = await ses.cookies
        .get({ url: ACTIVITY_BASE, name: IMPSA_TOKEN_COOKIE_NAME })
        .catch(() => [])
      const cookieVal = cookies[0]?.value?.trim()
      if (cookieVal) {
        if (startEpoch === _activityCacheEpoch) {
          _cachedBearerToken = { token: cookieVal, time: Date.now() }
          _authFailureCooldown = null
        }
        return { token: cookieVal }
      }
    }

    // 2) 纯 HTTP OAuth2 静默换取 IMPSA-Token
    const exchanged = await exchangeActivityTokenViaHttp(ses)
    if (startEpoch === _activityCacheEpoch) {
      if (exchanged.token) {
        _cachedBearerToken = { token: exchanged.token, time: Date.now() }
        _authFailureCooldown = null
      } else {
        _authFailureCooldown = { error: exchanged.error || 'AUTH_FAILED', time: Date.now() }
      }
    }
    return exchanged
  })()

  _inflightTokenExchange = job
  try {
    return await job
  } finally {
    if (_inflightTokenExchange === job) {
      _inflightTokenExchange = null
    }
  }
}

async function fetchAllPagesWithFetcher(
  fetchPage: (page: number) => Promise<ActivityFetchResponse>
): Promise<{ items: ActivitySignupItem[]; partial: boolean; total?: number; error?: string }> {
  const collected: ActivitySignupItem[] = []
  let partial = false
  let lastError: string | undefined
  let reportedTotal: number | undefined

  for (let page = 1; page <= MAX_PAGES; page++) {
    const json = await fetchPage(page)
    if (!json || typeof json !== 'object') {
      if (page === 1) return { items: [], partial: true, error: 'INVALID_RESPONSE' }
      partial = true
      break
    }
    if (json.code === 401 || json.message_key === 'auth.unauthenticated') {
      if (page === 1) return { items: [], partial: true, error: 'NEED_LOGIN' }
      partial = true
      lastError = 'NEED_LOGIN'
      break
    }
    if (json.code !== undefined && json.code !== 0 && json.code !== 200) {
      if (page === 1) return { items: [], partial: true, error: json.message || `CODE_${json.code}` }
      partial = true
      lastError = json.message || `CODE_${json.code}`
      break
    }
    const batch = Array.isArray(json.data) ? json.data : []
    if (batch.length === 0) break
    collected.push(...batch)
    const total = typeof json.total === 'number' && Number.isFinite(json.total) ? json.total : undefined
    if (total !== undefined) reportedTotal = total
    if (total !== undefined && collected.length >= total) break
    if (total === undefined && batch.length < PAGE_SIZE) break
  }

  return {
    items: collected,
    partial,
    ...(reportedTotal !== undefined ? { total: reportedTotal } : {}),
    ...(lastError ? { error: lastError } : {})
  }
}

/** 通过纯 HTTP Bearer 鉴权分页拉取个人已报名讲座/活动（遇 401 时自动刷新 IMPSA-Token 重试一次） */
async function fetchActivitiesViaDirectApi(
  ses: Electron.Session,
  forceRefresh = false
): Promise<{ items: ActivitySignupItem[]; partial: boolean; error?: string }> {
  const startedAt = Date.now()
  let auth = await ensureActivityBearerToken(ses, { forceRefresh })
  if (!auth.token) {
    return { items: [], partial: true, error: auth.error || 'NEED_LOGIN' }
  }

  const runFetch = async (token: string) => {
    const fetchPage = async (page: number): Promise<ActivityFetchResponse> => {
      const apiUrl = `${ACTIVITY_BASE}${ACTIVITY_LIST_PATH}?page=${page}&per_page=${PAGE_SIZE}`
      const resp = await safeFetch(
        ses,
        apiUrl,
        {
          method: 'GET',
          headers: buildActivityAuthHeaders(token, `${ACTIVITY_BASE}/activity/signedUp`)
        },
        0,
        HTTP_TIMEOUT_MS
      )
      if (!resp.ok) {
        return { code: resp.status, message: `HTTP_${resp.status}` }
      }
      return (await resp.json().catch(() => null)) as ActivityFetchResponse
    }
    return fetchAllPagesWithFetcher(fetchPage)
  }

  let res = await runFetch(auth.token)
  // 若本地复用的旧 IMPSA-Token Cookie 已过期返回 401，强制重新走一次静默 OAuth2 换新令牌
  if (res.partial && res.error === 'NEED_LOGIN' && !forceRefresh) {
    auth = await ensureActivityBearerToken(ses, { forceRefresh: true })
    if (auth.token) {
      res = await runFetch(auth.token)
    }
  }

  console.log(
    `[schedule] 已报名活动/讲座抓取完成 count=${res.items.length}${res.total !== undefined ? `/${res.total}` : ''} partial=${res.partial} (${Date.now() - startedAt}ms)`
  )
  return { items: res.items, partial: res.partial, ...(res.error ? { error: res.error } : {}) }
}

/**
 * 获取个人已报名讲座与活动记录（5 分钟内存缓存 + 45s 失败冷却 + epoch 守卫 + 按 [startDate, endDate] 过滤）。
 * 可通过 customFetchPage 注入测试 stub。
 */
export async function fetchSignedUpActivities(
  ses: Electron.Session,
  startDate?: string,
  endDate?: string,
  opts?: {
    force?: boolean
    customFetchPage?: (page: number) => Promise<ActivityFetchResponse>
  }
): Promise<ActivityFetchResult> {
  if (opts?.customFetchPage) {
    const raw = await fetchAllPagesWithFetcher(opts.customFetchPage)
    const mapped = mapActivitySignupItems(raw.items)
    return {
      events: mapped.filter(ev => overlapsDateRange(ev, startDate, endDate)).map(ev => ({ ...ev })),
      partial: raw.partial,
      ...(raw.error ? { error: raw.error } : {})
    }
  }

  const now = Date.now()
  if (!opts?.force && _activityCache && now - _activityCache.time < CACHE_TTL_MS) {
    return {
      events: _activityCache.events.filter(ev => overlapsDateRange(ev, startDate, endDate)).map(ev => ({ ...ev })),
      partial: false
    }
  }

  if (!opts?.force && _inflightActivity) {
    const res = await _inflightActivity
    return {
      events: res.events.filter(ev => overlapsDateRange(ev, startDate, endDate)).map(ev => ({ ...ev })),
      partial: res.partial,
      ...(res.error ? { error: res.error } : {})
    }
  }

  const epoch = _activityCacheEpoch
  let job: Promise<ActivityFetchResult> | null = null
  job = (async () => {
    try {
      const raw = await fetchActivitiesViaDirectApi(ses, Boolean(opts?.force))
      const mapped = mapActivitySignupItems(raw.items)
      if (!raw.partial && epoch === _activityCacheEpoch) {
        _activityCache = { events: mapped, time: Date.now() }
      }
      return { events: mapped, partial: raw.partial, ...(raw.error ? { error: raw.error } : {}) }
    } finally {
      if (_inflightActivity === job) {
        _inflightActivity = null
      }
    }
  })()
  _inflightActivity = job

  const res = await job
  return {
    events: res.events.filter(ev => overlapsDateRange(ev, startDate, endDate)).map(ev => ({ ...ev })),
    partial: res.partial,
    ...(res.error ? { error: res.error } : {})
  }
}

/** 解析 /api/v1/system/activity_type?isAll=true 返回的活动分类树 */
export function parseActivityCategories(payload: unknown): CampusActivityCategory[] {
  if (!payload || typeof payload !== 'object') return []
  const rawList = Array.isArray((payload as { data?: unknown }).data)
    ? ((payload as { data: Array<Record<string, unknown>> }).data)
    : Array.isArray(payload)
      ? (payload as Array<Record<string, unknown>>)
      : []

  const categories: CampusActivityCategory[] = []
  const inferChannel = (name: string, parentId?: number): CampusActivityChannel | undefined => {
    if (name.includes('交大之声') || name.includes('讲座') || parentId === 1) return 'academic'
    if (name.includes('学思进阶') || parentId === 24) return 'xsjj'
    if (name.includes('第二课堂') || parentId === 2) return 'dekt'
    return undefined
  }
  const visit = (nodes: Array<Record<string, unknown>>, parentId?: number): void => {
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue
      const id = Number(node.id ?? node.activity_type_id ?? 0)
      const name = String(node.name ?? node.title ?? '').trim()
      if (id > 0 && name) {
        categories.push({ id, name, channel: inferChannel(name, parentId ?? id) })
      }
      const children = Array.isArray(node.children)
        ? (node.children as Array<Record<string, unknown>>)
        : Array.isArray(node.child)
          ? (node.child as Array<Record<string, unknown>>)
          : []
      if (children.length > 0) visit(children, id || parentId)
    }
  }
  visit(rawList)
  return categories
}

/** 将 /api/v1/activity/list/home 或收藏接口条目映射为统一的 CampusActivityItem */
export function mapPublicActivityItems(
  rawList: unknown,
  channel: CampusActivityChannel
): CampusActivityItem[] {
  if (!Array.isArray(rawList)) return []
  const items: CampusActivityItem[] = []
  const seen = new Set<string>()
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const rawId = rec.id ?? rec.activity_id
    const title = String(rec.name ?? rec.title ?? '').trim()
    if (!title || rawId === undefined || rawId === null || String(rawId).trim() === '') continue
    const idKey = String(rawId).trim()
    if (seen.has(idKey)) continue
    seen.add(idKey)

    const actTime = Array.isArray(rec.activity_time) ? (rec.activity_time as string[]) : []
    const signTime = Array.isArray(rec.registration_time)
      ? (rec.registration_time as string[])
      : Array.isArray(rec.sign_up_time)
        ? (rec.sign_up_time as string[])
        : []

    const startTime = normalizeActivityDateTime(
      typeof rec.start_time === 'string' ? rec.start_time : actTime[0]
    ) || undefined
    const endTime = normalizeActivityDateTime(
      typeof rec.end_time === 'string' ? rec.end_time : actTime[1]
    ) || undefined
    const signupStartTime = normalizeActivityDateTime(
      typeof rec.registration_start_time === 'string' ? rec.registration_start_time : signTime[0]
    ) || undefined
    const signupEndTime = normalizeActivityDateTime(
      typeof rec.registration_end_time === 'string' ? rec.registration_end_time : signTime[1]
    ) || undefined

    const quotaNum = Number(rec.person_num ?? rec.quota ?? rec.max_people ?? rec.limit_num ?? rec.number_limit)
    const signedNum = Number(rec.signed_up_num ?? rec.apply_num ?? rec.registered_num ?? rec.enroll_num)
    const quota = Number.isFinite(quotaNum) && quotaNum > 0 ? quotaNum : null
    const signedUpCount = Number.isFinite(signedNum) && signedNum >= 0 ? signedNum : null
    const rawRemain = Number(rec.remaining_quota ?? rec.remain_num)
    const remainingQuota = Number.isFinite(rawRemain)
      ? Math.max(0, rawRemain)
      : quota !== null && signedUpCount !== null
        ? Math.max(0, quota - signedUpCount)
        : null

    const rawAdmission = String(
      rec.method ?? rec.admission_mode ?? rec.enroll_type_name ?? rec.audit_type_name ?? ''
    ).trim()
    const admissionMode =
      rawAdmission ||
      (rec.is_audit === true || rec.need_audit === true
        ? '审核录取'
        : rec.is_audit === false || rec.need_audit === false
          ? '先到先得'
          : undefined)

    const statusText = String(rec.status_name ?? rec.status ?? rec.registration_status ?? '').trim() || undefined
    const canApply =
      typeof rec.can_apply === 'boolean'
        ? rec.can_apply
        : typeof rec.can_sign_up === 'boolean'
          ? rec.can_sign_up
          : statusText
            ? /报名中|可报名|进行中/.test(statusText) && (remainingQuota === null || remainingQuota > 0)
            : remainingQuota === null || remainingQuota > 0

    const categoryObj = rec.activity_type as { name?: string } | undefined
    const categoryName =
      (typeof rec.activity_type_name === 'string' && rec.activity_type_name.trim()) ||
      (typeof categoryObj?.name === 'string' && categoryObj.name.trim()) ||
      (typeof rec.type_name === 'string' && rec.type_name.trim()) ||
      undefined

    items.push({
      id: rawId as number | string,
      title,
      channel,
      ...(categoryName ? { categoryName } : {}),
      ...(typeof rec.sponsor === 'string' && rec.sponsor.trim() ? { sponsor: rec.sponsor.trim() } : {}),
      ...(typeof rec.presenter === 'string' && rec.presenter.trim() ? { presenter: rec.presenter.trim() } : {}),
      ...(typeof rec.address === 'string' && rec.address.trim() ? { location: rec.address.trim() } : {}),
      ...(startTime ? { startTime } : {}),
      ...(endTime ? { endTime } : {}),
      ...(signupStartTime ? { signupStartTime } : {}),
      ...(signupEndTime ? { signupEndTime } : {}),
      quota,
      signedUpCount,
      remainingQuota,
      ...(admissionMode ? { admissionMode } : {}),
      canApply,
      ...(statusText ? { statusText } : {}),
      htmlUrl: buildActivityDetailUrl(idKey)
    })
  }
  return items
}

function isActivityUnauthenticatedPayload(json: Record<string, unknown> | null): boolean {
  if (!json) return false
  return json.code === 401 || json.message_key === 'auth.unauthenticated'
}

async function fetchActivityJsonDirect(
  ses: Electron.Session | null,
  url: string,
  timeoutMs = PUBLIC_FETCH_TIMEOUT_MS,
  allowWarmupRetry = true
): Promise<Record<string, unknown> | null> {
  const doReq = async (token: string | null): Promise<Record<string, unknown> | null> => {
    const headers = buildActivityAuthHeaders(token)
    const resp = ses
      ? await safeFetch(ses, url, { method: 'GET', headers }, 0, timeoutMs)
      : await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) })
    if (!resp.ok) return null
    const ct = resp.headers?.get?.('content-type') || ''
    if (ct && ct.includes('text/html')) return null
    return (await resp.json().catch(() => null)) as Record<string, unknown> | null
  }

  const initialToken = ses ? (await ensureActivityBearerToken(ses)).token : null
  let json = await doReq(initialToken)
  if (allowWarmupRetry && ses && isActivityUnauthenticatedPayload(json)) {
    const refreshed = await ensureActivityBearerToken(ses, { forceRefresh: true })
    if (refreshed.token) {
      json = await doReq(refreshed.token)
    }
  }
  return json
}

/**
 * 发现全校公开讲座与第二课堂活动（交大之声 / 第二课堂 / 学思进阶）。
 * 支持按频道、子分类、关键词（query）与仅看可报名筛选，自带 3 分钟缓存、自动静默 SSO 预热与硬超时降级。
 */
export async function fetchPublicActivities(
  ses: Electron.Session | null,
  opts?: {
    channel?: CampusActivityChannel
    categoryId?: number
    keyword?: string
    onlyAvailable?: boolean
    page?: number
    perPage?: number
    forceRefresh?: boolean
    customFetcher?: (url: string) => Promise<Record<string, unknown> | null>
  }
): Promise<CampusActivityDiscoveryResult> {
  const channel: CampusActivityChannel =
    opts?.channel === 'dekt' || opts?.channel === 'xsjj' ? opts.channel : 'academic'
  const page = Math.max(1, Math.min(20, Math.floor(opts?.page || 1)))
  const perPage = Math.max(6, Math.min(30, Math.floor(opts?.perPage || 12)))
  const keyword = (opts?.keyword || '').trim()
  const onlyAvailable = opts?.onlyAvailable === true
  const categoryId =
    typeof opts?.categoryId === 'number' && Number.isFinite(opts.categoryId) && opts.categoryId > 0
      ? opts.categoryId
      : undefined

  const cacheKey = `${channel}|${categoryId ?? ''}|${keyword.toLowerCase()}|${onlyAvailable}|${page}|${perPage}`
  const now = Date.now()
  if (!opts?.forceRefresh && !opts?.customFetcher) {
    const hit = _publicActivityCache.get(cacheKey)
    if (hit && now - hit.time < PUBLIC_CACHE_TTL_MS) {
      return hit.res
    }
  }

  const startEpoch = _activityCacheEpoch
  const fetchJson = opts?.customFetcher || ((url: string) => fetchActivityJsonDirect(ses, url))

  try {
    let categories: CampusActivityCategory[] = []
    if (!opts?.forceRefresh && !opts?.customFetcher && _activityTypesCache && now - _activityTypesCache.time < PUBLIC_CACHE_TTL_MS) {
      categories = _activityTypesCache.categories
    } else {
      const catJson = await fetchJson(`${ACTIVITY_BASE}/api/v1/system/activity_type?isAll=true`).catch(() => null)
      if (catJson && !isActivityUnauthenticatedPayload(catJson)) {
        categories = parseActivityCategories(catJson)
        if (!opts?.customFetcher && startEpoch === _activityCacheEpoch && categories.length > 0) {
          _activityTypesCache = { categories, time: Date.now() }
        }
      }
    }

    const typeId = categoryId ?? DEFAULT_CHANNEL_TYPE_ID[channel]
    const qs = new URLSearchParams({
      page: String(page),
      per_page: String(perPage),
      activity_type_id: String(typeId),
      time_sort: 'desc',
      can_apply_with_quota: String(onlyAvailable)
    })
    if (keyword) qs.set('query', keyword)

    const listJson = await fetchJson(`${ACTIVITY_BASE}/api/v1/activity/list/home?${qs.toString()}`)
    if (!listJson) {
      return {
        ok: false,
        channel,
        categories: categories.filter(c => !c.channel || c.channel === channel),
        items: [],
        page,
        partial: true,
        error: '校园活动平台暂时无法访问或请求超时，请稍后重试'
      }
    }
    if (isActivityUnauthenticatedPayload(listJson)) {
      return {
        ok: false,
        channel,
        categories: [],
        items: [],
        page,
        partial: true,
        error: '请先在应用内完成交大账号登录，再查看校园讲座与活动'
      }
    }

    const dataField = listJson.data
    const rawRows = Array.isArray(dataField)
      ? dataField
      : dataField && typeof dataField === 'object' && Array.isArray((dataField as { list?: unknown }).list)
        ? ((dataField as { list: unknown[] }).list)
        : dataField && typeof dataField === 'object' && Array.isArray((dataField as { data?: unknown }).data)
          ? ((dataField as { data: unknown[] }).data)
          : []

    let items = mapPublicActivityItems(rawRows, channel)
    if (keyword) {
      const q = keyword.toLowerCase()
      items = items.filter(it =>
        `${it.title} ${it.sponsor || ''} ${it.presenter || ''} ${it.location || ''} ${it.categoryName || ''}`
          .toLowerCase()
          .includes(q)
      )
    }
    if (onlyAvailable) {
      items = items.filter(it => it.canApply !== false && (it.remainingQuota === null || it.remainingQuota === undefined || it.remainingQuota > 0))
    }

    const totalRaw =
      typeof listJson.total === 'number'
        ? listJson.total
        : dataField && typeof dataField === 'object' && typeof (dataField as { total?: unknown }).total === 'number'
          ? ((dataField as { total: number }).total)
          : items.length

    const result: CampusActivityDiscoveryResult = {
      ok: true,
      channel,
      categories: categories.filter(c => !c.channel || c.channel === channel),
      items,
      total: totalRaw,
      page
    }
    if (!opts?.customFetcher && startEpoch === _activityCacheEpoch) {
      if (_publicActivityCache.size >= 40) {
        const oldest = _publicActivityCache.keys().next().value
        if (oldest !== undefined) _publicActivityCache.delete(oldest)
      }
      _publicActivityCache.set(cacheKey, { res: result, time: Date.now() })
    }
    return result
  } catch (err) {
    return {
      ok: false,
      channel,
      categories: [],
      items: [],
      page,
      partial: true,
      error: err instanceof Error ? err.message : '拉取校园活动列表失败'
    }
  }
}

/** 读取用户在 activity.sjtu.edu.cn 上收藏的活动列表（带 3 分钟缓存与超时降级） */
export async function fetchCollectedActivities(
  ses: Electron.Session | null,
  opts?: { forceRefresh?: boolean; customFetcher?: (url: string) => Promise<Record<string, unknown> | null> }
): Promise<{ ok: boolean; items: CampusActivityItem[]; error?: string }> {
  const now = Date.now()
  if (!opts?.forceRefresh && !opts?.customFetcher && _collectedActivityCache && now - _collectedActivityCache.time < PUBLIC_CACHE_TTL_MS) {
    return { ok: true, items: _collectedActivityCache.items }
  }
  const startEpoch = _activityCacheEpoch
  const fetchJson = opts?.customFetcher || ((url: string) => fetchActivityJsonDirect(ses, url))
  const candidateUrls = [
    `${ACTIVITY_BASE}/api/v1/collect/activity/list?page=1&per_page=50`
  ]
  for (const url of candidateUrls) {
    try {
      const json = await fetchJson(url)
      if (!json) continue
      if (json.code === 401 || json.message_key === 'auth.unauthenticated') {
        return { ok: false, items: [], error: '请先在应用内完成交大账号登录后查看收藏的活动' }
      }
      const rawRows = Array.isArray(json.data)
        ? json.data
        : json.data && typeof json.data === 'object' && Array.isArray((json.data as { list?: unknown }).list)
          ? ((json.data as { list: unknown[] }).list)
          : null
      if (!rawRows) continue
      const items = mapPublicActivityItems(rawRows, 'academic')
      if (!opts?.customFetcher && startEpoch === _activityCacheEpoch) {
        _collectedActivityCache = { items, time: Date.now() }
      }
      return { ok: true, items }
    } catch {
      continue
    }
  }
  return { ok: false, items: [], error: '暂未获取到收藏的活动列表' }
}
