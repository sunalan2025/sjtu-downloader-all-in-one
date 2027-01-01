/**
 * HLS 视频下载 + ffmpeg remux
 *
 * 对应 Python module_videos.py 的 HLS 流捕获 / segment 下载 / ts 拼接 / mp4 转换。
 * 使用 hidden BrowserWindow 捕获 m3u8，用 node:https 下载 segments。
 */
import { existsSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { open as openAsync, type FileHandle } from 'node:fs/promises'
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https'
import { execFile, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { BrowserWindow, session } from 'electron'
import type Electron from 'electron'
import { safeFetch, sanitizeForLog } from './safe-fetch'
import type { PrivateWorkerConfig } from '../../shared/types'
import { wrapWorkerProxyUrl } from '../private-worker'
import { globalSpeedLimiter } from '../../shared/utils'

/** 跟踪所有活跃的 ffmpeg 子进程，退出时 kill 防止残留 */
const activeFfmpegProcesses = new Set<ChildProcess>()

/** 解析打包或本地环境下的 FFmpeg 可执行路径（支持 asar.unpacked 修复） */
export function resolveBundledFfmpeg(
  bundledPath: string,
  fileExists: (p: string) => boolean = existsSync
): string {
  if (!bundledPath) return 'ffmpeg'
  // In packaged app, replace app.asar with app.asar.unpacked
  const unpackedPath = bundledPath.replace('app.asar', 'app.asar.unpacked')
  if (fileExists(unpackedPath)) return unpackedPath
  if (fileExists(bundledPath)) return bundledPath
  return 'ffmpeg'
}

/** ffmpeg 可执行路径。
 *  优先用 ffmpeg-static 内置二进制（npm install 时按宿主平台下载到
 *  node_modules/ffmpeg-static/ffmpeg(.exe)）；externalizeDepsPlugin 外置该依赖，
 *  打包后 electron-builder 复制进 app.asar/node_modules，并经 build.asarUnpack 解包到
 *  app.asar.unpacked/ 使 native 二进制可被执行（asar 内无法 exec）。
 *  缺失时（未安装/平台不支持/文件损坏）回退 'ffmpeg' 走系统 PATH，保留旧行为。 */
let bundledFfmpegPath = ''
try { bundledFfmpegPath = require('ffmpeg-static') as string } catch { /* 未安装，走系统 ffmpeg 兜底 */ }
export const FFMPEG_PATH = resolveBundledFfmpeg(bundledFfmpegPath)

/** 退出时杀死所有 ffmpeg 子进程 */
export function killAllFfmpeg(): void {
  for (const proc of activeFfmpegProcesses) {
    try { proc.kill('SIGTERM') } catch { /* ignore */ }
  }
  activeFfmpegProcesses.clear()
}
const TV_REFERER = 'https://etc.sjtu.edu.cn/'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

// PERF: Shared HTTPS agent with keep-alive enabled.
// Reuses TCP+TLS connections across segment downloads, avoiding 720 TLS handshakes
// for a typical video (~72s saved on 100ms-RTT connections).
const hlsKeepAliveAgent = new HttpsAgent({ keepAlive: true, maxSockets: 32 })

export interface HlsProgress {
  phase: 'capturing' | 'downloading' | 'remuxing' | 'transcoding' | 'uploading'
  segmentsDone: number
  segmentsTotal: number
  bytesWritten: number
  /** uploading/transcoding 阶段的附加说明（如 "正在提取纯音频 (AAC .m4a)…"） */
  message?: string
}

// ─── m3u8 捕获 ──────────────────────────────────────────────

/** 串行化 captureM3u8 对共享 session.webRequest.onCompleted 的占用，防止并发互相清掉监听器或串视频（P1-05） */
let captureM3u8Tail: Promise<void> = Promise.resolve()

/** 打开 iframe URL，监听网络请求捕获 .m3u8 地址（支持 AbortSignal 及时中断排队与捕获） */
export async function captureM3u8(
  ses: Electron.Session,
  iframeUrl: string,
  timeoutMs = 20_000,
  signal?: AbortSignal
): Promise<string | null> {
  if (signal?.aborted) throw new Error('AbortError')
  const prev = captureM3u8Tail
  let releaseLock!: () => void
  const myTurn = new Promise<void>(resolve => {
    releaseLock = resolve
  })
  captureM3u8Tail = myTurn

  let lockAcquired = false
  try {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('AbortError'))
        return
      }
      const onAbort = (): void => {
        reject(new Error('AbortError'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      prev.then(
        () => {
          signal?.removeEventListener('abort', onAbort)
          if (signal?.aborted) {
            releaseLock()
            reject(new Error('AbortError'))
          } else {
            lockAcquired = true
            resolve()
          }
        },
        () => {
          signal?.removeEventListener('abort', onAbort)
          if (signal?.aborted) {
            releaseLock()
            reject(new Error('AbortError'))
          } else {
            lockAcquired = true
            resolve()
          }
        }
      )
    })
  } catch (err) {
    // 若在等待前序任务时已中止，等 prev 完成后立即释放本节点锁，避免队列永久卡死
    prev.finally(() => releaseLock())
    throw err
  }

  const win = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    webPreferences: { session: ses, nodeIntegration: false, contextIsolation: true }
  })

  const targetWebContentsId = win.webContents?.id
  const captured: string[] = []

  // 用 webRequest 监听完成的请求，按 webContentsId 隔离并过滤 m3u8
  const filter = { urls: ['*://*/*'] }
  const listener = (
    _details: Electron.OnCompletedListenerDetails
  ): void => {
    if (
      typeof targetWebContentsId === 'number' &&
      typeof _details.webContentsId === 'number' &&
      _details.webContentsId !== targetWebContentsId
    ) {
      return
    }
    const url = _details.url
    // [Bug 32 Fix] 更精确匹配：排除 .m3u8.key（加密密钥）和其他非 m3u8 资源
    // 只匹配路径或查询参数中以 .m3u8 结尾（可带 ? 或 # 之后的内容）的 URL
    if (/\.m3u8(\?|#|$)/i.test(url) && !url.includes('.m3u8.key') && !captured.includes(url)) {
      captured.push(url)
    }
  }

  ses.webRequest.onCompleted(filter, listener)

  try {
    if (signal?.aborted) throw new Error('AbortError')
    await win.loadURL(iframeUrl)
    // 等待 m3u8 出现
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline && captured.length === 0) {
      if (signal?.aborted) throw new Error('AbortError')
      await sleep(500, signal)
    }
    return captured[0] ?? null
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.message === 'AbortError')) {
      throw new Error('AbortError')
    }
    // win.loadURL 可能因 DNS 失败抛出 net::ERR_NAME_NOT_RESOLVED
    const msg = err instanceof Error ? err.message : ''
    if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND/i.test(msg)) {
      console.warn(`[hls:capture] DNS 解析失败: ${sanitizeForLog(iframeUrl)}`)
    }
    return null
  } finally {
    // [Bug Fix] 移除监听器：已通过 captureM3u8Tail 串行锁隔离，释放后才允许下一次捕获挂载
    try { ses.webRequest.onCompleted(filter, null) } catch { /* ignore */ }
    try { if (!win.isDestroyed()) win.destroy() } catch { /* ignore */ }
    if (lockAcquired) releaseLock()
  }
}

