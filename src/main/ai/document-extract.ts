import { inflateRawSync, inflateSync } from 'node:zlib'
import type Electron from 'electron'
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream
} from 'pdf-lib'
import { safeFetch } from '../canvas/safe-fetch'

const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024 // 25 MB 上限，防止误下超大扫描件撑爆内存
const MAX_EXTRACTED_CHARS = 40_000

export interface DocumentExtractResult {
  ok: boolean
  text?: string
  pageCount?: number
  scannedPdf?: boolean
  error?: string
}

export function isSupportedAiDocumentFileName(fileName: string): boolean {
  const lower = (fileName || '').trim().toLowerCase()
  return (
    lower.endsWith('.pdf') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.md') ||
    lower.endsWith('.markdown')
  )
}

function decodeHexToUnicode(hex: string): string {
  const clean = hex.replace(/\s+/g, '')
  if (clean.length === 0) return ''
  const padded = clean.length % 2 === 1 ? `0${clean}` : clean
  if (padded.length === 2) {
    return String.fromCharCode(parseInt(padded, 16))
  }
  let out = ''
  for (let i = 0; i + 3 < padded.length; i += 4) {
    const code = parseInt(padded.slice(i, i + 4), 16)
    if (Number.isFinite(code)) out += String.fromCharCode(code)
  }
  return out
}

interface FontCMap {
  map: Map<string, string>
  codeHexLen: number
}

function parseToUnicodeCMap(cmapStr: string): FontCMap {
  const map = new Map<string, string>()
  let codeHexLen = 2

  const bfcharBlocks = cmapStr.match(/beginbfchar[\s\S]*?endbfchar/g) || []
  for (const block of bfcharBlocks) {
    const pairRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g
    let m: RegExpExecArray | null
    while ((m = pairRe.exec(block)) !== null) {
      const src = m[1].toUpperCase()
      const dst = decodeHexToUnicode(m[2])
      if (src.length > codeHexLen) codeHexLen = src.length
      map.set(src, dst)
    }
  }

  const bfrangeBlocks = cmapStr.match(/beginbfrange[\s\S]*?endbfrange/g) || []
  for (const block of bfrangeBlocks) {
    const rangeRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([\s\S]*?)\])/g
    let m: RegExpExecArray | null
    while ((m = rangeRe.exec(block)) !== null) {
      const startHex = m[1].toUpperCase()
      const endHex = m[2].toUpperCase()
      const startCode = parseInt(startHex, 16)
      const endCode = parseInt(endHex, 16)
      const hexLen = startHex.length
      if (hexLen > codeHexLen) codeHexLen = hexLen
      if (!Number.isFinite(startCode) || !Number.isFinite(endCode) || endCode < startCode) continue
      const cappedEnd = Math.min(endCode, startCode + 4096)

      if (m[3]) {
        const dstStart = parseInt(m[3], 16)
        const dstLen = m[3].length
        for (let c = startCode; c <= cappedEnd; c++) {
          const srcKey = c.toString(16).toUpperCase().padStart(hexLen, '0')
          const dstHex = (dstStart + (c - startCode)).toString(16).toUpperCase().padStart(dstLen, '0')
          map.set(srcKey, decodeHexToUnicode(dstHex))
        }
      } else if (m[4]) {
        const targets = Array.from(m[4].matchAll(/<([0-9a-fA-F]+)>/g)).map(x => x[1])
        for (let i = 0; i < targets.length && startCode + i <= cappedEnd; i++) {
          const srcKey = (startCode + i).toString(16).toUpperCase().padStart(hexLen, '0')
          map.set(srcKey, decodeHexToUnicode(targets[i]))
        }
      }
    }
  }

  return { map, codeHexLen }
}

const MAX_PDF_INFLATE_BYTES = 16 * 1024 * 1024 // 单流 16MB 解压硬上限，防压缩炸弹 OOM（P1-20）

