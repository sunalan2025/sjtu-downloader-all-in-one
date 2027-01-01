import { request as httpsRequest } from 'node:https'
import { open } from 'node:fs/promises'
import type { ClientRequest } from 'node:http'
import type { CloudPanSpaceCred, CloudPanStartUploadResult, CloudPanConfirmResult } from '../../shared/types'
import { PAN_BASE, api, ensureCred, enc, ses, redactUrlSecrets } from './client'
import { sessionRequest, wrapDnsError } from '../canvas/safe-fetch'
import { validateCloudPath } from '../../shared/cloud-drive'
import { ensureFolderPath } from './files'
const MAX_PARTS_PER_REQ = 50
export class FileExistsError extends Error {
  constructor(msg: string) {
    super(msg)
    this.name = 'FileExistsError'
  }
}
// ─── COS PUT（直连腾讯 COS，不走代理） ─────────────────────────

/** 单次 COS PUT。multipart PUT 对同一 (uploadId, partNumber) 幂等，重试安全。 */
function cosPutOnce(
  url: string,
  headers: Record<string, string>,
  data: Buffer,
  onReq?: (req: ClientRequest) => void
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = httpsRequest(
      {
        method: 'PUT',
        hostname: u.hostname,
        port: 443,
        path: `${u.pathname}${u.search}`,
        headers: { ...headers, 'Content-Length': String(data.length) }
      },
      resp => {
        let body = ''
        resp.on('data', (c: Buffer) => {
          body += c.toString('utf8')
        })
        resp.on('end', () => resolve({ status: resp.statusCode || 0, body }))
        resp.on('error', reject)
      }
    )
    onReq?.(req) // 暴露 req 给调用方，便于 abort
    req.on('error', reject)
    req.setTimeout(300_000, () => req.destroy(new Error('COS timeout')))
    req.write(data)
    req.end()
  })
}

/** COS PUT 带网络错误重试（指数退避）。
 *  [Bug Fix] 原实现遇到首次 socket 错误/超时即失败，网络抖动下分片上传频繁失败 →
 *  最终 confirm 报 MultipartUploadIncomplete。multipart PUT 幂等，可安全重传同一分片。 */
async function cosPut(
  url: string,
  headers: Record<string, string>,
  data: Buffer,
  maxRetries = 2,
  onReq?: (req: ClientRequest) => void,
  isAborted?: () => boolean,
  sleepFn?: (ms: number) => Promise<void>
): Promise<{ status: number; body: string }> {
  let lastErr: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (isAborted?.()) throw new Error('aborted')
    try {
      return await cosPutOnce(url, headers, data, onReq)
    } catch (err) {
      if (isAborted?.()) throw new Error('aborted')
      lastErr = err
      const msg = err instanceof Error ? err.message : String(err)
      const retryable = /timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|socket hang up|ENOTFOUND|EAI_AGAIN/i.test(msg)
      if (!retryable || attempt === maxRetries) throw err
      const delay = Math.pow(2, attempt) * 1000
      console.warn(`[cloudpan:cos] 分片上传网络错误，${delay / 1000}s 后重试 (${attempt + 1}/${maxRetries}): ${msg}`)
      if (sleepFn) {
        await sleepFn(delay)
      } else {
        await new Promise(r => setTimeout(r, delay))
      }
      if (isAborted?.()) throw new Error('aborted')
    }
  }
  throw lastErr
}

// ─── chunked upload ────────────────────────────────────────────

/** 上传会话快照 — 暂停时保存，恢复时传给 resumeChunkedUpload */
export interface UploadSessionState {
  confirmKey: string
  domain: string
  uploadId: string
  cosPath: string
  nextPart: number
  bytesReceived: number
  uploadedParts: number[]
  /** 源文件一致性指纹（防源文件被替换/截断后错误续传拼接出损坏文件） */
  sourceSize?: number
  sourceMtimeMs?: number
  etag?: string
  lastModified?: string
}