// ─── m3u8 解析 ──────────────────────────────────────────────

/** 跟随 master playlist 走到 media playlist，校验状态码/#EXTM3U/超时并对网络与 429/5xx 错误重试（P1-07） */
export async function resolveM3u8(
  ses: Electron.Session,
  m3u8Url: string,
  maxDepth = 3,
  privateWorker?: PrivateWorkerConfig,
  signal?: AbortSignal
): Promise<{ mediaUrl: string; body: string }> {
  let url = m3u8Url
  const MAX_FETCH_RETRIES = 3
  const M3U8_TIMEOUT_MS = 20_000
  for (let i = 0; i < maxDepth; i++) {
    for (let retry = 0; retry <= MAX_FETCH_RETRIES; retry++) {
      if (signal?.aborted) throw new Error('AbortError')
      const reqController = new AbortController()
      const onCallerAbort = (): void => reqController.abort()
      signal?.addEventListener('abort', onCallerAbort, { once: true })
      const timer = setTimeout(() => reqController.abort(new Error('m3u8 timeout')), M3U8_TIMEOUT_MS)
      try {
        const targetUrl = wrapWorkerProxyUrl(url, privateWorker)
        const fetchHeaders: Record<string, string> = { Referer: TV_REFERER, 'User-Agent': USER_AGENT }
        if (privateWorker?.enabled && privateWorker.authToken?.trim()) {
          fetchHeaders['Authorization'] = `Bearer ${privateWorker.authToken.trim()}`
        }
        const resp = ses && typeof ses.fetch === 'function'
          ? await safeFetch(
              ses,
              targetUrl,
              { headers: fetchHeaders, signal: reqController.signal },
              0,
              M3U8_TIMEOUT_MS
            )
          : await fetch(targetUrl, {
              headers: fetchHeaders,
              signal: reqController.signal
            })
        if (typeof resp.status === 'number' && (resp.status < 200 || resp.status >= 300)) {
          throw new Error(`m3u8 HTTP ${resp.status}`)
        }
        const ct = typeof resp.headers?.get === 'function' ? (resp.headers.get('content-type') || '').toLowerCase() : ''
        const text = await resp.text()
        if (signal?.aborted) throw new Error('AbortError')
        const trimmedStart = text.trimStart()
        if (
          ct.includes('text/html') ||
          /^<!doctype\s+html|^<html\b/i.test(trimmedStart) ||
          !trimmedStart.startsWith('#EXTM3U')
        ) {
          throw new Error('m3u8 响应内容无效（非标准 #EXTM3U 播放列表）')
        }
        // 如果有 #EXT-X-STREAM-INF，是 master playlist → 取第一个 variant
        if (/^#EXT-X-STREAM-INF/m.test(text)) {
          for (const line of text.split('\n')) {
            const trimmed = line.trim()
            if (trimmed && !trimmed.startsWith('#')) {
              url = new URL(trimmed, url).toString()
              break
            }
          }
        } else {
          return { mediaUrl: url, body: text }
        }
        break // 成功，跳出重试循环
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.message === 'AbortError')) {
          throw new Error('AbortError')
        }
        const msg = err instanceof Error ? err.message : ''
        const isTimeout =
          (err instanceof Error && err.name === 'AbortError') ||
          /timeout|ETIMEDOUT/i.test(msg)
        const isDns = /ENOTFOUND|getaddrinfo|EAI_AGAIN|ERR_NAME_NOT_RESOLVED/i.test(msg)
        const isNet = /socket hang up|ECONNRESET|ECONNREFUSED|EPIPE/i.test(msg)
        const isTransientHttp = /m3u8 HTTP (?:429|5\d\d)\b/.test(msg)
        if ((isDns || isNet || isTimeout || isTransientHttp) && retry < MAX_FETCH_RETRIES) {
          const delay = Math.pow(2, retry) * 1000
          const label = isDns ? 'DNS 解析失败' : isTransientHttp ? '服务端限流/临时故障' : '网络/超时错误'
          console.warn(`[hls:m3u8] ${label}，${delay / 1000}s 后重试 (${retry + 1}/${MAX_FETCH_RETRIES}): ${msg}`)
          await sleep(delay, signal)
          continue
        }
        throw err
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onCallerAbort)
      }
    }
  }
  return { mediaUrl: url, body: '' }
}

