import { existsSync } from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { inflateRawSync } from 'node:zlib'
import type Electron from 'electron'
import { safeFetch } from '../canvas/safe-fetch'
import {
  MAX_DOCUMENT_BYTES,
  MAX_EXTRACTED_CHARS,
  extractPdfBufferInProcess,
  type DocumentExtractResult
} from './pdf-extract-core'

export type { DocumentExtractResult }

const PDF_WORKER_TIMEOUT_MS = 30_000
const MAX_DOCX_XML_BYTES = 16 * 1024 * 1024

export function isSupportedAiDocumentFileName(fileName: string): boolean {
  const lower = (fileName || '').trim().toLowerCase()
  return (
    lower.endsWith('.pdf') ||
    lower.endsWith('.docx') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.md') ||
    lower.endsWith('.markdown')
  )
}

function decodeBasicXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
}

/** 轻量无依赖读取 .docx (OOXML ZIP) 中的 word/document.xml 纯文本 */
export function extractDocxBufferText(buf: Buffer): DocumentExtractResult {
  if (buf.byteLength > MAX_DOCUMENT_BYTES) {
    return { ok: false, error: '该 Word 文档体积超过 25 MB，暂不支持直接全文提取' }
  }
  if (buf.byteLength < 22 || buf.readUInt32LE(0) !== 0x04034b50) {
    return { ok: false, error: '不是有效的 .docx 文档格式' }
  }
  // 定位 End of Central Directory (0x06054b50)
  const minPos = Math.max(0, buf.byteLength - 65557)
  let eocdOffset = -1
  for (let i = buf.byteLength - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    return { ok: false, error: '无法解析 .docx 压缩目录结构' }
  }
  const cdSize = buf.readUInt32LE(eocdOffset + 12)
  const cdOffset = buf.readUInt32LE(eocdOffset + 16)
  if (cdOffset + cdSize > buf.byteLength) {
    return { ok: false, error: '.docx 目录偏移异常，文件可能已损坏' }
  }

  let cursor = cdOffset
  const cdEnd = cdOffset + cdSize
  let xmlText = ''
  while (cursor + 46 <= cdEnd) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) break
    const method = buf.readUInt16LE(cursor + 10)
    const compSize = buf.readUInt32LE(cursor + 20)
    const uncompSize = buf.readUInt32LE(cursor + 24)
    const nameLen = buf.readUInt16LE(cursor + 28)
    const extraLen = buf.readUInt16LE(cursor + 30)
    const commentLen = buf.readUInt16LE(cursor + 32)
    const localHeaderOffset = buf.readUInt32LE(cursor + 42)
    const entryName = buf.toString('utf8', cursor + 46, cursor + 46 + nameLen)
    cursor += 46 + nameLen + extraLen + commentLen

    if (entryName !== 'word/document.xml') continue
    if (uncompSize > MAX_DOCX_XML_BYTES || compSize > MAX_DOCUMENT_BYTES) {
      return { ok: false, error: 'Word 正文 XML 过大，暂不支持直接提取' }
    }
    if (localHeaderOffset + 30 > buf.byteLength || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      return { ok: false, error: '.docx 正文条目头异常' }
    }
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26)
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen
    const dataEnd = dataStart + compSize
    if (dataEnd > buf.byteLength) {
      return { ok: false, error: '.docx 正文数据截断' }
    }
    const rawSlice = buf.subarray(dataStart, dataEnd)
    try {
      const inflated =
        method === 0
          ? rawSlice
          : method === 8
            ? inflateRawSync(rawSlice, { maxOutputLength: MAX_DOCX_XML_BYTES })
            : null
      if (!inflated) {
        return { ok: false, error: `不支持的 .docx 压缩方式 (${method})` }
      }
      xmlText = inflated.toString('utf8')
      break
    } catch (err) {
      return { ok: false, error: `解压 Word 正文失败：${err instanceof Error ? err.message : String(err)}` }
    }
  }

  if (!xmlText) {
    return { ok: false, error: '未在 .docx 中找到正文内容' }
  }
  const plain = decodeBasicXmlEntities(
    xmlText
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tr>/g, '\n')
      .replace(/<\/w:tc>/g, '\t')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  if (!plain) {
    return { ok: false, error: 'Word 文档正文为空' }
  }
  return { ok: true, text: plain.slice(0, MAX_EXTRACTED_CHARS), pageCount: 1 }
}

function resolvePdfWorkerScriptPath(): string | null {
  try {
    const candidate = path.join(__dirname, 'pdf-extract-worker.js')
    if (existsSync(candidate)) return candidate
  } catch {
    /* ignore */
  }
  return null
}

export interface PdfWorkerOptions {
  signal?: AbortSignal
  timeoutMs?: number
  workerPath?: string | null
  fallbackToInProcess?: boolean
}