export interface ChunkedUploader {
  readonly bytesReceived: number
  readonly uploadedParts: Set<number>
  getState(): UploadSessionState
  setSourceMeta?(meta: { sourceSize?: number; sourceMtimeMs?: number; etag?: string; lastModified?: string }): void
  uploadChunk(chunk: Buffer): Promise<void>
  confirm(): Promise<CloudPanConfirmResult>
  /** 中止当前在途的 COS 分片 PUT 请求（pause/cancel 时调用，让上传立即停下）。 */
  abort(): void
}

/** 检查云盘文件是否已存在（HEAD 请求，不创建上传会话） */
async function checkFileExists(cred: CloudPanSpaceCred, remotePath: string): Promise<boolean> {
  const path = enc(remotePath.split('/'))
  const url = `${PAN_BASE}/api/v1/file/${cred.libraryId}/${cred.spaceId}/${path}?access_token=${encodeURIComponent(cred.accessToken)}`
  try {
    const resp = await sessionRequest(ses(), url, { method: 'HEAD' }, 30_000)
    // 2xx 视为已存在；其余（含 404 / 鉴权失败 / 网络错误）一律视为不存在。
    // 调用方 startChunkedUpload 依赖此宽松判定：HEAD 失败时退回创建流程，由 init 接口的 409 兜底。
    return resp.ok
  } catch {
    return false
  }
}

/** 检查云盘文件是否已存在（HEAD，不创建上传会话）。
 *  供 PPT 课件等场景在上传前预判 skip，避免先生成文件再发现远端已存在。
 *  与 startChunkedUpload 同样的宽松判定：HEAD 失败一律视为不存在，由后续上传兜底。 */
export async function cloudFileExists(userToken: string, remotePath: string): Promise<boolean> {
  const cred = await ensureCred(userToken)
  return checkFileExists(cred, remotePath)
}

/** 删除云盘文件/文件夹（移入回收站）。供「替换」策略在上传前先清掉同名文件。
 *  接口：DELETE /api/v1/file/{libraryId}/{spaceId}/{path}?permanent=0&access_token=...
 *  路径按段 URL 编码（参考 JboxTransfer TboxService.DeleteFile）。
 *  204/200 均视为成功；文件本就不存在（404）也视为成功（幂等，符合"替换"语义）。 */
export async function deleteCloudFile(userToken: string, remotePath: string): Promise<void> {
  const segments = remotePath.split('/')
  validateCloudPath(segments)
  const cred = await ensureCred(userToken)
  const path = enc(segments)
  const url = `${PAN_BASE}/api/v1/file/${cred.libraryId}/${cred.spaceId}/${path}?permanent=0&access_token=${encodeURIComponent(cred.accessToken)}`
  try {
    const resp = await sessionRequest(ses(), url, { method: 'DELETE' }, 30_000)
    // 204 NoContent / 200 OK → 成功；404 → 本就不存在，幂等成功
    if (resp.status === 204 || resp.status === 200 || resp.status === 404) return
    const text = await resp.text()
    throw new Error(`删除云盘文件失败：HTTP ${resp.status} ${redactUrlSecrets(url, text).slice(0, 120)}`)
  } catch (err) {
    // 404 属于预期内的"不存在"，不报错
    if (err instanceof Error && /HTTP 404/.test(err.message)) return
    const wrapped = wrapDnsError(url, err) ?? err
    throw new Error(redactUrlSecrets(url, wrapped))
  }
}

