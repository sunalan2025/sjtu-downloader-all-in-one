import { app, Menu, nativeTheme, protocol, session, shell } from 'electron'
import { electronApp } from '@electron-toolkit/utils'
import { appendLogEntry, flushLogsSync, installGlobalLogger } from './utils/logger'
import { handleMediaProtocolRequest } from './utils/media-protocol'

// 由本入口统一注册 uncaughtException / unhandledRejection，避免重复记录并准确过滤已知无害异常
installGlobalLogger({ registerProcessHandlers: false })
import { initializeBackupService, stopBackupService } from './backup/service'
import { checkpointBackupBeforeQuit, getBackupCatalog } from './backup/runtime'
import { setSession } from './cloudpan'
import {
  setCanvasSession,
  setCanvasEmitter,
  setConcurrencyProvider,
  setHlsActiveReporter,
  registerCanvasHandlers,
  invalidateCanvasLogin,
  cancelAllHlsDownloads
} from './canvas/orchestrator'
import { killAllFfmpeg } from './canvas/hls-download'
import { clearVodChannelsCache, clearExtToolTokenCache, invalidateVshareLogin } from './canvas/video-tokens'
import {
  registerCnmoocHandlers,
  setCnmoocSession,
  setCnmoocEmitter,
  invalidateCnmoocLogin
} from './cnmooc/orchestrator'
import { registerScheduleHandlers } from './schedule/orchestrator'
import { registerPlannerHandlers } from './ipc/planner-handlers'
import { invalidateCalendarLogin } from './schedule/schedule-fetcher'
import { cancelUpdate } from './updater'
import {
  cleanupStaleDownloads,
  cleanupStaleUpdateInstallers,
  DEFAULT_ELECTRON_DISK_CACHE_LIMIT_BYTES,
  DEFAULT_ELECTRON_MEDIA_CACHE_LIMIT_BYTES,
  pruneElectronCachesIfNeeded
} from './cleanup'
import { sjtuSession } from './session'
import { startStartupHydration, snapshotSjtuSessionCookies } from './auth'
import { startEmbeddedDevWorker, stopEmbeddedDevWorker } from './private-worker'
import { stopSshTunnel } from './ssh-tunnel'
import { stopManagedQoderService } from './ai/qoder-service'
import { autoBootstrapQoderOnLogin } from './ai/qoder-auth'
import {
  getConcurrency,
  getHlsActive,
  setHlsActive,
  startSpeedTicker,
  stopSpeedTicker,
  stopNetworkResumeTimer,
  setRendererEmitter,
  setRescheduleCallback,
  setIsQuittingGetter
} from './concurrency'
import {
  createMainWindow,
  showMainWindow,
  getMainWindow,
  setIsQuitting,
  getIsQuitting,
  createTray,
  applyThemeIcons,
  destroyTray,
  isSafeWebviewOrigin
} from './window'
import { emitProgress } from './download-engine/progress'
import {
  tasks,
  active,
  cloudTasks,
  cloudActive,
  pendingLocal,
  pausedLocal,
  pendingCloud,
  pausedCloud,
  pendingLocalIds,
  pausedLocalIds,
  pendingCloudIds,
  pausedCloudIds,
  cloudPausedStates,
  cnmoocCookiesByTask,
  cloudFullRetries,
  sharedActiveCount,
  destroyLocalHandles,
  destroyCloudHandles,
  rescheduleAllQueues
} from './download-engine/shared'
import { cancelAllWorkerTasks } from './download-engine/worker-dispatch'
import { isSafeExternalUrl } from '../shared/utils'

// IPC 领域模块
import { registerAppHandlers } from './ipc/app-handlers'
import { registerAuthHandlers } from './ipc/auth-handlers'
import { registerCloudPanHandlers } from './ipc/cloudpan-handlers'
import { registerDownloadHandlers } from './ipc/download-handlers'

// ─── 限制 Chromium 磁盘与媒体缓存上限（防止多分区 HTTP / 媒体缓存长期膨胀至数百 MB） ───
app.commandLine.appendSwitch('disk-cache-size', String(DEFAULT_ELECTRON_DISK_CACHE_LIMIT_BYTES))
app.commandLine.appendSwitch('media-cache-size', String(DEFAULT_ELECTRON_MEDIA_CACHE_LIMIT_BYTES))