/** 从 media playlist body 中解析所有 segment URL */
export function parseSegments(mediaUrl: string, body: string): string[] {
  const urls: string[] = []
  for (const line of body.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    urls.push(new URL(trimmed, mediaUrl).toString())
  }
  return urls
}

// ─── HLS segment 并发下载 ────────────────────────────────────

/** 下载 m3u8 的所有 segment，按序流式写入 .ts 文件。
 *  使用 drain-queue 模式：只缓冲乱序到达的少量 segment，
 *  峰值内存从 O(total * segSize) 降低到 O(maxWorkers * segSize)。 */
export async function downloadHls(
  ses: Electron.Session,
  m3u8Url: string,
  destPath: string,
  onProgress?: (p: HlsProgress) => void,
  maxWorkers = 10,
  privateWorker?: PrivateWorkerConfig,
  signal?: AbortSignal
): Promise<number> {
  if (signal?.aborted) throw new Error('AbortError')

  const { mediaUrl, body } = await resolveM3u8(ses, m3u8Url, 3, privateWorker, signal)
  if (signal?.aborted) throw new Error('AbortError')

  const segments = parseSegments(mediaUrl, body)
  if (segments.length === 0) throw new Error(`m3u8 无 segments: ${m3u8Url}`)

  onProgress?.({ phase: 'downloading', segmentsDone: 0, segmentsTotal: segments.length, bytesWritten: 0 })

  const tmpPath = destPath + '.part'
  // 异步文件句柄按序顺序写入，避免 writeSync 阻塞主进程事件循环（P2-12）
  let fh: FileHandle | null = await openAsync(tmpPath, 'w')

  // drain-queue: writeIdx = 下一个要写入磁盘的 segment 序号
  let writeIdx = 0
  let writeOffset = 0
  const pendingWrites = new Map<number, Buffer>() // 乱序到达的 segment 缓存
  let done = 0
  let bytesWritten = 0
  let writeError: Error | null = null
  let writeChain: Promise<void> = Promise.resolve()

  const MAX_AHEAD_SEGMENTS = 5
  const MAX_BUFFERED_BYTES = 50 * 1024 * 1024 // 50MB

  const getBufferedBytes = (): number => {
    let sum = 0
    for (const buf of pendingWrites.values()) {
      sum += buf.length
    }
    return sum
  }

  /** 串行化异步顺序刷盘：单写入链保证位置偏移严格递增且不阻塞事件循环 */
  const scheduleFlushSequential = (): Promise<void> => {
    writeChain = writeChain.then(async () => {
      while (!writeError && fh && pendingWrites.has(writeIdx)) {
        const buf = pendingWrites.get(writeIdx)!
        pendingWrites.delete(writeIdx)
        try {
          let written = 0
          while (written < buf.length) {
            const res = await fh.write(buf, written, buf.length - written, writeOffset + written)
            written += res.bytesWritten
          }
        } catch (err) {
          writeError = err instanceof Error ? err : new Error(String(err))
          return
        }
        writeOffset += buf.length
        writeIdx++
      }
    })
    return writeChain
  }

  let abortHandler: (() => void) | null = null

  try {
    // 并发下载所有 segment，下载完成的 segment 立即尝试按序写入
    const workers: Promise<void>[] = []
    let idx = 0
    let aborted = signal?.aborted ?? false
    const firstErr: { err: unknown } = { err: signal?.aborted ? new Error('AbortError') : null }
    const workerErr = (e: unknown): void => {
      if (!firstErr.err) firstErr.err = e
      aborted = true
    }

    if (signal) {
      abortHandler = () => {
        workerErr(new Error('AbortError'))
      }
      signal.addEventListener('abort', abortHandler, { once: true })
    }

    for (let w = 0; w < Math.min(maxWorkers, segments.length); w++) {
      workers.push((async () => {
        while (true) {
          if (aborted || writeError || signal?.aborted) return
          // 原子检查并预占下标，严格限制超前窗口不超过 MAX_AHEAD_SEGMENTS 且缓冲不超过 MAX_BUFFERED_BYTES
          if (idx >= segments.length) break
          if (idx - writeIdx >= MAX_AHEAD_SEGMENTS || getBufferedBytes() >= MAX_BUFFERED_BYTES) {
            await new Promise((r) => setTimeout(r, 20))
            continue
          }
          const i = idx++
          let data: Buffer
          try {
            data = await fetchSegment(segments[i], 3, privateWorker, signal)
          } catch (e) {
            workerErr(e)
            return
          }
          if (aborted || signal?.aborted) return
          pendingWrites.set(i, data)
          done++
          bytesWritten += data.length
          void scheduleFlushSequential()
          onProgress?.({
            phase: 'downloading',
            segmentsDone: done,
            segmentsTotal: segments.length,
            bytesWritten
          })
        }
      })())
    }
    await Promise.allSettled(workers)
    await scheduleFlushSequential()

    if (signal && abortHandler) {
      signal.removeEventListener('abort', abortHandler)
    }

    if (signal?.aborted) throw new Error('AbortError')
    if (firstErr.err) throw firstErr.err
    if (writeError) throw writeError
    if (writeIdx < segments.length) throw new Error('segment 下载缺失（并发任务异常终止）')

    await fh.close()
    fh = null
    renameSync(tmpPath, destPath)
  } catch (err) {
    if (signal && abortHandler) {
      signal.removeEventListener('abort', abortHandler)
    }
    await writeChain.catch(() => undefined)
    // 清理：关闭文件句柄 + 删除 .part
    if (fh) { try { await fh.close() } catch { /* ignore */ } ; fh = null }
    try { unlinkSync(tmpPath) } catch { /* ignore */ }
    throw err
  }
  return bytesWritten
}

