/**
 * 好大学在线 (cnmooc.sjtu.cn) 下载编排器 — 注册 IPC 处理器，协调扫描 / 登录 / spec 生成
 *
 * 与 canvas/orchestrator.ts 同构：session/emitter 注入式，不直接持 BrowserWindow 引用。
 * cnmooc 复用 v.sjtu 的 jAccount 登录态（persist:sjtu），SSO 用隐藏 BrowserWindow
 * 自动完成（首次失败则弹可见窗口兜底）。
 *
 * 资源直链**仅下载时懒解析**：扫描只解析章节 HTML；build-specs 产占位 spec（url 为空），
 * 下载引擎 resolveDirectUrl 的 'cnmooc' 分支在下载前 POST play.mooc+detail.mooc 取直链，
 * 并按 cnmoocResourceFilter 过滤、补全扩展名。
 */
import { BrowserWindow, ipcMain } from 'electron'
import type Electron from 'electron'
import {
  CNMOOC_BASE_URL,
  type CanvasDownloadTaskSpec,
  type CnmoocCourse,
  type CnmoocResourceFilter,
  type CnmoocSelectedItem
} from '../../shared/types'
import {
  fetchCourses,
  fetchChapters,
  isCnmoocSessionValid
} from './api'
import { sanitizeFsName } from '../canvas/api'
import { sanitizePathSegments } from '../../shared/utils'
import { validateIpcSender, DEFAULT_UNTRUSTED_IPC_ERROR } from '../utils/ipc-guard'
import { snapshotSjtuSessionCookies } from '../auth'

let ses: Electron.Session | null = null

export function setCnmoocSession(session: Electron.Session): void {
  ses = session
}

function getSession(): Electron.Session {
  if (!ses) throw new Error('cnmooc session not initialized')
  return ses
}

type CnmoocEmitter = (channel: string, data?: unknown) => void
let _emit: CnmoocEmitter | null = null

export function setCnmoocEmitter(emitter: CnmoocEmitter): void {
  _emit = emitter
}

function emitToRenderer(channel: string, data?: unknown): void {
  _emit?.(channel, data)
}

function emitScanProgress(courseId: string, phase: string, message: string): void {
  emitToRenderer('cnmooc:scan-progress', { courseId, phase, message })
}

// ─── 登录（jAccount SSO，复用 persist:sjtu cookie） ────────────

/** SSO 是否已成功过（避免每次 API 调用都重走 SSO） */
let _cnmoocLoginDone = false
let _cnmoocAuthEpoch = 0
let _lastSessionValidateTime = 0
const CNMOOC_SESSION_TTL_MS = 5 * 60 * 1000 // 5 分钟会话探活周期

// [B4 Fix] SSO in-flight Promise：并发扫描多课程 / 下载时各调用方共用同一次 SSO attempt，
// 避免同时开 N 个隐藏 BrowserWindow 走 SSO（镜像 vshare 的 _vshareLoginPromise）。
let _cnmoocLoginPromise: Promise<boolean> | null = null

/** 标记登录态失效（session 过期 / clearSjtuSession / cleanupOnQuit 时调用，强制下次重走 SSO）。
 *  [B5 Fix] 同步清 in-flight Promise，否则下次 ensureCnmoocLogin 被旧 Promise 短路。 */
export function invalidateCnmoocLogin(): void {
  _cnmoocAuthEpoch++
  _cnmoocLoginDone = false
  _cnmoocLoginPromise = null
  _lastSessionValidateTime = 0
}