function decompressPdfStream(stream: PDFStream): Buffer {
  const rawBytes = stream instanceof PDFRawStream ? stream.getContents() : stream.getContents()
  const rawBuf = Buffer.from(rawBytes)
  const filter = stream.dict.get(PDFName.of('Filter'))
  const filterStr = filter ? String(filter) : ''
  if (!filterStr.includes('FlateDecode')) {
    return rawBuf
  }
  try {
    return inflateSync(rawBuf, { maxOutputLength: MAX_PDF_INFLATE_BYTES })
  } catch {
    try {
      return inflateRawSync(rawBuf, { maxOutputLength: MAX_PDF_INFLATE_BYTES })
    } catch {
      return Buffer.alloc(0)
    }
  }
}

function unescapePdfLiteralString(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    const next = raw[++i]
    if (next === undefined) break
    if (next === 'n') out += '\n'
    else if (next === 'r') out += '\r'
    else if (next === 't') out += '\t'
    else if (next === 'b') out += '\b'
    else if (next === 'f') out += '\f'
    else if (next === '\n' || next === '\r') {
      if (next === '\r' && raw[i + 1] === '\n') i++
    } else if (/[0-7]/.test(next)) {
      let oct = next
      if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) oct += raw[++i]
      if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) oct += raw[++i]
      out += String.fromCharCode(parseInt(oct, 8))
    } else {
      out += next
    }
  }
  return out
}

function decodeStringOperand(rawToken: string, cmap?: FontCMap): string {
  if (rawToken.startsWith('<') && rawToken.endsWith('>')) {
    const hex = rawToken.slice(1, -1).replace(/\s+/g, '').toUpperCase()
    if (!hex) return ''
    if (cmap && cmap.map.size > 0) {
      let out = ''
      const step = cmap.codeHexLen >= 4 && hex.length % 4 === 0 ? 4 : 2
      for (let i = 0; i < hex.length; i += step) {
        const key = hex.slice(i, i + step)
        const hit = cmap.map.get(key)
        if (hit !== undefined) {
          out += hit
        } else if (step === 4) {
          out += decodeHexToUnicode(key)
        } else {
          const code = parseInt(key, 16)
          if (code >= 32 && code < 127) out += String.fromCharCode(code)
        }
      }
      return out
    }
    if (hex.startsWith('FEFF')) {
      return decodeHexToUnicode(hex.slice(4))
    }
    const bytes: number[] = []
    for (let i = 0; i + 1 < hex.length; i += 2) {
      bytes.push(parseInt(hex.slice(i, i + 2), 16))
    }
    const looksLikeUtf16BeAscii =
      bytes.length >= 2 &&
      bytes.length % 2 === 0 &&
      bytes.filter((b, idx) => idx % 2 === 0 && b === 0).length >= bytes.length / 4
    if (looksLikeUtf16BeAscii) {
      return decodeHexToUnicode(hex)
    }
    return bytes
      .map(b => (b >= 32 && b !== 127 ? String.fromCharCode(b) : b === 9 || b === 10 || b === 13 ? String.fromCharCode(b) : ''))
      .join('')
  }

  if (rawToken.startsWith('(') && rawToken.endsWith(')')) {
    const inner = unescapePdfLiteralString(rawToken.slice(1, -1))
    if (cmap && cmap.map.size > 0) {
      let out = ''
      for (let i = 0; i < inner.length; i++) {
        const key2 = inner.charCodeAt(i).toString(16).toUpperCase().padStart(2, '0')
        if (cmap.codeHexLen === 4 && i + 1 < inner.length) {
          const key4 = key2 + inner.charCodeAt(i + 1).toString(16).toUpperCase().padStart(2, '0')
          const hit4 = cmap.map.get(key4)
          if (hit4 !== undefined) {
            out += hit4
            i++
            continue
          }
        }
        const hit2 = cmap.map.get(key2)
        out += hit2 !== undefined ? hit2 : inner[i]
      }
      return out
    }
    return inner
  }
  return ''
}