protocol.registerSchemesAsPrivileged([
  { scheme: 'sjtu-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

// ─── 单实例锁：已有实例运行则唤起其窗口并退出当前进程，禁止应用多开 ───
const gotTheLock = app.requestSingleInstanceLock()
if (gotTheLock) {
  app.on('second-instance', () => {
    if (getIsQuitting()) return
    const w = getMainWindow()
    if (w) {
      if (w.isMinimized()) w.restore()
      if (!w.isVisible()) w.show()
      w.focus()
    }
  })
} else {
  app.quit()
}

let isAppReady = false

app.whenReady().then(async () => {
  if (!gotTheLock) return

  // ─── 全局兜底：防止未捕获的 promise rejection 导致任务卡死 ───
  process.on('unhandledRejection', (reason) => {
    console.error('[unhandledRejection]', reason)
    flushLogsSync()
  })
  process.on('uncaughtException', (err) => {
    if (err instanceof RangeError && err.message.includes('init["status"]')) {
      console.warn('[net:warn] 忽略 Electron net.fetch 内部请求中止/连接重置状态码异常:', err.message)
      return
    }

    appendLogEntry('error', 'uncaught', err?.stack || String(err))
    console.error('[uncaughtException]', err)
    flushLogsSync()
    cleanupOnQuit()
    app.quit()
  })

  electronApp.setAppUserModelId('edu.sjtu.course-downloader')
  protocol.handle('sjtu-media', handleMediaProtocolRequest)
  initializeBackupService()

  // ─── 启动清理：清理上次异常退出的临时沙盒、中间产物及已安装更新包残留 (A01) ───
  try {
    if (!getBackupCatalog()?.storageError) cleanupStaleDownloads(undefined, getBackupCatalog()?.protectedPaths())
  } catch (err) {
    console.warn('[cleanup] 启动临时目录清理异常（不阻塞启动）:', err)
  }
  try {
    const { removed } = cleanupStaleUpdateInstallers()
    if (removed.length > 0) {
      console.log(`[cleanup] 已清理上次更新遗留安装包 (${removed.length} 项)`)
    }
  } catch (err) {
    console.warn('[cleanup] 清理更新安装包残留异常（不阻塞启动）:', err)
  }

  // 移除默认应用菜单，避免误触开发者工具等
  Menu.setApplicationMenu(null)

  // webview 底层网络守卫：拦截未授权导航与重定向，限制外跳弹窗走系统默认浏览器
  app.on('web-contents-created', (_, contents) => {
    if (contents.getType() === 'webview') {
      contents.on('will-navigate', (e, navUrl) => {
        if (!isSafeWebviewOrigin(navUrl)) {
          console.warn('[security] 拦截 webview 运行时未授权导航:', navUrl)
          e.preventDefault()
        }
      })
      contents.on('will-redirect', (e, redirectUrl) => {
        if (!isSafeWebviewOrigin(redirectUrl)) {
          console.warn('[security] 拦截 webview 运行时未授权重定向:', redirectUrl)
          e.preventDefault()
        }
      })
      contents.setWindowOpenHandler(d => {
        if (isSafeExternalUrl(d.url)) {
          void shell.openExternal(d.url)
        }
        return { action: 'deny' }
      })
    }
  })

  sjtuSession() // 预热持久化 session
  setSession(sjtuSession()) // 云盘 API 使用 Electron session（走系统代理）
  setCanvasSession(sjtuSession()) // Canvas 使用同一个持久化 session（共享 jAccount 登录态）

  // ─── 版本升级或缓存超限时后台自动清理浏览器 HTTP/Code 缓存（严禁触碰 Cookie 与用户数据） ───
  void pruneElectronCachesIfNeeded({
    userDataDir: app.getPath('userData'),
    currentVersion: app.getVersion(),
    sessions: [session.defaultSession, sjtuSession()]
  })
    .then(res => {
      if (res.cleared) {
        console.log(
          `[cleanup] 已自动清理浏览器缓存 (reason=${res.reason}, before=${(res.bytesBefore / 1024 / 1024).toFixed(1)}MB)`
        )
      }
    })
    .catch(err => {
      console.warn('[cleanup] 自动清理浏览器缓存异常（不阻塞启动）:', err)
    })

  // ─── 会话持久化与启动恢复（R1-F1, R1-F3；通过单例 Promise 与 auth:status 同步，彻底消除启动竞态） ───
  void startStartupHydration()
    .then(hydAuth => {
      console.log(
        '[startup] 会话恢复状态:',
        hydAuth.loggedIn ? '已登录' : '未登录/需重新认证'
      )
      if (hydAuth.loggedIn) {
        void autoBootstrapQoderOnLogin().catch(() => undefined)
      }
    })
    .catch(e => {
      console.error('[startup] 会话恢复失败（不阻塞启动）:', e)
    })

  setCanvasEmitter((channel, data) => {
    const w = getMainWindow()
    if (!w) return
    w.webContents.send(channel, data)
  })

  setRendererEmitter((channel, data) => {
    getMainWindow()?.webContents.send(channel, data)
  })
  setRescheduleCallback(() => {
    rescheduleAllQueues()
  })
  setIsQuittingGetter(() => getIsQuitting())
  setConcurrencyProvider(() => ({ active: sharedActiveCount(), concurrency: getConcurrency() }))
  setHlsActiveReporter((delta: number) => { setHlsActive(Math.max(0, getHlsActive() + delta)) })
  registerCanvasHandlers()

  // 好大学在线 (cnmooc.sjtu.cn)
  setCnmoocSession(sjtuSession())
  setCnmoocEmitter((channel, data) => {
    const w = getMainWindow()
    if (!w) return
    w.webContents.send(channel, data)
  })
  registerCnmoocHandlers()

  // 课表与日程管理 (calendar.sjtu.edu.cn / Canvas DDL)
  registerScheduleHandlers(sjtuSession(), getMainWindow)

  // 仅在显式指定环境变量时拉起内置测试中转节点，避免开发态意外抢占 6880 端口或伪造假成功
  if (!app.isPackaged && process.env.SJTU_DEV_WORKER === '1') {
    startEmbeddedDevWorker().then(url => {
      if (url) console.log('[dev-worker] 内置开发测试节点已自动就绪:', url)
    }).catch(() => undefined)
  }

  // ─── 挂载解耦的领域 IPC 模块 ───
  registerAppHandlers()
  registerAuthHandlers()
  registerCloudPanHandlers()
  registerDownloadHandlers()
  registerPlannerHandlers(getMainWindow)

  createMainWindow()
  createTray()
  startSpeedTicker()

  // 系统深浅主题切换 → 同步窗口/托盘图标
  nativeTheme.on('updated', applyThemeIcons)

  app.on('activate', () => {
    showMainWindow()
  })

  isAppReady = true
})

/** 退出前清理：销毁所有活跃的 HTTP 请求、文件流、定时器，返回需等待落盘/收尾的异步清理列表 */
function cleanupOnQuit(): Promise<unknown>[] {
  const cookieSnap = snapshotSjtuSessionCookies().catch(() => {})
  checkpointBackupBeforeQuit()
  stopBackupService()
  setIsQuitting(true)

  cancelUpdate()
  killAllFfmpeg()
  clearVodChannelsCache()
  clearExtToolTokenCache()

  invalidateVshareLogin()
  invalidateCnmoocLogin()
  invalidateCanvasLogin()
  invalidateCalendarLogin()

  cnmoocCookiesByTask.clear()
  cloudFullRetries.clear()

  stopSpeedTicker()
  destroyTray()

  const asyncCleanups: Promise<unknown>[] = [
    cookieSnap,
    stopEmbeddedDevWorker().catch(() => undefined),
    stopSshTunnel().catch(() => undefined),
    stopManagedQoderService().catch(() => undefined)
  ]
  stopNetworkResumeTimer()
  cancelAllWorkerTasks()
  cancelAllHlsDownloads()

  for (const [, t] of tasks) {
    if (t.state === 'downloading' || t.state === 'pending') {
      t.state = 'cancelled'
      destroyLocalHandles(t, 'app quit')
      emitProgress({ taskId: t.spec.taskId, state: 'cancelled', received: t.received, total: t.total, message: '应用退出' })
    }
  }

  for (const [, t] of cloudTasks) {
    if (t.state === 'downloading' || t.state === 'pending') {
      t.state = 'cancelled'
      destroyCloudHandles(t, 'app quit')
      t.uploader = undefined
      emitProgress({ taskId: t.spec.taskId, state: 'cancelled', received: t.received, total: t.total, message: '应用退出' })
    }
  }

  tasks.clear()
  active.clear()
  pendingLocal.length = 0
  pausedLocal.length = 0
  pendingLocalIds.clear()
  pausedLocalIds.clear()
  cloudTasks.clear()
  cloudActive.clear()
  pendingCloud.length = 0
  pausedCloud.length = 0
  pendingCloudIds.clear()
  pausedCloudIds.clear()
  cloudPausedStates.clear()
  flushLogsSync()
  return asyncCleanups
}

let quitFlushDone = false
let quitFlushInProgress = false

app.on('window-all-closed', () => {
  if (!isAppReady) return
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', (e) => {
  if (quitFlushDone) return
  e.preventDefault()
  if (quitFlushInProgress) return
  quitFlushInProgress = true

  const pending = cleanupOnQuit()
  const timeout = new Promise<void>(resolve => {
    const t = setTimeout(resolve, 1500)
    t.unref?.()
  })
  void Promise.race([Promise.allSettled(pending), timeout]).finally(() => {
    flushLogsSync()
    quitFlushDone = true
    app.quit()
  })
})
