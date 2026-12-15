import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, isAbsolute, normalize } from 'node:path'
import { Readable } from 'node:stream'
import { normalizeComparePath } from './paths'

const MEDIA_MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg'
}

const allowedMediaKeys = new Set<string>()

export function isSupportedMediaExtension(filePath: string): boolean {
  return extname(filePath).toLowerCase() in MEDIA_MIME_BY_EXT
}

export function getMediaMimeType(filePath: string): string {
  return MEDIA_MIME_BY_EXT[extname(filePath).toLowerCase()] || 'application/octet-stream'
}

/**
 * 校验并登记可经 sjtu-media:// 回放的本机已下载音视频文件。
 * 仅允许安全绝对路径、受支持的音视频扩展名且确实存在于磁盘上的常规文件。
 */
export function registerPlayableMediaPath(filePath: string): string | null {
  if (typeof filePath !== 'string') return null
  const trimmed = filePath.trim()
  if (!trimmed || trimmed.includes('\0') || !isAbsolute(trimmed)) return null
  const normalized = normalize(trimmed)
  if (!isSupportedMediaExtension(normalized)) return null
  try {
    if (!existsSync(normalized) || !statSync(normalized).isFile()) return null
  } catch {
    return null
  }
  allowedMediaKeys.add(normalizeComparePath(normalized))
  return normalized
}

export function isPlayableMediaPathAllowed(filePath: string): boolean {
  if (!filePath || filePath.includes('\0') || !isAbsolute(filePath)) return false
  return allowedMediaKeys.has(normalizeComparePath(normalize(filePath)))
}

export function toMediaProtocolUrl(filePath: string): string {
  return `sjtu-media://local?path=${encodeURIComponent(filePath)}`
}

export function clearAllowedMediaPathsForTest(): void {
  allowedMediaKeys.clear()
}

/**
 * 解析 HTTP Range 请求头（支持 bytes=start-end、bytes=start- 与 bytes=-suffix）。
 */
export function parseByteRange(
  rangeHeader: string | null,
  fileSize: number
): { start: number; end: number } | 'unsatisfiable' | null {
  if (!rangeHeader) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!match) return null
  const [, rawStart, rawEnd] = match
  if (rawStart === '' && rawEnd === '') return null

  if (fileSize <= 0) return 'unsatisfiable'

  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) return 'unsatisfiable'
    const start = Math.max(0, fileSize - suffix)
    return { start, end: fileSize - 1 }
  }

  const start = Number(rawStart)
  const end = rawEnd === '' ? fileSize - 1 : Math.min(fileSize - 1, Number(rawEnd))
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || start > end) {
    return 'unsatisfiable'
  }
  return { start, end }
}

/**
 * 根据 Range 请求构造支持视频时间轴拖动跳转的流式响应。
 */
export function buildMediaResponse(filePath: string, rangeHeader: string | null): Response {
  if (!isPlayableMediaPathAllowed(filePath)) {
    return new Response('Forbidden', { status: 403 })
  }
  let size: number
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return new Response('Not Found', { status: 404 })
    size = st.size
  } catch {
    return new Response('Not Found', { status: 404 })
  }

  const contentType = getMediaMimeType(filePath)
  const parsedRange = parseByteRange(rangeHeader, size)
  if (parsedRange === 'unsatisfiable') {
    return new Response('Range Not Satisfiable', {
      status: 416,
      headers: { 'Content-Range': `bytes */${size}` }
    })
  }

  if (parsedRange) {
    const { start, end } = parsedRange
    const nodeStream = createReadStream(filePath, { start, end })
    const webStream = Readable.toWeb(nodeStream) as ReadableStream
    return new Response(webStream, {
      status: 206,
      headers: {
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${size}`
      }
    })
  }

  const nodeStream = createReadStream(filePath)
  const webStream = Readable.toWeb(nodeStream) as ReadableStream
  return new Response(webStream, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(size)
    }
  })
}

export async function handleMediaProtocolRequest(request: Request): Promise<Response> {
  try {
    const parsed = new URL(request.url)
    const targetPath = parsed.searchParams.get('path') || ''
    return buildMediaResponse(targetPath, request.headers.get('range'))
  } catch {
    return new Response('Bad Request', { status: 400 })
  }
}