export async function startChunkedUpload(
  userToken: string,
  remotePath: string,
  conflictStrategy: 'skip' | 'overwrite' = 'skip'
): Promise<ChunkedUploader> {
  const cred = await ensureCred(userToken)

  // 先用 HEAD 检查文件是否已存在（不创建上传会话）
  if (await checkFileExists(cred, remotePath)) {
    throw new FileExistsError(remotePath)
  }

  const path = enc(remotePath.split('/'))
  const initUrl = `${PAN_BASE}/api/v1/file/${cred.libraryId}/${cred.spaceId}/${path}?multipart&conflict_resolution_strategy=ask&access_token=${cred.accessToken}`

  let initResult: CloudPanStartUploadResult
  try {
    initResult = await api<CloudPanStartUploadResult>(initUrl, {
      method: 'POST',
      body: { partNumberRange: Array.from({ length: MAX_PARTS_PER_REQ }, (_, i) => i + 1) }
    })
  } catch (err) {
    if (err instanceof Error && (err.message.includes('SameNameDirectoryOrFileExists') || err.message.includes('HTTP 409')))
      throw new FileExistsError(remotePath)
    // 400 可能是文件在 HEAD 检查后被并发创建导致的竞态，也可能是暂时性错误
    if (err instanceof Error && err.message.includes('HTTP 400')) {
      if (await checkFileExists(cred, remotePath)) throw new FileExistsError(remotePath)
      // 文件不存在 → 可能是暂时性错误，延迟后重试一次
      await new Promise(r => setTimeout(r, 2000))
      initResult = await api<CloudPanStartUploadResult>(initUrl, {
        method: 'POST',
        body: { partNumberRange: Array.from({ length: MAX_PARTS_PER_REQ }, (_, i) => i + 1) }
      })
      return buildUploader(userToken, cred, initResult, undefined, undefined, undefined, conflictStrategy)
    }
    throw err
  }

  return buildUploader(userToken, cred, initResult, undefined, undefined, undefined, conflictStrategy)
}

/** 从保存的会话状态恢复 uploader，跳过已传分片 */
export async function resumeChunkedUpload(
  userToken: string,
  state: UploadSessionState,
  conflictStrategy: 'skip' | 'overwrite' = 'skip'
): Promise<ChunkedUploader> {
  let cred = await ensureCred(userToken)
  const renewBody = { partNumberRange: Array.from({ length: MAX_PARTS_PER_REQ }, (_, i) => state.nextPart + i) }
  let r: CloudPanStartUploadResult
  try {
    r = await api<CloudPanStartUploadResult>(
      `${PAN_BASE}/api/v1/file/${cred.libraryId}/${cred.spaceId}/${state.confirmKey}?renew&access_token=${cred.accessToken}`,
      { method: 'POST', body: renewBody }
    )
  } catch (err) {
    if (err instanceof Error && (err.message.includes('HTTP 401') || err.message.includes('401'))) {
      cred = await ensureCred(userToken, true)
      r = await api<CloudPanStartUploadResult>(
        `${PAN_BASE}/api/v1/file/${cred.libraryId}/${cred.spaceId}/${state.confirmKey}?renew&access_token=${cred.accessToken}`,
        { method: 'POST', body: renewBody }
      )
    } else {
      throw err
    }
  }
  return buildUploader(
    userToken,
    cred,
    {
      confirmKey: state.confirmKey,
      domain: state.domain,
      uploadId: state.uploadId,
      path: state.cosPath,
      parts: r.parts,
      expiration: r.expiration,
      status: r.status
    },
    new Set(state.uploadedParts),
    state.nextPart,
    state.bytesReceived,
    conflictStrategy
  )
}