/** 确保 cnmooc 已登录：先探现有会话，无效则隐藏窗口走 jAccount SSO，再失败弹可见窗口。 */
export async function ensureCnmoocLogin(): Promise<boolean> {
  const now = Date.now()
  if (_cnmoocLoginDone && (now - _lastSessionValidateTime < CNMOOC_SESSION_TTL_MS)) return true
  if (_cnmoocLoginPromise) return _cnmoocLoginPromise
  const startEpoch = _cnmoocAuthEpoch
  const loginTask = (async () => {
    const session = getSession()
    if (await isCnmoocSessionValid(session)) {
      if (_cnmoocAuthEpoch !== startEpoch) return false
      _cnmoocLoginDone = true
      _lastSessionValidateTime = Date.now()
      return true
    }
    if (_cnmoocAuthEpoch !== startEpoch) return false
    _cnmoocLoginDone = false

    // 预检：若无有效 jAccount 会话，跳过静默 SSO，绝不弹出可见窗口打扰用户
    const jaCookies = await session.cookies.get({ domain: 'jaccount.sjtu.edu.cn' }).catch(() => [])
    if (_cnmoocAuthEpoch !== startEpoch) return false
    const hasJaSession = jaCookies.some(c => c.name !== 'JATrustCookie')
    if (!hasJaSession) {
      console.log('[cnmooc] 无有效 jAccount 会话，跳过静默 SSO')
      return false
    }

    console.log('[cnmooc] 触发 jAccount SSO（隐藏窗口）…')
    const firstOutcome = await completeCnmoocSso(session, false)
    if (_cnmoocAuthEpoch !== startEpoch) return false
    if (firstOutcome === 'ok') {
      _cnmoocLoginDone = true
      _lastSessionValidateTime = Date.now()
      void snapshotSjtuSessionCookies(session).catch(() => {})
      return true
    }
    if (firstOutcome === 'timeout') {
      console.log('[cnmooc] 首次静默 SSO 超时，1.5s 后自动重试一次…')
      await new Promise(r => setTimeout(r, 1500))
      if (_cnmoocAuthEpoch !== startEpoch) return false
      if (await isCnmoocSessionValid(session)) {
        if (_cnmoocAuthEpoch !== startEpoch) return false
        _cnmoocLoginDone = true
        _lastSessionValidateTime = Date.now()
        return true
      }
      const secondOutcome = await completeCnmoocSso(session, false)
      if (_cnmoocAuthEpoch !== startEpoch) return false
      if (secondOutcome === 'ok') {
        _cnmoocLoginDone = true
        _lastSessionValidateTime = Date.now()
        void snapshotSjtuSessionCookies(session).catch(() => {})
        return true
      }
    }
    console.log('[cnmooc] 静默 SSO 失败，会话可能已失效')
    return false
  })()
  _cnmoocLoginPromise = loginTask
  try {
    return await loginTask
  } finally {
    if (_cnmoocLoginPromise === loginTask && !_cnmoocLoginDone) _cnmoocLoginPromise = null
  }
}

/** 通过 BrowserWindow 完成 cnmooc jAccount SSO。
 *  先 load home/login.mooc 建立 cnmooc 会话（JSESSIONID）—— 直接 loadURL /oauth/jacAuth.mooc
 *  会因缺少 session 上下文 ERR_FAILED。login.mooc 加载后在页面上下文点击 jAccount 入口
 *  （a.link-other[href="/oauth/jacAuth.mooc"]），带 referer/cookie 触发 SSO 跳转：
 *  cnmooc → jaccount（检测 persist:sjtu 的 jAccount cookie）→ 回跳 cnmooc 落 cpstk。
 *  关 backgroundThrottling：隐藏窗口默认被节流，SSO 重定向链路会被拖慢甚至卡住（曾导致超时）。
 *  静默隐藏窗口自动 SSO，严禁弹出可见窗口打扰用户。 */
async function completeCnmoocSso(
  session: Electron.Session,
  show: boolean
): Promise<'ok' | 'expired' | 'timeout'> {
  const win = new BrowserWindow({
    show,
    width: 1000,
    height: 700,
    title: '登录 好大学在线 (Jaccount)',
    autoHideMenuBar: true,
    webPreferences: {
      session,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })

  try {
    // 1. 加载 login.mooc 建立 cnmooc 会话（直接 loadURL jacAuth 会因缺 session 上下文 ERR_FAILED）
    await win.loadURL(`${CNMOOC_BASE_URL}/home/login.mooc`)
    // 2. 在页面上下文点击 jAccount 入口（若入口 DOM 尚未就绪则同源直跳 /oauth/jacAuth.mooc 保留 JSESSIONID 与 Referer）
    await win.webContents.executeJavaScript(`
      (() => {
        const el = document.querySelector('a.link-other[href="/oauth/jacAuth.mooc"]')
          || document.querySelector('a[href*="jaccount"]')
          || document.querySelector('a.jaccount')
          || document.querySelector('#jaccount');
        if (el) { el.click(); return true; }
        window.location.href = '/oauth/jacAuth.mooc';
        return true;
      })();
    `).catch(() => { /* 点击或跳转触发导航会 reject，忽略 */ })

    // 3. 轮询 cnmooc 会话是否生效（SSO 回跳落 cpstk 后 myCourseIndex 返回 200）
    const timeoutMs = show ? 120_000 : 18_000
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 900))

      if (win.isDestroyed()) return 'timeout'
      const currentUrl = win.webContents.getURL()
      if (currentUrl.includes('jaccount.sjtu.edu.cn/jaccount/jalogin') || currentUrl.includes('/qrcode')) {
        console.log('[cnmooc] SSO 重定向至 jAccount 登录页，会话已过期')
        return 'expired'
      }

      if (await isCnmoocSessionValid(session)) {
        await new Promise(r => setTimeout(r, 500)) // 等 cpstk cookie 完全落盘
        console.log('[cnmooc] SSO 完成')
        return 'ok'
      }
    }
    // 超时排查：jaccount 会话不存在时 SSO 会停在 jaccount 登录页无法自动回跳
    const jaCookies = await session.cookies.get({ domain: 'jaccount.sjtu.edu.cn' })
    const jaSession = jaCookies.some(c => c.name !== 'JATrustCookie')
    console.log(`[cnmooc] SSO 超时（jaccount 会话${jaSession ? '存在' : '不存在，请先在应用内登录'}）`)
    return jaSession ? 'timeout' : 'expired'
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (!msg.includes('ERR_FAILED (-2)')) {
      console.log('[cnmooc] SSO 异常:', e)
    }
    return 'timeout'
  } finally {
    if (!win.isDestroyed()) {
      win.destroy()
    }
  }
}

