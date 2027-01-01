/**
 * 校内私有中转服务下载调度管线 (Worker Dispatch Pipeline)
 *
 * 核心职责：
 * 1. 判定是否满足委托中转代传分流条件（isWorkerDelegated）；
 * 2. 懒解析 Canvas / 直链下载地址至直连 S3 预签名 URL（避免第三方节点缺少 Cookie 鉴权失败）；
 * 3. 批量派发任务至私有中转机，并在主进程通过长轮询推送 download:progress 状态机（实现本地 0 流量消耗）；
 * 4. 支持中转任务的取消协同。
 */

import type { DownloadMode, DownloadTaskSpec, PrivateWorkerConfig, DownloadState, PrivateWorkerTaskPayload } from '../../shared/types'
import { registerTaskMeta, emitProgress, getTaskSnapshot } from './progress'
import { effectiveCourseName, resolveDirectUrl, activeWorkerIds } from './shared'
import { isAllowedSjtuUrl } from './domain-guard'
import { DEFAULT_NAMING_TEMPLATE, formatPathFromTemplate, resolveSpecArchiveVars } from '../../shared/utils'
import { sjtuSession } from '../session'
import { CANVAS_BASE_URL } from '../../shared/types'
import { sessionRequest } from '../canvas/safe-fetch'
import {
  isWorkerDelegated,
  dispatchPrivateWorkerTask,
  queryPrivateWorkerTask,
  queryPrivateWorkerTasksBatch,
  cancelPrivateWorkerTask
} from '../private-worker'
import type { PrivateWorkerTaskRecord } from '../private-worker'
import { cloudRemotePath } from './cloud'
import { getCachedUserToken } from '../cloudpan'
import { getWorkerAuthToken } from '../credentials'
import { persistDownloadBatch, updateBackupRuntimeSpec } from '../backup/runtime'

export { isWorkerDelegated }

export interface BuildWorkerPayloadParams {
  spec: DownloadTaskSpec
  directUrl: string
  worker: PrivateWorkerConfig
  cachedCloudToken?: string
  conflictStrategy?: 'skip' | 'overwrite'
  cloudDestRoot?: string
  namingTemplate?: string
}

/**
 * 构造下发给 Worker 的任务载荷，严格遵守最小特权原则：
 * 若 Worker 存储模式为 server_local（就地落盘），严禁携带 cloudUserToken
 */
export function buildWorkerPayload(params: BuildWorkerPayloadParams): PrivateWorkerTaskPayload {
  const { spec, directUrl, worker, cachedCloudToken, conflictStrategy, cloudDestRoot, namingTemplate } = params
  const isServerLocal = worker.storageMode === 'server_local'
  const rawSpec = spec as { fileSize?: number; destRelPath?: string; categoryName?: string }
  const course = effectiveCourseName(spec)
  const effectiveTpl = namingTemplate ?? spec.namingTemplate

  const effectiveSpec: DownloadTaskSpec = {
    ...spec,
    cloudDestRoot: cloudDestRoot ?? spec.cloudDestRoot,
    namingTemplate: effectiveTpl
  }
  const resolvedRelPath = typeof effectiveTpl === 'string'
    ? formatPathFromTemplate(effectiveTpl, resolveSpecArchiveVars(effectiveSpec))
    : formatPathFromTemplate(DEFAULT_NAMING_TEMPLATE, resolveSpecArchiveVars(effectiveSpec))
  const targetDestPath = isServerLocal
    ? (rawSpec.destRelPath || resolvedRelPath)
    : cloudRemotePath(effectiveSpec)

  const payload: PrivateWorkerTaskPayload = {
    taskId: spec.taskId,
    url: directUrl,
    fileName: spec.fileName,
    destPath: targetDestPath,
    conflictStrategy,
    storageMode: worker.storageMode || 'cloudpan',
    serverDownloadDir: worker.serverDownloadDir || '~/downloads',
    courseName: course,
    categoryName: spec.category || rawSpec.categoryName || '课件资料',
    fileSize: rawSpec.fileSize || 0
  }

  // 最小特权原则：如果为 server_local 模式，严禁向 Worker 节点发送用户的交大云盘 Token
  if (!isServerLocal) {
    const token = spec.cloudUserToken || cachedCloudToken
    if (token) {
      payload.cloudUserToken = token
    }
  }

  return payload
}

const activeWorkerTrackers = new Map<string, { abort: () => void; workerUrl: string; authToken?: string }>()
const pendingWorkerBatchIds = new Set<string>()
const cancelledWorkerIds = new Set<string>()
const batchPollCache = new Map<string, { expiresAt: number; promise: Promise<Record<string, PrivateWorkerTaskRecord> | null> }>()
const batchUnsupportedUrls = new Set<string>()

