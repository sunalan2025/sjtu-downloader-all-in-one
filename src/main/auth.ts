// v.sjtu 认证 + 会话持久化 + REST API 客户端 (R1-F1, R1-F3, R5-F2)
//
// 持久化 session 存储在 app.getPath('userData')/session.json 中，启动时由 hydrateSjtuSession 恢复。
// 内存态保存当前 jwtToken / accountName / studentId，并在 401 时自动触发 refreshJwtToken 静默刷新。
// 遇到 429 限流时采用指数退避重试 (calculateBackoffMs)。

import { app, BrowserWindow } from 'electron'
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { V_SJTU_API_BASE, V_SJTU_ORIGIN, VSJTU_JWT_LS_KEY } from '../shared/types'
import { isLikelyStudentId, pickDisplayName } from '../shared/utils'
import { sjtuSession } from './session'
import { setCachedUserToken } from './cloudpan'
import { calculateBackoffMs } from './download-engine/domain-guard'
import { sanitizeForLog, sessionRequest } from './canvas/safe-fetch'
import { encryptSecret, decryptSecret } from './credentials'

export interface PersistedSessionCookie {
  name: string
  value: string
  domain: string
  path: string
  secure?: boolean
  httpOnly?: boolean
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
  expirationDate?: number
  hostOnly?: boolean
}

export const SESSION_COOKIE_DOMAINS = [
  'jaccount.sjtu.edu.cn',
  'oc.sjtu.edu.cn',
  'cnmooc.sjtu.cn',
  'calendar.sjtu.edu.cn',
  'i.sjtu.edu.cn',
  'j.sjtu.edu.cn',
  'study.sjtu.edu.cn',
  'pan.sjtu.edu.cn',
  'v.sjtu.edu.cn'
] as const

export type SessionProbeStatus = 'valid' | 'expired' | 'network_error'

export interface PersistedSession {
  version: 1
  jwtToken: string | null
  accountName?: string
  studentId?: string
  expiresAt?: number
  cloudUserToken?: string
  sessionCookies?: PersistedSessionCookie[]
  updatedAt: number
}

export interface AuthInfo {
  loggedIn: boolean
  accountName?: string
  studentId?: string
  expiresAt?: number
  expired?: boolean
}

/** 获取加密会话文件 session.enc 路径 */
function getSessionFilePath(): string {
  try {
    if (app && typeof app.getPath === 'function') {
      return join(app.getPath('userData'), 'session.enc')
    }
  } catch {
    /* ignore */
  }
  return ''
}

/** 获取遗留旧版明文 session.json 路径（用于安全擦除） */
function getLegacySessionFilePath(): string {
  try {
    if (app && typeof app.getPath === 'function') {
      return join(app.getPath('userData'), 'session.json')
    }
  } catch {
    /* ignore */
  }
  return ''
}

/** 原子保存会话数据到 session.json */
export function saveSessionStore(data: Partial<PersistedSession>): void {
  const filePath = getSessionFilePath()
  if (!filePath) return
  try {
    // 擦除可能遗留的旧版明文 session.json
    const legacyPath = getLegacySessionFilePath()
    if (legacyPath && existsSync(legacyPath)) {
      try { unlinkSync(legacyPath) } catch { /* ignore */ }
    }

    const existing = loadSessionStoreRaw() || { version: 1, jwtToken: null, updatedAt: Date.now() }
    const merged: PersistedSession = {
      version: 1,
      jwtToken: data.jwtToken !== undefined ? data.jwtToken : (existing.jwtToken ?? null),
      accountName: data.accountName !== undefined ? data.accountName : existing.accountName,
      studentId: data.studentId !== undefined ? data.studentId : existing.studentId,
      expiresAt: data.expiresAt !== undefined ? data.expiresAt : existing.expiresAt,
      cloudUserToken: data.cloudUserToken !== undefined ? data.cloudUserToken : existing.cloudUserToken,
      sessionCookies: data.sessionCookies !== undefined ? data.sessionCookies : existing.sessionCookies,
      updatedAt: Date.now()
    }
    const plainJson = JSON.stringify(merged, null, 2)
    const encrypted = encryptSecret(plainJson)
    const tmp = filePath + '.tmp'
    writeFileSync(tmp, encrypted, 'utf-8')
    renameSync(tmp, filePath)
  } catch (err) {
    console.warn('[auth] 保存 session.enc 失败:', err instanceof Error ? err.message : err)
  }
}

/** 从 session.json 读取原始会话对象，处理文件不存在或 JSON 损坏 */
export function loadSessionStoreRaw(): PersistedSession | null {
  // 发现旧版明文 session.json 时立即安全擦除，防止敏感凭据泄漏
  const legacyPath = getLegacySessionFilePath()
  if (legacyPath && existsSync(legacyPath)) {
    try { unlinkSync(legacyPath) } catch { /* ignore */ }
  }

  const filePath = getSessionFilePath()
  if (!filePath || !existsSync(filePath)) return null
  try {
    const raw = readFileSync(filePath, 'utf-8')
    const decrypted = decryptSecret(raw)
    return JSON.parse(decrypted) as PersistedSession
  } catch (err) {
    console.warn('[auth] 读取 session.enc 失败:', err instanceof Error ? err.message : err)
    return null
  }
}

/** 删除持久化 session.json 文件 */
export function clearSessionStore(): void {
  const filePath = getSessionFilePath()
  if (filePath) {
    try {
      if (existsSync(filePath)) unlinkSync(filePath)
    } catch (err) {
      console.warn('[auth] 删除 session.enc 失败:', err instanceof Error ? err.message : err)
    }
  }
  const legacyPath = getLegacySessionFilePath()
  if (legacyPath && existsSync(legacyPath)) {
    try { unlinkSync(legacyPath) } catch { /* ignore */ }
  }
}