export const downloadHlsM3u8ToTs = downloadHls

/** 判断是否为可重试的网络错误（含 DNS 解析失败） */
function isRetryableNetErr(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const msg = err.message
  if (/ENOTFOUND|getaddrinfo|EAI_AGAIN|ERR_NAME_NOT_RESOLVED/i.test(msg)) return true
  if (/socket hang up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|timeout|EPIPE/i.test(msg)) return true
  if ('code' in err && /^(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE)$/.test(String((err as Error & { code?: unknown }).code))) return true
  return false
}

/** 下载单个 segment，网络错误时最多重试 3 次 */
function fetchSegment(
  url: string,
  maxRetries = 3,
  privateWorker?: PrivateWorkerConfig,
  signal?: AbortSignal
): Promise<Buffer> {
  if (signal?.aborted) {
    return Promise.reject(new Error('AbortError'))
  }
  const targetUrl = wrapWorkerProxyUrl(url, privateWorker)
  return new Promise((resolve, reject) => {
    let activeReq: any = null
    let activeTimer: NodeJS.Timeout | null = null
    let throttleTimer: NodeJS.Timeout | null = null

    const onAbort = () => {
      if (activeTimer) clearTimeout(activeTimer)
      if (throttleTimer) { clearTimeout(throttleTimer); throttleTimer = null }
      if (activeReq) {
        try { activeReq.destroy(new Error('AbortError')) } catch { /* ignore */ }
      }
      reject(new Error('AbortError'))
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort)
      }
      if (activeTimer) clearTimeout(activeTimer)
      if (throttleTimer) { clearTimeout(throttleTimer); throttleTimer = null }
    }

    const attempt = (retryCount: number): void => {
      if (signal?.aborted) {
        cleanup()
        reject(new Error('AbortError'))
        return
      }
      const u = new URL(targetUrl)
      const isHttp = u.protocol === 'http:'
      const reqFn = isHttp ? httpRequest : httpsRequest
      const defaultPort = isHttp ? 80 : 443
      const fetchHeaders: Record<string, string> = {
        Referer: TV_REFERER,
        'User-Agent': USER_AGENT,
        'Accept-Encoding': 'identity'
      }
      if (privateWorker?.enabled && privateWorker.authToken?.trim()) {
        fetchHeaders['Authorization'] = `Bearer ${privateWorker.authToken.trim()}`
      }
      const req = reqFn(
        {
          method: 'GET',
          host: u.hostname,
          port: u.port || defaultPort,
          path: `${u.pathname}${u.search}`,
          agent: isHttp ? undefined : hlsKeepAliveAgent,
          headers: fetchHeaders
        },
        (resp: IncomingMessage) => {
          if (signal?.aborted) {
            resp.resume()
            cleanup()
            reject(new Error('AbortError'))
            return
          }
          if (resp.statusCode && (resp.statusCode < 200 || resp.statusCode >= 300)) {
            const sc = resp.statusCode
            resp.resume()
            // [P1-07 Fix] 对 429 / 5xx 临时错误做指数退避重试，避免瞬时限流导致整集失败
            if ((sc === 429 || sc >= 500) && retryCount < maxRetries) {
              const retryAfter = resp.headers['retry-after']
              const raSec = typeof retryAfter === 'string' && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter.trim()) : 0
              const delay = raSec > 0 ? Math.min(raSec * 1000, 15_000) : Math.pow(2, retryCount) * 1000
              console.warn(`[hls:segment] HTTP ${sc}，${delay / 1000}s 后重试 (${retryCount + 1}/${maxRetries})`)
              activeTimer = setTimeout(() => attempt(retryCount + 1), delay)
              return
            }
            cleanup()
            reject(new Error(`Segment HTTP ${sc}`))
            return
          }
          const chunks: Buffer[] = []
          let totalLen = 0
          resp.on('data', (c: Buffer) => {
            if (signal?.aborted) {
              resp.destroy(new Error('AbortError'))
              return
            }
            chunks.push(c)
            totalLen += c.length
            const delay = globalSpeedLimiter.acquireDelay(c.length)
            if (delay > 0 && !throttleTimer) {
              try { resp.pause() } catch { /* ignore */ }
              throttleTimer = setTimeout(() => {
                throttleTimer = null
                if (!signal?.aborted && !resp.destroyed) {
                  try { resp.resume() } catch { /* ignore */ }
                }
              }, delay)
            }
          })
          resp.on('end', () => {
            if (signal?.aborted) {
              cleanup()
              reject(new Error('AbortError'))
              return
            }
            const buf = Buffer.allocUnsafe(totalLen)
            let offset = 0
            for (const c of chunks) { c.copy(buf, offset); offset += c.length }
            cleanup()
            resolve(buf)
          })
          resp.on('error', (err: Error) => {
            if (signal?.aborted || err.message === 'AbortError') {
              cleanup()
              reject(new Error('AbortError'))
              return
            }
            if (retryCount < maxRetries && isRetryableNetErr(err)) {
              const delay = Math.pow(2, retryCount) * 1000
              console.warn(`[hls:segment] 网络错误，${delay / 1000}s 后重试 (${retryCount + 1}/${maxRetries}): ${sanitizeForLog(err.message)}`)
              activeTimer = setTimeout(() => attempt(retryCount + 1), delay)
            } else {
              cleanup()
              reject(err)
            }
          })
        }
      )
      activeReq = req
      req.setTimeout(60_000, () => req.destroy(new Error('segment timeout')))
      req.on('error', (err: Error) => {
        if (signal?.aborted || err.message === 'AbortError') {
          cleanup()
          reject(new Error('AbortError'))
          return
        }
        if (retryCount < maxRetries && isRetryableNetErr(err)) {
          const delay = Math.pow(2, retryCount) * 1000
          console.warn(`[hls:segment] 网络错误，${delay / 1000}s 后重试 (${retryCount + 1}/${maxRetries}): ${sanitizeForLog(err.message)}`)
          activeTimer = setTimeout(() => attempt(retryCount + 1), delay)
        } else {
          cleanup()
          reject(err)
        }
      })
      req.end()
    }
    attempt(0)
  })
}