function runPdfExtractionInWorker(
  bytes: Uint8Array,
  workerPath: string,
  opts: PdfWorkerOptions = {}
): Promise<DocumentExtractResult> {
  const timeoutMs = Math.max(50, opts.timeoutMs ?? PDF_WORKER_TIMEOUT_MS)
  if (opts.signal?.aborted) {
    return Promise.resolve({ ok: false, error: '已取消生成' })
  }

  return new Promise<DocumentExtractResult>(resolve => {
    let settled = false
    let worker: Worker | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    const finish = (result: DocumentExtractResult): void => {
      if (settled) return
      settled = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      opts.signal?.removeEventListener('abort', onAbort)
      if (worker) {
        const w = worker
        worker = null
        void w.terminate().catch(() => undefined)
      }
      resolve(result)
    }

    const onAbort = (): void => {
      finish({ ok: false, error: '已取消生成' })
    }

    try {
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      worker = new Worker(workerPath, {
        workerData: { bytes: copy },
        transferList: [copy.buffer]
      })
    } catch (err) {
      if (opts.fallbackToInProcess !== false) {
        void extractPdfBufferInProcess(bytes).then(finish, fallbackErr =>
          finish({
            ok: false,
            error: `解析 PDF 文本失败：${fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)}`
          })
        )
        return
      }
      finish({
        ok: false,
        error: `启动 PDF 解析线程失败：${err instanceof Error ? err.message : String(err)}`
      })
      return
    }

    opts.signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      finish({ ok: false, error: '解析 PDF 文本超时，请尝试拆分课件或粘贴关键内容后总结' })
    }, timeoutMs)

    worker.once('message', (msg: DocumentExtractResult) => {
      if (msg && typeof msg === 'object' && typeof msg.ok === 'boolean') {
        finish(msg)
      } else {
        finish({ ok: false, error: 'PDF 工作线程返回格式异常' })
      }
    })

    worker.once('error', err => {
      if (opts.fallbackToInProcess !== false && !opts.signal?.aborted) {
        void extractPdfBufferInProcess(bytes).then(finish, fallbackErr =>
          finish({
            ok: false,
            error: `解析 PDF 文本失败：${fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)}`
          })
        )
        return
      }
      finish({
        ok: false,
        error: `解析 PDF 文本失败：${err instanceof Error ? err.message : String(err)}`
      })
    })

    worker.once('exit', code => {
      if (!settled) {
        finish({
          ok: false,
          error: `PDF 解析线程异常退出 (code ${code})`
        })
      }
    })
  })
}

/**
 * 从本地/已下载的文件 Buffer 提取文本（支持 .txt / .md / .markdown 与含文字层的 .pdf）。
 * PDF 解析优先在 Node worker_threads 子线程执行（避免大文件阻塞主进程事件循环），
 * 若在 Vitest / 开发态找不到编译后的 worker 脚本则安全回退到同实现函数。
 */
export async function extractTextFromDocumentBuffer(
  buf: Buffer,
  fileName: string,
  opts?: PdfWorkerOptions
): Promise<DocumentExtractResult> {
  if (opts?.signal?.aborted) {
    return { ok: false, error: '已取消生成' }
  }
  const lower = (fileName || '').trim().toLowerCase()
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.markdown')) {
    const text = buf.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim()
    if (!text) {
      return { ok: false, error: '文档内容为空，无法生成总结' }
    }
    return { ok: true, text: text.slice(0, MAX_EXTRACTED_CHARS), pageCount: 1 }
  }

  if (lower.endsWith('.docx')) {
    return extractDocxBufferText(buf)
  }

  if (!lower.endsWith('.pdf')) {
    return { ok: false, error: '当前仅支持对 PDF、Word (.docx)、TXT、Markdown 文档提取文本' }
  }

  if (buf.byteLength > MAX_DOCUMENT_BYTES) {
    return { ok: false, error: '该课件体积超过 25 MB，暂不支持直接在线全文提取总结' }
  }

  const workerPath = opts?.workerPath !== undefined ? opts.workerPath : resolvePdfWorkerScriptPath()
  if (workerPath) {
    return runPdfExtractionInWorker(buf, workerPath, opts)
  }

  return extractPdfBufferInProcess(buf)
}

/**
 * 使用已登录的 Canvas/交大会话拉取远程课件文件并提取正文文本。
 */
export async function extractRemoteDocumentText(
  session: Electron.Session,
  url: string,
  fileName: string,
  signal?: AbortSignal
): Promise<DocumentExtractResult> {
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, error: '无效的课件下载地址' }
  }
  if (!isSupportedAiDocumentFileName(fileName)) {
    return { ok: false, error: '当前仅支持 PDF、Word (.docx)、TXT、Markdown 课件在线提取' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  const onAbort = (): void => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const resp = await safeFetch(session, url, { signal: controller.signal })
    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403) {
        return { ok: false, error: '课件访问权限不足或交大登录已失效，请刷新或重新登录' }
      }
      return { ok: false, error: `读取课件失败 (HTTP ${resp.status})` }
    }
    const contentLength = Number(resp.headers.get('content-length') || 0)
    if (contentLength > MAX_DOCUMENT_BYTES) {
      return { ok: false, error: '该课件体积超过 25 MB，暂不支持直接在线全文提取总结' }
    }
    let buf: Buffer
    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader()
      const chunks: Uint8Array[] = []
      let totalBytes = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value) continue
          totalBytes += value.byteLength
          if (totalBytes > MAX_DOCUMENT_BYTES) {
            await reader.cancel().catch(() => undefined)
            return { ok: false, error: '该课件体积超过 25 MB，暂不支持直接在线全文提取总结' }
          }
          chunks.push(value)
        }
      } finally {
        reader.releaseLock()
      }
      buf = Buffer.concat(chunks, totalBytes)
    } else {
      const ab = await resp.arrayBuffer()
      if (ab.byteLength > MAX_DOCUMENT_BYTES) {
        return { ok: false, error: '该课件体积超过 25 MB，暂不支持直接在线全文提取总结' }
      }
      buf = Buffer.from(ab)
    }
    return await extractTextFromDocumentBuffer(buf, fileName, { signal: controller.signal })
  } catch (err) {
    if (signal?.aborted) return { ok: false, error: '已取消生成' }
    return { ok: false, error: `下载课件用于分析失败：${err instanceof Error ? err.message : String(err)}` }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
