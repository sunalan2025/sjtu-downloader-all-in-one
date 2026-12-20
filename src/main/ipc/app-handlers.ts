import {
  app,
  dialog,
  ipcMain,
  nativeImage,
  Notification,
  shell
} from 'electron'
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, normalize } from 'node:path'
import { tmpdir } from 'node:os'
import { getDefaultLocalDownloadsDir, normalizeComparePath } from '../utils/paths'
import { registerPlayableMediaPath, toMediaProtocolUrl } from '../utils/media-protocol'
import {
  formatSanitizedLogsText,
  getAppLogsDirectory
} from '../utils/logger'
import {
  buildFeedbackDiagnosticMarkdown,
  buildGithubFeedbackIssueUrl,
  resolveFeedbackEndpoint,
  submitFeedbackReport
} from '../feedback'
import type {
  AiChatMessage,
  AiChatStreamEvent,
  AiCopilotAppSnapshot,
  AiCopilotMessage,
  AiCopilotSession,
  AiCopilotSessionMeta,
  AiCopilotStreamEvent,
  AiLectureSession,
  AiProviderPreset,
  AiSummaryStyle,
  AiUsageSummary,
  ApiEnvelope,
  AppLogLevel,
  AuditCourseDetail,
  CanvasLectureTextSummary,
  DownloadTaskSpec,
  FeedbackSubmitPayload,
  FeedbackSubmitResult,
  IcsExportOptions,
  QoderAuthorizeResult,
  QoderQuotaSnapshot,
  QoderServiceStatus,
  ScheduleEvent,
  TodoItem,
  UpdateCheckResult,
  PrivateWorkerTunnelConfig,
  PrivateWorkerTaskPayload
} from '../../shared/types'
import { V_SJTU_API } from '../../shared/types'
import {
  cancelAll,
  cancelTask,
  pauseAll,
  pauseTask,
  resumeAll,
  resumeTask,
  scheduleNext
} from '../download-engine/local'
import {
  cloudCancelAll,
  cloudCancelTask,
  cloudPauseAll,
  cloudPauseTask,
  cloudResumeAll,
  cloudResumeTask,
  cloudScheduleNext
} from '../download-engine/cloud'
import { setConcurrency } from '../concurrency'
import { getDownloadSnapshot } from '../download-engine/progress'
import { startDownloadBatch } from './download-handlers'
import { cancelAllWorkerTasks } from '../download-engine/worker-dispatch'
import { hasOngoingTasks } from '../download-engine/shared'
import { cleanupStaleDownloads } from '../cleanup'
import { checkpointBackupBeforeQuit, getBackupCatalog } from '../backup/runtime'
import {
  checkForUpdates,
  getCachedUpdateAsset,
  downloadUpdate,
  cancelUpdate,
  installUpdate,
  setUpdateEmitter
} from '../updater'
import {
  buildCloudRemoteSegments,
  globalSpeedLimiter,
  isSafeExternalUrl,
  resolveArchiveFolderSegments
} from '../../shared/utils'
import {
  listMaskedCredentials,
  saveCredential,
  updateCredentialLabel,
  deleteCredential,
  clearAllCredentials,
  getCredentialForFill,
  saveWorkerAuthToken,
  getWorkerAuthToken,
  saveAiApiKey,
  getAiApiKeyForEndpoint,
  getAiApiKeyStatus
} from '../credentials'
import {
  cleanSummaryFileBaseName,
  summarizeLectureWithAi,
  testAiConnection,
  validateAiEndpointUrl
} from '../ai/summarizer'
import { extractRemoteDocumentText } from '../ai/document-extract'
import { authorizeQoderWithJaccount } from '../ai/qoder-auth'
import {
  clearQoderAuthData,
  fetchQoderModels,
  fetchQoderQuota,
  getQoderServiceStatus,
  pickPreferredLiveModel,
  resolveQoderRuntimeConnection,
  rotateQoderLocalApiKey,
  setQoderMcpEnabled,
  setQoderServiceEnabled
} from '../ai/qoder-service'
import {
  getCopilotAppSnapshot,
  globalApprovalGate,
  globalQuestionGate,
  resolveInsideLocalRoot,
  updateCopilotAppSnapshot,
  validateSafeLocalDownloadDir,
  type AppToolCourseItem,
  type AppToolRuntimeDeps
} from '../ai/app-tool-registry'
import { getCopilotSessionStore } from '../ai/copilot-session-store'
import { compactCopilotSessionNow, runCopilotAgentTurn } from '../ai/copilot-agent'
import { registerMcpToolRuntimeDeps } from '../ai/mcp-server'
import { getAiUsageLedger } from '../ai/usage-ledger'
import { fetchPptSliceList, fetchVsjtuPptSliceList, formatPptOcrNotes } from '../canvas/ppt-download'
import {
  fetchAiTranscript,
  fetchCanvasTextSummary,
  fetchVsjtuTextSummary,
  fetchVsjtuTranscript
} from '../canvas/transcript-download'
import { getLectureChatMemoryStore } from '../ai/chat-memory-store'
import {
  estimateMessagesTokens,
  estimateTextTokens,
  runLectureAgentTurn,
  selectActiveWindowMessages,
  type LectureMaterialContext,
  type LecturePptSlideText
} from '../ai/lecture-agent'
import { ensureCanvasLtiToken, scanCanvasClassVideos, scanCourse } from '../canvas/scanner'
import { fetchCourseAssignments } from '../canvas/assignment-download'
import { resolveIvsVideoId } from '../canvas/video-tokens'
import { getSession as getCanvasSession } from '../canvas/auth-sso'
import { ensureCnmoocLogin } from '../cnmooc/orchestrator'
import { fetchChapters as fetchCnmoocChapters } from '../cnmooc/api'
import { getPlannerStore } from '../planner/planner-store'
import { buildJournalExportPayload } from '../planner/journal-export'
import { syncPlannerWithCloud } from '../planner/cloud-sync'
import { broadcastPlannerChanged } from './planner-handlers'
import { fetchAllScheduleEvents, fetchJiaowuSchedule } from '../schedule/schedule-fetcher'
import { generateIcsWithStats } from '../schedule/ics-generator'
import {
  checkBackupSubscription,
  removeBackupSubscription,
  saveBackupSubscription
} from '../backup/service'
import {
  createDirectory,
  deleteCloudItem,
  getCachedUserToken,
  getSpaceInfo,
  listDirectoryContents,
  renameCloudItem,
  searchCloudGlobal,
  uploadLocalFileToCloud
} from '../cloudpan'
import { operateCloudEntries } from '../cloudpan/operations'
import { listCloudTrash, mutateCloudTrash } from '../cloudpan/trash'
import { downloadCloudEntries, openCloudInBrowser } from '../cloudpan-transfer'
import { ensureVsjtuLogin, vsjtuFetch } from '../auth'
import { sanitizeFsName } from '../canvas/api'
import {
  testPrivateWorker,
  dispatchPrivateWorkerTask,
  getEmbeddedDevWorkerUrl
} from '../private-worker'
import {
  startSshTunnel,
  stopSshTunnel,
  getSshTunnelStatus
} from '../ssh-tunnel'
import { deployRemoteWorkerViaSsh } from '../worker-bootstrap'
import {
  getMainWindow,
  minimizeToTaskbar,
  hideToTray,
  setIsQuitting,
  resolveAppIcon,
  showMainWindow
} from '../window'
import { sjtuSession } from '../session'

const activeAiSummarizeControllers = new Map<string, AbortController>()
const lectureMaterialCache = new Map<string, { cachedAt: number; material: LectureMaterialContext }>()
const copilotCourseItemUrlCache = new Map<string, { url: string; title: string }>()
const LECTURE_MATERIAL_CACHE_TTL_MS = 10 * 60_000

/** 登出或切换账号时清空 AI 内存缓存并中止所有在途 AI 流（P2-17） */
export function clearAiRuntimeCaches(): void {
  for (const ctrl of activeAiSummarizeControllers.values()) {
    try { ctrl.abort() } catch { /* ignore */ }
  }
  activeAiSummarizeControllers.clear()
  lectureMaterialCache.clear()
  copilotCourseItemUrlCache.clear()
}

async function fetchAndCompressSlideDataUrl(url: string, signal?: AbortSignal): Promise<string | null> {
  const tryFetch = async (
    fn: (input: string, init?: RequestInit) => Promise<Response>
  ): Promise<Buffer | null> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20_000)
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const resp = await fn(url, {
        headers: {
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          Referer: 'https://v.sjtu.edu.cn/'
        },
        signal: controller.signal
      })
      if (!resp.ok) return null
      const ab = await resp.arrayBuffer()
      return ab.byteLength > 0 ? Buffer.from(ab) : null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  let buf = await tryFetch(fetch)
  if (!buf && !signal?.aborted) {
    const ses = sjtuSession()
    if (ses && typeof ses.fetch === 'function') {
      buf = await tryFetch(ses.fetch.bind(ses))
    }
  }
  if (!buf || buf.byteLength === 0) return null

  try {
    const img = nativeImage.createFromBuffer(buf)
    if (!img.isEmpty()) {
      const size = img.getSize()
      const resized = size.width > 1600 ? img.resize({ width: 1600 }) : img
      const jpeg = resized.toJPEG(88)
      if (jpeg.byteLength > 0) {
        return `data:image/jpeg;base64,${jpeg.toString('base64')}`
      }
    }
  } catch {
    /* ignore and fall back to raw buffer */
  }
  return `data:image/jpeg;base64,${buf.toString('base64')}`
}

// ─── 新版本检查与自动更新（已收口至 updater.ts 单一真相来源） ───

import { validateIpcSender, DEFAULT_UNTRUSTED_IPC_ERROR } from '../utils/ipc-guard'
export { validateIpcSender, DEFAULT_UNTRUSTED_IPC_ERROR }

/**
 * 注册应用基础设施、窗口控制、自动更新、凭据保险库与私有中转相关 IPC 通道
 */