// ─── ffmpeg remux ────────────────────────────────────────────

/** 无损 remux .ts → .mp4（只换容器，不重编码）。
 *  成功删除 .ts 返回 true；失败保留 .ts 返回 false。
 *  [Bug Fix] windowsHide:true：Electron 主进程是 GUI 子系统无控制台，Windows 下 spawn
 *  控制台程序若不隐藏会尝试分配新控制台，在杀软/AppContainer/权限策略下报 EPERM，
 *  表现为 remux 卡住、downloadModuleVideoNow 返回 "spawn EPERM"。 */
export async function remuxTsToMp4(tsPath: string, mp4Path: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) {
    try { unlinkSync(mp4Path) } catch { /* ignore */ }
    throw new Error('AbortError')
  }
  return new Promise<boolean>((resolve, reject) => {
    let proc: ChildProcess | null = null
    let abortListener: (() => void) | null = null

    if (signal) {
      abortListener = () => {
        if (proc) {
          try { proc.kill('SIGTERM') } catch { /* ignore */ }
        }
        try { unlinkSync(mp4Path) } catch { /* ignore */ }
        reject(new Error('AbortError'))
      }
      signal.addEventListener('abort', abortListener, { once: true })
    }

    const cleanup = () => {
      if (signal && abortListener) {
        signal.removeEventListener('abort', abortListener)
      }
    }

    try {
      proc = execFile(FFMPEG_PATH, [
        '-y', '-loglevel', 'error',
        '-i', tsPath,
        '-c', 'copy',
        '-bsf:a', 'aac_adtstoasc',
        '-movflags', '+faststart',
        mp4Path
      ], { timeout: 600_000, windowsHide: true }, (err) => {
        cleanup()
        if (proc) activeFfmpegProcesses.delete(proc)
        if (signal?.aborted) {
          try { unlinkSync(mp4Path) } catch { /* ignore */ }
          reject(new Error('AbortError'))
          return
        }
        if (err) {
          console.warn(`[hls:remux] ffmpeg 失败: ${(err as NodeJS.ErrnoException).code || ''} ${err.message}`)
          try { unlinkSync(mp4Path) } catch { /* ignore */ }
          resolve(false)
        } else {
          try { unlinkSync(tsPath) } catch { /* ignore */ }
          resolve(true)
        }
      })
      if (proc) activeFfmpegProcesses.add(proc)
    } catch (err) {
      cleanup()
      if (signal?.aborted) {
        reject(new Error('AbortError'))
        return
      }
      console.warn(`[hls:remux] execFile 同步抛出: ${err instanceof Error ? err.message : String(err)}`)
      resolve(false)
    }
  })
}

