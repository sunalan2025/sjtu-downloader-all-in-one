/**
 * Canvas 课堂实录 AI 语音逐字稿与字幕导出引擎 (ASR Transcript & SRT Generator)
 *
 * 1. 对接交大录播中台 v.sjtu.edu.cn AI 语音识别 (ASR) 翻译接口；
 * 2. 将毫秒级时间戳转换为工业级 RFC SubRip (.srt) 外挂字幕文件；
 * 3. 编译图文时间轴课堂复习笔记 (.md)；
 * 4. 产物与课堂视频 MP4 同名同目录保存，主流播放器双击自动挂载同名字幕。
 */
import type Electron from 'electron'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type {
  CanvasLectureTextSummary,
  CanvasMindmapNode,
  CanvasSummaryDocumentSkim
} from '../../shared/types'
import { safeFetch } from './safe-fetch'
import {
  formatMindmapOutlineMarkdown,
  formatTimelineMs,
  sanitizeFsName,
  resolveArchiveFolderSegments
} from '../../shared/utils'

export interface AiTranscriptRawItem {
  startTime?: number | string
  beginTime?: number | string
  start?: number | string
  endTime?: number | string
  end?: number | string
  text?: string
  content?: string
  sentence?: string
  words?: string
}

export interface AiTranscriptItem {
  startTime: number // 毫秒
  endTime: number   // 毫秒
  text: string
}

export interface TranscriptMetadata {
  courseName: string
  lectureName: string
  teacher?: string
  classroom?: string
  beginTime?: string
  date?: string
}

/**
 * 将毫秒时间戳转换为标准 SRT 时间码格式: HH:mm:ss,SSS
 * 例如 123456 -> 00:02:03,456
 */
export function formatSrtTime(ms: number): string {
  const safeMs = Math.max(0, Math.floor(Number.isFinite(ms) ? ms : 0))
  const hours = Math.floor(safeMs / 3600000)
  const minutes = Math.floor((safeMs % 3600000) / 60000)
  const seconds = Math.floor((safeMs % 60000) / 1000)
  const millis = safeMs % 1000

  const hh = String(hours).padStart(2, '0')
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')
  const sss = String(millis).padStart(3, '0')

  return `${hh}:${mm}:${ss},${sss}`
}

/**
 * 将毫秒时间戳转换为便于阅读的分钟/秒时间轴标题: HH:mm:ss 或 mm:ss
 * 例如 83000 -> 01:23
 */
export const formatTimelineTime = formatTimelineMs

/**
 * 标准化 ASR 原始片段数组
 */
export function normalizeTranscriptItems(rawList: unknown): AiTranscriptItem[] {
  if (!Array.isArray(rawList)) return []

  const items: AiTranscriptItem[] = []
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as AiTranscriptRawItem

    const text = (r.text || r.content || r.sentence || r.words || '').trim()
    if (!text) continue

    const startVal = Number(r.startTime ?? r.beginTime ?? r.start ?? 0)
    const endVal = Number(r.endTime ?? r.end ?? startVal + 2000)

    const startTime = Math.max(0, isNaN(startVal) ? 0 : startVal)
    const endTime = Math.max(startTime, isNaN(endVal) ? startTime + 2000 : endVal)

    items.push({ startTime, endTime, text })
  }

  // 按开始时间排序
  items.sort((a, b) => a.startTime - b.startTime)
  return items
}

/**
 * 将 AI 语音切片编译为工业级 SubRip (.srt) 文本
 */
export function convertAiTranscriptToSrt(items: AiTranscriptItem[]): string {
  if (items.length === 0) return ''

  const blocks: string[] = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const seq = i + 1
    const timecode = `${formatSrtTime(item.startTime)} --> ${formatSrtTime(item.endTime)}`
    blocks.push(`${seq}\r\n${timecode}\r\n${item.text}\r\n`)
  }

  return blocks.join('\r\n')
}

/**
 * 将 Canvas 思维导图递归节点编译为清晰的 Markdown 树状大纲
 */
export function convertMindmapToMarkdown(nodes: CanvasMindmapNode[], depth = 0): string {
  return formatMindmapOutlineMarkdown(nodes, depth)
}