// ─── 注册所有 cnmooc IPC handler ───────────────────────────────

export function registerCnmoocHandlers(): void {
  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      return listener(event, ...args)
    })
  // ─── 登录状态（含课程列表，未登录不报错由前端引导） ───
  handle('cnmooc:status', async () => {
    try {
      const session = getSession()
      const loggedIn = await isCnmoocSessionValid(session)
      let courses: CnmoocCourse[] | undefined
      if (loggedIn) {
        try {
          _cnmoocLoginDone = true
          _lastSessionValidateTime = Date.now()
          courses = await fetchCourses(session)
        } catch {
          /* 课程列表拉取失败不影响登录态判定 */
        }
      }
      return { ok: true, loggedIn, courses }
    } catch (err) {
      return { ok: false, loggedIn: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 显式触发登录（前端「连接好大学在线」按钮） ───
  handle('cnmooc:login', async () => {
    try {
      const ok = await ensureCnmoocLogin()
      return { ok }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 扫描课程列表 ───
  handle('cnmooc:scan', async () => {
    try {
      const loggedIn = await ensureCnmoocLogin()
      if (!loggedIn) return { ok: false, error: '好大学在线登录失败，请先登录 jAccount' }
      try {
        const courses = await fetchCourses(getSession())
        return { ok: true, courses }
      } catch (err) {
        // 课程列表 401/重定向 → session 可能过期，清缓存重试一次
        const msg = err instanceof Error ? err.message : String(err)
        if (/401|403|登录|login|失效|过期/i.test(msg)) {
          console.log('[cnmooc] 课程列表拉取疑似会话过期，重走 SSO')
          _cnmoocLoginDone = false
          _lastSessionValidateTime = 0
          _cnmoocLoginPromise = null
          const ok2 = await ensureCnmoocLogin()
          if (!ok2) return { ok: false, error: '好大学在线登录失败' }
          const courses = await fetchCourses(getSession())
          return { ok: true, courses }
        }
        throw err
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 扫描一门课的章节结构（仅 HTML 解析，快；不预探直链） ───
  handle('cnmooc:scan-course', async (_e, courseId: string) => {
    try {
      emitScanProgress(courseId, 'chapters', '正在解析章节…')
      const chapters = await fetchChapters(getSession(), courseId)
      emitScanProgress(courseId, 'done', `解析完成：${chapters.length} 章`)
      return { ok: true, chapters }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 构建下载 spec（占位 url，下载时懒解析） ───
  // courseName/courseId 用于落盘路径与 taskId；items 携带 chapter 用于子目录；
  // resourceFilter 由下载引擎按直链类型过滤（all 不过滤）。
  handle(
    'cnmooc:build-specs',
    async (
      _e,
      courseName: string,
      courseId: string,
      items: CnmoocSelectedItem[],
      resourceFilter: CnmoocResourceFilter
    ) => {
      try {
        const specs: CanvasDownloadTaskSpec[] = []
        const cleanCourse = sanitizeFsName(courseName)
        for (const item of items) {
          const chapter = sanitizePathSegments(item.chapter).join('/') || '未分章节'
          specs.push({
            taskId: `cnmooc_${courseId}_${item.itemId}`,
            url: '', // 懒解析：下载前由 resolveDirectUrl 的 'cnmooc' 分支填入
            courseName: cleanCourse,
            category: chapter,
            platform: '好大学在线',
            fileName: sanitizeFsName(item.title),
            source: 'cnmooc',
            cnmoocItemId: item.itemId,
            cnmoocItemType: item.itemType,
            cnmoocChapter: chapter,
            cnmoocResourceFilter: resourceFilter
          })
        }
        return { ok: true, specs }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )
}