export function registerAppHandlers(): void {
  // 自动更新事件推送绑定
  setUpdateEmitter((channel: string, payload: unknown) => {
    const w = getMainWindow()
    if (w && !w.isDestroyed()) {
      w.webContents.send(channel, payload)
    }
  })

  const applyWindowThemeOverlay = (theme: 'dark' | 'light' | 'system'): void => {
    try {
      const w = getMainWindow()
      if (w && theme === 'light') {
        w.setTitleBarOverlay({ color: '#FFFFFF', symbolColor: '#1D2129', height: 36 })
      } else if (w) {
        w.setTitleBarOverlay({ color: '#121212', symbolColor: '#F5F5F5', height: 36 })
      }
    } catch { /* no titleBarOverlay configured — ignore */ }
  }

  // 标题栏按钮颜色跟随主题
  ipcMain.handle('app:set-theme', (_e, theme: 'dark' | 'light') => {
    applyWindowThemeOverlay(theme)
    return { ok: true }
  })

  // ─── 自定义标题栏窗口控制 ───
  ipcMain.handle('window:minimize', () => { hideToTray(); return { ok: true } })
  ipcMain.handle('window:minimize-to-taskbar', () => { minimizeToTaskbar(); return { ok: true } })
  ipcMain.handle('window:quit', () => { setIsQuitting(true); app.quit(); return { ok: true } })
  ipcMain.handle('window:cancel-and-quit', () => {
    cancelAll()
    cloudCancelAll()
    cancelAllWorkerTasks()
    setIsQuitting(true)
    app.quit()
    return { ok: true }
  })
  ipcMain.handle('window:has-ongoing-tasks', () => ({ ongoing: hasOngoingTasks() }))
  ipcMain.handle('window:pause-and-quit', () => {
    checkpointBackupBeforeQuit()
    setIsQuitting(true)
    app.quit()
    return { ok: true }
  })
  ipcMain.handle('window:toggle-maximize', () => {
    const w = getMainWindow()
    if (w) {
      if (w.isMaximized()) w.unmaximize()
      else w.maximize()
    }
    return { ok: true }
  })
  ipcMain.handle('window:is-maximized', () => ({ maximized: !!getMainWindow()?.isMaximized() }))

  ipcMain.handle('app:select-folder', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: '选择本地下载目录'
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  })

  ipcMain.handle('app:cleanup-stale-downloads', (event, localDestRoot?: unknown): { ok: boolean; error?: string } => {
    if (getBackupCatalog()?.storageError) return { ok: false, error: '资源清单读取异常，已暂停清理以保护未完成文件' }
    if (!validateIpcSender(event)) {
      return { ok: false, error: '安全拦截：拒绝来自未受信任来源的高权限系统调用' }
    }
    if (localDestRoot !== undefined && (typeof localDestRoot !== 'string' || localDestRoot.includes('\0'))) {
      return { ok: false, error: '路径参数包含非法字符' }
    }
    try {
      const protectedPaths = getBackupCatalog()?.protectedPaths()
      const dest = typeof localDestRoot === 'string' ? localDestRoot : undefined
      if (protectedPaths) {
        cleanupStaleDownloads(dest, protectedPaths)
      } else {
        cleanupStaleDownloads(dest)
      }
    } catch (e) {
      console.error('[startup] 清理残留文件失败（不阻塞）:', e)
    }
    return { ok: true }
  })

  ipcMain.handle(
    'app:notify',
    async (_e, payload: { title: string; body: string }): Promise<{ ok: boolean }> => {
      try {
        const n = new Notification({
          title: payload.title,
          body: payload.body,
          icon: nativeImage.createFromPath(resolveAppIcon()),
          silent: false
        })
        n.on('click', () => showMainWindow())
        n.show()
        return { ok: true }
      } catch {
        return { ok: false }
      }
    }
  )

  // ─── 新版本检查（官网主源 + GitHub 兜底，Electron net.fetch 遵循系统代理，失败不缓存） ───
  ipcMain.handle('app:check-update', async (_e, opts?: { force?: boolean }): Promise<UpdateCheckResult> => {
    return checkForUpdates({ force: Boolean(opts?.force) })
  })

  // ─── 打开外部 URL ───
  ipcMain.handle('app:open-external', async (event, url: string): Promise<{ ok: boolean; error?: string }> => {
    if (!validateIpcSender(event)) {
      return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
    }
    if (!isSafeExternalUrl(url)) {
      return { ok: false, error: '仅支持打开合法的 HTTP/HTTPS 网页链接' }
    }
    try {
      await shell.openExternal(url.trim())
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 本地文件/文件夹在资源管理器中打开/定位 ───
  ipcMain.handle(
    'app:show-in-folder',
    async (
      event,
      fullPath: unknown
    ): Promise<{ ok: boolean; fallbackOpened?: boolean; message?: string; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: '安全拦截：拒绝来自未受信任来源的高权限系统调用' }
      }
      if (typeof fullPath !== 'string' || !fullPath.trim() || fullPath.includes('\0')) {
        return { ok: false, error: '路径参数包含非法字符' }
      }
      const trimmed = fullPath.trim()
      if (!isAbsolute(trimmed)) {
        return { ok: false, error: '本地保存路径无效，请在设置中重新选择' }
      }
      const normalizedTarget = normalize(trimmed)
      try {
        if (existsSync(normalizedTarget)) {
          shell.showItemInFolder(normalizedTarget)
          return { ok: true }
        }
        const parentDir = dirname(normalizedTarget)
        if (parentDir && parentDir !== normalizedTarget && existsSync(parentDir)) {
          const err = await shell.openPath(parentDir)
          if (!err) {
            return { ok: true, fallbackOpened: true, message: '未找到原文件，已为您打开所在目录' }
          }
        }
        return { ok: false, error: '未找到目标文件或目录，可能已被移动或删除' }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : '无法打开所在目录' }
      }
    }
  )

  ipcMain.handle('app:get-default-downloads-dir', (): string => {
    return getDefaultLocalDownloadsDir()
  })

  const DANGEROUS_EXECUTABLE_EXTENSIONS = new Set([
    '.exe', '.bat', '.cmd', '.msi', '.ps1', '.ps2', '.vbs', '.vbe',
    '.js', '.jse', '.wsf', '.wsh', '.scr', '.com', '.pif',
    '.lnk', '.url', '.hta', '.msc', '.reg', '.jar', '.dll',
    '.app', '.sh', '.bash', '.bin'
  ])

  const isDangerousExecutablePath = (targetPath: string): boolean => {
    const ext = extname(targetPath).toLowerCase()
    return Boolean(ext && DANGEROUS_EXECUTABLE_EXTENSIONS.has(ext))
  }

  ipcMain.handle('app:open-path', async (event, fullPath?: unknown): Promise<{ ok: boolean; error?: string }> => {
    if (!validateIpcSender(event)) {
      return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
    }
    if (fullPath !== undefined && (typeof fullPath !== 'string' || fullPath.includes('\0'))) {
      return { ok: false, error: '路径参数包含非法字符' }
    }
    const defaultDir = getDefaultLocalDownloadsDir()
    const rawTarget = typeof fullPath === 'string' ? fullPath.trim() : ''
    const target = rawTarget || defaultDir
    if (!isAbsolute(target)) {
      return { ok: false, error: '本地保存路径无效，请在设置中重新选择' }
    }
    const normalizedTarget = normalize(target)
    if (isDangerousExecutablePath(normalizedTarget)) {
      return { ok: false, error: '安全拦截：出于系统安全考虑，禁止直接打开可执行程序与脚本文件' }
    }
    try {
      if (!existsSync(normalizedTarget)) {
        if (normalizeComparePath(normalizedTarget) === normalizeComparePath(defaultDir)) {
          mkdirSync(normalizedTarget, { recursive: true })
        } else {
          return { ok: false, error: '未找到目标文件或目录，可能已被移动或删除' }
        }
      }
      const err = await shell.openPath(normalizedTarget)
      if (err) return { ok: false, error: '无法打开目标目录，请检查磁盘权限或重新选择目录' }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  // ─── 应用内自动更新：下载 / 安装 / 取消 ───
  ipcMain.handle('app:download-update', (): { ok: boolean; error?: string } => {
    const asset = getCachedUpdateAsset()
    if (!asset) return { ok: false, error: '当前平台无可用安装包，请前往发布页手动下载' }
    return downloadUpdate(asset)
  })
  ipcMain.handle('app:install-update', (): { ok: boolean; error?: string } => installUpdate())
  ipcMain.handle('app:cancel-update', (): { ok: boolean } => { cancelUpdate(); return { ok: true } })

  // ─── 安全凭据保险库 (Credentials Vault) ─────────────────────────
  ipcMain.handle('credentials:list', (event) => {
    if (!validateIpcSender(event)) {
      throw new Error('安全拦截：拒绝来自未受信任来源的高权限系统调用')
    }
    return listMaskedCredentials()
  })
  ipcMain.handle('credentials:save', (event, { username, password, label }) => {
    if (!validateIpcSender(event)) {
      throw new Error('安全拦截：拒绝来自未受信任来源的高权限系统调用')
    }
    return saveCredential(username, password, label)
  })
  ipcMain.handle('credentials:update-label', (event, { id, label }) => {
    if (!validateIpcSender(event)) {
      throw new Error('安全拦截：拒绝来自未受信任来源的高权限系统调用')
    }
    return updateCredentialLabel(id, label)
  })
  ipcMain.handle('credentials:delete', (event, id) => {
    if (!validateIpcSender(event)) {
      throw new Error('安全拦截：拒绝来自未受信任来源的高权限系统调用')
    }
    return deleteCredential(id)
  })
  ipcMain.handle('credentials:clear-all', (event) => {
    if (!validateIpcSender(event)) {
      throw new Error('安全拦截：拒绝来自未受信任来源的高权限系统调用')
    }
    return clearAllCredentials()
  })
  ipcMain.handle('credentials:get-fill-data', (event, id) => {
    if (!validateIpcSender(event)) {
      throw new Error('安全拦截：拒绝来自未受信任来源的高权限系统调用')
    }
    return getCredentialForFill(id)
  })
  ipcMain.handle('credentials:get-worker-token', (event) => {
    if (!validateIpcSender(event)) {
      throw new Error('安全拦截：拒绝来自未受信任来源的高权限系统调用')
    }
    return getWorkerAuthToken()
  })
  ipcMain.handle('credentials:save-worker-token', (event, token: string) => {
    if (!validateIpcSender(event)) {
      throw new Error('安全拦截：拒绝来自未受信任来源的高权限系统调用')
    }
    return saveWorkerAuthToken(token)
  })

  // ─── 校内私有中转服务探测与 SSH 隧道托管 ─────────────────────────
  ipcMain.handle(
    'private-worker:test',
    (event, payload?: { url?: string; token?: string; tunnel?: PrivateWorkerTunnelConfig }) => {
      if (!validateIpcSender(event)) {
        return { success: false, ok: false, error: '安全拦截：拒绝来自未受信任来源的高权限系统调用' }
      }
      const timeoutMs = payload?.tunnel?.enabled ? 8000 : 4000
      return testPrivateWorker(payload?.url || '', payload?.token, timeoutMs, payload?.tunnel)
    }
  )
  ipcMain.handle(
    'private-worker:dispatch-task',
    (event, payload: { url: string; task: PrivateWorkerTaskPayload; token?: string }) => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: '安全拦截：拒绝来自未受信任来源的高权限系统调用' }
      }
      return dispatchPrivateWorkerTask(payload.url, payload.task, payload.token)
    }
  )
  ipcMain.handle('private-worker:get-dev-info', () => {
    return {
      isDev: !app.isPackaged,
      devWorkerUrl: getEmbeddedDevWorkerUrl()
    }
  })
  ipcMain.handle('ssh-tunnel:start', (event, config: PrivateWorkerTunnelConfig) => {
    if (!validateIpcSender(event)) {
      return { success: false, ok: false, error: '安全拦截：拒绝来自未受信任来源的高权限系统调用' }
    }
    return startSshTunnel(config)
  })
  ipcMain.handle('ssh-tunnel:stop', (event) => {
    if (!validateIpcSender(event)) {
      return { success: false, ok: false, error: '安全拦截：拒绝来自未受信任来源的高权限系统调用' }
    }
    return stopSshTunnel()
  })
  ipcMain.handle('ssh-tunnel:status', (event) => {
    if (!validateIpcSender(event)) {
      return { running: false, ok: false, error: '安全拦截：拒绝来自未受信任来源的高权限系统调用' }
    }
    return getSshTunnelStatus()
  })
  ipcMain.handle('ssh-worker:deploy', (event, config: PrivateWorkerTunnelConfig) => {
    if (!validateIpcSender(event)) {
      return { success: false, error: '安全拦截：拒绝来自未受信任来源的高权限系统调用' }
    }
    return deployRemoteWorkerViaSsh(config)
  })

  // ─── 校验并登记可回放的本机已下载音视频文件（生成 sjtu-media:// 安全地址） ───
  ipcMain.handle(
    'app:resolve-playable-media',
    (event, candidates: unknown): { ok: boolean; mediaUrl?: string; filePath?: string; error?: string } => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      if (!Array.isArray(candidates)) return { ok: false }
      for (const candidate of candidates) {
        if (typeof candidate !== 'string') continue
        const registered = registerPlayableMediaPath(candidate)
        if (registered) {
          return {
            ok: true,
            filePath: registered,
            mediaUrl: toMediaProtocolUrl(registered)
          }
        }
      }
      return { ok: false }
    }
  )

  // ─── 保存 Markdown / 纯文本文件（用于导图大纲或 AI 总结导出） ───
  ipcMain.handle(
    'app:save-text-file',
    async (
      event,
      payload: { defaultName: string; content: string }
    ): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      try {
        const safeName = sanitizeFsName(payload.defaultName || '课堂笔记.md')
        const dlg = await dialog.showSaveDialog({
          title: '保存 Markdown 笔记',
          defaultPath: safeName.endsWith('.md') ? safeName : `${safeName}.md`,
          filters: [{ name: 'Markdown 文件', extensions: ['md'] }]
        })
        if (dlg.canceled || !dlg.filePath) return { ok: false, canceled: true }
        writeFileSync(dlg.filePath, payload.content, 'utf-8')
        return { ok: true, path: dlg.filePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  // ─── AI 课堂总结、交大 Qoder 自动托管与自定义接口 ───
  ipcMain.handle(
    'ai:get-key-status',
    async (
      event,
      endpointUrl?: string
    ): Promise<{ hasKey: boolean; boundOrigin?: string; originMismatch?: boolean }> => {
      if (!validateIpcSender(event)) return { hasKey: false }
      return getAiApiKeyStatus(endpointUrl)
    }
  )

  ipcMain.handle(
    'ai:save-api-key',
    async (
      event,
      payload: string | { apiKey: string; endpointUrl?: string }
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      try {
        const apiKey = typeof payload === 'string' ? payload : payload?.apiKey || ''
        const endpointUrl = typeof payload === 'string' ? undefined : payload?.endpointUrl
        if (apiKey.trim() && endpointUrl !== undefined) {
          const endpointCheck = validateAiEndpointUrl(endpointUrl)
          if (!endpointCheck.ok) {
            return { ok: false, error: endpointCheck.error }
          }
        }
        await saveAiApiKey(apiKey, endpointUrl)
        return { ok: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  ipcMain.handle('ai:qoder-status', async (event): Promise<QoderServiceStatus> => {
    if (!validateIpcSender(event)) {
      return {
        enabled: false,
        binaryAvailable: false,
        running: false,
        authorized: false,
        authorizing: false,
        baseUrl: '',
        apiBaseUrl: '',
        port: null,
        apiKey: '',
        lastError: DEFAULT_UNTRUSTED_IPC_ERROR
      }
    }
    return getQoderServiceStatus()
  })

  ipcMain.handle(
    'ai:qoder-set-enabled',
    async (event, enabled: boolean): Promise<QoderServiceStatus> => {
      if (!validateIpcSender(event)) {
        return {
          enabled: false,
          binaryAvailable: false,
          running: false,
          authorized: false,
          authorizing: false,
          baseUrl: '',
          apiBaseUrl: '',
          port: null,
          apiKey: '',
          lastError: DEFAULT_UNTRUSTED_IPC_ERROR
        }
      }
      return setQoderServiceEnabled(Boolean(enabled))
    }
  )

  ipcMain.handle(
    'ai:qoder-set-mcp-enabled',
    async (event, enabled: boolean): Promise<QoderServiceStatus> => {
      if (!validateIpcSender(event)) {
        return {
          enabled: false,
          binaryAvailable: false,
          running: false,
          authorized: false,
          authorizing: false,
          baseUrl: '',
          apiBaseUrl: '',
          port: null,
          apiKey: '',
          mcpEnabled: false,
          lastError: DEFAULT_UNTRUSTED_IPC_ERROR
        }
      }
      return setQoderMcpEnabled(Boolean(enabled))
    }
  )

  ipcMain.handle(
    'ai:qoder-authorize',
    async (
      event,
      opts?: { showWindow?: boolean }
    ): Promise<QoderAuthorizeResult> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      return authorizeQoderWithJaccount({ showWindow: Boolean(opts?.showWindow) })
    }
  )

  ipcMain.handle(
    'ai:qoder-rotate-key',
    async (
      event
    ): Promise<{ ok: boolean; apiKey?: string; status?: QoderServiceStatus; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      return rotateQoderLocalApiKey()
    }
  )

  ipcMain.handle('ai:qoder-logout', async (event): Promise<{ ok: boolean; error?: string }> => {
    if (!validateIpcSender(event)) {
      return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
    }
    try {
      await clearQoderAuthData()
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(
    'ai:qoder-models',
    async (event): Promise<{ ok: boolean; models: string[]; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, models: [], error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      return fetchQoderModels()
    }
  )

  ipcMain.handle('ai:qoder-quota', async (event): Promise<QoderQuotaSnapshot> => {
    if (!validateIpcSender(event)) {
      return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
    }
    return fetchQoderQuota()
  })

  ipcMain.handle(
    'ai:test-connection',
    async (
      event,
      payload: {
        provider?: AiProviderPreset
        endpointUrl?: string
        model?: string
        apiKey?: string
      }
    ): Promise<{ ok: boolean; latencyMs?: number; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      if (payload.provider === 'qoder') {
        const conn = await resolveQoderRuntimeConnection()
        if (!conn.ok || !conn.endpointUrl) {
          return { ok: false, error: conn.error || '交大 Qoder 服务尚未就绪' }
        }
        let targetModel = (payload.model || '').trim()
        if (!targetModel) {
          const live = await fetchQoderModels()
          targetModel = pickPreferredLiveModel(live.models)
        }
        if (!targetModel) {
          return { ok: false, error: '暂未获取到可用模型，请先刷新模型列表' }
        }
        return testAiConnection({
          endpointUrl: conn.endpointUrl,
          model: targetModel,
          apiKey: conn.apiKey || ''
        })
      }
      const endpointUrl = payload.endpointUrl || ''
      const endpointCheck = validateAiEndpointUrl(endpointUrl)
      if (!endpointCheck.ok) {
        return { ok: false, error: endpointCheck.error }
      }
      let key = payload.apiKey?.trim() || ''
      if (!key) {
        const stored = await getAiApiKeyForEndpoint(endpointUrl)
        if (stored.originMismatch) {
          return { ok: false, error: '接口地址已切换，请重新输入并保存新地址对应的调用密钥' }
        }
        key = stored.apiKey
      }
      return testAiConnection({
        endpointUrl,
        model: payload.model || '',
        apiKey: key
      })
    }
  )

  ipcMain.handle(
    'ai:cancel-summarize',
    async (event, requestId: string): Promise<{ ok: boolean }> => {
      if (!validateIpcSender(event)) {
        return { ok: false }
      }
      const ctrl = activeAiSummarizeControllers.get(requestId)
      if (ctrl) {
        ctrl.abort()
        activeAiSummarizeControllers.delete(requestId)
      }
      return { ok: true }
    }
  )

  type AiSummarizePayload = {
    requestId?: string
    provider?: AiProviderPreset
    endpointUrl?: string
    model?: string
    courseName: string
    lectureTitle: string
    canvasCourseId?: number | string
    videoCourseId?: number | string
    ivsVideoId?: string
    transcriptItems?: Array<{ startTime: number; endTime: number; text: string }>
    auditedResourceId?: number
    auditedRefId?: number
    auditedVideoId?: number
    documentFile?: { url: string; fileName: string }
    customNotes?: string
    summaryStyle?: AiSummaryStyle
    customSystemPrompt?: string
  }

  const runAiSummaryPipeline = async (
    payload: AiSummarizePayload,
    opts: {
      signal?: AbortSignal
      sendStream: (ev: Omit<import('../../shared/types').AiSummarizeStreamEvent, 'requestId'>) => void
    }
  ): Promise<{ ok: boolean; markdown?: string; error?: string }> => {
    const { signal, sendStream } = opts
    let resolvedEndpoint = payload.endpointUrl || ''
    let resolvedKey = ''
    let resolvedModel = (payload.model || '').trim()

    if (payload.provider === 'qoder') {
      sendStream({ type: 'status', status: '正在检查交大 Qoder 服务连接…' })
      const conn = await resolveQoderRuntimeConnection()
      if (!conn.ok || !conn.endpointUrl) {
        const errMsg =
          conn.error ||
          '尚未开启交大 AI 服务，请前往「设置 → AI 服务」完成授权或配置自定义接口'
        sendStream({ type: 'error', error: errMsg })
        return { ok: false, error: errMsg }
      }
      resolvedEndpoint = conn.endpointUrl
      resolvedKey = conn.apiKey || ''
      if (!resolvedModel) {
        const live = await fetchQoderModels()
        resolvedModel = pickPreferredLiveModel(live.models)
      }
      if (!resolvedModel) {
        const errMsg = '暂未获取到可用模型，请前往「设置 → AI 服务」刷新模型列表'
        sendStream({ type: 'error', error: errMsg })
        return { ok: false, error: errMsg }
      }
    } else {
      if (!resolvedEndpoint.trim()) {
        const errMsg = '尚未配置 AI 接口，请前往「设置 → AI 服务」授权交大 Qoder 或填写自定义接口'
        sendStream({ type: 'error', error: errMsg })
        return { ok: false, error: errMsg }
      }
      const endpointCheck = validateAiEndpointUrl(resolvedEndpoint)
      if (!endpointCheck.ok) {
        sendStream({ type: 'error', error: endpointCheck.error })
        return { ok: false, error: endpointCheck.error }
      }
      const stored = await getAiApiKeyForEndpoint(resolvedEndpoint)
      if (stored.originMismatch) {
        const errMsg = '接口地址已切换，请重新输入并保存新地址对应的调用密钥'
        sendStream({ type: 'error', error: errMsg })
        return { ok: false, error: errMsg }
      }
      resolvedKey = stored.apiKey
    }

    let transcriptItems = payload.transcriptItems || []
    let pptImageUrls: string[] = []
    let combinedNotes = (payload.customNotes || '').trim()
    const prepStartedAt = Date.now()
    const cleanLog = (v: unknown) => String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, 120)
    console.log(
      `[ai] 开始总结任务 course="${cleanLog(payload.courseName)}" lecture="${cleanLog(payload.lectureTitle)}" provider=${cleanLog(payload.provider || 'custom')} model=${cleanLog(resolvedModel)}`
    )

    // 1. 静态文档 (PDF / TXT / MD) 在线正文提取
    if (payload.documentFile?.url) {
      sendStream({ type: 'status', status: `正在读取课件文本：${payload.documentFile.fileName}…` })
      const docRes = await extractRemoteDocumentText(
        getCanvasSession(),
        payload.documentFile.url,
        payload.documentFile.fileName,
        signal
      )
      if (!docRes.ok || !docRes.text) {
        if (!combinedNotes) {
          const errMsg = docRes.error || '未能提取该课件的正文文本'
          sendStream({ type: 'error', error: errMsg })
          return { ok: false, error: errMsg }
        }
      } else {
        const docBlock = `【课件文档正文（${payload.documentFile.fileName}，共 ${docRes.pageCount ?? 1} 页）】\n${docRes.text}`
        combinedNotes = combinedNotes ? `${combinedNotes}\n\n${docBlock}` : docBlock
      }
    }

    // 2. Canvas 讲次：如前端尚未拉取逐字稿（例如从 PPT 入口或批量任务触发），主进程自动静默换票拉取
    if (!payload.documentFile && transcriptItems.length === 0 && payload.videoCourseId) {
      sendStream({ type: 'status', status: '正在自动获取课堂逐字稿与讲次资料…' })
      try {
        const ses = getCanvasSession()
        const ensured = await ensureCanvasLtiToken(ses, {
          canvasCourseId: payload.canvasCourseId,
          videoCourseId: payload.videoCourseId
        })
        if (ensured.token) {
          const fetched = await fetchAiTranscript(ses, ensured.token, payload.videoCourseId)
          if (fetched.length > 0) {
            transcriptItems = fetched
          } else if (payload.ivsVideoId) {
            sendStream({ type: 'status', status: '该讲暂无语音逐字稿，正在读取 PPT 幻灯片切片…' })
            const realIvsId = await resolveIvsVideoId(ses, ensured.token, payload.ivsVideoId)
            if (realIvsId && Number.isFinite(realIvsId)) {
              const slices = await fetchPptSliceList(ses, ensured.token, realIvsId)
              pptImageUrls = slices.map(s => s.pptImgUrl).filter(Boolean)
            }
          }
        }
      } catch {
        /* 容错继续，若有手动补充笔记仍可生成 */
      }
    }

    // 3. 旁听讲次：优先融合「语音转写逐字稿 + PPT 自带 OCR 文字要点」；仅当无逐字稿时才回退多模态读全部 PPT 截图
    if (!payload.documentFile && (payload.auditedRefId || payload.auditedVideoId)) {
      sendStream({ type: 'status', status: '正在获取旁听语音逐字稿与 PPT 课件要点…' })
      try {
        const [fetchedTranscript, slices] = await Promise.all([
          transcriptItems.length === 0
            ? fetchVsjtuTranscript({
                resourceId: payload.auditedResourceId,
                refId: payload.auditedRefId,
                videoId: payload.auditedVideoId
              }).catch(() => [])
            : Promise.resolve(transcriptItems),
          payload.auditedRefId
            ? fetchVsjtuPptSliceList(payload.auditedRefId).catch(() => [])
            : Promise.resolve([])
        ])
        if (transcriptItems.length === 0 && fetchedTranscript.length > 0) {
          transcriptItems = fetchedTranscript
        }
        const ocrBlock = formatPptOcrNotes(slices)
        if (ocrBlock) {
          combinedNotes = combinedNotes ? `${combinedNotes}\n\n${ocrBlock}` : ocrBlock
        }
        if (transcriptItems.length === 0 && pptImageUrls.length === 0) {
          sendStream({ type: 'status', status: '该讲暂无语音逐字稿，正在读取全部 PPT 幻灯片切片…' })
          pptImageUrls = slices.map(s => s.pptImgUrl).filter(Boolean)
        }
      } catch {
        /* 容错继续，若有手动补充笔记或已拉到的逐字稿仍可生成 */
      }
    }

    const transcriptChars = transcriptItems.reduce((sum, s) => sum + (s.text?.length || 0), 0)
    console.log(
      `[ai] 素材准备完成 (${Date.now() - prepStartedAt}ms): 逐字稿=${transcriptItems.length}段(${transcriptChars}字) 补充/OCR=${combinedNotes.length}字 PPT图=${pptImageUrls.length}页`
    )

    const result = await summarizeLectureWithAi({
      endpointUrl: resolvedEndpoint,
      model: resolvedModel,
      apiKey: resolvedKey,
      courseName: payload.courseName,
      lectureTitle: payload.lectureTitle,
      transcriptItems,
      pptImageUrls,
      customNotes: combinedNotes || undefined,
      summaryStyle: payload.summaryStyle,
      customSystemPrompt: payload.customSystemPrompt,
      signal,
      onStatus: status => sendStream({ type: 'status', status }),
      onThinking: thinking => sendStream({ type: 'thinking', thinking }),
      onDelta: delta => sendStream({ type: 'delta', delta }),
      resolveSlideDataUrl: fetchAndCompressSlideDataUrl
    })

    if (result.ok) {
      void getAiUsageLedger()
        .recordUsage({
          source: 'batch_summary',
          model: resolvedModel,
          promptTokens: estimateTextTokens(combinedNotes) + Math.ceil(transcriptChars / 1.5),
          completionTokens: estimateTextTokens(result.markdown || ''),
          totalTokens:
            estimateTextTokens(combinedNotes) +
            Math.ceil(transcriptChars / 1.5) +
            estimateTextTokens(result.markdown || ''),
          estimated: true
        })
        .catch(() => undefined)
      sendStream({ type: 'done', markdown: result.markdown })
    } else {
      sendStream({ type: 'error', error: result.error })
    }
    return result
  }

  ipcMain.handle(
    'ai:extract-document-preview',
    async (
      event,
      payload: { url: string; fileName: string }
    ): Promise<{ ok: boolean; text?: string; pageCount?: number; scannedPdf?: boolean; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      return extractRemoteDocumentText(getCanvasSession(), payload.url, payload.fileName)
    }
  )

  ipcMain.handle(
    'ai:summarize-lecture',
    async (
      event,
      payload: AiSummarizePayload
    ): Promise<{ ok: boolean; markdown?: string; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }

      const reqId = (payload.requestId || '').trim()
      const sendStream = (ev: Omit<import('../../shared/types').AiSummarizeStreamEvent, 'requestId'>): void => {
        if (!reqId) return
        try {
          if (!event.sender.isDestroyed()) {
            event.sender.send('ai:summarize-stream', { requestId: reqId, ...ev })
          }
        } catch {
          /* ignore */
        }
      }

      let controller: AbortController | undefined
      if (reqId) {
        activeAiSummarizeControllers.get(reqId)?.abort()
        controller = new AbortController()
        activeAiSummarizeControllers.set(reqId, controller)
      }

      try {
        return await runAiSummaryPipeline(payload, { signal: controller?.signal, sendStream })
      } finally {
        if (reqId && activeAiSummarizeControllers.get(reqId) === controller) {
          activeAiSummarizeControllers.delete(reqId)
        }
      }
    }
  )

  const persistLectureSummaryResult = async (opts: {
    markdown: string
    courseName: string
    term?: string
    fileBaseName?: string
    lectureTitle: string
    auditedRefId?: number
    destRoot?: string
    cloudUserToken?: string
    cloudDestRoot?: string
    downloadMode?: 'local' | 'cloud' | 'both'
  }): Promise<{ filePath?: string; cloudPath?: string }> => {
    const cleanBase = cleanSummaryFileBaseName(opts.fileBaseName || opts.lectureTitle || '课堂总结')
    const fileName = `${sanitizeFsName(cleanBase)}-AI总结.md`
    const mdContent = `# ${cleanBase}\n\n> 课程：${opts.courseName}\n\n${opts.markdown}\n`
    const mode = opts.downloadMode ?? 'local'
    const archiveSegments = resolveArchiveFolderSegments(undefined, {
      term: opts.term,
      course: opts.courseName,
      category: 'AI课堂总结',
      platform: opts.auditedRefId ? '旁听课程' : 'Canvas课程'
    })
    const needLocal = mode === 'local' || mode === 'both'
    const needCloud = (mode === 'cloud' || mode === 'both') && Boolean(opts.cloudUserToken)

    let savedLocalPath: string | undefined
    let tempFilePath: string | undefined
    let savedCloudPath: string | undefined

    if (needLocal) {
      const baseRoot =
        opts.destRoot && isAbsolute(opts.destRoot)
          ? opts.destRoot
          : getDefaultLocalDownloadsDir()
      const targetDir = join(baseRoot, ...archiveSegments)
      mkdirSync(targetDir, { recursive: true })
      savedLocalPath = join(targetDir, fileName)
      writeFileSync(savedLocalPath, mdContent, 'utf8')
    } else if (needCloud) {
      tempFilePath = join(tmpdir(), `sjtu_ai_sum_${Date.now()}_${Math.random().toString(36).slice(2)}.md`)
      writeFileSync(tempFilePath, mdContent, 'utf8')
    }

    if (needCloud && opts.cloudUserToken) {
      const localSource = savedLocalPath || tempFilePath
      if (localSource) {
        const remotePath = buildCloudRemoteSegments(
          opts.cloudDestRoot || '/SJTU课程备份',
          [...archiveSegments, fileName],
          opts.auditedRefId ? 'SJTU旁听课程' : 'SJTU Canvas课程'
        ).join('/')
        try {
          const uploaded = await uploadLocalFileToCloud(
            opts.cloudUserToken,
            localSource,
            remotePath,
            'overwrite'
          )
          savedCloudPath = uploaded.path?.[0] ?? remotePath
        } finally {
          if (tempFilePath && existsSync(tempFilePath)) {
            try {
              unlinkSync(tempFilePath)
            } catch {
              /* ignore */
            }
          }
        }
      }
    }
    return { filePath: savedLocalPath, cloudPath: savedCloudPath }
  }

  ipcMain.handle(
    'ai:summarize-to-file',
    async (
      event,
      payload: AiSummarizePayload & {
        term?: string
        fileBaseName?: string
        destRoot?: string
        cloudUserToken?: string
        cloudDestRoot?: string
        downloadMode?: 'local' | 'cloud' | 'both'
      }
    ): Promise<{ ok: boolean; filePath?: string; cloudPath?: string; markdown?: string; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }

      const reqId = (payload.requestId || '').trim()
      const sendStream = (ev: Omit<import('../../shared/types').AiSummarizeStreamEvent, 'requestId'>): void => {
        if (!reqId) return
        try {
          if (!event.sender.isDestroyed()) {
            event.sender.send('ai:summarize-stream', { requestId: reqId, ...ev })
          }
        } catch {
          /* ignore */
        }
      }

      let controller: AbortController | undefined
      if (reqId) {
        activeAiSummarizeControllers.get(reqId)?.abort()
        controller = new AbortController()
        activeAiSummarizeControllers.set(reqId, controller)
      }

      try {
        const res = await runAiSummaryPipeline(payload, { signal: controller?.signal, sendStream })
        if (!res.ok || !res.markdown) {
          return { ok: false, error: res.error || '生成 AI 总结失败' }
        }
        const saved = await persistLectureSummaryResult({
          markdown: res.markdown,
          courseName: payload.courseName,
          term: payload.term,
          fileBaseName: payload.fileBaseName,
          lectureTitle: payload.lectureTitle,
          auditedRefId: payload.auditedRefId,
          destRoot: payload.destRoot,
          cloudUserToken: payload.cloudUserToken,
          cloudDestRoot: payload.cloudDestRoot,
          downloadMode: payload.downloadMode
        })
        return {
          ok: true,
          filePath: saved.filePath,
          cloudPath: saved.cloudPath,
          markdown: res.markdown
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      } finally {
        if (reqId && activeAiSummarizeControllers.get(reqId) === controller) {
          activeAiSummarizeControllers.delete(reqId)
        }
      }
    }
  )

  // ─── 课堂 AI 多轮对话 Agent（带本地记忆持久化、只读工具按需检索与自动上下文压缩） ───
  ipcMain.handle(
    'ai:chat-load-session',
    async (event, lectureKey: string): Promise<AiLectureSession | null> => {
      if (!validateIpcSender(event)) return null
      if (typeof lectureKey !== 'string' || !lectureKey.trim()) return null
      return getLectureChatMemoryStore().getSession(lectureKey.trim())
    }
  )

  ipcMain.handle(
    'ai:chat-clear-session',
    async (event, lectureKey: string): Promise<{ ok: boolean }> => {
      if (!validateIpcSender(event)) return { ok: false }
      if (typeof lectureKey === 'string' && lectureKey.trim()) {
        await getLectureChatMemoryStore().clearSession(lectureKey.trim())
        lectureMaterialCache.delete(lectureKey.trim())
      }
      return { ok: true }
    }
  )

  ipcMain.handle(
    'ai:chat-rollback',
    async (
      event,
      payload: { lectureKey: string; messageId: string }
    ): Promise<{ ok: boolean; session?: AiLectureSession; restoredPrompt?: string; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      if (!payload?.lectureKey?.trim() || !payload?.messageId?.trim()) {
        return { ok: false, error: '参数不完整' }
      }
      return getLectureChatMemoryStore().rollbackToMessage(payload.lectureKey, payload.messageId)
    }
  )

  ipcMain.handle(
    'ai:chat-cancel',
    async (event, requestId: string): Promise<{ ok: boolean }> => {
      if (!validateIpcSender(event)) return { ok: false }
      const ctrl = activeAiSummarizeControllers.get(requestId)
      if (ctrl) {
        ctrl.abort()
        activeAiSummarizeControllers.delete(requestId)
      }
      return { ok: true }
    }
  )

  ipcMain.handle(
    'ai:chat-send',
    async (
      event,
      payload: {
        requestId?: string
        lectureKey: string
        userMessage: string
        provider?: AiProviderPreset
        endpointUrl?: string
        model?: string
        courseName: string
        lectureTitle: string
        canvasCourseId?: number | string
        videoCourseId?: number | string
        ivsVideoId?: string
        transcriptItems?: Array<{ startTime: number; endTime: number; text: string }>
        officialSummary?: CanvasLectureTextSummary | null
        auditedResourceId?: number
        auditedRefId?: number
        auditedVideoId?: number
        documentFile?: { url: string; fileName: string }
        summaryStyle?: AiSummaryStyle
        customSystemPrompt?: string
      }
    ): Promise<{ ok: boolean; session?: AiLectureSession; message?: AiChatMessage; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }

      const lectureKey = (payload.lectureKey || '').trim()
      const userText = (payload.userMessage || '').trim()
      if (!lectureKey || !userText) {
        return { ok: false, error: '请输入对话内容' }
      }

      const reqId = (payload.requestId || `chat-${Date.now()}`).trim()
      const sendChatStream = (ev: Omit<AiChatStreamEvent, 'requestId'>): void => {
        try {
          if (!event.sender.isDestroyed()) {
            event.sender.send('ai:chat-stream', { requestId: reqId, ...ev })
          }
        } catch {
          /* ignore */
        }
      }

      activeAiSummarizeControllers.get(reqId)?.abort()
      const controller = new AbortController()
      activeAiSummarizeControllers.set(reqId, controller)

      try {
        // 1. 解析模型运行时连接（复用交大 Qoder 或自定义接口）
        let resolvedEndpoint = payload.endpointUrl || ''
        let resolvedKey = ''
        let resolvedModel = (payload.model || '').trim()

        if (payload.provider === 'qoder') {
          const conn = await resolveQoderRuntimeConnection()
          if (!conn.ok || !conn.endpointUrl) {
            const errMsg =
              conn.error || '尚未开启交大 AI 服务，请前往「设置 → AI 服务」完成授权或配置自定义接口'
            sendChatStream({ type: 'error', error: errMsg })
            return { ok: false, error: errMsg }
          }
          resolvedEndpoint = conn.endpointUrl
          resolvedKey = conn.apiKey || ''
          if (!resolvedModel) {
            const live = await fetchQoderModels()
            resolvedModel = pickPreferredLiveModel(live.models)
          }
          if (!resolvedModel) {
            const errMsg = '暂未获取到可用模型，请前往「设置 → AI 服务」刷新模型列表'
            sendChatStream({ type: 'error', error: errMsg })
            return { ok: false, error: errMsg }
          }
        } else {
          if (!resolvedEndpoint.trim()) {
            const errMsg = '尚未配置 AI 接口，请前往「设置 → AI 服务」授权交大 Qoder 或填写自定义接口'
            sendChatStream({ type: 'error', error: errMsg })
            return { ok: false, error: errMsg }
          }
          const endpointCheck = validateAiEndpointUrl(resolvedEndpoint)
          if (!endpointCheck.ok) {
            sendChatStream({ type: 'error', error: endpointCheck.error })
            return { ok: false, error: endpointCheck.error }
          }
          const stored = await getAiApiKeyForEndpoint(resolvedEndpoint)
          if (stored.originMismatch) {
            const errMsg = '接口地址已切换，请重新输入并保存新地址对应的调用密钥'
            sendChatStream({ type: 'error', error: errMsg })
            return { ok: false, error: errMsg }
          }
          resolvedKey = stored.apiKey
        }

        // 2. 准备并缓存本讲素材包（逐字稿 + PPT OCR 要点 + 官方导图/文档正文）
        let material: LectureMaterialContext | null = null
        const cachedMat = lectureMaterialCache.get(lectureKey)
        if (cachedMat && Date.now() - cachedMat.cachedAt < LECTURE_MATERIAL_CACHE_TTL_MS) {
          material = cachedMat.material
          // 若前端后加载出更新的逐字稿或官方导图，就地补全缓存
          if (material.transcriptItems.length === 0 && payload.transcriptItems?.length) {
            material = { ...material, transcriptItems: payload.transcriptItems }
            lectureMaterialCache.set(lectureKey, { cachedAt: Date.now(), material })
          }
          if (!material.officialSummary && payload.officialSummary) {
            material = { ...material, officialSummary: payload.officialSummary }
            lectureMaterialCache.set(lectureKey, { cachedAt: Date.now(), material })
          }
        }

        if (!material) {
          let transcriptItems = payload.transcriptItems || []
          let officialSummary: CanvasLectureTextSummary | null = payload.officialSummary ?? null
          let pptSlides: LecturePptSlideText[] = []
          let documentText: string | undefined
          let documentName: string | undefined
          let documentPageCount: number | undefined

          if (payload.documentFile?.url) {
            const docRes = await extractRemoteDocumentText(
              getCanvasSession(),
              payload.documentFile.url,
              payload.documentFile.fileName,
              controller.signal
            )
            if (docRes.ok && docRes.text) {
              documentText = docRes.text
              documentName = payload.documentFile.fileName
              documentPageCount = docRes.pageCount
            }
          } else if (payload.videoCourseId) {
            try {
              const ses = getCanvasSession()
              const ensured = await ensureCanvasLtiToken(ses, {
                canvasCourseId: payload.canvasCourseId,
                videoCourseId: payload.videoCourseId
              })
              if (ensured.token) {
                const [fetchedTranscript, fetchedSummary, slices] = await Promise.all([
                  transcriptItems.length === 0
                    ? fetchAiTranscript(ses, ensured.token, payload.videoCourseId).catch(() => [])
                    : Promise.resolve(transcriptItems),
                  !officialSummary
                    ? fetchCanvasTextSummary(ses, ensured.token, payload.videoCourseId).catch(() => null)
                    : Promise.resolve(officialSummary),
                  payload.ivsVideoId
                    ? resolveIvsVideoId(ses, ensured.token, payload.ivsVideoId)
                        .then(realId =>
                          realId && Number.isFinite(realId)
                            ? fetchPptSliceList(ses, ensured.token!, realId).catch(() => [])
                            : []
                        )
                        .catch(() => [])
                    : Promise.resolve([])
                ])
                if (transcriptItems.length === 0 && fetchedTranscript.length > 0) {
                  transcriptItems = fetchedTranscript
                }
                if (!officialSummary && fetchedSummary) {
                  officialSummary = fetchedSummary
                }
                pptSlides = slices.map((s, idx) => ({
                  page: idx + 1,
                  text: (s.ocrText || '').trim(),
                  createSec: Number(s.createSec) || 0
                }))
              }
            } catch {
              /* 容错继续 */
            }
          } else if (payload.auditedRefId || payload.auditedVideoId) {
            try {
              const [fetchedTranscript, fetchedSummary, slices] = await Promise.all([
                transcriptItems.length === 0
                  ? fetchVsjtuTranscript({
                      resourceId: payload.auditedResourceId,
                      refId: payload.auditedRefId,
                      videoId: payload.auditedVideoId
                    }).catch(() => [])
                  : Promise.resolve(transcriptItems),
                !officialSummary
                  ? fetchVsjtuTextSummary({
                      resourceId: payload.auditedResourceId,
                      refId: payload.auditedRefId,
                      videoId: payload.auditedVideoId
                    }).catch(() => null)
                  : Promise.resolve(officialSummary),
                payload.auditedRefId
                  ? fetchVsjtuPptSliceList(payload.auditedRefId).catch(() => [])
                  : Promise.resolve([])
              ])
              if (transcriptItems.length === 0 && fetchedTranscript.length > 0) {
                transcriptItems = fetchedTranscript
              }
              if (!officialSummary && fetchedSummary) {
                officialSummary = fetchedSummary
              }
              pptSlides = slices.map((s, idx) => ({
                page: idx + 1,
                text: (s.ocrText || '').trim(),
                createSec: Number(s.createSec) || 0
              }))
            } catch {
              /* 容错继续 */
            }
          }

          material = {
            courseName: payload.courseName,
            lectureTitle: payload.lectureTitle,
            transcriptItems,
            pptSlides,
            officialSummary,
            documentText,
            documentName,
            documentPageCount
          }
          lectureMaterialCache.set(lectureKey, { cachedAt: Date.now(), material })
        }

        // 3. 读取本地持久化的本讲对话会话
        const store = getLectureChatMemoryStore()
        const existingSession = (await store.getSession(lectureKey)) || {
          lectureKey,
          courseName: payload.courseName,
          lectureTitle: payload.lectureTitle,
          messages: [],
          updatedAt: Date.now()
        }

        const userMsg: AiChatMessage = {
          id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          role: 'user',
          content: userText,
          createdAt: Date.now()
        }

        const turnRes = await runLectureAgentTurn({
          endpointUrl: resolvedEndpoint,
          model: resolvedModel,
          apiKey: resolvedKey,
          material,
          history: existingSession.messages,
          userMessage: userText,
          compactedSummary: existingSession.compactedSummary,
          compactedUpToMessageId: existingSession.compactedUpToMessageId,
          summaryStyle: payload.summaryStyle,
          customSystemPrompt: payload.customSystemPrompt,
          signal: controller.signal,
          onStatus: status => sendChatStream({ type: 'status', status }),
          onThinking: thinking => sendChatStream({ type: 'thinking', thinking }),
          onToolTrace: tool => sendChatStream({ type: 'tool', tool }),
          onDelta: delta => sendChatStream({ type: 'delta', delta }),
          onCompacted: (summary, upToMessageId) => {
            const updatedSession: AiLectureSession = {
              ...existingSession,
              compactedSummary: summary,
              compactedUpToMessageId: upToMessageId,
              compactedCount: (existingSession.compactedCount || 0) + 1,
              updatedAt: Date.now()
            }
            sendChatStream({ type: 'compacted', session: updatedSession })
          }
        })

        if (!turnRes.ok || !turnRes.content) {
          sendChatStream({ type: 'error', error: turnRes.error || '生成失败' })
          return { ok: false, error: turnRes.error || '生成失败' }
        }

        const assistantMsg: AiChatMessage = {
          id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          role: 'assistant',
          content: turnRes.content,
          ...(turnRes.thinking ? { thinking: turnRes.thinking } : {}),
          ...(turnRes.thinkingSec ? { thinkingSec: turnRes.thinkingSec } : {}),
          ...(turnRes.toolTraces.length > 0 ? { toolTraces: turnRes.toolTraces } : {}),
          model: resolvedModel,
          createdAt: Date.now()
        }

        const nextSession = await store.saveSession({
          lectureKey,
          courseName: payload.courseName,
          lectureTitle: payload.lectureTitle,
          messages: [...existingSession.messages, userMsg, assistantMsg],
          compactedSummary: turnRes.compactedSummary ?? existingSession.compactedSummary,
          compactedUpToMessageId: turnRes.compactedUpToMessageId ?? existingSession.compactedUpToMessageId,
          compactedCount:
            (existingSession.compactedCount || 0) + (turnRes.compactedJustNow ? 1 : 0),
          updatedAt: Date.now()
        })

        sendChatStream({ type: 'done', message: assistantMsg, session: nextSession })
        void getAiUsageLedger()
          .recordUsage({
            source: 'lecture',
            model: resolvedModel,
            promptTokens: estimateTextTokens(userText) + 600,
            completionTokens: estimateTextTokens((turnRes.thinking || '') + turnRes.content),
            totalTokens:
              estimateTextTokens(userText) +
              600 +
              estimateTextTokens((turnRes.thinking || '') + turnRes.content),
            estimated: true,
            toolCalls: turnRes.toolTraces.length,
            sessionId: lectureKey
          })
          .catch(() => undefined)
        return { ok: true, session: nextSession, message: assistantMsg }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        sendChatStream({ type: 'error', error: errMsg })
        return { ok: false, error: errMsg }
      } finally {
        if (activeAiSummarizeControllers.get(reqId) === controller) {
          activeAiSummarizeControllers.delete(reqId)
        }
      }
    }
  )

  const resolveConfiguredLocalRoot = (): string => {
    const snap = getCopilotAppSnapshot()
    if (snap.localDestRoot && isAbsolute(snap.localDestRoot)) {
      const check = validateSafeLocalDownloadDir(snap.localDestRoot)
      if (check.ok && check.resolvedPath) return check.resolvedPath
    }
    return getDefaultLocalDownloadsDir()
  }

  // ─── 主页 AI 助手 (Copilot) + 统一声明式工具运行时 + 本机只读 MCP 桥接 ───
  const buildAppToolRuntimeDeps = (activeAiRuntime?: {
    provider?: AiProviderPreset
    endpointUrl?: string
    model?: string
  }): AppToolRuntimeDeps => ({
    getSnapshot: getCopilotAppSnapshot,
    fetchCourseItems: async ({ platform, courseId, query }) => {
      const q = (query || '').trim().toLowerCase()
      const items: AppToolCourseItem[] = []
      if (platform === 'canvas') {
        const numId = Number(courseId)
        if (!Number.isFinite(numId) || numId <= 0) return []
        const scanned = await scanCourse(getCanvasSession(), numId)
        const rememberUrl = (id: string, url: string, title: string): void => {
          if (!url) return
          if (copilotCourseItemUrlCache.size > 500) copilotCourseItemUrlCache.clear()
          copilotCourseItemUrlCache.set(id, { url, title })
        }
        for (const f of [...(scanned.files || []), ...(scanned.moduleFiles || []), ...(scanned.syllabusFiles || [])]) {
          const id = `file_${f.fileId}`
          if (items.some(it => it.id === id)) continue
          const title = f.displayName || f.filename
          rememberUrl(id, f.url, title)
          items.push({
            id,
            title,
            kind: 'file',
            url: f.url,
            size: f.size,
            updatedAt: f.updatedAt
          })
        }
        for (const a of scanned.assignments || []) {
          items.push({
            id: `asg_${a.id}`,
            title: a.name,
            kind: 'assignment',
            dueAt: a.dueAt || undefined
          })
        }
        // 同步扫描该门 Canvas 课程的课堂录播讲次（使 AI 能够继续检索逐字稿/PPT）
        try {
          const vod = await scanCanvasClassVideos(numId)
          if (vod.ok && Array.isArray(vod.sessions) && vod.sessions.length > 0) {
            for (const ses of vod.sessions) {
              items.push({
                id: `vod_${ses.videoId}`,
                title: ses.videoName || ses.beginTime || `讲次 ${ses.videoId}`,
                kind: 'video',
                updatedAt: ses.beginTime,
                canvasCourseId: numId,
                videoCourseId: ses.videoId,
                ivsVideoId: ses.videoId
              })
            }
          } else if (vod.ok && Array.isArray(vod.lectures)) {
            for (const lec of vod.lectures) {
              const ses = lec.teacher
              const title = ses?.videoName || `第${lec.lectureNum}讲 ${lec.date || ''}`.trim()
              items.push({
                id: `vod_${ses?.videoId || lec.lectureNum}`,
                title,
                kind: 'video',
                updatedAt: ses?.beginTime || lec.date,
                canvasCourseId: numId,
                ...(ses?.videoId ? { videoCourseId: ses.videoId, ivsVideoId: ses.videoId } : {})
              })
            }
          }
        } catch {
          /* 容错忽略：部分无录播课程直接返回课件与作业 */
        }
      } else if (platform === 'audited') {
        const resId = Number(courseId)
        if (!Number.isFinite(resId) || resId <= 0) return []
        await ensureVsjtuLogin()
        const detail = (await vsjtuFetch(V_SJTU_API.auditCourseDetail, {
          method: 'POST',
          body: { resourceId: resId }
        })) as ApiEnvelope<AuditCourseDetail> & { body?: AuditCourseDetail }
        const videos = detail?.data?.videos || detail?.body?.videos || []
        for (let i = 0; i < videos.length; i++) {
          const v = videos[i]
          items.push({
            id: `audited_${v.refId || v.id || i}`,
            title: v.videoName || `第${i + 1}讲`,
            kind: 'video',
            auditedRefId: v.refId,
            auditedVideoId: v.id
          })
        }
      } else if (platform === 'cnmooc') {
        const cid = String(courseId || '').trim()
        if (!cid) return []
        if (!(await ensureCnmoocLogin())) return []
        const chapters = await fetchCnmoocChapters(sjtuSession(), cid)
        for (const ch of chapters) {
          for (const item of ch.items || []) {
            const isDoc = /doc|pdf|ppt|text/i.test(item.itemType || '')
            items.push({
              id: `cnmooc_${item.itemId}`,
              title: `[${ch.chapter}] ${item.title}`,
              kind: isDoc ? 'file' : 'video'
            })
          }
        }
      }
      return q ? items.filter(it => it.title.toLowerCase().includes(q)) : items
    },
    fetchLectureContent: async ({ platform, videoCourseId, ivsVideoId, canvasCourseId, auditedRefId, auditedVideoId }) => {
      if (platform === 'canvas' && videoCourseId) {
        const ses = getCanvasSession()
        const ensured = await ensureCanvasLtiToken(ses, { canvasCourseId, videoCourseId })
        if (!ensured.token) return { transcriptItems: [], pptSlides: [], officialSummary: null }
        const [transcriptItems, officialSummary, pptSlides] = await Promise.all([
          fetchAiTranscript(ses, ensured.token, videoCourseId).catch(() => []),
          fetchCanvasTextSummary(ses, ensured.token, videoCourseId).catch(() => null),
          ivsVideoId
            ? resolveIvsVideoId(ses, ensured.token, String(ivsVideoId))
                .then(realId =>
                  realId && Number.isFinite(realId)
                    ? fetchPptSliceList(ses, ensured.token!, realId)
                        .then(slices =>
                          slices.map((s, idx) => ({ page: idx + 1, text: (s.ocrText || '').trim() }))
                        )
                        .catch(() => [])
                    : []
                )
                .catch(() => [])
            : Promise.resolve([])
        ])
        return { transcriptItems, pptSlides, officialSummary }
      }
      if (platform === 'audited' && (auditedRefId || auditedVideoId)) {
        const [transcriptItems, officialSummary, slices] = await Promise.all([
          fetchVsjtuTranscript({ refId: auditedRefId, videoId: auditedVideoId }).catch(() => []),
          fetchVsjtuTextSummary({ refId: auditedRefId, videoId: auditedVideoId }).catch(() => null),
          auditedRefId ? fetchVsjtuPptSliceList(auditedRefId).catch(() => []) : Promise.resolve([])
        ])
        return {
          transcriptItems,
          pptSlides: slices.map((s, idx) => ({ page: idx + 1, text: (s.ocrText || '').trim() })),
          officialSummary
        }
      }
      return { transcriptItems: [], pptSlides: [], officialSummary: null }
    },
    queryTodos: async ({ includeCompleted = true, source = 'all', query }) => {
      const storeSnap = getPlannerStore().getSnapshot()
      const completedMap = storeSnap.todoCompletedIds || {}
      const appSnap = getCopilotAppSnapshot()
      const derived: TodoItem[] = []
      const seen = new Set<string>()
      const now = Date.now()

      for (const ev of appSnap.scheduleEvents || []) {
        if (ev.type !== 'assignment_ddl' && ev.type !== 'exam') continue
        const id = `${ev.type}_${ev.id}`
        if (seen.has(id)) continue
        seen.add(id)
        const isExam = ev.type === 'exam'
        const submitted = ev.submissionStatus === 'submitted' || ev.submissionStatus === 'graded'
        const dueMs = Date.parse((ev.endTime || ev.startTime || '').replace(' ', 'T'))
        const examEnded = isExam && Number.isFinite(dueMs) && dueMs < now
        const isCompleted = id in completedMap ? Boolean(completedMap[id]) : (isExam ? examEnded : submitted)
        derived.push({
          id,
          title: ev.title,
          courseName: ev.courseName,
          dueAt: ev.startTime || ev.endTime,
          source: isExam ? 'exam' : 'canvas',
          completed: isCompleted,
          createdAt: 0,
          submitted
        })
      }

      const merged = [...(storeSnap.manualTodos || []), ...derived]
      const q = (query || '').trim().toLowerCase()
      return merged.filter(t => {
        if (!includeCompleted && t.completed) return false
        if (source !== 'all' && t.source !== source) return false
        if (q) {
          const hay = `${t.title} ${t.courseName || ''} ${t.dueAt || ''}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
    },
    queryJournals: async opts => getPlannerStore().queryJournals(opts),
    queryResourceLibrary: async ({ query }) => {
      const catalog = getBackupCatalog()
      if (!catalog) return { subscriptions: [], matchedResources: [] }
      const q = (query || '').trim().toLowerCase()
      const allResources = Object.values(catalog.data.resources || {})
      const subs = Object.values(catalog.data.subscriptions || {})
        .filter(s => !q || s.course.name.toLowerCase().includes(q) || s.course.source.toLowerCase().includes(q))
        .map(s => ({
          id: s.id,
          courseName: s.course.name,
          platform: s.course.source,
          resourceCount: allResources.filter(r => r.course.key === s.course.key).length,
          enabled: s.enabled,
          lastCheckedAt: s.lastCheckedAt
        }))
      const matchedResources = allResources
        .filter(r => !q || r.course.name.toLowerCase().includes(q) || r.spec.fileName.toLowerCase().includes(q))
        .slice(0, 40)
        .map(r => {
          const hasLocal = r.copies?.some(c => c.backend === 'local' && c.status === 'present')
          const hasCloud = r.copies?.some(c => c.backend === 'cloud' && c.status === 'present')
          return {
            courseName: r.course.name,
            fileName: r.spec.fileName,
            status: hasLocal ? '已本地归档' : hasCloud ? '已存交大云盘' : '待同步'
          }
        })
      return { subscriptions: subs, matchedResources }
    },
    createOrUpdateTodo: async opts => {
      try {
        const res = getPlannerStore().addOrUpdateManualTodo(opts)
        broadcastPlannerChanged(res.snapshot)
        return { ok: true, todo: res.todo }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    appendDailyJournal: async opts => {
      try {
        const res = getPlannerStore().appendJournal(opts)
        broadcastPlannerChanged(res.snapshot)
        return { ok: true, entry: res.entry }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    getSanitizedLogs: limit => formatSanitizedLogsText(limit || 80),
    listCloudDriveDir: async dirPath => {
      const token = getCachedUserToken()
      if (!token) throw new Error('交大云盘尚未连接，请先在设置页一键免密连接')
      const segments = dirPath.split('/').filter(Boolean)
      const [listing, spaceInfo] = await Promise.all([
        listDirectoryContents(token, segments, 1, 100),
        getSpaceInfo(token).catch(() => null)
      ])
      return {
        path: `/${segments.join('/')}`,
        entries: (listing.contents || []).map(item => ({
          name: item.name,
          type: item.type === 'dir' ? ('dir' as const) : ('file' as const),
          size: item.size ? Number(item.size) : undefined,
          updatedAt: item.modificationTime
        })),
        ...(spaceInfo
          ? {
              space: {
                usedBytes: Number(spaceInfo.size) || 0,
                capacityBytes: Number(spaceInfo.capacity) || 0
              }
            }
          : {})
      }
    },
    getTransferStatus: async () => {
      const snapList = getDownloadSnapshot()
      const active = snapList
        .filter(p => p.state === 'downloading' || p.state === 'pending' || p.state === 'paused')
        .map(p => ({
          taskId: p.taskId,
          fileName: p.fileName || p.taskId,
          status: p.state,
          percent: p.total > 0 ? (p.received / p.total) * 100 : undefined
        }))
      const recent = getCopilotAppSnapshot().recentDownloads.slice(0, 15)
      return { active, recent }
    },
    enqueueDownload: async ({ platform, courseName, saveMode, localDestDir, items }) => {
      const snap = getCopilotAppSnapshot()
      // 若模型仅传了 id 未手抄长 URL，自动从刚查询的课程资源缓存中回填真实直链
      const resolvedItems = items.map(it => {
        if (it.url && /^https?:\/\//i.test(it.url)) return it
        const cached = copilotCourseItemUrlCache.get(it.id)
        return cached ? { ...it, url: cached.url, title: it.title || cached.title } : it
      })
      const downloadable = resolvedItems.filter(it => it.url && /^https?:\/\//i.test(it.url))
      if (downloadable.length === 0) {
        return {
          ok: false,
          error: '所选条目暂不含直链（例如需先在课程页解析的视频或 PPT 讲次），建议先用 navigate_app 定位到课程页下载。'
        }
      }
      const localRoot =
        localDestDir && isAbsolute(localDestDir)
          ? localDestDir
          : snap.localDestRoot && isAbsolute(snap.localDestRoot)
            ? snap.localDestRoot
            : getDefaultLocalDownloadsDir()
      const mode = saveMode || snap.downloadMode || 'local'
      if (mode !== 'cloud') {
        mkdirSync(localRoot, { recursive: true })
      }
      const specs: DownloadTaskSpec[] = downloadable.map((it, idx) => ({
        taskId: `copilot_${Date.now()}_${idx}_${sanitizeFsName(it.id).slice(0, 16)}`,
        courseName,
        fileName: sanitizeFsName(it.title) || `file_${idx + 1}`,
        url: it.url!,
        platform,
        categoryName: it.kind === 'video' ? '课堂视频' : it.kind === 'ppt' ? 'PPT课件' : '课程文件'
      }))
      const res = await startDownloadBatch(localRoot, specs, {
        mode,
        localDestRoot: localRoot,
        cloudDestRoot: snap.cloudDestRoot || '/SJTU课程'
      })
      return res.ok
        ? {
            ok: true,
            count: specs.length,
            taskIds: specs.map(s => s.taskId),
            message: `已将 ${specs.length} 项文件加入下载队列（${mode === 'cloud' ? '交大云盘' : localRoot}）。`
          }
        : { ok: false, error: res.error || '加入下载队列失败' }
    },
    controlTransfer: async ({ action, taskId }) => {
      if (action === 'cancel') {
        if (taskId) {
          cancelTask(taskId)
          cloudCancelTask(taskId)
          return { ok: true, message: `已取消任务 ${taskId}。` }
        }
        cancelAll()
        cloudCancelAll()
        return { ok: true, message: '已取消全部进行中与排队中的传输任务。' }
      }
      if (action === 'pause') {
        if (taskId) {
          pauseTask(taskId)
          cloudPauseTask(taskId)
          return { ok: true, message: `已暂停任务 ${taskId}。` }
        }
        pauseAll()
        cloudPauseAll()
        return { ok: true, message: '已暂停全部活动传输任务。' }
      }
      if (taskId) {
        resumeTask(taskId)
        cloudResumeTask(taskId)
        return { ok: true, message: `已恢复任务 ${taskId}。` }
      }
      resumeAll()
      cloudResumeAll()
      return { ok: true, message: '已恢复全部已暂停传输任务。' }
    },
    exportMarkdownNote: async ({ fileName, content }) => {
      const win = getMainWindow()
      const defaultPath = join(resolveConfiguredLocalRoot(), fileName)
      const dialogOpts = {
        title: '保存 AI 笔记',
        defaultPath,
        filters: [{ name: 'Markdown 笔记', extensions: ['md'] }]
      }
      const saveRes = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts)
      if (saveRes.canceled || !saveRes.filePath) {
        return { ok: false, error: '用户取消了保存对话框' }
      }
      mkdirSync(dirname(saveRes.filePath), { recursive: true })
      writeFileSync(saveRes.filePath, content, 'utf-8')
      return { ok: true, filePath: saveRes.filePath }
    },
    searchCloudDrive: async ({ keyword, limit }) => {
      const token = getCachedUserToken()
      if (!token) throw new Error('交大云盘尚未连接，请先在设置或云盘页免密连接')
      const res = await searchCloudGlobal(token, keyword, limit ?? 20)
      return (res.items || []).map(it => ({
        name: it.name,
        path: `/${(it.path || []).join('/')}`,
        type: it.type === 'dir' ? ('dir' as const) : ('file' as const),
        size: it.size ? Number(it.size) : undefined,
        modificationTime: it.modificationTime
      }))
    },
    listCloudTrash: async ({ page = 1 }) => {
      const token = getCachedUserToken()
      if (!token) throw new Error('交大云盘尚未连接')
      const res = await listCloudTrash(token, page)
      return (res.contents || []).map(it => ({
        id: it.id,
        name: it.name,
        path: `/${(it.originalPath || []).join('/')}`,
        type: it.type,
        size: it.size,
        deletedTime: it.removalTime
      }))
    },
    downloadCloudEntries: async ({ entries, localDestDir, useSubfolder }) => {
      const targetRoot = localDestDir || resolveConfiguredLocalRoot()
      const cloudEntries = entries.map(e => ({
        path: e.path.split('/').filter(Boolean),
        type: e.type
      }))
      const res = await downloadCloudEntries(cloudEntries, targetRoot, useSubfolder === true)
      return res.ok
        ? {
            ok: true,
            count: res.count ?? cloudEntries.length,
            message: `已将 ${res.count ?? cloudEntries.length} 项云盘内容加入下载队列（保存至 ${res.targetDir || targetRoot}）。`
          }
        : { ok: false, error: res.error || (res.errors && res.errors[0]) || '云盘下载失败' }
    },
    manageCloudDrive: async ({ action, targetPath, newName, destDir, isDir, trashId }) => {
      const token = getCachedUserToken()
      if (!token) return { ok: false, error: '交大云盘尚未连接，请先免密登录云盘' }
      const segs = (targetPath || '').split('/').filter(Boolean)
      if (action === 'mkdir') {
        await createDirectory(token, segs)
        return { ok: true, message: `已在交大云盘创建目录 /${segs.join('/')}。` }
      }
      if (action === 'rename') {
        await renameCloudItem(token, segs, newName || '', isDir === true)
        return { ok: true, message: `已将 /${segs.join('/')} 重命名为 ${newName}。` }
      }
      if (action === 'delete') {
        await deleteCloudItem(token, segs, isDir === true)
        return { ok: true, message: `已将 /${segs.join('/')} 移入交大云盘回收站。` }
      }
      if (action === 'move') {
        const destSegs = (destDir || '').split('/').filter(Boolean)
        const results = await operateCloudEntries(token, {
          kind: 'move',
          entries: [{ path: segs, type: isDir ? 'dir' : 'file' }],
          destination: destSegs,
          conflict: 'rename'
        })
        const first = results[0]
        if (!first || first.state === 'error') {
          return { ok: false, error: first?.error || '移动云盘文件失败' }
        }
        return {
          ok: true,
          message: `已移动至 /${(first.destination || destSegs).join('/')}。`
        }
      }
      await mutateCloudTrash(token, trashId || '', true)
      return { ok: true, message: `已从云盘回收站还原条目 ${trashId}。` }
    },
    listLocalDownloads: async ({ subDir, query, limit = 50 }) => {
      const rootDir = resolveConfiguredLocalRoot()
      const check = resolveInsideLocalRoot(rootDir, subDir || '', { allowRoot: true, mustExist: true })
      if (!check.ok || !check.targetPath) {
        return { ok: false, rootDir, currentDir: rootDir, entries: [], error: check.error }
      }
      const statInfo = statSync(check.targetPath)
      if (!statInfo.isDirectory()) {
        return { ok: false, rootDir, currentDir: check.targetPath, entries: [], error: '指定路径不是文件夹' }
      }
      const q = (query || '').trim().toLowerCase()
      const raw = readdirSync(check.targetPath, { withFileTypes: true })
      const entries: Array<{ name: string; relPath: string; type: 'dir' | 'file'; size?: number; mtimeMs?: number }> = []
      for (const dirent of raw) {
        if (dirent.name.startsWith('.')) continue
        if (q && !dirent.name.toLowerCase().includes(q)) continue
        const full = join(check.targetPath, dirent.name)
        const relPath = check.relPath ? `${check.relPath}/${dirent.name}` : dirent.name
        let size: number | undefined
        let mtimeMs: number | undefined
        try {
          const st = statSync(full)
          size = st.size
          mtimeMs = st.mtimeMs
        } catch {
          /* ignore */
        }
        entries.push({
          name: dirent.name,
          relPath,
          type: dirent.isDirectory() ? 'dir' : 'file',
          size,
          mtimeMs
        })
      }
      entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN') : a.type === 'dir' ? -1 : 1))
      return {
        ok: true,
        rootDir,
        currentDir: check.targetPath,
        entries: entries.slice(0, limit)
      }
    },
    manageLocalFiles: async ({ action, relPath, newName, destRelDir }) => {
      const rootDir = resolveConfiguredLocalRoot()
      const srcCheck = resolveInsideLocalRoot(rootDir, relPath, { allowRoot: false, mustExist: true })
      if (!srcCheck.ok || !srcCheck.targetPath) {
        return { ok: false, error: srcCheck.error || '源路径校验失败' }
      }
      if (action === 'trash') {
        await shell.trashItem(srcCheck.targetPath)
        return { ok: true, message: `已将「${srcCheck.relPath}」移入系统回收站，可随时前往系统回收站恢复。` }
      }
      if (action === 'rename') {
        const cleanNew = sanitizeFsName(newName || '')
        if (!cleanNew || cleanNew === '.' || cleanNew === '..') {
          return { ok: false, error: '目标文件名不合法' }
        }
        const parentRel = dirname(srcCheck.relPath || '') === '.' ? '' : `${dirname(srcCheck.relPath || '')}/`
        const dstCheck = resolveInsideLocalRoot(rootDir, `${parentRel}${cleanNew}`, { allowRoot: false })
        if (!dstCheck.ok || !dstCheck.targetPath) {
          return { ok: false, error: dstCheck.error || '目标名称校验失败' }
        }
        if (existsSync(dstCheck.targetPath)) {
          return { ok: false, error: `目标「${cleanNew}」已存在，未覆盖` }
        }
        renameSync(srcCheck.targetPath, dstCheck.targetPath)
        return { ok: true, message: `已重命名为「${dstCheck.relPath}」。` }
      }
      const dstDirCheck = resolveInsideLocalRoot(rootDir, destRelDir || '', { allowRoot: true })
      if (!dstDirCheck.ok || !dstDirCheck.targetPath) {
        return { ok: false, error: dstDirCheck.error || '目标子目录校验失败' }
      }
      mkdirSync(dstDirCheck.targetPath, { recursive: true })
      const finalTarget = join(dstDirCheck.targetPath, basename(srcCheck.targetPath))
      if (existsSync(finalTarget)) {
        return { ok: false, error: '目标目录下已存在同名文件或文件夹，未覆盖' }
      }
      renameSync(srcCheck.targetPath, finalTarget)
      return {
        ok: true,
        message: `已移动至「${dstDirCheck.relPath || '下载根目录'}/${basename(srcCheck.targetPath)}」。`
      }
    },
    openLocalPath: async ({ relPath, revealInFolder = true }) => {
      const rootDir = resolveConfiguredLocalRoot()
      if (!relPath && !existsSync(rootDir)) {
        mkdirSync(rootDir, { recursive: true })
      }
      const check = resolveInsideLocalRoot(rootDir, relPath || '', { allowRoot: true, mustExist: true })
      if (!check.ok || !check.targetPath) {
        return { ok: false, error: check.error }
      }
      if (isDangerousExecutablePath(check.targetPath)) {
        return { ok: false, error: '安全拦截：出于系统安全考虑，禁止直接打开可执行程序与脚本文件' }
      }
      try {
        const st = statSync(check.targetPath)
        if (!st.isDirectory() && revealInFolder) {
          shell.showItemInFolder(check.targetPath)
          return { ok: true, resolvedPath: check.targetPath }
        }
        const err = await shell.openPath(check.targetPath)
        if (err) return { ok: false, error: err }
        return { ok: true, resolvedPath: check.targetPath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    openCloudWeb: async ({ path: remotePath }) => {
      const segs = (remotePath || '').split('/').filter(Boolean)
      return openCloudInBrowser(segs)
    },
    fetchJiaowuSchedule: async ({ xnm, xqm }) => {
      const res = await fetchJiaowuSchedule(getCanvasSession(), xnm, xqm)
      return {
        ok: res.ok,
        termTitle: res.termTitle,
        courses: (res.courses || []).map(c => ({
          kcmc: c.kcmc,
          teacher: c.xm,
          location: c.cdmc,
          weeks: c.zcd,
          dayOfWeek: Number(c.xqj) || undefined,
          periodRange: c.jc,
          kch: c.kch
        })),
        error: res.error
      }
    },
    getCanvasAssignmentDetail: async ({ courseId, assignmentId, query }) => {
      const numId = Number(courseId)
      if (!Number.isFinite(numId) || numId <= 0) {
        return { ok: false, assignments: [], error: '无效的 Canvas 课程 ID' }
      }
      const list = await fetchCourseAssignments(getCanvasSession(), numId)
      const q = (query || '').trim().toLowerCase()
      const filtered = list.filter(a => {
        if (assignmentId && String(a.id) !== String(assignmentId)) return false
        if (q && !`${a.name} ${a.descriptionHtml || ''}`.toLowerCase().includes(q)) return false
        return true
      })
      const stripHtml = (html?: string): string =>
        (html || '')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      return {
        ok: true,
        assignments: filtered.map(a => ({
          id: a.id,
          name: a.name,
          dueAt: a.dueAt || undefined,
          pointsPossible: a.pointsPossible ?? undefined,
          submitted: a.hasSubmission,
          score: a.submissionScore ?? null,
          descriptionText: stripHtml(a.descriptionHtml).slice(0, 1200),
          htmlUrl: a.htmlUrl
        }))
      }
    },
    manageResourceSubscription: async opts => {
      try {
        if (opts.action === 'remove') {
          removeBackupSubscription(opts.id || '')
          return { ok: true, message: `已移除资料库订阅 ${opts.id}。` }
        }
        if (opts.action === 'check' || opts.action === 'fill') {
          const res = await checkBackupSubscription(opts.id || '', opts.action === 'fill')
          return res.ok
            ? {
                ok: true,
                count: res.count,
                message:
                  opts.action === 'fill'
                    ? `已完成补全扫描，提交了 ${res.count ?? 0} 个缺失任务。`
                    : `已完成资料库更新检查${typeof res.count === 'number' && res.count > 0 ? `（新增提交 ${res.count} 项）` : ''}。`
              }
            : { ok: false, error: res.error || '检查订阅失败' }
        }
        const snap = getCopilotAppSnapshot()
        const src = opts.source!
        const cid = opts.courseId!
        await saveBackupSubscription({
          id: opts.id,
          course: {
            key: `${src}:${cid}`,
            id: cid,
            name: opts.courseName || cid,
            source: src,
            term: opts.term
          },
          selection: {
            files: src === 'audited' ? false : opts.files !== false,
            videos: src === 'audited' ? true : Boolean(opts.videos),
            perspective: opts.perspective || 'all'
          },
          options: {
            mode: snap.downloadMode || 'local',
            localDestRoot: resolveConfiguredLocalRoot(),
            cloudDestRoot: snap.cloudDestRoot || '/SJTU课程备份'
          },
          enabled: opts.enabled !== false,
          autoDownload: Boolean(opts.autoDownload),
          intervalMinutes: Math.max(5, Math.min(10_080, Math.round(opts.intervalMinutes ?? 30)))
        })
        return { ok: true, message: `已保存「${opts.courseName || cid}」资料库自动订阅。` }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    summarizeLectureNote: async opts => {
      const snap = getCopilotAppSnapshot()
      const res = await runAiSummaryPipeline(
        {
          provider: activeAiRuntime?.provider || snap.aiProviderPreset || 'qoder',
          endpointUrl: activeAiRuntime?.endpointUrl,
          model: activeAiRuntime?.model || snap.aiModel || undefined,
          courseName: opts.courseName,
          lectureTitle: opts.lectureTitle,
          canvasCourseId: opts.platform === 'canvas' ? opts.courseId : undefined,
          videoCourseId: opts.videoCourseId,
          ivsVideoId: opts.ivsVideoId ? String(opts.ivsVideoId) : undefined,
          auditedResourceId: opts.platform === 'audited' ? Number(opts.courseId) || undefined : undefined,
          auditedRefId: opts.auditedRefId,
          auditedVideoId: opts.auditedVideoId,
          summaryStyle: opts.style
        },
        { sendStream: () => undefined }
      )
      if (!res.ok || !res.markdown) {
        return { ok: false, error: res.error || '生成课程总结笔记失败' }
      }
      if (opts.saveToFile === false) {
        return { ok: true, markdown: res.markdown }
      }
      const saved = await persistLectureSummaryResult({
        markdown: res.markdown,
        courseName: opts.courseName,
        term: opts.term,
        lectureTitle: opts.lectureTitle,
        auditedRefId: opts.auditedRefId,
        destRoot: resolveConfiguredLocalRoot(),
        cloudUserToken: getCachedUserToken() || undefined,
        cloudDestRoot: snap.cloudDestRoot || '/SJTU课程备份',
        downloadMode: opts.saveMode || snap.downloadMode || 'local'
      })
      return {
        ok: true,
        filePath: saved.filePath,
        cloudPath: saved.cloudPath,
        markdown: res.markdown
      }
    },
    exportScheduleOrJournal: async opts => {
      const win = getMainWindow()
      const snapshot = getPlannerStore().getSnapshot()
      if (opts.target === 'journal') {
        const format = opts.format === 'zip' ? 'zip' : 'md'
        const isDay = Boolean(opts.startDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.startDate) && opts.startDate === opts.endDate)
        const isMonth = !isDay && Boolean(opts.startDate && /^\d{4}-\d{2}/.test(opts.startDate))
        const built = buildJournalExportPayload(snapshot, {
          format,
          scope: isDay ? 'day' : isMonth ? 'month' : 'all',
          ...(isDay ? { dateKey: opts.startDate } : {}),
          ...(isMonth ? { yearMonth: opts.startDate!.slice(0, 7) } : {}),
          includeCoursesAndTodos: opts.includePersonalTodos !== false
        })
        if (built.count === 0) {
          return { ok: false, error: '当前所选日期范围内暂无可导出的每日日记' }
        }
        const filters =
          format === 'zip'
            ? [{ name: 'ZIP 手账归档包 (*.zip)', extensions: ['zip'] }]
            : [{ name: 'Markdown 文档 (*.md)', extensions: ['md'] }]
        const dialogOpts: Electron.SaveDialogOptions = {
          title: '导出学习手账与每日日记',
          defaultPath: join(resolveConfiguredLocalRoot(), built.defaultFileName),
          filters: [...filters, { name: '所有文件 (*.*)', extensions: ['*'] }]
        }
        const res = win ? await dialog.showSaveDialog(win, dialogOpts) : await dialog.showSaveDialog(dialogOpts)
        if (res.canceled || !res.filePath) return { ok: false, error: '用户取消了保存对话框' }
        if (typeof built.content === 'string') {
          writeFileSync(res.filePath, built.content, 'utf-8')
        } else {
          writeFileSync(res.filePath, built.content)
        }
        return { ok: true, filePath: res.filePath, count: built.count }
      }

      const appSnap = getCopilotAppSnapshot()
      let events: ScheduleEvent[] = (appSnap.scheduleEvents || []).map(ev => ({
        id: ev.id,
        title: ev.title,
        type: ev.type,
        startTime: ev.startTime,
        endTime: ev.endTime,
        location: ev.location,
        courseName: ev.courseName,
        teacher: ev.teacher,
        submissionStatus: ev.submissionStatus
      }))
      if (events.length === 0) {
        const fetched = await fetchAllScheduleEvents(getCanvasSession()).catch(() => null)
        if (fetched?.ok && Array.isArray(fetched.events)) events = fetched.events
      }
      const todayStr = new Date().toISOString().slice(0, 10)
      const dialogOpts: Electron.SaveDialogOptions = {
        title: '导出标准日历文件 (.ics)',
        defaultPath: join(resolveConfiguredLocalRoot(), `SJTU-课表与日程-${todayStr}.ics`),
        filters: [
          { name: 'iCalendar 日历文件 (*.ics)', extensions: ['ics'] },
          { name: '所有文件 (*.*)', extensions: ['*'] }
        ]
      }
      const res = win ? await dialog.showSaveDialog(win, dialogOpts) : await dialog.showSaveDialog(dialogOpts)
      if (res.canceled || !res.filePath) return { ok: false, error: '用户取消了保存对话框' }
      const icsOptions: IcsExportOptions = {
        includeCourses: opts.includeCourses !== false,
        includeActivities: opts.includeActivities !== false,
        includeDdl: opts.includeAssignments !== false,
        includeExams: opts.includeAssignments !== false,
        includePersonalTodos: opts.includePersonalTodos !== false,
        includeJournalSummary: opts.includeJournalSummary === true,
        alarmMinutesBefore: 20,
        alarmDdlHoursBefore: 24,
        personalTodos: snapshot.manualTodos || [],
        journals: snapshot.journals || {}
      }
      const { content: icsText, count } = generateIcsWithStats(events, icsOptions)
      writeFileSync(res.filePath, icsText, 'utf-8')
      return { ok: true, filePath: res.filePath, count }
    },
    syncPlannerToCloud: async () => {
      const snap = getCopilotAppSnapshot()
      const res = await syncPlannerWithCloud({ cloudDestRoot: snap.cloudDestRoot })
      if (res.ok && res.snapshot) {
        broadcastPlannerChanged(res.snapshot)
      }
      return {
        ok: res.ok,
        uploadedFiles: res.uploadedFiles,
        message: res.ok ? `已将个人待办与每日日记同步备份至交大云盘（${res.uploadedFiles} 项）。` : undefined,
        error: res.error
      }
    },
    checkAppUpdate: async opts => {
      const res = await checkForUpdates({ force: opts?.force !== false })
      return {
        ok: !res.error,
        hasUpdate: res.hasUpdate,
        latestVersion: res.latestVersion ?? undefined,
        currentVersion: res.currentVersion,
        notes: res.releaseNotes ?? undefined,
        error: res.error
      }
    },
    updateAppPreferences: async patch => {
      if (patch.theme) {
        applyWindowThemeOverlay(patch.theme)
      }
      if (patch.localDestRoot) {
        mkdirSync(patch.localDestRoot, { recursive: true })
      }
      if (typeof patch.concurrency === 'number') {
        setConcurrency(Math.max(1, Math.min(16, Math.round(patch.concurrency))))
        scheduleNext()
        cloudScheduleNext()
      }
      if (typeof patch.maxDownloadSpeedKBps === 'number') {
        globalSpeedLimiter.setLimitKBps(Math.max(0, Math.round(patch.maxDownloadSpeedKBps)))
      }
      return { ok: true, applied: patch }
    }
  })

  // 将只读桥接注册给本机 MCP 服务器（MCP 处理器内部硬性限制仅调用 L0_READ 工具）
  registerMcpToolRuntimeDeps(buildAppToolRuntimeDeps())

  ipcMain.handle(
    'ai:copilot-sync-context',
    async (event, snapshot: Partial<AiCopilotAppSnapshot>): Promise<{ ok: boolean }> => {
      if (!validateIpcSender(event)) return { ok: false }
      if (snapshot && typeof snapshot === 'object') {
        updateCopilotAppSnapshot(snapshot)
      }
      return { ok: true }
    }
  )

  ipcMain.handle('ai:copilot-list-sessions', async (event): Promise<AiCopilotSessionMeta[]> => {
    if (!validateIpcSender(event)) return []
    return getCopilotSessionStore().listSessions()
  })

  ipcMain.handle(
    'ai:copilot-load-session',
    async (event, sessionId: string): Promise<AiCopilotSession | null> => {
      if (!validateIpcSender(event)) return null
      return getCopilotSessionStore().getSession(sessionId)
    }
  )

  ipcMain.handle('ai:copilot-create-session', async (event): Promise<AiCopilotSession | null> => {
    if (!validateIpcSender(event)) return null
    return getCopilotSessionStore().createSession()
  })

  ipcMain.handle(
    'ai:copilot-delete-session',
    async (event, sessionId: string): Promise<{ ok: boolean }> => {
      if (!validateIpcSender(event)) return { ok: false }
      await getCopilotSessionStore().deleteSession(sessionId)
      return { ok: true }
    }
  )

  ipcMain.handle(
    'ai:copilot-rollback',
    async (
      event,
      payload: { sessionId: string; messageId: string }
    ): Promise<{ ok: boolean; session?: AiCopilotSession; restoredPrompt?: string; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      if (!payload?.sessionId?.trim() || !payload?.messageId?.trim()) {
        return { ok: false, error: '参数不完整' }
      }
      return getCopilotSessionStore().rollbackToMessage(payload.sessionId, payload.messageId)
    }
  )

  /** 仅撤回由本次 Copilot 审批入队且尚未完成的下载任务（严格校验 copilot_ 前缀，绝不删除已落盘文件） */
  ipcMain.handle(
    'ai:copilot-rollback-tasks',
    async (
      event,
      payload: { sessionId?: string; approvalId?: string; taskIds: string[] }
    ): Promise<{
      ok: boolean
      canceledCount: number
      skippedDoneCount: number
      session?: AiCopilotSession | null
      error?: string
    }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, canceledCount: 0, skippedDoneCount: 0, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      const rawIds = Array.isArray(payload?.taskIds) ? payload.taskIds : []
      // 硬安全边界：只允许撤回带 copilot_ 前缀的 AI 入队任务，绝不干扰用户手动发起的其他任务
      const safeIds = rawIds
        .filter((id): id is string => typeof id === 'string' && id.startsWith('copilot_'))
        .slice(0, 30)

      const snapshotMap = new Map(getDownloadSnapshot().map(p => [p.taskId, p]))
      let canceledCount = 0
      let skippedDoneCount = 0
      for (const id of safeIds) {
        const snap = snapshotMap.get(id)
        if (snap && (snap.state === 'done' || snap.state === 'skipped')) {
          skippedDoneCount += 1
          continue
        }
        cancelTask(id)
        cloudCancelTask(id)
        canceledCount += 1
      }

      let updatedSession: AiCopilotSession | null = null
      if (payload?.sessionId && payload?.approvalId) {
        updatedSession = await getCopilotSessionStore().markApprovalRolledBack(
          payload.sessionId,
          payload.approvalId
        )
      }
      return { ok: true, canceledCount, skippedDoneCount, session: updatedSession }
    }
  )

  ipcMain.handle(
    'ai:copilot-resolve-approval',
    async (
      event,
      payload: { approvalId: string; approved: boolean; overrides?: { localDestDir?: string } }
    ): Promise<{ ok: boolean }> => {
      if (!validateIpcSender(event)) return { ok: false }
      const ok = globalApprovalGate.resolveApproval(
        String(payload?.approvalId || ''),
        Boolean(payload?.approved),
        payload?.overrides
      )
      return { ok }
    }
  )

  ipcMain.handle(
    'ai:copilot-resolve-question',
    async (
      event,
      payload: { questionId: string; answer: string | null }
    ): Promise<{ ok: boolean }> => {
      if (!validateIpcSender(event)) return { ok: false }
      const ok = globalQuestionGate.resolveQuestion(
        String(payload?.questionId || ''),
        typeof payload?.answer === 'string' ? payload.answer : null
      )
      return { ok }
    }
  )

  ipcMain.handle(
    'ai:copilot-compact-session',
    async (
      event,
      payload: {
        sessionId: string
        provider?: AiProviderPreset
        endpointUrl?: string
        model?: string
      }
    ): Promise<{ ok: boolean; session?: AiCopilotSession; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      const store = getCopilotSessionStore()
      const session = await store.getSession(String(payload?.sessionId || ''))
      if (!session) return { ok: false, error: '未找到指定会话' }

      let resolvedEndpoint = payload.endpointUrl || ''
      let resolvedKey = ''
      let resolvedModel = (payload.model || '').trim()

      if (payload.provider === 'qoder') {
        const conn = await resolveQoderRuntimeConnection()
        if (!conn.ok || !conn.endpointUrl) {
          return { ok: false, error: conn.error || '交大 AI 服务未就绪' }
        }
        resolvedEndpoint = conn.endpointUrl
        resolvedKey = conn.apiKey || ''
        if (!resolvedModel) {
          const live = await fetchQoderModels()
          resolvedModel = pickPreferredLiveModel(live.models)
        }
      } else {
        const check = validateAiEndpointUrl(resolvedEndpoint)
        if (!check.ok) return { ok: false, error: check.error }
        const stored = await getAiApiKeyForEndpoint(resolvedEndpoint)
        if (stored.originMismatch) return { ok: false, error: '接口地址已切换，请重新保存密钥' }
        resolvedKey = stored.apiKey
      }

      if (!resolvedModel) return { ok: false, error: '暂未获取到可用模型' }

      const compacted = await compactCopilotSessionNow({
        endpointUrl: resolvedEndpoint,
        model: resolvedModel,
        apiKey: resolvedKey,
        messages: session.messages,
        existingSummary: session.compactedSummary,
        existingUpToMessageId: session.compactedUpToMessageId
      })
      if (!compacted.ok || !compacted.summary || !compacted.upToMessageId) {
        return { ok: false, error: compacted.error || '记忆整理失败' }
      }

      const activeAfter = selectActiveWindowMessages(session.messages, compacted.upToMessageId)
      const activeContextTokens =
        estimateMessagesTokens(activeAfter) + estimateTextTokens(compacted.summary)
      const saved = await store.saveSession({
        ...session,
        compactedSummary: compacted.summary,
        compactedUpToMessageId: compacted.upToMessageId,
        compactedCount: (session.compactedCount || 0) + 1,
        activeContextTokens,
        updatedAt: Date.now()
      })
      return { ok: true, session: saved }
    }
  )

  ipcMain.handle(
    'ai:copilot-cancel',
    async (event, requestId: string): Promise<{ ok: boolean }> => {
      if (!validateIpcSender(event)) return { ok: false }
      const ctrl = activeAiSummarizeControllers.get(requestId)
      if (ctrl) {
        ctrl.abort()
        activeAiSummarizeControllers.delete(requestId)
      }
      return { ok: true }
    }
  )

  ipcMain.handle(
    'ai:copilot-send',
    async (
      event,
      payload: {
        requestId?: string
        sessionId?: string
        userMessage: string
        provider?: AiProviderPreset
        endpointUrl?: string
        model?: string
        customSystemPrompt?: string
      }
    ): Promise<{ ok: boolean; session?: AiCopilotSession; message?: AiCopilotMessage; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      const userText = (payload.userMessage || '').trim()
      if (!userText) return { ok: false, error: '请输入对话内容' }

      const store = getCopilotSessionStore()
      let session = payload.sessionId ? await store.getSession(payload.sessionId) : null
      if (!session) {
        session = await store.createSession()
      }

      const reqId = (payload.requestId || `cp_${Date.now()}`).trim()
      const sendCopilotStream = (ev: Omit<AiCopilotStreamEvent, 'requestId' | 'sessionId'>): void => {
        try {
          if (!event.sender.isDestroyed()) {
            event.sender.send('ai:copilot-stream', { requestId: reqId, sessionId: session!.id, ...ev })
          }
        } catch {
          /* ignore */
        }
      }

      activeAiSummarizeControllers.get(reqId)?.abort()
      const controller = new AbortController()
      activeAiSummarizeControllers.set(reqId, controller)

      try {
        let resolvedEndpoint = payload.endpointUrl || ''
        let resolvedKey = ''
        let resolvedModel = (payload.model || '').trim()

        if (payload.provider === 'qoder') {
          const conn = await resolveQoderRuntimeConnection()
          if (!conn.ok || !conn.endpointUrl) {
            const errMsg = conn.error || '尚未开启交大 AI 服务，请前往「设置 → AI 服务」完成授权'
            sendCopilotStream({ type: 'error', error: errMsg })
            return { ok: false, error: errMsg }
          }
          resolvedEndpoint = conn.endpointUrl
          resolvedKey = conn.apiKey || ''
          if (!resolvedModel) {
            const live = await fetchQoderModels()
            resolvedModel = pickPreferredLiveModel(live.models)
          }
          if (!resolvedModel) {
            const errMsg = '暂未获取到可用模型，请前往「设置 → AI 服务」刷新模型列表'
            sendCopilotStream({ type: 'error', error: errMsg })
            return { ok: false, error: errMsg }
          }
        } else {
          if (!resolvedEndpoint.trim()) {
            const errMsg = '尚未配置 AI 接口，请前往「设置 → AI 服务」完成配置'
            sendCopilotStream({ type: 'error', error: errMsg })
            return { ok: false, error: errMsg }
          }
          const endpointCheck = validateAiEndpointUrl(resolvedEndpoint)
          if (!endpointCheck.ok) {
            sendCopilotStream({ type: 'error', error: endpointCheck.error })
            return { ok: false, error: endpointCheck.error }
          }
          const stored = await getAiApiKeyForEndpoint(resolvedEndpoint)
          if (stored.originMismatch) {
            const errMsg = '接口地址已切换，请重新保存新地址对应的调用密钥'
            sendCopilotStream({ type: 'error', error: errMsg })
            return { ok: false, error: errMsg }
          }
          resolvedKey = stored.apiKey
        }

        const userMsg: AiCopilotMessage = {
          id: `cu_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          role: 'user',
          content: userText,
          createdAt: Date.now()
        }

        const turnRes = await runCopilotAgentTurn({
          endpointUrl: resolvedEndpoint,
          model: resolvedModel,
          apiKey: resolvedKey,
          deps: buildAppToolRuntimeDeps({
            provider: payload.provider,
            endpointUrl: resolvedEndpoint,
            model: resolvedModel
          }),
          approvalGate: globalApprovalGate,
          questionGate: globalQuestionGate,
          history: session.messages,
          userMessage: userText,
          compactedSummary: session.compactedSummary,
          compactedUpToMessageId: session.compactedUpToMessageId,
          customSystemPrompt: payload.customSystemPrompt,
          signal: controller.signal,
          onStatus: status => sendCopilotStream({ type: 'status', status }),
          onThinking: thinking => sendCopilotStream({ type: 'thinking', thinking }),
          onToolTrace: tool => sendCopilotStream({ type: 'tool', tool }),
          onApprovalRequired: approval => sendCopilotStream({ type: 'approval_required', approval }),
          onApprovalResolved: approval => sendCopilotStream({ type: 'approval_resolved', approval }),
          onQuestionRequired: question => sendCopilotStream({ type: 'question_required', question }),
          onQuestionResolved: question => sendCopilotStream({ type: 'question_resolved', question }),
          onNavigate: jumpTarget => sendCopilotStream({ type: 'navigate', jumpTarget }),
          onFeedbackPrefill: feedbackPrefill => sendCopilotStream({ type: 'feedback_prefill', feedbackPrefill }),
          onPreferencesUpdated: preferencesPatch =>
            sendCopilotStream({ type: 'preferences_updated', preferencesPatch }),
          onRefreshTriggered: refreshTarget => sendCopilotStream({ type: 'refresh_triggered', refreshTarget }),
          onDelta: delta => sendCopilotStream({ type: 'delta', delta }),
          onCompacted: (summary, upToMessageId) => {
            sendCopilotStream({
              type: 'compacted',
              session: {
                ...session!,
                compactedSummary: summary,
                compactedUpToMessageId: upToMessageId,
                compactedCount: (session!.compactedCount || 0) + 1
              }
            })
          }
        })

        if (turnRes.usage.totalTokens > 0) {
          void getAiUsageLedger()
            .recordUsage({
              source: 'copilot',
              model: resolvedModel,
              promptTokens: turnRes.usage.promptTokens,
              completionTokens: turnRes.usage.completionTokens,
              totalTokens: turnRes.usage.totalTokens,
              estimated: turnRes.usage.estimated,
              toolCalls: turnRes.toolTraces.length,
              sessionId: session.id
            })
            .catch(() => undefined)
        }

        if (!turnRes.ok || !turnRes.content) {
          sendCopilotStream({ type: 'error', error: turnRes.error || 'AI 助手响应失败' })
          return { ok: false, error: turnRes.error || 'AI 助手响应失败' }
        }

        const assistantMsg: AiCopilotMessage = {
          id: `ca_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          role: 'assistant',
          content: turnRes.content,
          ...(turnRes.thinking ? { thinking: turnRes.thinking } : {}),
          ...(turnRes.thinkingSec ? { thinkingSec: turnRes.thinkingSec } : {}),
          ...(turnRes.elapsedSec ? { elapsedSec: turnRes.elapsedSec } : {}),
          ...(turnRes.toolTraces.length > 0 ? { toolTraces: turnRes.toolTraces } : {}),
          ...(turnRes.approvals.length > 0 ? { approvals: turnRes.approvals } : {}),
          ...(turnRes.questions.length > 0 ? { questions: turnRes.questions } : {}),
          ...(turnRes.usage.totalTokens > 0 ? { usage: turnRes.usage } : {}),
          model: resolvedModel,
          createdAt: Date.now()
        }

        const nextMessages = [...session.messages, userMsg, assistantMsg]
        const nextCompactedSummary = turnRes.compactedSummary ?? session.compactedSummary
        const nextCompactedUpToId = turnRes.compactedUpToMessageId ?? session.compactedUpToMessageId
        const activeAfter = selectActiveWindowMessages(nextMessages, nextCompactedUpToId)
        const activeContextTokens =
          estimateMessagesTokens(activeAfter) + estimateTextTokens(nextCompactedSummary || '')

        const saved = await store.saveSession({
          ...session,
          messages: nextMessages,
          compactedSummary: nextCompactedSummary,
          compactedUpToMessageId: nextCompactedUpToId,
          compactedCount: (session.compactedCount || 0) + (turnRes.compactedJustNow ? 1 : 0),
          totalTokens: (session.totalTokens || 0) + (turnRes.usage.totalTokens || 0),
          cachedTokens: (session.cachedTokens || 0) + (turnRes.usage.cachedTokens || 0),
          activeContextTokens,
          updatedAt: Date.now()
        })

        sendCopilotStream({ type: 'done', message: assistantMsg, session: saved, usage: turnRes.usage })
        return { ok: true, session: saved, message: assistantMsg }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        sendCopilotStream({ type: 'error', error: errMsg })
        return { ok: false, error: errMsg }
      } finally {
        if (activeAiSummarizeControllers.get(reqId) === controller) {
          activeAiSummarizeControllers.delete(reqId)
        }
      }
    }
  )

  ipcMain.handle('ai:usage-summary', async (event): Promise<AiUsageSummary | null> => {
    if (!validateIpcSender(event)) return null
    return getAiUsageLedger().getSummary()
  })

  ipcMain.handle('ai:usage-clear', async (event): Promise<{ ok: boolean }> => {
    if (!validateIpcSender(event)) return { ok: false }
    await getAiUsageLedger().clearAll()
    return { ok: true }
  })

  // ─── 运行诊断日志与反馈建议通道 ───
  ipcMain.handle(
    'app:report-renderer-log',
    async (
      event,
      payload: { level?: AppLogLevel; scope?: string; message: string }
    ): Promise<{ ok: boolean }> => {
      if (!validateIpcSender(event)) return { ok: false }
      const msg = String(payload?.message || '').trim()
      if (!msg) return { ok: false }
      const level: AppLogLevel =
        payload?.level === 'error' || payload?.level === 'warn' ? payload.level : 'info'
      const scope = String(payload?.scope || 'renderer').slice(0, 24)
      // installGlobalLogger() 已拦截 console.* 并自动脱敏写入内存环与滚动日志文件，此处仅调用一次避免重复记录
      if (level === 'error') console.error(`[${scope}] ${msg}`)
      else if (level === 'warn') console.warn(`[${scope}] ${msg}`)
      else console.log(`[${scope}] ${msg}`)
      return { ok: true }
    }
  )

  ipcMain.handle(
    'app:get-sanitized-logs',
    async (
      event,
      limit = 200
    ): Promise<{ ok: boolean; logsText: string; hasDirectEndpoint: boolean; logsDir: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, logsText: '', hasDirectEndpoint: false, logsDir: '' }
      }
      return {
        ok: true,
        logsText: formatSanitizedLogsText(Number(limit) || 200),
        hasDirectEndpoint: Boolean(resolveFeedbackEndpoint()),
        logsDir: getAppLogsDirectory()
      }
    }
  )

  ipcMain.handle(
    'app:open-logs-dir',
    async (event): Promise<{ ok: boolean; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      const logsDir = getAppLogsDirectory()
      if (!isAbsolute(logsDir)) {
        return { ok: false, error: '日志目录路径无效' }
      }
      try {
        mkdirSync(logsDir, { recursive: true })
        const errMsg = await shell.openPath(logsDir)
        return errMsg ? { ok: false, error: errMsg } : { ok: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : '无法打开日志目录' }
      }
    }
  )

  ipcMain.handle(
    'app:submit-feedback',
    async (event, payload: FeedbackSubmitPayload): Promise<FeedbackSubmitResult> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      return submitFeedbackReport(payload)
    }
  )

  ipcMain.handle(
    'app:export-feedback-report',
    async (
      event,
      payload: FeedbackSubmitPayload
    ): Promise<{ ok: boolean; filePath?: string; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      const md = buildFeedbackDiagnosticMarkdown(payload)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const defaultPath = join(getDefaultLocalDownloadsDir(), `SJTU下载器诊断报告-${stamp}.md`)
      const win = getMainWindow()
      const opts = {
        title: '导出脱敏诊断报告',
        defaultPath,
        filters: [{ name: 'Markdown 诊断报告', extensions: ['md'] }]
      }
      const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      if (res.canceled || !res.filePath) {
        return { ok: false, error: '已取消导出' }
      }
      mkdirSync(dirname(res.filePath), { recursive: true })
      writeFileSync(res.filePath, md, 'utf-8')
      return { ok: true, filePath: res.filePath }
    }
  )

  ipcMain.handle(
    'app:open-feedback-issue',
    async (
      event,
      payload: FeedbackSubmitPayload
    ): Promise<{ ok: boolean; reportMarkdown?: string; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      const reportMarkdown = buildFeedbackDiagnosticMarkdown(payload)
      const issueUrl = buildGithubFeedbackIssueUrl(payload)
      if (!isSafeExternalUrl(issueUrl)) {
        return { ok: false, error: '反馈链接校验失败' }
      }
      await shell.openExternal(issueUrl)
      return { ok: true, reportMarkdown }
    }
  )
}