export interface TranscriptMarkdownExtra {
  officialSummary?: CanvasLectureTextSummary | null
  aiSummaryMarkdown?: string
}

/**
 * 将 AI 语音切片编译为结构化 Markdown 图文时间轴复习笔记
 */
export function convertAiTranscriptToMarkdown(
  items: AiTranscriptItem[],
  meta: TranscriptMetadata,
  extra?: TranscriptMarkdownExtra
): string {
  const lines: string[] = []

  lines.push(`# ${meta.lectureName} - AI 课堂语音逐字稿与复习笔记`)
  lines.push('')
  lines.push('## 基本信息')
  lines.push(`- **所属课程**: ${meta.courseName}`)
  lines.push(`- **讲次标题**: ${meta.lectureName}`)
  if (meta.teacher) lines.push(`- **主讲教师**: ${meta.teacher}`)
  if (meta.classroom) lines.push(`- **授课教室**: ${meta.classroom}`)
  if (meta.beginTime) lines.push(`- **授课时间**: ${meta.beginTime}`)
  lines.push(`- **语音段落总数**: ${items.length} 段`)
  lines.push('')

  const official = extra?.officialSummary
  if (official?.summary) {
    const { keyPoints, fullOverview, documentSkims } = official.summary
    if (keyPoints.length > 0 || fullOverview || documentSkims.length > 0) {
      lines.push('---')
      lines.push('')
      lines.push('## 内容概要与关键词')
      lines.push('')
      if (keyPoints.length > 0) {
        lines.push(`- **节次关键词**: ${keyPoints.join('、')}`)
        lines.push('')
      }
      if (fullOverview) {
        lines.push(fullOverview)
        lines.push('')
      }
      if (documentSkims.length > 0) {
        lines.push('## 章节导航')
        lines.push('')
        for (const skim of documentSkims) {
          const ts = skim.timeRanges?.[0]?.start
          const tsPrefix = typeof ts === 'number' && Number.isFinite(ts) ? `[${formatTimelineTime(ts)}] ` : ''
          lines.push(`### ${tsPrefix}${skim.overview}`)
          if (skim.content) lines.push(skim.content)
          lines.push('')
        }
      }
    }
  }

  if (official?.mindmap?.nodes?.length) {
    const mindmapMd = convertMindmapToMarkdown(official.mindmap.nodes)
    if (mindmapMd) {
      lines.push('---')
      lines.push('')
      lines.push('## 思维导图大纲')
      lines.push('')
      lines.push(mindmapMd)
      lines.push('')
    }
  }

  if (extra?.aiSummaryMarkdown?.trim()) {
    lines.push('---')
    lines.push('')
    lines.push('## AI 课堂重点总结')
    lines.push('')
    lines.push(extra.aiSummaryMarkdown.trim())
    lines.push('')
  }

  lines.push('---')
  lines.push('')
  lines.push('## 课堂时间轴逐字纪要')
  lines.push('')

  if (items.length === 0) {
    lines.push('*(本讲课堂实录暂未生成语音识别逐字稿)*')
    lines.push('')
    return lines.join('\n')
  }

  // 聚合同一分钟或相近时间段的发言，排版更自然
  for (const item of items) {
    const timeStr = formatTimelineTime(item.startTime)
    lines.push(`### [${timeStr}]`)
    lines.push(item.text)
    lines.push('')
  }

  return lines.join('\n')
}