/** 从 JWT Token 中解析 Claims Payload */
export function decodeJwtClaims(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.')
    if (parts.length < 2) return null
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const payload = Buffer.from(base64, 'base64').toString('utf8')
    return JSON.parse(payload) as Record<string, unknown>
  } catch {
    return null
  }
}

/** 从 JWT Token 中解析 exp 过期时间戳 (毫秒) */
export function extractJwtExpiry(token: string): number | undefined {
  const claims = decodeJwtClaims(token)
  if (claims && typeof claims.exp === 'number') {
    return claims.exp * 1000
  }
  return undefined
}

/** v.sjtu 的 jwt-token（内存态）。 */
let jwtToken: string | null = null

/** 当前已登录用户的显示名和学号。 */
let accountName: string | null = null
let studentId: string | null = null
let _isSessionExpired = false

let _authCache: { result: AuthInfo; ts: number } | null = null
let _refreshPromise: Promise<boolean> | null = null
let _hydratePromise: Promise<AuthInfo> | null = null
let _enrichPromise: Promise<void> | null = null
let authEpoch = 0
let activeRefreshWindow: BrowserWindow | null = null

function emitAuthUpdated(): void {
  if (typeof BrowserWindow?.getAllWindows !== 'function') return
  const payload = {
    loggedIn: !!jwtToken && !_isSessionExpired,
    accountName: accountName ?? undefined,
    studentId: studentId ?? undefined,
    user:
      accountName || studentId
        ? { name: accountName || '', account: studentId || '' }
        : undefined,
    expiresAt: jwtToken ? extractJwtExpiry(jwtToken) : undefined,
    expired: _isSessionExpired,
    checkedAt: new Date().toISOString()
  }
  for (const w of BrowserWindow.getAllWindows()) {
    if (w && !w.isDestroyed()) {
      w.webContents.send('auth:updated', payload)
    }
  }
}

/** 由 Canvas / 教务 / vshare 等平台回填真实姓名与学号（自动拒绝纯数字学号冒充姓名） */
export function updateAccountIdentity(info: { name?: string | null; studentId?: string | null }): void {
  const nextStudentId = (typeof info.studentId === 'string' && info.studentId.trim()) ? info.studentId.trim() : studentId
  const cleanName = pickDisplayName([info.name], nextStudentId)
  let changed = false
  if (nextStudentId && nextStudentId !== studentId) {
    studentId = nextStudentId
    changed = true
  }
  if (cleanName && cleanName !== accountName) {
    accountName = cleanName
    changed = true
  }
  if (!changed) return
  if (_authCache) {
    _authCache = {
      result: {
        ..._authCache.result,
        accountName: accountName ?? undefined,
        studentId: studentId ?? undefined
      },
      ts: Date.now()
    }
  }
  if (jwtToken) {
    saveSessionStore({
      accountName: accountName ?? undefined,
      studentId: studentId ?? undefined
    })
  }
  emitAuthUpdated()
}

/** 后台从 Canvas / vshare 增量补全真实姓名（绝不阻塞首屏与登录流程） */
export async function enrichAccountNameFromPlatforms(): Promise<void> {
  if (accountName && !isLikelyStudentId(accountName, studentId)) return
  if (_enrichPromise) return _enrichPromise
  _enrichPromise = (async () => {
    try {
      const ses = sjtuSession()
      if (!ses?.fetch) return
      // 1. 尝试从 Canvas 个人资料获取真实姓名
      for (const endpoint of ['https://oc.sjtu.edu.cn/api/v1/users/self/profile', 'https://oc.sjtu.edu.cn/api/v1/users/self']) {
        try {
          const resp = await sessionRequest(ses, endpoint, { method: 'GET', redirect: 'manual', headers: { Accept: 'application/json' } }, 5000)
          if (resp.ok) {
            const json = (await resp.json()) as Record<string, unknown>
            const loginId = typeof json.login_id === 'string' ? json.login_id : typeof json.sis_user_id === 'string' ? json.sis_user_id : undefined
            const realName = pickDisplayName([
              typeof json.name === 'string' ? json.name : undefined,
              typeof json.short_name === 'string' ? json.short_name : undefined,
              typeof json.sortable_name === 'string' ? json.sortable_name : undefined
            ], studentId || loginId)
            if (realName) {
              updateAccountIdentity({ name: realName, studentId: loginId })
              return
            }
          }
        } catch { /* ignore */ }
      }
      // 2. 尝试从 vshare 个人资料获取真实姓名
      try {
        const resp = await sessionRequest(ses, 'https://vshare.sjtu.edu.cn/api/user/me/profile', { method: 'GET', redirect: 'manual', headers: { Accept: 'application/json' } }, 5000)
        if (resp.ok) {
          const json = (await resp.json()) as { data?: Record<string, unknown>; user?: Record<string, unknown> }
          const d = (json?.data || json?.user || json) as Record<string, unknown>
          const code = typeof d?.code === 'string' ? d.code : typeof d?.username === 'string' ? d.username : undefined
          const realName = pickDisplayName([
            typeof d?.realName === 'string' ? d.realName : undefined,
            typeof d?.name === 'string' ? d.name : undefined,
            typeof d?.nickName === 'string' ? d.nickName : undefined,
            typeof d?.userName === 'string' ? d.userName : undefined
          ], studentId || code)
          if (realName) {
            updateAccountIdentity({ name: realName, studentId: code })
          }
        }
      } catch { /* ignore */ }
    } finally {
      _enrichPromise = null
    }
  })()
  return _enrichPromise
}