function buildUploader(
  userToken: string,
  cred: CloudPanSpaceCred,
  init: CloudPanStartUploadResult,
  alreadyUploaded?: Set<number>,
  startPart?: number,
  startBytes?: number,
  conflictStrategy: 'skip' | 'overwrite' = 'skip'
): ChunkedUploader {
  const { confirmKey, domain, uploadId, path: cosPath } = init
  let parts = init.parts
  let expiration = new Date(init.expiration).getTime()
  let nextPart = startPart ?? 1
  let bytesReceived = startBytes ?? 0
  const trackedParts = alreadyUploaded ?? new Set<number>()
  let activeCred = cred

  // 当前在途的 COS PUT 请求句柄与持久中止状态；abort() 立即终止网络与所有退避等待（P1-02）
  let activePutReq: ClientRequest | undefined
  let aborted = false
  const abortWakeups = new Set<() => void>()
  let sourceMeta: { sourceSize?: number; sourceMtimeMs?: number; etag?: string; lastModified?: string } = {}

  const abortableSleep = (ms: number): Promise<void> =>
    new Promise((resolve, reject) => {
      if (aborted) {
        reject(new Error('aborted'))
        return
      }
      const onAbort = (): void => {
        clearTimeout(timer)
        abortWakeups.delete(onAbort)
        reject(new Error('aborted'))
      }
      const timer = setTimeout(() => {
        abortWakeups.delete(onAbort)
        if (aborted) reject(new Error('aborted'))
        else resolve()
      }, ms)
      abortWakeups.add(onAbort)
    })

  /** renew 上传会话凭证，[R3-F4] 支持动态刷新 accessToken 避免长时间大文件上传中会话凭证过期；
   *  400 时等待后重试（网络抖动导致会话暂时不可用）；
   *  [Bug 31 Fix] 若两次 400，则上传会话可能已过期（COS 服务端清理），抛出明确错误。 */
  async function renewWithRetry(pn: number): Promise<CloudPanStartUploadResult> {
    if (aborted) throw new Error('aborted')
    const body = { partNumberRange: Array.from({ length: MAX_PARTS_PER_REQ }, (_, i) => pn + i) }
    if (userToken) {
      try {
        activeCred = await ensureCred(userToken)
      } catch {
        // fallback to current activeCred
      }
    }
    if (aborted) throw new Error('aborted')
    const currentRenewUrl = `${PAN_BASE}/api/v1/file/${activeCred.libraryId}/${activeCred.spaceId}/${confirmKey}?renew&access_token=${activeCred.accessToken}`
    try {
      return await api<CloudPanStartUploadResult>(currentRenewUrl, { method: 'POST', body })
    } catch (err) {
      if (aborted) throw new Error('aborted')
      if (err instanceof Error && (err.message.includes('HTTP 401') || err.message.includes('401'))) {
        if (userToken) {
          activeCred = await ensureCred(userToken, true)
          if (aborted) throw new Error('aborted')
          const retryRenewUrl = `${PAN_BASE}/api/v1/file/${activeCred.libraryId}/${activeCred.spaceId}/${confirmKey}?renew&access_token=${activeCred.accessToken}`
          return await api<CloudPanStartUploadResult>(retryRenewUrl, { method: 'POST', body })
        }
      }
      if (err instanceof Error && err.message.includes('HTTP 400')) {
        await abortableSleep(3000)
        try {
          return await api<CloudPanStartUploadResult>(currentRenewUrl, { method: 'POST', body })
        } catch (retryErr) {
          const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr)
          if (retryMsg.includes('HTTP 401') && userToken) {
            activeCred = await ensureCred(userToken, true)
            if (aborted) throw new Error('aborted')
            const refreshedUrl = `${PAN_BASE}/api/v1/file/${activeCred.libraryId}/${activeCred.spaceId}/${confirmKey}?renew&access_token=${encodeURIComponent(activeCred.accessToken)}`
            return await api<CloudPanStartUploadResult>(refreshedUrl, { method: 'POST', body })
          }
          throw new Error('上传会话已过期（服务端返回 400），请取消后重新上传')
        }
      }
      throw err
    }
  }

  return {
    get bytesReceived() {
      return bytesReceived
    },
    get uploadedParts() {
      return new Set(trackedParts)
    },
    setSourceMeta(meta): void {
      sourceMeta = { ...sourceMeta, ...meta }
    },
    getState(): UploadSessionState {
      return {
        confirmKey,
        domain,
        uploadId,
        cosPath,
        nextPart,
        bytesReceived,
        uploadedParts: [...trackedParts],
        ...(sourceMeta.sourceSize !== undefined ? { sourceSize: sourceMeta.sourceSize } : {}),
        ...(sourceMeta.sourceMtimeMs !== undefined ? { sourceMtimeMs: sourceMeta.sourceMtimeMs } : {}),
        ...(sourceMeta.etag ? { etag: sourceMeta.etag } : {}),
        ...(sourceMeta.lastModified ? { lastModified: sourceMeta.lastModified } : {})
      }
    },
    abort(): void {
      aborted = true
      try {
        activePutReq?.destroy(new Error('aborted'))
      } catch {
        /* ignore */
      }
      activePutReq = undefined
      for (const wake of Array.from(abortWakeups)) {
        try { wake() } catch { /* ignore */ }
      }
      abortWakeups.clear()
    },
    async uploadChunk(chunk: Buffer): Promise<void> {
      if (aborted) throw new Error('aborted')
      const pn = nextPart
      const now = Date.now()
      if (expiration - now < 30_000 || !parts[String(pn)]) {
        const r = await renewWithRetry(pn)
        if (aborted) throw new Error('aborted')
        parts = r.parts
        expiration = new Date(r.expiration).getTime()
      }
      const pi = parts[String(pn)]
      if (!pi) throw new Error(`No credential for part ${pn}`)
      const trackReq = (req: ClientRequest): void => {
        if (aborted) {
          try { req.destroy(new Error('aborted')) } catch { /* ignore */ }
          return
        }
        activePutReq = req
      }
      // COS PUT 带单次重试
      let resp = await cosPut(
        `https://${domain}${cosPath}?uploadId=${uploadId}&partNumber=${pn}`,
        { ...pi.headers, 'Content-Type': 'application/octet-stream' },
        chunk,
        2,
        trackReq,
        () => aborted,
        abortableSleep
      )
      activePutReq = undefined
      if (aborted) throw new Error('aborted')
      if (resp.status < 200 || resp.status >= 300) {
        // renew 凭证后重试一次
        const r2 = await renewWithRetry(pn)
        if (aborted) throw new Error('aborted')
        parts = r2.parts
        expiration = new Date(r2.expiration).getTime()
        const pi2 = parts[String(pn)]
        if (!pi2) throw new Error(`No credential for part ${pn} after renew`)
        resp = await cosPut(
          `https://${domain}${cosPath}?uploadId=${uploadId}&partNumber=${pn}`,
          { ...pi2.headers, 'Content-Type': 'application/octet-stream' },
          chunk,
          2,
          trackReq,
          () => aborted,
          abortableSleep
        )
        activePutReq = undefined
        if (aborted) throw new Error('aborted')
        if (resp.status < 200 || resp.status >= 300) {
          throw new Error(`COS PUT part ${pn}: HTTP ${resp.status} - ${resp.body.slice(0, 200)}`)
        }
      }
      trackedParts.add(pn)
      nextPart = pn + 1
      bytesReceived += chunk.length
    },
    async confirm(): Promise<CloudPanConfirmResult> {
      if (aborted) throw new Error('aborted')
      // COS 在收到 confirm 请求后需要时间整合分片，偶尔会返回 MultipartUploadIncomplete；
      // 网络抖动也可能导致 400/5xx/超时。多次指数退避重试以提升末段鲁棒性。
      const MAX_CONFIRM_RETRIES = 4
      const confirmConflictStrategy = conflictStrategy === 'overwrite' ? 'overwrite' : 'ask'
      let lastErr: unknown
      for (let attempt = 0; attempt < MAX_CONFIRM_RETRIES; attempt++) {
        if (aborted) throw new Error('aborted')
        if (userToken) {
          try {
            activeCred = await ensureCred(userToken)
          } catch {
            // fallback to current activeCred
          }
        }
        if (aborted) throw new Error('aborted')
        const url = `${PAN_BASE}/api/v1/file/${activeCred.libraryId}/${activeCred.spaceId}/${confirmKey}?confirm&conflict_resolution_strategy=${confirmConflictStrategy}&access_token=${activeCred.accessToken}`
        try {
          return await api<CloudPanConfirmResult>(url, { method: 'POST' })
        } catch (err) {
          if (aborted) throw new Error('aborted')
          lastErr = err
          const msg = err instanceof Error ? err.message : String(err)
          if (confirmConflictStrategy === 'ask' && (msg.includes('SameNameDirectoryOrFileExists') || msg.includes('HTTP 409'))) {
            throw new FileExistsError(cosPath)
          }
          if ((msg.includes('HTTP 401') || msg.includes('401')) && userToken) {
            try {
              activeCred = await ensureCred(userToken, true)
              continue
            } catch {
              // retry with backoff
            }
          }
          const retryable =
            msg.includes('MultipartUploadIncomplete') ||
            msg.includes('HTTP 400') ||
            msg.includes('HTTP 5') ||
            /timeout|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up/i.test(msg)
          if (!retryable || attempt === MAX_CONFIRM_RETRIES - 1) throw err
          const delay = Math.pow(2, attempt) * 1500
          console.warn(
            `[cloudpan:confirm] 整合失败(${msg.slice(0, 80)})，${delay / 1000}s 后重试 (${attempt + 1}/${MAX_CONFIRM_RETRIES - 1})`
          )
          await abortableSleep(delay)
        }
      }
      throw lastErr
    }
  }
}