/**
 * 查询指定任务当前是否正在由 Worker 代理执行
 */
export function isWorkerTask(taskId: string): boolean {
  return (
    activeWorkerTrackers.has(taskId) ||
    pendingWorkerBatchIds.has(taskId) ||
    (!taskId.endsWith('_cloud') &&
      (activeWorkerTrackers.has(taskId + '_cloud') || pendingWorkerBatchIds.has(taskId + '_cloud')))
  )
}

/**
 * 取消当前正在中转执行的指定任务（覆盖尚在直链解析/排队等待派发中的批次任务）
 */
export function cancelWorkerTask(taskId: string): void {
  const wasPending = pendingWorkerBatchIds.delete(taskId)
  const tracker = activeWorkerTrackers.get(taskId)
  if (wasPending || tracker) {
    cancelledWorkerIds.add(taskId)
    activeWorkerIds.delete(taskId)
    if (cancelledWorkerIds.size > 500) {
      for (const staleId of cancelledWorkerIds) {
        if (!pendingWorkerBatchIds.has(staleId) && !activeWorkerTrackers.has(staleId)) {
          cancelledWorkerIds.delete(staleId)
        }
      }
    }
  }
  if (tracker) {
    tracker.abort()
    activeWorkerTrackers.delete(taskId)
    void cancelPrivateWorkerTask(tracker.workerUrl, taskId, tracker.authToken).catch(() => {})
  }
}

/**
 * 取消所有正在中转执行的任务（供全局取消与应用退出清理调用）
 */
export function cancelAllWorkerTasks(): void {
  const ids = new Set<string>([...activeWorkerTrackers.keys(), ...pendingWorkerBatchIds])
  for (const id of ids) {
    cancelWorkerTask(id)
    emitProgress({ taskId: id, state: 'cancelled', received: 0, total: 0, message: '已取消' })
  }
}

async function fetchWorkerTaskState(
  workerUrl: string,
  taskId: string,
  authToken: string | undefined,
  pollIntervalMs: number
): Promise<PrivateWorkerTaskRecord | undefined> {
  const peerIds: string[] = []
  for (const [id, tr] of activeWorkerTrackers.entries()) {
    if (tr.workerUrl === workerUrl && tr.authToken === authToken) peerIds.push(id)
  }

  // 多任务共节点时走批量查询接口，将 N 次/秒 HTTP 轮询合并为 1 次
  if (peerIds.length > 1 && !batchUnsupportedUrls.has(workerUrl)) {
    const cacheKey = `${workerUrl}::${authToken || ''}`
    const now = Date.now()
    for (const [k, v] of batchPollCache.entries()) {
      if (v.expiresAt <= now) batchPollCache.delete(k)
    }
    let cached = batchPollCache.get(cacheKey)
    if (!cached || cached.expiresAt <= now) {
      const promise = queryPrivateWorkerTasksBatch(workerUrl, peerIds, authToken).then(res => {
        if (res.unsupported) {
          batchUnsupportedUrls.add(workerUrl)
          return null
        }
        return res.ok && res.tasks ? res.tasks : null
      })
      cached = { expiresAt: now + Math.max(80, Math.floor(pollIntervalMs * 0.8)), promise }
      batchPollCache.set(cacheKey, cached)
    }
    const batchMap = await cached.promise
    if (batchMap && batchMap[taskId]) {
      return batchMap[taskId]
    }
  }

  const queryRes = await queryPrivateWorkerTask(workerUrl, taskId, authToken)
  return queryRes.ok ? queryRes.task : undefined
}

export function isCampusCookieGatedUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  try {
    const u = new URL(rawUrl)
    const host = u.hostname.toLowerCase()
    if (host === 'jaccount.sjtu.edu.cn' || host === 'cnmooc.org' || host === 'www.cnmooc.org') {
      return true
    }
    if (host === 'oc.sjtu.edu.cn' && (u.pathname.includes('/files/') || u.pathname.includes('/login'))) {
      return true
    }
    return false
  } catch {
    return false
  }
}

/**
 * 将 Canvas 的 /files/{id}/download 端点重定向解析为 S3 预签名直链
 * 使用 Electron 会话 Cookie 请求 302 头，无下载体传输，耗时 < 50ms。
 * 若解析失败或仍停留在需校内 Cookie 鉴权的域，返回空字符串以避免远端中转机明文报错或失败。
 */