export function normalizeTextSummary(
  rawData: unknown,
  fallbackCourseId: string | number
): CanvasLectureTextSummary | null {
  if (!rawData || typeof rawData !== 'object') return null
  const r = rawData as Record<string, unknown>

  const normalizeNodes = (list: unknown): CanvasMindmapNode[] => {
    if (!Array.isArray(list)) return []
    const out: CanvasMindmapNode[] = []
    for (const node of list) {
      if (!node || typeof node !== 'object') continue
      const n = node as Record<string, unknown>
      const label = typeof n.label === 'string' ? n.label.trim() : ''
      if (!label) continue
      const timeRanges = Array.isArray(n.timeRanges)
        ? n.timeRanges
            .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
            .map(t => ({ start: Number(t.start) || 0, end: Number(t.end) || 0 }))
        : undefined
      const children = Array.isArray(n.children) ? normalizeNodes(n.children) : null
      out.push({
        id: String(n.id ?? out.length + 1),
        label,
        timeRanges,
        children
      })
    }
    return out
  }

  const rawMindmap = r.mindmap as Record<string, unknown> | undefined
  const mindmapNodes = normalizeNodes(rawMindmap?.nodes)
  const rawSummary = r.summary as Record<string, unknown> | undefined
  const keyPoints = Array.isArray(rawSummary?.keyPoints)
    ? rawSummary.keyPoints.filter((k): k is string => typeof k === 'string' && Boolean(k.trim()))
    : []
  const fullOverview = typeof rawSummary?.fullOverview === 'string' ? rawSummary.fullOverview.trim() : ''
  const documentSkims: CanvasSummaryDocumentSkim[] = Array.isArray(rawSummary?.documentSkims)
    ? rawSummary.documentSkims
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map(s => ({
          overview: typeof s.overview === 'string' ? s.overview.trim() : '',
          content: typeof s.content === 'string' ? s.content.trim() : '',
          timeRanges: Array.isArray(s.timeRanges)
            ? s.timeRanges
                .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
                .map(t => ({ start: Number(t.start) || 0, end: Number(t.end) || 0 }))
            : undefined
        }))
        .filter(s => s.overview || s.content)
    : []

  if (mindmapNodes.length === 0 && keyPoints.length === 0 && !fullOverview && documentSkims.length === 0) {
    return null
  }

  return {
    courId: Number(r.courId ?? fallbackCourseId) || 0,
    id: typeof r.id === 'string' ? r.id : undefined,
    mindmap: mindmapNodes.length > 0 ? { nodes: mindmapNodes } : undefined,
    summary:
      keyPoints.length > 0 || fullOverview || documentSkims.length > 0
        ? { keyPoints, fullOverview, documentSkims }
        : undefined
  }
}

/**
 * 抓取单讲课堂实录的官方 AI 概要与思维导图数据 (/v1/course/ai/textSummary/{courseId})
 */