// ─── 提取纯音频 ────────────────────────────────────────────

/** 从视频/切片中提取纯音频 (AAC .m4a) */
export async function extractAudioFromVideo(
  srcPath: string,
  m4aPath: string,
  onProgress?: (p: HlsProgress) => void,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) {
    try { unlinkSync(m4aPath) } catch { /* ignore */ }
    throw new Error('AbortError')
  }
  onProgress?.({
    phase: 'transcoding',
    segmentsDone: 0,
    segmentsTotal: 0,
    bytesWritten: 0,
    message: '正在提取纯音频 (AAC .m4a)…'
  })

  return new Promise<boolean>((resolve, reject) => {
    let proc: ChildProcess | null = null
    let abortListener: (() => void) | null = null

    if (signal) {
      abortListener = () => {
        if (proc) {
          try { proc.kill('SIGTERM') } catch { /* ignore */ }
        }
        try { unlinkSync(m4aPath) } catch { /* ignore */ }
        reject(new Error('AbortError'))
      }
      signal.addEventListener('abort', abortListener, { once: true })
    }

    const cleanup = () => {
      if (signal && abortListener) {
        signal.removeEventListener('abort', abortListener)
      }
    }

    try {
      proc = execFile(FFMPEG_PATH, [
        '-y', '-loglevel', 'error',
        '-i', srcPath,
        '-vn',
        '-c:a', 'aac',
        '-b:a', '128k',
        m4aPath
      ], { timeout: 600_000, windowsHide: true }, (err) => {
        cleanup()
        if (proc) activeFfmpegProcesses.delete(proc)
        if (signal?.aborted) {
          try { unlinkSync(m4aPath) } catch { /* ignore */ }
          reject(new Error('AbortError'))
          return
        }
        if (err) {
          console.warn(`[hls:audio] ffmpeg 提取音频失败: ${err.message}`)
          try { unlinkSync(m4aPath) } catch { /* ignore */ }
          resolve(false)
        } else {
          try { unlinkSync(srcPath) } catch { /* ignore */ }
          resolve(true)
        }
      })
      if (proc) activeFfmpegProcesses.add(proc)
    } catch (err) {
      cleanup()
      if (signal?.aborted) {
        reject(new Error('AbortError'))
        return
      }
      console.warn(`[hls:audio] execFile 同步抛出: ${err instanceof Error ? err.message : String(err)}`)
      resolve(false)
    }
  })
}