/**
 * 通过 OAuth2 授权回调所携带的 code，直接向交大视频后台换取最新的有效 JWT Token。
 * 此端点为官方单页应用换取 Token 的真实底层接口，耗时 < 100ms，无需等待繁重的 SPA 页面加载与 JS 执行。
 */
export async function exchangeVsjtuJwtByCode(code: string, expectedEpoch = authEpoch): Promise<string | null> {
  if (!code) return null
  try {
    const url = `${V_SJTU_API_BASE}/sso/login?code=${encodeURIComponent(code)}`
    const resp = await sessionRequest(
      sjtuSession(),
      url,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json, text/plain, */*',
          Origin: V_SJTU_ORIGIN,
          Referer: `${V_SJTU_ORIGIN}/jy-application-resmgr-ui/`
        }
      },
      15_000
    )
    if (authEpoch !== expectedEpoch) {
      console.log('[auth] 登录态已切换或已注销，丢弃过时的 OAuth Code JWT')
      return null
    }
    if (!resp.ok) return null
    const text = await resp.text()
    const json = JSON.parse(text) as { code?: string; data?: { jwt_token?: string } }
    if (json?.code === '0' && json?.data?.jwt_token) {
      const token = json.data.jwt_token
      console.log('[auth] 成功通过 SSO 接口凭借 OAuth Code 换取到 JWT Token！')
      setJwtToken(token)
      return token
    }
  } catch (err) {
    console.warn('[auth] SSO Code 换取 JWT 异常:', err)
  }
  return null
}

/**
 * 借助 persist:sjtu session 内已有的 jAccount Cookie，通过离屏 BrowserWindow
 * 加载 v.sjtu 登录回跳页，触发 SPA 自动刷新并抽取最新 JWT。
 */
export async function refreshJwtToken(): Promise<boolean> {
  if (_refreshPromise) return _refreshPromise
  const myEpoch = authEpoch
  _refreshPromise = (async () => {
    try {
      const ses = sjtuSession()
      const jaCookies = await ses.cookies.get({ domain: 'jaccount.sjtu.edu.cn' })
      if (authEpoch !== myEpoch) return false
      if (jaCookies.length === 0) {
        console.log('[auth] 无 jAccount cookie，无法静默刷新')
        return false
      }

      if (typeof BrowserWindow !== 'function') {
        return false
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
      activeRefreshWindow = win

      const JACCOUNT_AUTH_URL =
        'https://jaccount.sjtu.edu.cn/oauth2/authorize?response_type=code&scope=openid&client_id=pmZTZ9QZEAwXGLGheU99&redirect_uri=https%3A%2F%2Fv.sjtu.edu.cn%2F%23%2Flogin'

      try {
        let codeExtracted: string | null = null
        const tryExtractCode = (targetUrl: string) => {
          if (codeExtracted || !targetUrl) return
          try {
            const u = new URL(targetUrl)
            const code = u.searchParams.get('code') || targetUrl.match(/[?&#]code=([a-zA-Z0-9_-]+)/)?.[1]
            if (code) codeExtracted = code
          } catch {}
        }

        win.webContents.on('will-navigate', (_e, url) => tryExtractCode(url))
        win.webContents.on('did-navigate', (_e, url) => tryExtractCode(url))
        win.webContents.on('did-redirect-navigation', (_e, url) => tryExtractCode(url))

        await win.loadURL(JACCOUNT_AUTH_URL)
        const deadline = Date.now() + 15_000
        while (Date.now() < deadline) {
          const currentUrl = win.isDestroyed() ? '' : win.webContents.getURL()
          tryExtractCode(currentUrl)

          if (authEpoch !== myEpoch) return false
          if (codeExtracted) {
            console.log('[auth] 拦截到 OAuth2 授权 Code，直接调用 SSO 接口秒换 Token…')
            const token = await exchangeVsjtuJwtByCode(codeExtracted, myEpoch)
            if (authEpoch !== myEpoch) return false
            if (token) return true
          }

          // 若停留在密码登录或二维码表单页，说明 jAccount Cookie 彻底过期
          if (currentUrl.includes('jaccount.sjtu.edu.cn/jaccount/jalogin') || currentUrl.includes('/qrcode')) {
            console.log('[auth] jAccount cookie 已失效，需交互式重新登录')
            return false
          }

          if (!win.isDestroyed() && currentUrl.includes('v.sjtu.edu.cn')) {
            const token = (await win.webContents
              .executeJavaScript(`localStorage.getItem(${JSON.stringify(VSJTU_JWT_LS_KEY)})`)
              .catch(() => null)) as string | null

            if (token && token.length > 20) {
              const exp = extractJwtExpiry(token)
              const isFresh = !exp || exp > Date.now() + 30_000
              const currExp = jwtToken ? extractJwtExpiry(jwtToken) : undefined
              const currExpired = !currExp || currExp <= Date.now()

              if (authEpoch !== myEpoch) return false
              if (isFresh && (token !== jwtToken || currExpired)) {
                console.log('[auth] 自动刷新 JWT 成功')
                setJwtToken(token)
                return true
              }
            }
          }

          await new Promise(r => setTimeout(r, 400))
          if (win.isDestroyed() || authEpoch !== myEpoch) return false
        }
        return false
      } finally {
        if (activeRefreshWindow === win) activeRefreshWindow = null
        if (!win.isDestroyed()) win.destroy()
      }
    } catch (err) {
      console.warn('[auth] 静默刷新异常:', err)
      return false
    }
  })()

  try {
    return await _refreshPromise
  } finally {
    _refreshPromise = null
  }
}

/** 确保当前持有未过期的交大视频 JWT Token，若无则自动触发静默刷新 */
export async function ensureVsjtuLogin(): Promise<boolean> {
  const exp = jwtToken ? extractJwtExpiry(jwtToken) : undefined
  const isFresh = !!jwtToken && (!exp || Date.now() < exp)
  if (isFresh) return true
  console.log('[auth] 检测到当前交大视频凭据缺失或过期，主动触发静默登录刷新…')
  return await refreshJwtToken()
}

/** 从 /cloud-rbac/authority/me 的响应中取用户显示名和学号，兼容嵌套结构与多种命名。 */
export function pickAccountInfo(result: unknown): { name?: string; studentId?: string } {
  if (result && typeof result === 'object') {
    const r = result as Record<string, unknown>
    const target =
      r.result && typeof r.result === 'object'
        ? (r.result as Record<string, unknown>)
        : r.data && typeof r.data === 'object'
          ? (r.data as Record<string, unknown>)
          : r

    const u =
      target.user && typeof target.user === 'object'
        ? (target.user as Record<string, unknown>)
        : target

    const studentId =
      (typeof u.username === 'string' && u.username.trim() ? u.username.trim() : undefined) ||
      (typeof u.code === 'string' && u.code.trim() ? u.code.trim() : undefined) ||
      (typeof u.userCode === 'string' && u.userCode.trim() ? u.userCode.trim() : undefined) ||
      (typeof u.studentId === 'string' && u.studentId.trim() ? u.studentId.trim() : undefined) ||
      (typeof u.xh === 'string' && u.xh.trim() ? u.xh.trim() : undefined)
    const name = pickDisplayName([
      typeof u.realName === 'string' ? u.realName : undefined,
      typeof u.xm === 'string' ? u.xm : undefined,
      typeof u.displayName === 'string' ? u.displayName : undefined,
      typeof u.nickName === 'string' ? u.nickName : undefined,
      typeof u.name === 'string' ? u.name : undefined,
      typeof u.userName === 'string' ? u.userName : undefined
    ], studentId)
    return { name, studentId }
  }
  return {}
}

const AUTH_429_MAX_RETRIES = 3

/**
 * 登录判定：优先基于本地未过期 JWT Token 判定，并用 /authority/me 增量补全实名信息。
 * 具备本地过期提前感知、401 自动刷新以及 429 指数退避重试能力。
 */
export async function getAuthInfo(force = false): Promise<AuthInfo> {
  if (!force && _authCache) {
    const ttl = _authCache.result.loggedIn ? 60_000 : 1_500
    if (Date.now() - _authCache.ts < ttl) {
      return _authCache.result
    }
  }

  // 1. 检查 JWT Token 是否合法且未过期
  const exp = jwtToken ? extractJwtExpiry(jwtToken) : undefined
  const isJwtFresh = !!jwtToken && (!exp || Date.now() < exp)

  // 若无有效 JWT，直接判定为未登录
  if (!isJwtFresh) {
    _authCache = { result: { loggedIn: false, expired: _isSessionExpired }, ts: Date.now() }
    return _authCache.result
  }

  // 本地预检：如果记录了过期时间且已失效，先尝试自动刷新
  const saved = loadSessionStoreRaw()
  if (saved?.expiresAt && Date.now() > saved.expiresAt) {
    console.log('[auth] 本地检测到 JWT 已过期，尝试自动刷新…')
    const refreshed = await refreshJwtToken()
    if (!refreshed) {
      _isSessionExpired = true
      _authCache = { result: { loggedIn: false, expired: true }, ts: Date.now() }
      return _authCache.result
    }
  }

  const url = `${V_SJTU_ORIGIN}/cloud-rbac/authority/me`
  for (let attempt = 0; attempt <= AUTH_429_MAX_RETRIES; attempt++) {
    try {
      let resp = await sessionRequest(
        sjtuSession(),
        url,
        {
          method: 'GET',
          headers: vsjtuHeaders()
        },
        15_000
      )

      // 401: 凭据失效，尝试自动刷新
      if (resp.status === 401) {
        console.log('[auth] /authority/me 返回 401，尝试刷新凭据…')
        const ok = await refreshJwtToken()
        if (ok) {
          resp = await sessionRequest(
            sjtuSession(),
            url,
            {
              method: 'GET',
              headers: vsjtuHeaders()
            },
            15_000
          )
        }
      }

      // 429: 限流退避
      if (resp.status === 429) {
        try {
          await resp.text()
        } catch {
          /* ignore */
        }
        if (attempt < AUTH_429_MAX_RETRIES) {
          const delay = calculateBackoffMs(resp.headers.get('retry-after'), attempt + 1)
          console.warn(
            `[getAuthInfo] 触发 429 限流，${Math.round(delay / 1000)}s 后重试 (${attempt + 1}/${AUTH_429_MAX_RETRIES})`
          )
          await new Promise(r => setTimeout(r, delay))
          continue
        }
        // 限流耗尽时不污染为未登录，保留现有有效状态
        if (_authCache?.result.loggedIn) return _authCache.result
        return {
          loggedIn: isJwtFresh,
          accountName: accountName ?? undefined,
          studentId: studentId ?? undefined,
          expired: _isSessionExpired
        }
      }

      if (!resp.ok) {
        _isSessionExpired = resp.status === 401
        const loggedIn = resp.status === 401 ? false : isJwtFresh
        _authCache = {
          result: {
            loggedIn,
            accountName: accountName ?? undefined,
            studentId: studentId ?? undefined,
            expiresAt: exp,
            expired: _isSessionExpired
          },
          ts: Date.now()
        }
        return _authCache.result
      }

      const text = await resp.text()
      const json = JSON.parse(text) as {
        code?: string
        result?: unknown
        data?: unknown
        user?: unknown
      }
      const ok = json?.code === '0'
      const info = ok ? pickAccountInfo(json?.result ?? json?.data ?? json) : {}
      const freshExp = jwtToken ? extractJwtExpiry(jwtToken) : exp

      if (ok) {
        if (info.studentId) studentId = info.studentId
        const prevName = accountName
        const cleanName = pickDisplayName([info.name, accountName], studentId)
        accountName = cleanName ?? null
        _isSessionExpired = false
        saveSessionStore({
          accountName: accountName ?? undefined,
          studentId: studentId ?? undefined,
          expiresAt: freshExp
        })
        if (accountName && accountName !== prevName) {
          emitAuthUpdated()
        }
        if (!accountName) {
          void enrichAccountNameFromPlatforms().catch(() => {})
        }
      }

      _authCache = {
        result: {
          loggedIn: ok,
          accountName: accountName ?? info.name,
          studentId: studentId ?? info.studentId,
          expiresAt: freshExp,
          expired: !ok && _isSessionExpired
        },
        ts: Date.now()
      }
      return _authCache.result
    } catch {
      if (attempt < AUTH_429_MAX_RETRIES) {
        await new Promise(r => setTimeout(r, 1000 * Math.pow(2, attempt)))
        continue
      }
      // 网络故障（如校园网 IPv6 / 路由中断）时，若持有有效 JWT 则不阻断用户使用
      const loggedIn = isJwtFresh && !_isSessionExpired
      _authCache = {
        result: {
          loggedIn,
          accountName: accountName ?? undefined,
          studentId: studentId ?? undefined,
          expiresAt: exp,
          expired: _isSessionExpired
        },
        ts: Date.now()
      }
      return _authCache.result
    }
  }

  return {
    loggedIn: isJwtFresh && !_isSessionExpired,
    accountName: accountName ?? undefined,
    studentId: studentId ?? undefined,
    expired: _isSessionExpired
  }
}

export function vsjtuHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    Origin: V_SJTU_ORIGIN,
    Referer: `${V_SJTU_ORIGIN}/jy-application-resmgr-ui/`
  }
  if (jwtToken) headers['jwt-token'] = jwtToken
  return headers
}

const VSJTU_FETCH_MAX_RETRIES = 4

export async function vsjtuFetch(
  path: string,
  init?: { method?: string; body?: unknown }
): Promise<unknown> {
  const doRequest = async () => {
    const headers = vsjtuHeaders()
    if (init?.body !== undefined) headers['Content-Type'] = 'application/json;charset=UTF-8'
    const url = `${V_SJTU_API_BASE}${path}`
    return await sessionRequest(
      sjtuSession(),
      url,
      {
        method: init?.method || 'GET',
        headers,
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined
      },
      20_000
    )
  }

  for (let attempt = 0; attempt <= VSJTU_FETCH_MAX_RETRIES; attempt++) {
    let resp: Response
    try {
      resp = await doRequest()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND|net::/i.test(msg)) {
        throw new Error(`DNS 解析失败，无法连接到 v.sjtu.edu.cn，请检查网络连接`)
      }
      throw err
    }

    // 401 自动刷新重试
    if (resp.status === 401) {
      console.log(`[auth] vsjtuFetch ${path} 返回 401，尝试自动刷新 JWT…`)
      const refreshed = await refreshJwtToken()
      if (refreshed && attempt < VSJTU_FETCH_MAX_RETRIES) {
        continue
      } else {
        _isSessionExpired = true
      }
    }

    // 429 限流退避重试
    if (resp.status === 429) {
      try {
        await resp.text()
      } catch {
        /* ignore */
      }
      if (attempt < VSJTU_FETCH_MAX_RETRIES) {
        const delay = calculateBackoffMs(resp.headers.get('retry-after'), attempt + 1)
        console.warn(
          `[vsjtuFetch] 触发 429 限流，${Math.round(delay / 1000)}s 后重试 (${attempt + 1}/${VSJTU_FETCH_MAX_RETRIES}): ${sanitizeForLog(path)}`
        )
        await new Promise(r => setTimeout(r, delay))
        continue
      }
      throw new Error(`v.sjtu API 限流重试耗尽 (HTTP 429): ${path}`)
    }

    const text = await resp.text()
    try {
      const json = JSON.parse(text)
      const isJwtExpiredCode =
        json?.code === 'auth.authz.jwt.expired' ||
        json?.code === 'auth.authz.jwt.invalid' ||
        json?.code === '401' ||
        json?.status === 10013 ||
        (typeof json?.code === 'string' && json.code.startsWith('auth.authz.')) ||
        (json?.code === '-1' &&
          typeof json?.message === 'string' &&
          (json.message.startsWith('auth.authz.') || /jwt|token|未登录|登录已过期|过期|rules|signature/i.test(json.message))) ||
        (typeof json?.message === 'string' && /jwt.*expired|token.*expired|未登录|登录已过期/i.test(json.message))

      if (isJwtExpiredCode) {
        if (attempt < VSJTU_FETCH_MAX_RETRIES) {
          const reason = (typeof json?.message === 'string' && json.message) ? json.message : (json?.code || '未知')
          console.log(`[auth] vsjtuFetch ${path} 返回业务认证过期码 (${reason})，尝试自动刷新 JWT…`)
          const refreshed = await refreshJwtToken()
          if (refreshed) {
            continue
          }
        }
        _isSessionExpired = true
      }
      return json
    } catch {
      return { __raw: text, __status: resp.status }
    }
  }

  throw new Error(`v.sjtu 请求失败: ${path}`)
}

/** 设置 JWT Token 并持久化保存 */
export function setJwtToken(
  token: string | null,
  userInfo?: { name?: string; studentId?: string }
): void {
  jwtToken = token && token.length > 20 ? token : null
  _isSessionExpired = false

  if (jwtToken) {
    const expiresAt = extractJwtExpiry(jwtToken)
    const claims = decodeJwtClaims(jwtToken)

    let parsedUserCode: string | undefined
    let parsedUserName: string | undefined
    if (typeof claims?.authUserDetails === 'string') {
      try {
        const aud = JSON.parse(claims.authUserDetails)
        parsedUserCode = aud?.user?.code
        parsedUserName = aud?.user?.name
      } catch {
        /* ignore */
      }
    }

    const studentIdVal =
      userInfo?.studentId ||
      (typeof claims?.username === 'string'
        ? claims.username
        : typeof claims?.sub === 'string'
          ? claims.sub
          : undefined) ||
      parsedUserCode ||
      studentId ||
      undefined

    const name = pickDisplayName([
      userInfo?.name,
      typeof claims?.realName === 'string' ? claims.realName : undefined,
      typeof claims?.name === 'string' ? claims.name : undefined,
      parsedUserName,
      accountName
    ], studentIdVal)

    accountName = name ?? null
    if (studentIdVal) studentId = studentIdVal

    // 关键优化：一旦成功获取到有效 JWT，立即设为已登录，避免前端轮询等待远程探测时阻塞卡死
    _authCache = {
      result: {
        loggedIn: true,
        accountName: accountName ?? undefined,
        studentId: studentId ?? undefined,
        expiresAt,
        expired: false
      },
      ts: Date.now()
    }

    saveSessionStore({
      jwtToken,
      accountName: accountName ?? undefined,
      studentId: studentId ?? undefined,
      expiresAt
    })
    void snapshotSjtuSessionCookies().catch(() => {})
    if (!accountName) {
      void enrichAccountNameFromPlatforms().catch(() => {})
    }
  } else {
    _authCache = null
    saveSessionStore({ jwtToken: null })
  }
}

export function getAccountName(): string | null {
  return accountName
}

export function getStudentId(): string | null {
  return studentId
}

/** 重置所有内存态认证状态并删除持久化 session.json */
export function clearAuthState(): void {
  authEpoch += 1
  jwtToken = null
  _authCache = null
  accountName = null
  studentId = null
  _isSessionExpired = false
  _refreshPromise = null
  _hydratePromise = null
  _enrichPromise = null
  if (activeRefreshWindow && !activeRefreshWindow.isDestroyed()) {
    try {
      activeRefreshWindow.destroy()
    } catch {
      /* ignore */
    }
  }
  activeRefreshWindow = null
  clearSessionStore()
}

const VALID_SAME_SITE = new Set(['unspecified', 'no_restriction', 'lax', 'strict'])

/**
 * 将 persist:sjtu 中关键教学/认证域的会话 Cookie 加密快照至 session.enc，
 * 避免 Electron 重启时 Chromium 清除 session-only Cookie（如 JAAuthCookie）导致全站 SSO 失效。
 */
export async function snapshotSjtuSessionCookies(
  sessionOverride?: Electron.Session
): Promise<number> {
  const ses = sessionOverride ?? sjtuSession()
  if (!ses?.cookies || typeof ses.cookies.get !== 'function') return 0
  if (!jwtToken && !loadSessionStoreRaw()?.jwtToken) return 0

  const nowSec = Date.now() / 1000
  const dedup = new Map<string, PersistedSessionCookie>()

  for (const domain of SESSION_COOKIE_DOMAINS) {
    let cookies: Electron.Cookie[] = []
    try {
      cookies = await ses.cookies.get({ domain })
    } catch {
      continue
    }
    for (const c of cookies) {
      if (!c.name || !c.value || c.name === 'JATrustCookie') continue
      if (typeof c.expirationDate === 'number' && c.expirationDate <= nowSec) continue
      const cookieDomain = c.domain || domain
      const cookiePath = c.path || '/'
      const key = `${cookieDomain}|${cookiePath}|${c.name}`
      const sameSite = typeof c.sameSite === 'string' && VALID_SAME_SITE.has(c.sameSite)
        ? (c.sameSite as PersistedSessionCookie['sameSite'])
        : undefined
      dedup.set(key, {
        name: c.name,
        value: c.value,
        domain: cookieDomain,
        path: cookiePath,
        secure: Boolean(c.secure),
        httpOnly: Boolean(c.httpOnly),
        sameSite,
        expirationDate: typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate)
          ? c.expirationDate
          : undefined,
        hostOnly: !cookieDomain.startsWith('.')
      })
    }
  }

  const list = Array.from(dedup.values())
  if (list.length === 0) return 0

  saveSessionStore({ sessionCookies: list })
  return list.length
}

/**
 * 将 session.enc 中加密保存的关键会话 Cookie 还原到 persist:sjtu。
 */
export async function restoreSjtuSessionCookies(
  cookies: PersistedSessionCookie[] | undefined,
  sessionOverride?: Electron.Session
): Promise<number> {
  if (!Array.isArray(cookies) || cookies.length === 0) return 0
  const ses = sessionOverride ?? sjtuSession()
  if (!ses?.cookies || typeof ses.cookies.set !== 'function') return 0

  const nowSec = Date.now() / 1000
  let restored = 0

  for (const c of cookies) {
    if (!c?.name || !c.value || !c.domain || c.name === 'JATrustCookie') continue
    if (typeof c.expirationDate === 'number' && c.expirationDate <= nowSec) continue
    const host = c.domain.replace(/^\./, '')
    if (!host) continue
    const isHostPrefix = c.name.startsWith('__Host-')
    const isSecurePrefix = isHostPrefix || c.name.startsWith('__Secure-')
    const secure = isSecurePrefix ? true : Boolean(c.secure)
    const path = isHostPrefix ? '/' : (c.path || '/')
    const url = `${secure ? 'https' : 'http'}://${host}${path}`

    const details: Electron.CookiesSetDetails = {
      url,
      name: c.name,
      value: c.value,
      path,
      secure,
      httpOnly: Boolean(c.httpOnly)
    }
    if (!isHostPrefix && !c.hostOnly && c.domain.startsWith('.')) {
      details.domain = c.domain
    }
    if (c.sameSite && VALID_SAME_SITE.has(c.sameSite)) {
      details.sameSite = c.sameSite
    }
    if (typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate) && c.expirationDate > nowSec) {
      details.expirationDate = c.expirationDate
    }

    try {
      await ses.cookies.set(details)
      restored++
    } catch {
      /* 单条 Cookie 还原失败不阻断其余 Cookie */
    }
  }

  try {
    await ses.cookies.flushStore?.()
  } catch {
    /* ignore */
  }
  return restored
}

/** 判断 persist:sjtu 中是否存在有效的 jAccount 会话 Cookie（排除设备信任 Cookie JATrustCookie） */
export async function hasValidJAccountSessionCookie(
  sessionOverride?: Electron.Session
): Promise<boolean> {
  const ses = sessionOverride ?? sjtuSession()
  if (!ses?.cookies || typeof ses.cookies.get !== 'function') return false
  try {
    const jaCookies = await ses.cookies.get({ domain: 'jaccount.sjtu.edu.cn' })
    return jaCookies.some(c => Boolean(c.name && c.name !== 'JATrustCookie' && c.value))
  } catch {
    return false
  }
}

function isJAccountLoginRedirect(url: string): boolean {
  const lower = url.toLowerCase()
  return (
    lower.includes('jaccount.sjtu.edu.cn/jaccount/jalogin') ||
    lower.includes('jaccount.sjtu.edu.cn/jaccount/expresslogin') ||
    lower.includes('/qrcode')
  )
}

/**
 * 启动轻量验活（默认 6 秒总预算，绝不弹窗）：
 * 区分服务端明确失效 ('expired')、服务端认可 ('valid') 与纯断网/超时 ('network_error')。
 */
export async function probeJAccountSessionValidity(
  sessionOverride?: Electron.Session,
  timeoutMs = 6000
): Promise<SessionProbeStatus> {
  const ses = sessionOverride ?? sjtuSession()
  if (!ses) return 'network_error'

  const deadline = Date.now() + timeoutMs
  const remainingMs = (): number => Math.max(500, deadline - Date.now())

  try {
    const resp1 = await sessionRequest(
      ses,
      'https://oc.sjtu.edu.cn/login/openid_connect',
      {
        method: 'GET',
        redirect: 'manual'
      },
      remainingMs()
    )
    const loc1 = resp1.headers?.get('location') || ''
    const resolved1 = loc1 ? new URL(loc1, 'https://oc.sjtu.edu.cn/login/openid_connect').toString() : ''
    const lower1 = resolved1.toLowerCase()

    if (resolved1 && isJAccountLoginRedirect(resolved1)) {
      return 'expired'
    }

    if (lower1.includes('jaccount.sjtu.edu.cn/oauth2/authorize')) {
      const resp2 = await sessionRequest(
        ses,
        resolved1,
        {
          method: 'GET',
          redirect: 'manual'
        },
        remainingMs()
      )
      const loc2 = resp2.headers?.get('location') || ''
      const resolved2 = loc2 ? new URL(loc2, resolved1).toString() : ''
      const lower2 = resolved2.toLowerCase()

      if (resolved2 && isJAccountLoginRedirect(resolved2)) {
        return 'expired'
      }
      if (resp2.status >= 300 && resp2.status < 400 && lower2.startsWith('https://oc.sjtu.edu.cn/')) {
        return 'valid'
      }
      if (resp2.status === 401 || resp2.status === 403) {
        return 'expired'
      }
      if (resp2.status === 200) {
        const body = await resp2.text().catch(() => '')
        if (body.includes('jalogin') || body.includes('input-login-user') || body.includes('qrcode')) {
          return 'expired'
        }
      }
      return 'network_error'
    }

    if (resp1.status === 401 || resp1.status === 403) {
      return 'expired'
    }
    if (resp1.status >= 300 && resp1.status < 400 && lower1.startsWith('https://oc.sjtu.edu.cn/') && !lower1.includes('/login')) {
      return 'valid'
    }
    if (resp1.status === 200) {
      const selfResp = await sessionRequest(
        ses,
        'https://oc.sjtu.edu.cn/api/v1/users/self',
        {
          method: 'GET',
          redirect: 'manual',
          headers: { Accept: 'application/json' }
        },
        remainingMs()
      )
      if (selfResp.ok) return 'valid'
      if (selfResp.status === 401 || selfResp.status === 403) return 'expired'
    }
    return 'network_error'
  } catch {
    return 'network_error'
  }
}

export interface HydrateSessionDeps {
  session?: Electron.Session
  probeFn?: (ses: Electron.Session, timeoutMs?: number) => Promise<SessionProbeStatus>
  skipBackgroundRefresh?: boolean
}

/**
 * 启动时从持久化存储恢复 SJTU 会话 (R1-F1, R1-F3)
 *
 * 1. 先从 session.enc 还原加密保存的关键域 Session Cookie 到 persist:sjtu；
 * 2. 校验是否存在有效 jAccount 会话 Cookie，缺失则直接返回 expired 跳登录页，避免进入半残废主页；
 * 3. 发起 3 秒超时轻量探测：服务端明确过期则跳登录页；有效或纯断网/超时则放行直达主页。
 */
export async function hydrateSjtuSession(deps?: HydrateSessionDeps): Promise<AuthInfo> {
  console.log('[auth] 正在从持久化存储恢复 SJTU 会话…')
  const ses = deps?.session ?? sjtuSession()
  const probe = deps?.probeFn ?? probeJAccountSessionValidity

  try {
    await ses.cookies.flushStore?.()
  } catch {
    /* ignore */
  }

  const saved = loadSessionStoreRaw()
  if (saved?.sessionCookies?.length) {
    const restoredCount = await restoreSjtuSessionCookies(saved.sessionCookies, ses)
    if (restoredCount > 0) {
      console.log(`[auth] 已从加密存储恢复 ${restoredCount} 条 SJTU 会话 Cookie`)
    }
  }

  const hasJaCookie = await hasValidJAccountSessionCookie(ses)

  if (!saved || !saved.jwtToken) {
    // 无本地 JWT 时，若仍有有效 jAccount Cookie 且服务端认可，尝试一次静默续期
    if (hasJaCookie) {
      const status = await probe(ses, 6000)
      if (status === 'valid') {
        const refreshed = await refreshJwtToken()
        if (refreshed) {
          return await getAuthInfo()
        }
      }
    }
    console.log('[auth] 未找到可用持久化会话，需登录')
    return { loggedIn: false }
  }

  // 若无任何有效 jAccount 会话 Cookie，绝不放进只有旁听可用的半残废主页，直接进登录页续期
  if (!hasJaCookie) {
    console.log('[auth] 缺少有效 jAccount 会话 Cookie，需重新登录以同步全平台访问权限')
    jwtToken = null
    _authCache = null
    _isSessionExpired = true
    return { loggedIn: false, expired: true }
  }

  // 6 秒轻量验活：明确被服务端踢回登录页时直接进登录页；断网/超时允许离线进入主页
  const probeStatus = await probe(ses, 6000)
  if (probeStatus === 'expired') {
    console.log('[auth] 服务端 jAccount 会话已过期，引导至登录页续期')
    jwtToken = null
    _authCache = null
    _isSessionExpired = true
    return { loggedIn: false, expired: true }
  }
  if (probeStatus === 'network_error') {
    console.log('[auth] 启动网络探测不可达，保留本地已恢复会话以便离线访问')
  }

  // 检查持久化 JWT 是否已在本地明确过期；过期时借助已验证的 jAccount 会话尝试静默续期
  const exp = extractJwtExpiry(saved.jwtToken)
  if (exp && Date.now() > exp) {
    console.log('[auth] 持久化 JWT 已过期，尝试静默续期…')
    if (probeStatus === 'valid') {
      const refreshed = await refreshJwtToken()
      if (refreshed) {
        if (saved.cloudUserToken) setCachedUserToken(saved.cloudUserToken)
        return await getAuthInfo()
      }
    }
    jwtToken = null
    _authCache = null
    _isSessionExpired = true
    return { loggedIn: false, expired: true }
  }

  jwtToken = saved.jwtToken
  studentId = saved.studentId ?? null
  accountName = pickDisplayName([saved.accountName], studentId) ?? null
  _isSessionExpired = false

  // 恢复主进程缓存的云盘 token
  if (saved.cloudUserToken) {
    setCachedUserToken(saved.cloudUserToken)
  }

  if (!exp || Date.now() < exp) {
    _authCache = {
      result: {
        loggedIn: true,
        accountName: accountName ?? undefined,
        studentId: studentId ?? undefined,
        expiresAt: exp,
        expired: false
      },
      ts: Date.now()
    }
    if (!deps?.skipBackgroundRefresh && probeStatus === 'valid') {
      void getAuthInfo(true)
        .then(info => {
          if (info.loggedIn && !accountName) {
            return enrichAccountNameFromPlatforms()
          }
          return undefined
        })
        .catch(err => {
          console.warn('[auth] 后台会话刷新校验异常（不影响已恢复状态）:', err)
        })
    }
    return _authCache.result
  }

  // 启动时单次校验凭据
  _authCache = null
  const auth = await getAuthInfo()
  return auth
}

/** 启动时触发单次会话恢复并缓存 Promise，供 auth:status 等待，彻底消除启动竞态 */
export function startStartupHydration(): Promise<AuthInfo> {
  if (!_hydratePromise) {
    _hydratePromise = hydrateSjtuSession().catch(err => {
      console.error('[startup] 会话恢复异常:', err)
      return { loggedIn: false }
    })
  }
  return _hydratePromise
}

/** 等待主进程启动会话恢复完成（若未触发过则直接返回） */
export async function waitForStartupHydration(): Promise<void> {
  if (_hydratePromise) {
    await _hydratePromise
  }
}