export async function fetchCanvasTextSummary(
  ses: Electron.Session,
  token: string,
  courseId: string | number
): Promise<CanvasLectureTextSummary | null> {
  try {
    const url = `https://v.sjtu.edu.cn/jy-application-resourcemanage/v1/course/ai/textSummary/${encodeURIComponent(String(courseId))}`
    const resp = await safeFetch(ses, url, {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain, */*',
        Authorization: `Bearer ${token}`,
        Referer: 'https://v.sjtu.edu.cn/'
      }
    })
    if (!resp.ok) {
      console.warn(`[transcript] fetchCanvasTextSummary courseId=${courseId} HTTP ${resp.status}`)
      return null
    }
    const json = (await resp.json()) as { data?: unknown }
    return normalizeTextSummary(json?.data ?? json, courseId)
  } catch (err) {
    console.warn(`[transcript] fetchCanvasTextSummary courseId=${courseId} 异常:`, err)
    return null
  }
}

/**
 * 导出单讲 Canvas 官方 AI 概要 Word 文档 (.docx)
 */
export async function exportCanvasSummaryDocx(
  ses: Electron.Session,
  token: string,
  courseId: string | number,
  destPath: string
): Promise<{ ok: boolean; path?: string; error?: string }> {
  try {
    const url = `https://v.sjtu.edu.cn/jy-application-resourcemanage/v1/course/ai/summary/export/${encodeURIComponent(String(courseId))}`
    const resp = await safeFetch(ses, url, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document, */*',
        Authorization: `Bearer ${token}`,
        Referer: 'https://v.sjtu.edu.cn/'
      }
    })
    if (!resp.ok) {
      return { ok: false, error: `导出官方概要失败: HTTP ${resp.status}` }
    }
    const buf = Buffer.from(await resp.arrayBuffer())
    if (buf.length === 0) {
      return { ok: false, error: '当前讲次暂未生成官方概要文档' }
    }
    writeFileSync(destPath, buf)
    return { ok: true, path: destPath }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 抓取单讲课堂实录的 AI 语音逐字稿 (v.sjtu.edu.cn)
 */
export async function fetchAiTranscript(
  ses: Electron.Session,
  token: string,
  courseId: string | number
): Promise<AiTranscriptItem[]> {
  try {
    const url = `https://v.sjtu.edu.cn/jy-application-resourcemanage/v1/course/ai/translate?courseId=${courseId}`
    const resp = await safeFetch(ses, url, {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain, */*',
        Authorization: `Bearer ${token}`,
        Referer: 'https://v.sjtu.edu.cn/'
      }
    })

    if (!resp.ok) {
      console.warn(`[transcript] fetchAiTranscript courseId=${courseId} HTTP ${resp.status}`)
      return []
    }

    const json = (await resp.json()) as { code?: number; data?: unknown } | unknown[]
    const rawData = (json && typeof json === 'object' && 'data' in json) ? (json as { data: unknown }).data : json
    return normalizeTranscriptItems(rawData)
  } catch (err) {
    console.warn(`[transcript] fetchAiTranscript courseId=${courseId} 异常:`, err)
    return []
  }
}

export interface LectureTranscriptExportOpts {
  courseName: string
  term?: string
  lectureName: string
  videoBaseName: string
  videoSession?: { beginTime: string; teacher: string; classroom: string }
  destRoot: string
  courseId: string | number
  token: string
  namingTemplate?: string
  exportSrt?: boolean
  exportMarkdown?: boolean
  includeOfficialSummary?: boolean
}

/**
 * 下载并保存单讲课堂视频的 AI 字幕 (.srt) 与逐字稿笔记 (.md)
 */
export async function downloadLectureTranscript(
  ses: Electron.Session,
  opts: LectureTranscriptExportOpts,
  onProgress?: (phase: string) => void
): Promise<{ ok: boolean; srtPath?: string; mdPath?: string; count?: number; error?: string }> {
  try {
    const {
      courseName, term, lectureName, videoBaseName,
      videoSession, destRoot, courseId, token, namingTemplate,
      exportSrt = true, exportMarkdown = true, includeOfficialSummary = true
    } = opts

    onProgress?.(`正在获取 ${lectureName} AI语音逐字稿…`)
    const [items, officialSummary] = await Promise.all([
      fetchAiTranscript(ses, token, courseId),
      exportMarkdown && includeOfficialSummary
        ? fetchCanvasTextSummary(ses, token, courseId).catch(() => null)
        : Promise.resolve(null)
    ])
    if (items.length === 0 && !officialSummary) {
      return { ok: true, count: 0 }
    }

    const base = destRoot || mkdtempSync(join(tmpdir(), 'sjtu-transcript-'))
    const folderSegs = resolveArchiveFolderSegments(namingTemplate, {
      term,
      course: courseName,
      category: '课堂视频',
      platform: 'Canvas课程'
    })
    const outDir = join(base, ...folderSegs)
    mkdirSync(outDir, { recursive: true })

    const cleanBaseName = sanitizeFsName(videoBaseName)
    let srtPath: string | undefined
    let mdPath: string | undefined

    // 1. 导出同名 .srt 外挂字幕
    if (exportSrt && items.length > 0) {
      onProgress?.(`生成字幕文件: ${cleanBaseName}.srt`)
      const srtContent = convertAiTranscriptToSrt(items)
      srtPath = join(outDir, `${cleanBaseName}.srt`)
      writeFileSync(srtPath, srtContent, 'utf-8')
    }

    // 2. 导出时间轴笔记 .md（优先附带官方概要与思维导图大纲）
    if (exportMarkdown) {
      onProgress?.(`生成复习笔记: ${cleanBaseName}-AI逐字稿笔记.md`)
      const mdContent = convertAiTranscriptToMarkdown(
        items,
        {
          courseName,
          lectureName,
          teacher: videoSession?.teacher,
          classroom: videoSession?.classroom,
          beginTime: videoSession?.beginTime
        },
        { officialSummary }
      )
      mdPath = join(outDir, `${cleanBaseName}-AI逐字稿笔记.md`)
      writeFileSync(mdPath, mdContent, 'utf-8')
    }

    return { ok: true, srtPath, mdPath, count: items.length }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, error: msg }
  }
}