// ─── 完整流程：捕获 m3u8 → 下载 → remux ─────────────────────

export async function downloadModuleVideo(
  ses: Electron.Session,
  iframeUrl: string,
  destDir: string,
  baseName: string,
  onProgress?: (p: HlsProgress) => void,
  isAudioOnly = false,
  signal?: AbortSignal
): Promise<{ path: string; format: 'mp4' | 'ts' | 'm4a'; skipped?: boolean }> {
  if (signal?.aborted) throw new Error('AbortError')

  const m4aPath = join(destDir, `${baseName}.m4a`)
  const mp4Path = join(destDir, `${baseName}.mp4`)
  const tsPath = join(destDir, `${baseName}.ts`)

  if (isAudioOnly && existsSync(m4aPath) && statSync(m4aPath).size > 0) {
    return { path: m4aPath, format: 'm4a', skipped: true }
  }
  if (!isAudioOnly && existsSync(mp4Path) && statSync(mp4Path).size > 0) {
    return { path: mp4Path, format: 'mp4', skipped: true }
  }
  if (existsSync(tsPath) && statSync(tsPath).size > 0) {
    if (isAudioOnly) {
      if (await extractAudioFromVideo(tsPath, m4aPath, onProgress, signal)) {
        return { path: m4aPath, format: 'm4a' }
      }
      throw new Error('音频提取失败，未能生成纯音频文件（已保留缓存便于重试）')
    } else if (await remuxTsToMp4(tsPath, mp4Path, signal)) {
      return { path: mp4Path, format: 'mp4' }
    }
    return { path: tsPath, format: 'ts' }
  }

  // 捕获 m3u8（透传 AbortSignal 支持及时取消）
  onProgress?.({ phase: 'capturing', segmentsDone: 0, segmentsTotal: 0, bytesWritten: 0, message: '正在捕获 m3u8 播放地址…' })
  const m3u8 = await captureM3u8(ses, iframeUrl, 20_000, signal)
  if (!m3u8) throw new Error('未捕获到 m3u8 播放地址')

  if (signal?.aborted) throw new Error('AbortError')

  // 下载 HLS segments
  onProgress?.({ phase: 'downloading', segmentsDone: 0, segmentsTotal: 0, bytesWritten: 0, message: '正在下载 HLS 切片…' })
  await downloadHls(ses, m3u8, tsPath, onProgress, 10, undefined, signal)

  if (signal?.aborted) throw new Error('AbortError')

  // remux / 纯音频（纯音频直接从 .ts 提取，避免冗余 remux 删除 .ts 导致回退失效）
  onProgress?.({ phase: 'remuxing', segmentsDone: 0, segmentsTotal: 0, bytesWritten: 0, message: '正在处理媒体格式…' })
  if (isAudioOnly) {
    const ok = await extractAudioFromVideo(tsPath, m4aPath, onProgress, signal)
    if (ok) return { path: m4aPath, format: 'm4a' }
    throw new Error('音频提取失败，未能生成纯音频文件（已保留缓存便于重试）')
  }
  if (await remuxTsToMp4(tsPath, mp4Path, signal)) {
    return { path: mp4Path, format: 'mp4' }
  }
  return { path: tsPath, format: 'ts' }
}