// ─── 本地文件 → 云盘（HLS 模块视频下载后上传） ────────────────

export function getDynamicChunkSize(totalBytes: number): number {
  if (totalBytes > 1024 * 1024 * 1024) return 16 * 1024 * 1024 // >1GB: 16MB
  if (totalBytes > 200 * 1024 * 1024) return 8 * 1024 * 1024 // >200MB: 8MB
  return 4 * 1024 * 1024 // <=200MB: 4MB
}

export interface LocalFileUploadOptions {
  /** 可选断点续传 COS 会话快照；若服务端返回过期/400/404 则自动安全回退为从头上传 */
  resumeState?: UploadSessionState
  /** 中止信号（暂停或取消时立即终止在途 COS PUT 与后续分片读取） */
  signal?: AbortSignal
  /** Uploader 实例就绪回调（供调度器挂接 pause/cancel 的 getState/abort） */
  onUploaderReady?: (uploader: ChunkedUploader) => void
  /** 每片上传成功后的回调（用于持久化分片会话状态） */
  onChunkUploaded?: (state: UploadSessionState) => void
  /** 当 resumeState 失效回退为从头上传时通知调用方 */
  onSessionFallback?: (reason: string) => void
}

/** 把本地文件按动态分片（4MB ~ 16MB）上传到云盘。
 *  - skip 策略：远端已存在 → 抛 FileExistsError（调用方据此标 skipped）
 *  - overwrite 策略：先 deleteCloudFile 再 startChunkedUpload
 *  - 自动 ensureFolderPath（逐级创建父目录）
 *  - 支持通过 options.resumeState + options.signal 实现真正的分片暂停与跨重启断点续传
 *  onProgress(bytesUploaded, totalBytes) 用于进度推送。
 *  返回 confirm 结果（含云盘 path）。 */
