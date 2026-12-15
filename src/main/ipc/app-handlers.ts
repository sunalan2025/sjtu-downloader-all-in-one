import {
  app,
  dialog,
  ipcMain,
  nativeImage,
  Notification,
  shell
} from 'electron'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, normalize } from 'node:path'
import { request as httpsRequest } from 'node:https'
import { getDefaultLocalDownloadsDir, normalizeComparePath } from '../utils/paths'
import { registerPlayableMediaPath, toMediaProtocolUrl } from '../utils/media-protocol'
import type {
  AiProviderPreset,
  QoderAuthorizeResult,
  QoderQuotaSnapshot,
  QoderServiceStatus,
  UpdateCheckResult,
  PrivateWorkerTunnelConfig,
  PrivateWorkerTaskPayload
} from '../../shared/types'
import { cancelAll } from '../download-engine/local'
import { cloudCancelAll } from '../download-engine/cloud'
import { cancelAllWorkerTasks } from '../download-engine/worker-dispatch'
import { hasOngoingTasks } from '../download-engine/shared'
import { cleanupStaleDownloads } from '../cleanup'
import { checkpointBackupBeforeQuit, getBackupCatalog } from '../backup/runtime'
import {
  matchAsset,
  downloadUpdate,
  cancelUpdate,
  installUpdate,
  setUpdateEmitter
} from '../updater'
import { isSafeExternalUrl, isNewerVersion } from '../../shared/utils'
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
import { summarizeLectureWithAi, testAiConnection, validateAiEndpointUrl } from '../ai/summarizer'
import { authorizeQoderWithJaccount } from '../ai/qoder-auth'
import {
  clearQoderAuthData,
  fetchQoderModels,
  fetchQoderQuota,
  getQoderServiceStatus,
  pickPreferredLiveModel,
  resolveQoderRuntimeConnection,
  rotateQoderLocalApiKey,
  setQoderServiceEnabled
} from '../ai/qoder-service'
import { fetchVsjtuPptSliceList } from '../canvas/ppt-download'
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

