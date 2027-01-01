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
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type {
  CanvasLectureTextSummary,
  CanvasMindmapNode,
  CanvasSummaryDocumentSkim
} from '../../shared/types'
import { V_SJTU_API } from '../../shared/types'
import { safeFetch } from './safe-fetch'
import { vsjtuFetch } from '../auth'
import {
  formatMindmapOutlineMarkdown,
  formatSrtTimestamp,
  formatTimelineMs,
  formatTranscriptAsSrt,
  sanitizeFsName,
  resolveArchiveFolderSegments
} from '../../shared/utils'

export interface AiTranscriptRawItem {
  bg?: number | string
  ed?: number | string
  zh?: string
  res?: string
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
export const formatSrtTime = formatSrtTimestamp

/**
 * 将毫秒时间戳转换为便于阅读的分钟/秒时间轴标题: HH:mm:ss 或 mm:ss
 * 例如 83000 -> 01:23
 */
export const formatTimelineTime = formatTimelineMs

/**
 * 标准化 ASR 原始片段：
 * - 兼容交大新版 `/v1/course/ai/translate/{courId}` 返回的对象 `{ afterAssemblyList, beforeAssemblyList }`
 *   （其中字段为 `bg`/`ed` 毫秒时间戳、`zh` 优化中文、`res` 原始识别中文）
 * - 同时兼容历史扁平数组结构（`startTime`/`endTime`/`text`）
 */
export function normalizeTranscriptItems(
  rawData: unknown,
  opts: { preferBeforeAssembly?: boolean } = {}
): AiTranscriptItem[] {
  let rawList: unknown = rawData
  if (rawData && typeof rawData === 'object' && !Array.isArray(rawData)) {
    const obj = rawData as Record<string, unknown>
    const afterList = Array.isArray(obj.afterAssemblyList) ? obj.afterAssemblyList : null
    const beforeList = Array.isArray(obj.beforeAssemblyList) ? obj.beforeAssemblyList : null
    if (opts.preferBeforeAssembly) {
      rawList = (beforeList && beforeList.length > 0 ? beforeList : afterList) ?? []
    } else {
      rawList = (afterList && afterList.length > 0 ? afterList : beforeList) ?? []
    }
  }
  if (!Array.isArray(rawList)) return []

  const items: AiTranscriptItem[] = []
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as AiTranscriptRawItem

    const text = (r.zh || r.res || r.text || r.content || r.sentence || r.words || '').trim()
    if (!text) continue

    const startVal = Number(r.bg ?? r.startTime ?? r.beginTime ?? r.start ?? 0)
    const endVal = Number(r.ed ?? r.endTime ?? r.end ?? startVal + 2000)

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
export const convertAiTranscriptToSrt = formatTranscriptAsSrt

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

/**
 * 将交大 textSummary 的秒级时间戳规范化为毫秒（若已为毫秒则保持原值，兼容历史单测）。
 * 单讲课程时长通常在数小时内（<= 21600 秒），因此 <= 21600 的正数按秒转为毫秒。
 */
function normalizeSummaryTimeToMs(rawVal: unknown): number {
  const n = Number(rawVal)
  if (!Number.isFinite(n) || n <= 0) return 0
  return n <= 21_600 ? Math.round(n * 1000) : Math.round(n)
}

function buildVsjtuAiHeaders(token: string, accept = 'application/json, text/plain, */*'): Record<string, string> {
  return {
    Accept: accept,
    'jwt-token': token,
    token,
    Authorization: `Bearer ${token}`,
    Referer: 'https://v.sjtu.edu.cn/'
  }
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
            .map(t => ({
              start: normalizeSummaryTimeToMs(t.start),
              end: normalizeSummaryTimeToMs(t.end)
            }))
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
                .map(t => ({
                  start: normalizeSummaryTimeToMs(t.start),
                  end: normalizeSummaryTimeToMs(t.end)
                }))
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
      headers: buildVsjtuAiHeaders(token)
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
      headers: buildVsjtuAiHeaders(token, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document, */*')
    })
    if (!resp.ok) {
      return { ok: false, error: `导出官方概要失败: HTTP ${resp.status}` }
    }
    const ct = (typeof resp.headers?.get === 'function' ? resp.headers.get('content-type') || '' : '').toLowerCase()
    if (ct.includes('text/html') || ct.includes('application/json')) {
      return { ok: false, error: '当前讲次暂未生成官方概要文档（服务端返回非文档内容）' }
    }
    const buf = Buffer.from(await resp.arrayBuffer())
    if (buf.length === 0) {
      return { ok: false, error: '当前讲次暂未生成官方概要文档' }
    }
    await writeFile(destPath, buf)
    return { ok: true, path: destPath }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 抓取单讲课堂实录的 AI 语音逐字稿双轨结果 (v.sjtu.edu.cn)：
 * 1. 先探测 `/v1/course/ai/transcript/optimize/tasks?courseId={courId}` 判断是否存在 AI+ 润色版 (`status === 3`)
 * 2. 调用真实网页路径 `/v1/course/ai/translate/{courId}?useOriginal={false|true}`
 * 3. 若润色版无内容自动回退 `useOriginal=true`；最后兼容历史 `?courseId=` 路径
 * 返回分段整合版 `afterAssembly`（适合阅读/AI总结）与短句切分版 `beforeAssembly`（适合导出 .srt 字幕）。
 */
export async function fetchAiTranscriptBundle(
  ses: Electron.Session,
  token: string,
  courseId: string | number
): Promise<{ afterAssembly: AiTranscriptItem[]; beforeAssembly: AiTranscriptItem[] }> {
  const headers = buildVsjtuAiHeaders(token)
  const encodedId = encodeURIComponent(String(courseId))

  const tryParseUrl = async (url: string): Promise<{ afterAssembly: AiTranscriptItem[]; beforeAssembly: AiTranscriptItem[] } | null> => {
    try {
      const resp = await safeFetch(ses, url, { method: 'GET', headers })
      if (!resp.ok) return null
      const json = (await resp.json()) as { code?: number; data?: unknown } | unknown[]
      const rawData = json && typeof json === 'object' && 'data' in json ? (json as { data: unknown }).data : json
      const afterAssembly = normalizeTranscriptItems(rawData, { preferBeforeAssembly: false })
      const beforeAssembly = normalizeTranscriptItems(rawData, { preferBeforeAssembly: true })
      if (afterAssembly.length === 0 && beforeAssembly.length === 0) return null
      return { afterAssembly, beforeAssembly }
    } catch {
      return null
    }
  }

  let preferOriginal = false
  try {
    const taskUrl = `https://v.sjtu.edu.cn/jy-application-resourcemanage/v1/course/ai/transcript/optimize/tasks?courseId=${encodedId}`
    const taskResp = await safeFetch(ses, taskUrl, { method: 'GET', headers })
    if (taskResp.ok) {
      const taskJson = (await taskResp.json()) as { data?: Array<{ status?: number }> }
      const list = Array.isArray(taskJson?.data) ? taskJson.data : []
      if (list.length > 0) {
        preferOriginal = !list.some(item => Number(item?.status) === 3)
      }
    }
  } catch {
    /* 探测失败不影响后续逐字稿拉取 */
  }

  const order = preferOriginal ? [true, false] : [false, true]
  for (const useOriginal of order) {
    const hit = await tryParseUrl(
      `https://v.sjtu.edu.cn/jy-application-resourcemanage/v1/course/ai/translate/${encodedId}?useOriginal=${useOriginal}`
    )
    if (hit) return hit
  }

  // 兜底兼容历史查询参数路径
  const legacyHit = await tryParseUrl(
    `https://v.sjtu.edu.cn/jy-application-resourcemanage/v1/course/ai/translate?courseId=${encodedId}`
  )
  return legacyHit ?? { afterAssembly: [], beforeAssembly: [] }
}

/**
 * 抓取单讲课堂实录的 AI 语音逐字稿 (v.sjtu.edu.cn)，返回分段整合后的中文逐字稿列表。
 */
export async function fetchAiTranscript(
  ses: Electron.Session,
  token: string,
  courseId: string | number
): Promise<AiTranscriptItem[]> {
  try {
    const bundle = await fetchAiTranscriptBundle(ses, token, courseId)
    return bundle.afterAssembly
  } catch (err) {
    console.warn(`[transcript] fetchAiTranscript courseId=${courseId} 异常:`, err)
    return []
  }
}

export interface VsjtuTranscriptQueryOpts {
  resourceId?: number
  refId?: number
  videoId?: number
}

/**
 * 抓取旁听课程单讲 AI 语音转写双轨结果 (v.sjtu.edu.cn/jy-application-resmgr)：
 * 1. 先探测 `/course/ai/transcript/optimize/tasks?courseId={refId}` 判断是否存在 AI+ 润色版 (`status === 3`)
 * 2. 调用真实网页接口 `POST /transfer/translate/front/detail`（`{ taskPlatform: 1, resourceId, courseId: refId, useOriginal }`）
 * 3. 若缺失 `refId` 或空返回，回退 `{ taskPlatform: 2, resourceId, resVideoId: videoId }`
 */
export async function fetchVsjtuTranscriptBundle(
  opts: VsjtuTranscriptQueryOpts,
  fetcher: (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown> = vsjtuFetch
): Promise<{ afterAssembly: AiTranscriptItem[]; beforeAssembly: AiTranscriptItem[] }> {
  const tryPost = async (
    body: Record<string, unknown>
  ): Promise<{ afterAssembly: AiTranscriptItem[]; beforeAssembly: AiTranscriptItem[] } | null> => {
    try {
      const json = (await fetcher(V_SJTU_API.transcriptDetail, {
        method: 'POST',
        body
      })) as { data?: unknown } | null
      const rawData = json && typeof json === 'object' && 'data' in json ? json.data : json
      const afterAssembly = normalizeTranscriptItems(rawData, { preferBeforeAssembly: false })
      const beforeAssembly = normalizeTranscriptItems(rawData, { preferBeforeAssembly: true })
      if (afterAssembly.length === 0 && beforeAssembly.length === 0) return null
      return { afterAssembly, beforeAssembly }
    } catch {
      return null
    }
  }

  if (opts.refId) {
    let preferOriginal = true
    try {
      const taskJson = (await fetcher(
        `${V_SJTU_API.transcriptOptimizeTasks}?courseId=${encodeURIComponent(String(opts.refId))}`
      )) as { data?: Array<{ status?: number }> } | null
      const list = Array.isArray(taskJson?.data) ? taskJson.data : []
      if (list.some(item => Number(item?.status) === 3)) {
        preferOriginal = false
      }
    } catch {
      /* 探测失败按默认顺序继续 */
    }

    const order = preferOriginal ? [true, false] : [false, true]
    for (const useOriginal of order) {
      const body: Record<string, unknown> = {
        taskPlatform: 1,
        courseId: opts.refId,
        useOriginal
      }
      if (opts.resourceId) body.resourceId = opts.resourceId
      const hit = await tryPost(body)
      if (hit) return hit
    }
  }

  if (opts.videoId) {
    const body: Record<string, unknown> = {
      taskPlatform: 2,
      resVideoId: opts.videoId
    }
    if (opts.resourceId) body.resourceId = opts.resourceId
    const hit = await tryPost(body)
    if (hit) return hit
  }

  return { afterAssembly: [], beforeAssembly: [] }
}

/** 抓取旁听课程单讲 AI 语音转写（分段整合版，供阅读、检索与 AI 总结） */
export async function fetchVsjtuTranscript(
  opts: VsjtuTranscriptQueryOpts,
  fetcher: (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown> = vsjtuFetch
): Promise<AiTranscriptItem[]> {
  try {
    const bundle = await fetchVsjtuTranscriptBundle(opts, fetcher)
    return bundle.afterAssembly
  } catch (err) {
    console.warn(`[transcript] fetchVsjtuTranscript refId=${opts.refId ?? ''} 异常:`, err)
    return []
  }
}

/**
 * 抓取旁听课程单讲官方思维导图与可选文本概要：
 * 1. `GET /jy-application-resmgr/course/ai/textSummary/{refId}` 获取官方思维导图 (`mindmap.nodes`)；
 * 2. 并行静默探测 `POST /jy-application-resmgr/course/summary/front/detail`，若有 `keyPoints`/`fullOverview`/`documentSkims` 则自动合并。
 */
export async function fetchVsjtuTextSummary(
  opts: VsjtuTranscriptQueryOpts,
  fetcher: (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown> = vsjtuFetch
): Promise<CanvasLectureTextSummary | null> {
  if (!opts.refId && !opts.videoId) return null

  const [mindmapJson, summaryJson] = await Promise.all([
    opts.refId
      ? fetcher(`${V_SJTU_API.textSummary}/${encodeURIComponent(String(opts.refId))}`).catch(() => null)
      : Promise.resolve(null),
    fetcher(V_SJTU_API.summaryDetail, {
      method: 'POST',
      body: opts.refId
        ? {
            taskPlatform: 1,
            ...(opts.resourceId ? { resourceId: opts.resourceId } : {}),
            courseId: opts.refId
          }
        : {
            taskPlatform: 2,
            ...(opts.resourceId ? { resourceId: opts.resourceId } : {}),
            resVideoId: opts.videoId
          }
    }).catch(() => null)
  ])

  const mindmapData =
    mindmapJson && typeof mindmapJson === 'object' && 'data' in mindmapJson
      ? (mindmapJson as { data?: unknown }).data
      : mindmapJson
  const summaryData =
    summaryJson && typeof summaryJson === 'object' && 'data' in summaryJson
      ? (summaryJson as { data?: unknown }).data
      : summaryJson

  const mergedRaw: Record<string, unknown> = {}
  if (mindmapData && typeof mindmapData === 'object') {
    Object.assign(mergedRaw, mindmapData as Record<string, unknown>)
  }
  if (summaryData && typeof summaryData === 'object') {
    const sObj = summaryData as Record<string, unknown>
    if (!mergedRaw.summary && (sObj.keyPoints || sObj.fullOverview || sObj.documentSkims)) {
      mergedRaw.summary = sObj
    } else if (sObj.summary && !mergedRaw.summary) {
      mergedRaw.summary = sObj.summary
    }
  }

  return normalizeTextSummary(mergedRaw, opts.refId ?? opts.videoId ?? 0)
}

export interface VsjtuLectureTranscriptExportOpts {
  courseName: string
  term?: string
  category?: string
  lectureName: string
  videoBaseName: string
  videoSession?: { beginTime: string; teacher: string; classroom: string }
  destRoot: string
  resourceId?: number
  refId?: number
  videoId?: number
  namingTemplate?: string
  exportSrt?: boolean
  exportMarkdown?: boolean
  includeOfficialSummary?: boolean
}

/** 下载并保存单讲旁听课程的 AI 字幕 (.srt) 与逐字稿笔记 (.md，含官方思维导图) */
export async function downloadVsjtuLectureTranscript(
  opts: VsjtuLectureTranscriptExportOpts,
  onProgress?: (phase: string) => void
): Promise<{ ok: boolean; srtPath?: string; mdPath?: string; count?: number; error?: string }> {
  try {
    const {
      courseName,
      term,
      category = '教师实录',
      lectureName,
      videoBaseName,
      videoSession,
      destRoot,
      resourceId,
      refId,
      videoId,
      namingTemplate,
      exportSrt = true,
      exportMarkdown = true,
      includeOfficialSummary = true
    } = opts

    onProgress?.(`正在获取 ${lectureName} 语音逐字稿…`)
    const [bundle, officialSummary] = await Promise.all([
      fetchVsjtuTranscriptBundle({ resourceId, refId, videoId }),
      exportMarkdown && includeOfficialSummary
        ? fetchVsjtuTextSummary({ resourceId, refId, videoId }).catch(() => null)
        : Promise.resolve(null)
    ])
    const items = bundle.afterAssembly
    const srtItems = bundle.beforeAssembly.length > 0 ? bundle.beforeAssembly : bundle.afterAssembly
    if (items.length === 0 && srtItems.length === 0 && !officialSummary) {
      return { ok: true, count: 0 }
    }

    const base = destRoot || mkdtempSync(join(tmpdir(), 'sjtu-transcript-'))
    const folderSegs = resolveArchiveFolderSegments(namingTemplate, {
      term,
      course: courseName,
      category,
      platform: '旁听课程'
    })
    const outDir = join(base, ...folderSegs)
    mkdirSync(outDir, { recursive: true })

    const cleanBaseName = sanitizeFsName(videoBaseName)
    let srtPath: string | undefined
    let mdPath: string | undefined

    if (exportSrt && srtItems.length > 0) {
      onProgress?.(`生成字幕文件: ${cleanBaseName}.srt`)
      srtPath = join(outDir, `${cleanBaseName}.srt`)
      writeFileSync(srtPath, convertAiTranscriptToSrt(srtItems), 'utf-8')
    }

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
    const [bundle, officialSummary] = await Promise.all([
      fetchAiTranscriptBundle(ses, token, courseId),
      exportMarkdown && includeOfficialSummary
        ? fetchCanvasTextSummary(ses, token, courseId).catch(() => null)
        : Promise.resolve(null)
    ])
    const items = bundle.afterAssembly
    const srtItems = bundle.beforeAssembly.length > 0 ? bundle.beforeAssembly : bundle.afterAssembly
    if (items.length === 0 && srtItems.length === 0 && !officialSummary) {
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

    // 1. 导出同名 .srt 外挂字幕（优先短句 beforeAssemblyList，观影不糊屏）
    if (exportSrt && srtItems.length > 0) {
      onProgress?.(`生成字幕文件: ${cleanBaseName}.srt`)
      const srtContent = convertAiTranscriptToSrt(srtItems)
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