export async function uploadLocalFileToCloud(
  userToken: string,
  localPath: string,
  remotePath: string,
  conflictStrategy: 'skip' | 'overwrite',
  onProgress?: (bytesUploaded: number, totalBytes: number) => void,
  customUploader?: ChunkedUploader,
  options?: LocalFileUploadOptions
): Promise<CloudPanConfirmResult> {
  if (options?.signal?.aborted) {
    throw new Error('aborted')
  }

  const fileHandle = await open(localPath, 'r')
  let uploader: ChunkedUploader | undefined
  let onAbort: (() => void) | undefined

  try {
    // [P0-03 Fix] 先持有句柄并读取当前文件大小与修改时间，再决定是否可安全续传旧 COS 会话
    const stat = await fileHandle.stat()
    const total = stat.size
    const mtimeMs = Math.floor(stat.mtimeMs)

    const deleteForOverwrite = async (): Promise<void> => {
      if (options?.signal?.aborted) throw new Error('aborted')
      try {
        await deleteCloudFile(userToken, remotePath)
      } catch (delErr) {
        const msg = delErr instanceof Error ? delErr.message : String(delErr)
        // 仅 404/不存在视为幂等可忽略；真实权限/网络错误直接抛出，禁止静默降级为 skip（P1-10）
        if (!/404|NoSuchKey|NotFound|不存在/i.test(msg)) {
          throw delErr
        }
      }
    }

    const startFreshSession = async (): Promise<ChunkedUploader> => {
      const segments = remotePath.split('/')
      validateCloudPath(segments)
      const folderSegments = segments.slice(0, -1)
      if (folderSegments.length > 0) await ensureFolderPath(userToken, ...folderSegments)
      if (conflictStrategy === 'overwrite') await deleteForOverwrite()
      if (options?.signal?.aborted) throw new Error('aborted')
      const fresh = await startChunkedUpload(userToken, remotePath, conflictStrategy)
      fresh.setSourceMeta?.({ sourceSize: total, sourceMtimeMs: mtimeMs })
      return fresh
    }

    if (customUploader) {
      uploader = customUploader
      uploader.setSourceMeta?.({ sourceSize: total, sourceMtimeMs: mtimeMs })
    } else if (options?.resumeState) {
      const rs = options.resumeState
      const sizeMismatch = rs.sourceSize !== undefined && rs.sourceSize !== total
      const mtimeMismatch = rs.sourceMtimeMs !== undefined && rs.sourceMtimeMs !== mtimeMs
      const offsetInvalid = rs.bytesReceived > total
      if (sizeMismatch || mtimeMismatch || offsetInvalid) {
        options.onSessionFallback?.('源文件已变更或被截断，已放弃旧分片并从头安全重传')
        uploader = await startFreshSession()
      } else {
        try {
          uploader = await resumeChunkedUpload(userToken, rs, conflictStrategy)
          uploader.setSourceMeta?.({ sourceSize: total, sourceMtimeMs: mtimeMs })
        } catch (resumeErr) {
          const msg = resumeErr instanceof Error ? resumeErr.message : String(resumeErr)
          if (/HTTP 400|HTTP 404|已过期|NoSuchUpload|InvalidArgument/i.test(msg)) {
            options.onSessionFallback?.('云盘分片会话已过期，已自动切换为从头安全重传')
            uploader = await startFreshSession()
          } else {
            throw resumeErr
          }
        }
      }
    } else {
      uploader = await startFreshSession()
    }

    options?.onUploaderReady?.(uploader)
    const activeUploader = uploader
    onAbort = (): void => {
      activeUploader.abort()
    }
    options?.signal?.addEventListener('abort', onAbort, { once: true })
    if (options?.signal?.aborted) {
      activeUploader.abort()
      throw new Error('aborted')
    }

    const chunkSize = getDynamicChunkSize(total)
    const buf = Buffer.allocUnsafe(chunkSize)
    let uploaded =
      typeof activeUploader.bytesReceived === 'number' && Number.isFinite(activeUploader.bytesReceived) && activeUploader.bytesReceived > 0
        ? activeUploader.bytesReceived
        : 0
    if (uploaded > total) {
      throw new Error('本地上传偏移异常，请重新上传')
    }
    if (uploaded > 0) {
      onProgress?.(uploaded, total)
    }
    while (uploaded < total) {
      if (options?.signal?.aborted) {
        throw new Error('aborted')
      }
      const { bytesRead } = await fileHandle.read(buf, 0, chunkSize, uploaded)
      if (bytesRead <= 0) break
      // 最后一片不足 chunkSize：只传实际读到的字节
      const chunk = bytesRead < chunkSize ? buf.subarray(0, bytesRead) : buf
      await activeUploader.uploadChunk(chunk)
      uploaded += bytesRead
      onProgress?.(uploaded, total)
      options?.onChunkUploaded?.(activeUploader.getState())
    }
    if (options?.signal?.aborted) {
      throw new Error('aborted')
    }
    return await activeUploader.confirm()
  } catch (err) {
    uploader?.abort()
    throw err
  } finally {
    if (onAbort) {
      options?.signal?.removeEventListener('abort', onAbort)
    }
    try {
      await fileHandle.close()
    } catch {
      /* ignore */
    }
  }
}

// ─── 云盘网页端 URL 构建 ─────────────────────────────────────

/** 构造网页端目标地址 */
export function getCloudPanWebUrl(remotePath: string[] = []): string {
  const clean = Array.isArray(remotePath) ? remotePath.filter(Boolean) : []
  if (clean.length === 0) return 'https://pan.sjtu.edu.cn/#/files/'
  return 'https://pan.sjtu.edu.cn/#/files/' + clean.map(encodeURIComponent).join('/')
}