// ─── 新版本检查配置 ───
const UPDATE_REPO = 'sunalan2025/sjtu-downloader-all-in-one'
const UPDATE_CHECK_TTL = 60 * 60 * 1000 // 1h 节流，避免触发 GitHub 未认证 60 次/h 限流
let _updateCache: { result: UpdateCheckResult; ts: number } | null = null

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

  // 标题栏按钮颜色跟随主题
  ipcMain.handle('app:set-theme', (_e, theme: 'dark' | 'light') => {
    try {
      const w = getMainWindow()
      if (w && theme === 'light') {
        w.setTitleBarOverlay({ color: '#FFFFFF', symbolColor: '#1D2129', height: 36 })
      } else if (w) {
        w.setTitleBarOverlay({ color: '#121212', symbolColor: '#F5F5F5', height: 36 })
      }
    } catch { /* no titleBarOverlay configured — ignore */ }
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

  // ─── 新版本检查（主进程请求 GitHub，绕开渲染端 CSP 限制） ───
  ipcMain.handle('app:check-update', async (): Promise<UpdateCheckResult> => {
    const current = app.getVersion()
    if (_updateCache && Date.now() - _updateCache.ts < UPDATE_CHECK_TTL) {
      return _updateCache.result
    }
    const fail = (error: string): UpdateCheckResult => ({
      hasUpdate: false, currentVersion: current, latestVersion: null, releaseUrl: null, releaseNotes: null, asset: null, error
    })
    try {
      const json = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const req = httpsRequest(
          {
            method: 'GET',
            hostname: 'api.github.com',
            path: `/repos/${UPDATE_REPO}/releases/latest`,
            headers: {
              'User-Agent': `sjtu-downloader/${current}`,
              Accept: 'application/vnd.github+json'
            },
            timeout: 5000
          },
          resp => {
            if (resp.statusCode !== 200) {
              reject(new Error(`HTTP ${resp.statusCode}`))
              resp.resume()
              return
            }
            let body = ''
            resp.setEncoding('utf8')
            resp.on('data', (chunk: string) => { body += chunk })
            resp.on('end', () => {
              try { resolve(JSON.parse(body) as Record<string, unknown>) }
              catch { reject(new Error('JSON 解析失败')) }
            })
          }
        )
        req.on('error', reject)
        req.on('timeout', () => { req.destroy(new Error('timeout')) })
        req.end()
      })
      const tag = typeof json.tag_name === 'string' ? json.tag_name.replace(/^v/, '') : ''
      if (!tag) {
        const r = fail('响应缺少 tag_name')
        _updateCache = { result: r, ts: Date.now() }
        return r
      }
      const result: UpdateCheckResult = {
        hasUpdate: isNewerVersion(tag, current),
        currentVersion: current,
        latestVersion: tag,
        releaseUrl: typeof json.html_url === 'string' ? json.html_url : `https://github.com/${UPDATE_REPO}/releases/latest`,
        releaseNotes: typeof json.body === 'string' ? json.body.slice(0, 500) : null,
        asset: matchAsset(json.assets)
      }
      _updateCache = { result, ts: Date.now() }
      return result
    } catch (err) {
      const r = fail(err instanceof Error ? err.message : String(err))
      _updateCache = { result: r, ts: Date.now() }
      return r
    }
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
    const ext = extname(normalizedTarget).toLowerCase()
    const DANGEROUS_EXTENSIONS = new Set([
      '.exe', '.bat', '.cmd', '.msi', '.ps1', '.vbs', '.vbe',
      '.js', '.jse', '.wsf', '.wsh', '.scr', '.com', '.pif',
      '.app', '.sh', '.bash', '.bin'
    ])
    if (ext && DANGEROUS_EXTENSIONS.has(ext)) {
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
    const asset = _updateCache?.result.asset
    if (!asset) return { ok: false, error: '当前平台无可用安装包，请前往 GitHub 手动下载' }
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
    'ai:summarize-lecture',
    async (
      event,
      payload: {
        provider?: AiProviderPreset
        endpointUrl?: string
        model?: string
        courseName: string
        lectureTitle: string
        transcriptItems?: Array<{ startTime: number; endTime: number; text: string }>
        auditedRefId?: number
        customNotes?: string
      }
    ): Promise<{ ok: boolean; markdown?: string; error?: string }> => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }

      let resolvedEndpoint = payload.endpointUrl || ''
      let resolvedKey = ''
      let resolvedModel = (payload.model || '').trim()

      if (payload.provider === 'qoder') {
        const conn = await resolveQoderRuntimeConnection()
        if (!conn.ok || !conn.endpointUrl) {
          return {
            ok: false,
            error:
              conn.error ||
              '尚未开启交大 AI 服务，请前往「设置 → AI 服务」完成授权或配置自定义接口'
          }
        }
        resolvedEndpoint = conn.endpointUrl
        resolvedKey = conn.apiKey || ''
        if (!resolvedModel) {
          const live = await fetchQoderModels()
          resolvedModel = pickPreferredLiveModel(live.models)
        }
        if (!resolvedModel) {
          return { ok: false, error: '暂未获取到可用模型，请前往「设置 → AI 服务」刷新模型列表' }
        }
      } else {
        if (!resolvedEndpoint.trim()) {
          return {
            ok: false,
            error: '尚未配置 AI 接口，请前往「设置 → AI 服务」授权交大 Qoder 或填写自定义接口'
          }
        }
        const endpointCheck = validateAiEndpointUrl(resolvedEndpoint)
        if (!endpointCheck.ok) {
          return { ok: false, error: endpointCheck.error }
        }
        const stored = await getAiApiKeyForEndpoint(resolvedEndpoint)
        if (stored.originMismatch) {
          return { ok: false, error: '接口地址已切换，请重新输入并保存新地址对应的调用密钥' }
        }
        resolvedKey = stored.apiKey
      }

      let pptImageUrls: string[] = []
      if (payload.auditedRefId && (!payload.transcriptItems || payload.transcriptItems.length === 0)) {
        try {
          const slices = await fetchVsjtuPptSliceList(payload.auditedRefId)
          pptImageUrls = slices.map(s => s.pptImgUrl).filter(Boolean)
        } catch {
          pptImageUrls = []
        }
      }
      return summarizeLectureWithAi({
        endpointUrl: resolvedEndpoint,
        model: resolvedModel,
        apiKey: resolvedKey,
        courseName: payload.courseName,
        lectureTitle: payload.lectureTitle,
        transcriptItems: payload.transcriptItems,
        pptImageUrls,
        customNotes: payload.customNotes
      })
    }
  )
}