// ─── 课堂视频 HLS 下载管道 ──────────────────────────────────

export interface HlsOptions {
  session?: Electron.Session
  onProgress?: (p: HlsProgress) => void
  maxWorkers?: number
  isAudioOnly?: boolean
  privateWorker?: PrivateWorkerConfig
  signal?: AbortSignal
}

/** 完整 HLS 视频下载管道：下载 TS 切片并在本地通过 FFmpeg remux 为标准 MP4 文件 */
export async function downloadHlsVideo(
  m3u8Url: string,
  destMp4Path: string,
  options?: HlsOptions
): Promise<{ path: string; format: 'mp4' | 'ts' | 'm4a' }> {
  if (options?.signal?.aborted) {
    throw new Error('AbortError')
  }
  const ses = options?.session ?? (session && session.defaultSession ? session.defaultSession : ({} as Electron.Session))
  const isAudioOnly = options?.isAudioOnly || destMp4Path.endsWith('.m4a')
  const tsPath = destMp4Path.replace(/\.(mp4|m4a)$/, '') + '.ts'

  try {
    // 1. 下载 HLS 切片
    await downloadHls(
      ses,
      m3u8Url,
      tsPath,
      options?.onProgress,
      options?.maxWorkers,
      options?.privateWorker,
      options?.signal
    )

    if (options?.signal?.aborted) {
      throw new Error('AbortError')
    }

    // 2. 纯音频提取
    if (isAudioOnly) {
      const m4aPath = destMp4Path.endsWith('.m4a') ? destMp4Path : destMp4Path.replace(/\.mp4$/, '.m4a')
      options?.onProgress?.({
        phase: 'remuxing',
        segmentsDone: 0,
        segmentsTotal: 0,
        bytesWritten: 0,
        message: '正在提取纯音频 (AAC .m4a)…'
      })
      const audioOk = await extractAudioFromVideo(tsPath, m4aPath, options?.onProgress, options?.signal)
      if (options?.signal?.aborted) {
        throw new Error('AbortError')
      }
      if (audioOk) {
        return { path: m4aPath, format: 'm4a' }
      }
      throw new Error('音频提取失败，未能生成纯音频文件（已保留缓存便于重试）')
    }

    // 3. remux TS 到 MP4
    options?.onProgress?.({
      phase: 'remuxing',
      segmentsDone: 0,
      segmentsTotal: 0,
      bytesWritten: 0,
      message: '正在合并转码 MP4…'
    })

    const remuxOk = await remuxTsToMp4(tsPath, destMp4Path, options?.signal)
    if (options?.signal?.aborted) {
      throw new Error('AbortError')
    }
    if (remuxOk) {
      return { path: destMp4Path, format: 'mp4' }
    }

    // 若 FFmpeg remux 失败，保留真实 .ts 扩展名与路径，避免把 MPEG-TS 伪装为 .mp4
    return { path: tsPath, format: 'ts' }
  } catch (err) {
    if (options?.signal?.aborted || (err instanceof Error && err.message === 'AbortError')) {
      try { unlinkSync(tsPath) } catch { /* ignore */ }
      try { unlinkSync(destMp4Path) } catch { /* ignore */ }
      throw new Error('AbortError')
    }
    throw err
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('AbortError'))
      return
    }
    let timer: NodeJS.Timeout | null = null
    const onAbort = () => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(new Error('AbortError'))
    }
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }
    timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
  })
}