function extractTextFromContentStream(streamText: string, fontMaps: Map<string, FontCMap>): string {
  const chunks: string[] = []
  let currentFont = ''
  let i = 0
  const len = streamText.length
  const operandStack: string[] = []

  const readLiteral = (): string => {
    let depth = 1
    let buf = '('
    i++ // skip '('
    while (i < len && depth > 0) {
      const ch = streamText[i]
      if (ch === '\\') {
        buf += ch + (streamText[i + 1] ?? '')
        i += 2
        continue
      }
      if (ch === '(') depth++
      else if (ch === ')') depth--
      buf += ch
      i++
    }
    return buf
  }

  const readHex = (): string => {
    let buf = '<'
    i++
    while (i < len && streamText[i] !== '>') {
      buf += streamText[i++]
    }
    if (i < len && streamText[i] === '>') {
      buf += '>'
      i++
    }
    return buf
  }

  const readArray = (): string[] => {
    const items: string[] = []
    i++ // skip '['
    while (i < len) {
      const ch = streamText[i]
      if (ch === ']') {
        i++
        break
      }
      if (/\s/.test(ch)) {
        i++
        continue
      }
      if (ch === '(') {
        items.push(readLiteral())
      } else if (ch === '<' && streamText[i + 1] !== '<') {
        items.push(readHex())
      } else {
        let tok = ''
        while (i < len && !/[\s[\]()<>]/.test(streamText[i])) {
          tok += streamText[i++]
        }
        if (tok) items.push(tok)
        else i++
      }
    }
    return items
  }

  while (i < len) {
    const ch = streamText[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === '%') {
      while (i < len && streamText[i] !== '\n' && streamText[i] !== '\r') i++
      continue
    }
    if (ch === '(') {
      operandStack.push(readLiteral())
      continue
    }
    if (ch === '<') {
      if (streamText[i + 1] === '<') {
        i += 2
        continue
      }
      operandStack.push(readHex())
      continue
    }
    if (ch === '>') {
      if (streamText[i + 1] === '>') i += 2
      else i++
      continue
    }
    if (ch === '[') {
      const arrItems = readArray()
      operandStack.push(JSON.stringify(arrItems))
      continue
    }

    let token = ''
    while (i < len && !/[\s[\]()<>%]/.test(streamText[i])) {
      token += streamText[i++]
    }
    if (!token) {
      i++
      continue
    }

    if (token === 'Tf') {
      if (operandStack.length >= 2) {
        const fontName = operandStack[operandStack.length - 2]
        if (fontName.startsWith('/')) currentFont = fontName.slice(1)
      }
      operandStack.length = 0
    } else if (token === 'Tj' || token === "'" || token === '"') {
      const strTok = operandStack.pop() || ''
      const decoded = decodeStringOperand(strTok, fontMaps.get(currentFont))
      if (decoded) chunks.push(token === "'" || token === '"' ? `\n${decoded}` : decoded)
      operandStack.length = 0
    } else if (token === 'TJ') {
      const rawArr = operandStack.pop() || '[]'
      try {
        const arr = JSON.parse(rawArr) as string[]
        const cmap = fontMaps.get(currentFont)
        let piece = ''
        for (const el of arr) {
          if (el.startsWith('(') || el.startsWith('<')) {
            piece += decodeStringOperand(el, cmap)
          } else {
            const num = Number(el)
            if (Number.isFinite(num) && num <= -180) piece += ' '
          }
        }
        if (piece) chunks.push(piece)
      } catch {
        /* ignore malformed array */
      }
      operandStack.length = 0
    } else if (token === 'T*' || token === 'Td' || token === 'TD' || token === 'ET') {
      if (chunks.length > 0 && !chunks[chunks.length - 1].endsWith('\n')) {
        chunks.push('\n')
      }
      operandStack.length = 0
    } else if (
      token === 'BT' ||
      token === 'Tm' ||
      token === 'cm' ||
      token === 'q' ||
      token === 'Q' ||
      token === 'rg' ||
      token === 'RG' ||
      token === 're' ||
      token === 'f' ||
      token === 'S'
    ) {
      operandStack.length = 0
    } else {
      operandStack.push(token)
      if (operandStack.length > 16) operandStack.shift()
    }
  }

  return chunks
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 从本地/已下载的文件 Buffer 提取文本（支持 .txt / .md / .markdown 与含文字层的 .pdf）。
 */
export async function extractTextFromDocumentBuffer(
  buf: Buffer,
  fileName: string
): Promise<DocumentExtractResult> {
  const lower = (fileName || '').trim().toLowerCase()
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.markdown')) {
    const text = buf.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim()
    if (!text) {
      return { ok: false, error: '文档内容为空，无法生成总结' }
    }
    return { ok: true, text: text.slice(0, MAX_EXTRACTED_CHARS), pageCount: 1 }
  }

  if (!lower.endsWith('.pdf')) {
    return { ok: false, error: '当前仅支持对 PDF、TXT、Markdown 文档提取文本进行 AI 总结' }
  }

  try {
    const doc = await PDFDocument.load(buf, { ignoreEncryption: true })
    const pages = doc.getPages()
    const context = doc.context
    const pageTexts: string[] = []
    let totalChars = 0

    for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
      const page = pages[pageIdx]
      const fontMaps = new Map<string, FontCMap>()

      const resources = page.node.lookupMaybe(PDFName.of('Resources'), PDFDict)
      const fonts = resources?.lookupMaybe(PDFName.of('Font'), PDFDict)
      if (fonts) {
        for (const [fontKey, fontVal] of fonts.entries()) {
          const fontName = fontKey.decodeText ? fontKey.decodeText() : String(fontKey).replace(/^\//, '')
          const fontDict = fontVal instanceof PDFRef ? context.lookupMaybe(fontVal, PDFDict) : fontVal instanceof PDFDict ? fontVal : undefined
          const toUnicodeObj = fontDict?.get(PDFName.of('ToUnicode'))
          const toUnicodeStream =
            toUnicodeObj instanceof PDFRef
              ? context.lookup(toUnicodeObj)
              : toUnicodeObj
          if (toUnicodeStream instanceof PDFStream) {
            const cmapBuf = decompressPdfStream(toUnicodeStream)
            fontMaps.set(fontName, parseToUnicodeCMap(cmapBuf.toString('latin1')))
          }
        }
      }

      const contentsObj = page.node.get(PDFName.of('Contents'))
      const streams: PDFStream[] = []
      const collectStream = (obj: unknown): void => {
        const resolved = obj instanceof PDFRef ? context.lookup(obj) : obj
        if (resolved instanceof PDFStream) {
          streams.push(resolved)
        } else if (resolved instanceof PDFArray) {
          for (let j = 0; j < resolved.size(); j++) {
            collectStream(resolved.get(j))
          }
        }
      }
      collectStream(contentsObj)

      const pageParts: string[] = []
      for (const s of streams) {
        const inflated = decompressPdfStream(s)
        const extracted = extractTextFromContentStream(inflated.toString('latin1'), fontMaps)
        if (extracted) pageParts.push(extracted)
      }

      const pageText = pageParts.join('\n').trim()
      if (pageText) {
        pageTexts.push(`【第 ${pageIdx + 1} 页】\n${pageText}`)
        totalChars += pageText.length
        if (totalChars >= MAX_EXTRACTED_CHARS) break
      }
    }

    const joined = pageTexts.join('\n\n').slice(0, MAX_EXTRACTED_CHARS).trim()
    if (!joined) {
      return {
        ok: false,
        pageCount: pages.length,
        scannedPdf: true,
        error: '该 PDF 似乎是纯图片扫描件（未包含可提取文字层），暂无法直接提取文本；可在上方粘贴关键内容后生成总结'
      }
    }

    return { ok: true, text: joined, pageCount: pages.length }
  } catch (err) {
    return {
      ok: false,
      error: `解析 PDF 文本失败：${err instanceof Error ? err.message : String(err)}`
    }
  }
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
    return { ok: false, error: '当前仅支持 PDF、TXT、Markdown 课件在线提取与 AI 总结' }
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
    const ab = await resp.arrayBuffer()
    if (ab.byteLength > MAX_DOCUMENT_BYTES) {
      return { ok: false, error: '该课件体积超过 25 MB，暂不支持直接在线全文提取总结' }
    }
    return await extractTextFromDocumentBuffer(Buffer.from(ab), fileName)
  } catch (err) {
    if (signal?.aborted) return { ok: false, error: '已取消生成' }
    return { ok: false, error: `下载课件用于分析失败：${err instanceof Error ? err.message : String(err)}` }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