export async function resolveDirectCanvasUrl(rawUrl: string): Promise<string> {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl
  try {
    const u = new URL(rawUrl)
    if (u.hostname === 'oc.sjtu.edu.cn' && u.pathname.includes('/files/')) {
      const session = sjtuSession()
      const cookies = await session.cookies.get({ url: CANVAS_BASE_URL })
      const cookieHeader = cookies.map((c: { name: string; value: string }) => `${c.name}=${c.value}`).join('; ')
      if (!cookieHeader) return ''

      const res = await sessionRequest(
        session,
        rawUrl,
        {
          method: 'HEAD',
          redirect: 'manual',
          headers: {
            Cookie: cookieHeader,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        },
        5000
      )
      const location = res.headers.get('location')
      if (
        location &&
        /^https?:\/\//i.test(location) &&
        isAllowedSjtuUrl(location) &&
        !isCampusCookieGatedUrl(location)
      ) {
        return location
      }
      return ''
    }
    if (isCampusCookieGatedUrl(rawUrl)) {
      return ''
    }
  } catch {
    return ''
  }
  return rawUrl
}

/**
 * 轮询中转工作机上的任务执行状态，同步更新客户端 download:progress
 */
export async function pollWorkerTaskProgress(
  workerUrl: string,
  taskId: string,
  fileName: string,
  course: string,
  fileSize: number,
  isServerLocal: boolean,
  fallbackTargetPath: string,
  authToken?: string,
  pollIntervalMs = 1000,
  maxPollTimeMs = 3600_000
): Promise<void> {
  if (cancelledWorkerIds.has(taskId)) {
    cancelledWorkerIds.delete(taskId)
    return
  }
  let aborted = false
  const abort = (): void => {
    aborted = true
  }
  const tracker = { abort, workerUrl, authToken: authToken?.trim() || undefined }
  activeWorkerTrackers.set(taskId, tracker)
  activeWorkerIds.add(taskId)

  const effectiveAuth = tracker.authToken || (await getWorkerAuthToken()) || undefined
  tracker.authToken = effectiveAuth

  const startTime = Date.now()

  const storageMode: 'server_local' | 'cloudpan' = isServerLocal ? 'server_local' : 'cloudpan'
  const workerMeta = {
    storageMode,
    transferKind: 'worker-relay' as const,
    canPause: false,
    resumeMode: 'remote-reattach' as const
  }

  try {
    while (!aborted && Date.now() - startTime < maxPollTimeMs) {
      await new Promise(r => setTimeout(r, pollIntervalMs))
      if (aborted) break

      const task = await fetchWorkerTaskState(workerUrl, taskId, effectiveAuth, pollIntervalMs)
      if (
        aborted ||
        activeWorkerTrackers.get(taskId) !== tracker ||
        cancelledWorkerIds.has(taskId) ||
        getTaskSnapshot(taskId)?.state === 'cancelled'
      ) {
        break
      }
      if (!task) {
        // 网络抖动，继续轮询重试
        continue
      }

      const resolvedPath = task.targetPath || fallbackTargetPath || fileName
      const totalBytes = task.totalBytes || fileSize || 0
      const receivedBytes = task.receivedBytes || 0

      if (task.status === 'completed') {
        emitProgress({
          taskId,
          state: 'done',
          received: totalBytes || receivedBytes || 1,
          total: totalBytes || receivedBytes || 1,
          fileName,
          courseName: course,
          filePath: isServerLocal ? resolvedPath : undefined,
          cloudPath: !isServerLocal ? resolvedPath : undefined,
          ...workerMeta,
          message: isServerLocal ? '已保存至校内节点磁盘' : '已由校内节点转存至交大云盘'
        })
        return
      }

      if (task.status === 'skipped') {
        emitProgress({
          taskId,
          state: 'skipped',
          received: totalBytes || receivedBytes,
          total: totalBytes || receivedBytes,
          fileName,
          courseName: course,
          filePath: isServerLocal ? resolvedPath : undefined,
          cloudPath: !isServerLocal ? resolvedPath : undefined,
          ...workerMeta,
          message: isServerLocal ? '校内节点已存在同名文件，已跳过' : '云盘已存在同名文件，已跳过'
        })
        return
      }

      if (task.status === 'failed' || task.status === 'error') {
        emitProgress({
          taskId,
          state: 'error',
          received: receivedBytes,
          total: totalBytes,
          fileName,
          courseName: course,
          ...workerMeta,
          message: task.error || '校内节点处理失败'
        })
        return
      }

      if (task.status === 'cancelled') {
        emitProgress({
          taskId,
          state: 'cancelled',
          received: receivedBytes,
          total: totalBytes,
          fileName,
          courseName: course,
          ...workerMeta,
          message: '远端任务已取消'
        })
        return
      }

      // downloading or uploading
      emitProgress({
        taskId,
        state: 'downloading',
        received: receivedBytes,
        total: totalBytes,
        fileName,
        courseName: course,
        ...workerMeta,
        message: isServerLocal ? '校内节点下载中…' : '校内节点转存云盘中…'
      })
    }

    if (aborted) {
      const current = getTaskSnapshot(taskId)
      if (current?.state === 'cancelled') {
        return
      }
      emitProgress({
        taskId,
        state: 'paused',
        received: 0,
        total: fileSize,
        fileName,
        courseName: course,
        ...workerMeta,
        message: '中转任务已停止'
      })
      return
    }

    // 轮询超时
    emitProgress({
      taskId,
      state: 'error',
      received: 0,
      total: fileSize,
      fileName,
      courseName: course,
      ...workerMeta,
      message: '远端节点任务等待超时'
    })
  } finally {
    activeWorkerTrackers.delete(taskId)
    activeWorkerIds.delete(taskId)
    cancelledWorkerIds.delete(taskId)
  }
}

/**
 * 调度并将一批下载任务派发给私有中转机（并发度控制为 2）
 */
export async function dispatchWorkerBatch(
  specs: DownloadTaskSpec[],
  options: {
    mode?: DownloadMode
    privateWorker?: PrivateWorkerConfig
    namingTemplate?: string
    cloudDestRoot?: string
    conflictStrategy?: 'skip' | 'overwrite'
  }
): Promise<{ ok: boolean; error?: string }> {
  const worker = options.privateWorker
  if (!worker || !worker.endpointUrl) {
    return { ok: false, error: '私有中转服务未正确配置' }
  }

  const effectiveWorkerAuth = worker.authToken?.trim() || (await getWorkerAuthToken()) || undefined
  const isServerLocal = worker.storageMode === 'server_local'
  const cachedToken = getCachedUserToken()

  const admissions: DownloadTaskSpec[] = []
  const seenIds = new Set<string>()
  for (const spec of specs) {
    if (
      seenIds.has(spec.taskId) ||
      pendingWorkerBatchIds.has(spec.taskId) ||
      activeWorkerTrackers.has(spec.taskId)
    ) {
      continue
    }
    seenIds.add(spec.taskId)
    admissions.push(spec)
  }
  if (admissions.length === 0) {
    return { ok: true }
  }

  try { persistDownloadBatch(admissions.map(spec => ({ spec, backend: 'worker', options: { ...options, mode: 'cloud' } }))) }
  catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }

  for (const spec of admissions) {
    cancelledWorkerIds.delete(spec.taskId)
    pendingWorkerBatchIds.add(spec.taskId)
    activeWorkerIds.add(spec.taskId)
    const course = effectiveCourseName(spec)
    const rawSpec = spec as { fileSize?: number; destRelPath?: string; categoryName?: string }
    const fileSize = rawSpec.fileSize || 0
    registerTaskMeta(spec.taskId, {
      fileName: spec.fileName,
      courseName: course
    })

    emitProgress({
      taskId: spec.taskId,
      state: 'pending',
      received: 0,
      total: fileSize,
      fileName: spec.fileName,
      courseName: course,
      storageMode: isServerLocal ? 'server_local' : 'cloudpan',
      transferKind: 'worker-relay',
      canPause: false,
      resumeMode: 'remote-reattach',
      message: '正在派发至校内节点…'
    })
  }

  // 异步在后台按并发限制逐批派发并追踪
  void (async () => {
    const concurrency = 2
    let nextIndex = 0
    const isTaskCancelled = (taskId: string): boolean =>
      cancelledWorkerIds.has(taskId) ||
      getTaskSnapshot(taskId)?.state === 'cancelled'

    const runWorkerSlot = async (): Promise<void> => {
      while (nextIndex < admissions.length) {
        const spec = admissions[nextIndex++]
        if (isTaskCancelled(spec.taskId)) {
          pendingWorkerBatchIds.delete(spec.taskId)
          cancelledWorkerIds.delete(spec.taskId)
          activeWorkerIds.delete(spec.taskId)
          continue
        }
        const course = effectiveCourseName(spec)
        const rawSpec = spec as { fileSize?: number; destRelPath?: string; categoryName?: string }
        const fileSize = rawSpec.fileSize || 0
        try {
          // 1. 直链懒解析：若 URL 为空（课堂视频/模块视频/好大学在线等），先通过统一的 resolveDirectUrl 获取真实下载直链
          if (!spec.url) {
            emitProgress({
              taskId: spec.taskId,
              state: 'downloading',
              received: 0,
              total: fileSize,
              fileName: spec.fileName,
              courseName: course,
              message: '正在解析下载直链…'
            })
            const taskCtx = {
              spec,
              state: 'pending' as DownloadState,
              total: fileSize
            }
            const resolvedOk = await resolveDirectUrl(taskCtx, !isServerLocal)
            if (isTaskCancelled(spec.taskId)) continue
            updateBackupRuntimeSpec(spec)
            if (!resolvedOk || !spec.url) {
              emitProgress({
                taskId: spec.taskId,
                state: 'error',
                received: 0,
                total: fileSize,
                fileName: spec.fileName,
                courseName: course,
                message: '无法解析媒体下载直链'
              })
              continue
            }
          }

          if (isTaskCancelled(spec.taskId)) continue

          // 2. 协议检查：当前远端节点未部署 ffmpeg，暂不支持分段流媒体 (.m3u8) 合并，需提示回退本地处理
          if (spec.isHls || (spec.url && spec.url.includes('.m3u8'))) {
            emitProgress({
              taskId: spec.taskId,
              state: 'error',
              received: 0,
              total: fileSize,
              fileName: spec.fileName,
              courseName: course,
              storageMode: isServerLocal ? 'server_local' : 'cloudpan',
              transferKind: 'worker-relay',
              canPause: false,
              resumeMode: 'restart',
              message: '该课程视频为分段流媒体，远端节点暂不支持合并，请切换为本地下载'
            })
            continue
          }

          // 3. 预解析可能需要鉴权的 Canvas 文件端点为纯净 S3 签名直链
          const directUrl = await resolveDirectCanvasUrl(spec.url)
          if (isTaskCancelled(spec.taskId)) continue
          if (!directUrl || isCampusCookieGatedUrl(directUrl)) {
            emitProgress({
              taskId: spec.taskId,
              state: 'error',
              received: 0,
              total: fileSize,
              fileName: spec.fileName,
              courseName: course,
              storageMode: isServerLocal ? 'server_local' : 'cloudpan',
              transferKind: 'worker-relay',
              canPause: false,
              message: '该资源链接需校内登录态且暂未获取到直链，已跳过远端代传，请使用本机下载'
            })
            continue
          }

          const payload = buildWorkerPayload({
            spec,
            directUrl,
            worker,
            cachedCloudToken: cachedToken || undefined,
            conflictStrategy: options.conflictStrategy,
            cloudDestRoot: options.cloudDestRoot,
            namingTemplate: options.namingTemplate
          })

          emitProgress({
            taskId: spec.taskId,
            state: 'downloading',
            received: 0,
            total: fileSize,
            fileName: spec.fileName,
            courseName: course,
            message: isServerLocal
              ? '中转服务器下载中…'
              : '中转服务器转存云盘中…'
          })

          const res = await dispatchPrivateWorkerTask(
            worker.endpointUrl,
            payload,
            effectiveWorkerAuth
          )

          if (isTaskCancelled(spec.taskId)) {
            if (res.ok) {
              void cancelPrivateWorkerTask(worker.endpointUrl, spec.taskId, effectiveWorkerAuth).catch(() => {})
            }
            continue
          }

          if (res.ok) {
            pendingWorkerBatchIds.delete(spec.taskId)
            await pollWorkerTaskProgress(
              worker.endpointUrl,
              spec.taskId,
              spec.fileName,
              course,
              fileSize,
              isServerLocal,
              payload.destPath,
              effectiveWorkerAuth
            )
          } else {
            emitProgress({
              taskId: spec.taskId,
              state: 'error',
              received: 0,
              total: fileSize,
              fileName: spec.fileName,
              courseName: course,
              message: res.error || '中转服务器处理失败'
            })
          }
        } catch (err) {
          if (cancelledWorkerIds.has(spec.taskId)) continue
          emitProgress({
            taskId: spec.taskId,
            state: 'error',
            received: 0,
            total: fileSize,
            fileName: spec.fileName,
            courseName: course,
            message: err instanceof Error ? err.message : '中转派发异常'
          })
        } finally {
          pendingWorkerBatchIds.delete(spec.taskId)
          cancelledWorkerIds.delete(spec.taskId)
          if (!activeWorkerTrackers.has(spec.taskId)) {
            activeWorkerIds.delete(spec.taskId)
          }
        }
      }
    }

    const slots = Array.from({ length: Math.min(concurrency, admissions.length) }, () => runWorkerSlot())
    await Promise.all(slots)
  })()

  return { ok: true }
}
