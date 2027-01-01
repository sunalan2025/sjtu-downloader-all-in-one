import type {
  AiChatMessage,
  AiSummaryStyle,
  AiToolTrace,
  CanvasLectureTextSummary,
  TranscriptSegment
} from '../../shared/types'
import { formatMindmapOutlineMarkdown, formatTimelineMs } from '../../shared/utils'
import { AI_CONTEXT_DEFAULTS } from '../../shared/config/defaults'
import {
  isLoopbackHostname,
  isValidAiEndpointUrl,
  normalizeMarkdownLatex,
  normalizeOpenAiCompletionsUrl
} from './summarizer'

export interface LecturePptSlideText {
  page: number
  text: string
  createSec?: number
}

export interface LectureMaterialContext {
  courseName: string
  lectureTitle: string
  transcriptItems: TranscriptSegment[]
  pptSlides: LecturePptSlideText[]
  officialSummary?: CanvasLectureTextSummary | null
  documentText?: string
  documentName?: string
  documentPageCount?: number
}

interface OpenAiToolDefinition {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

interface OpenAiToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

type OpenAiWorkingMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: OpenAiToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

interface StreamChunkChoice {
  finish_reason?: string | null
  delta?: {
    content?: string | null
    reasoning_content?: string | null
    reasoning?: string | null
    tool_calls?: Array<{
      index: number
      id?: string
      type?: string
      function?: {
        name?: string
        arguments?: string
      }
    }>
  }
  message?: {
    content?: string | null
    reasoning_content?: string | null
    reasoning?: string | null
    tool_calls?: OpenAiToolCall[]
  }
}

interface OpenAiStreamPayload {
  choices?: StreamChunkChoice[]
  error?: { message?: string }
}

export const COMPACT_TRIGGER_TOKENS = AI_CONTEXT_DEFAULTS.compactTriggerTokens
export const COMPACT_TRIGGER_MESSAGES = AI_CONTEXT_DEFAULTS.compactTriggerMessages
export const KEEP_RECENT_MESSAGES = AI_CONTEXT_DEFAULTS.keepRecentMessages
const MAX_TOOL_STEPS = 4
const MAX_TOOL_OUTPUT_CHARS = AI_CONTEXT_DEFAULTS.maxToolOutputChars
const AGENT_MAX_TOKENS = AI_CONTEXT_DEFAULTS.maxOutputTokens
const COMPACT_MAX_TOKENS = AI_CONTEXT_DEFAULTS.compactSummaryMaxTokens
const STREAM_IDLE_TIMEOUT_MS = 45_000

const AGENT_LATEX_RULES =
  '格式与准确性要求：\n' +
  '- 所有数学与物理公式一律使用标准 Markdown LaTeX：行内 `$...$`，独立公式块 `$$` 独占起止行，严禁使用 `\\(...\\)` 或 `\\[...\\]`。\n' +
  '- 表格必须使用标准 GFM Markdown 表格，确保单元格简洁可读。\n' +
  '- 严格依据本讲资料回答，不要编造课程中未出现的数据或结论；若资料中确实没有提及，请坦诚说明。'

function cleanLogValue(val: unknown): string {
  return String(val ?? '')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 140)
}

/** 轻量估算文本 Token 数（中文约 1.5 字/token，ASCII 约 4 字符/token） */
export function estimateTextTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0x4e00 && code <= 0x9fff) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk / 1.5 + other / 4)
}

export function estimateMessagesTokens(messages: AiChatMessage[]): number {
  return messages.reduce((sum, m) => sum + estimateTextTokens(m.content) + 16, 0)
}

/** 根据已压缩锚点取出当前应送入模型上下文的活动消息列表 */
export function selectActiveWindowMessages(
  messages: AiChatMessage[],
  compactedUpToMessageId?: string
): AiChatMessage[] {
  if (!compactedUpToMessageId) return messages
  const idx = messages.findIndex(m => m.id === compactedUpToMessageId)
  if (idx < 0) return messages
  return messages.slice(idx + 1)
}

/** 判断活动对话窗口是否需要触发自动上下文压缩（参考 Pi / Hermes Compaction） */
export function shouldCompactSession(
  messages: AiChatMessage[],
  compactedUpToMessageId?: string
): boolean {
  const active = selectActiveWindowMessages(messages, compactedUpToMessageId)
  if (active.length <= KEEP_RECENT_MESSAGES) return false
  return active.length > COMPACT_TRIGGER_MESSAGES || estimateMessagesTokens(active) >= COMPACT_TRIGGER_TOKENS
}

/** 构造可供工具调用的 4 个极简只读工具定义 */
export function getLectureAgentTools(material: LectureMaterialContext): OpenAiToolDefinition[] {
  const tools: OpenAiToolDefinition[] = []

  if (material.transcriptItems.length > 0) {
    tools.push(
      {
        type: 'function',
        function: {
          name: 'search_transcript',
          description: '按关键词检索本讲语音逐字稿，返回匹配的片段及对应时间戳（mm:ss）。适合回答具体概念、人物、公式或老师讲过的话。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '检索关键词或短语，可用空格分隔多个词' },
              limit: { type: 'integer', description: '最多返回条数，默认 12，上限 25' }
            },
            required: ['query']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'read_transcript_range',
          description: '按序号分页读取本讲语音逐字稿内容。适合整理整讲复习讲义或通读某一段落。',
          parameters: {
            type: 'object',
            properties: {
              start_index: { type: 'integer', description: '起始片段序号（从 1 开始）' },
              count: { type: 'integer', description: '读取片段数（默认 40，上限 80）' }
            },
            required: ['start_index']
          }
        }
      }
    )
  }

  if (material.pptSlides.length > 0) {
    tools.push({
      type: 'function',
      function: {
        name: 'read_ppt_pages',
        description: '读取本讲指定页码范围的 PPT 课件文字要点（页码从 1 开始）。',
        parameters: {
          type: 'object',
          properties: {
            start_page: { type: 'integer', description: '起始页码（从 1 开始）' },
            end_page: { type: 'integer', description: '结束页码（含）' }
          },
          required: ['start_page', 'end_page']
        }
      }
    })
  }

  if (material.officialSummary || material.documentText) {
    tools.push({
      type: 'function',
      function: {
        name: 'read_official_summary',
        description: material.documentText
          ? '读取当前课件文档（PDF/TXT/MD）的正文内容切片。'
          : '读取学校官方生成的本讲内容概要、章节导航与思维导图大纲。',
        parameters: {
          type: 'object',
          properties: {
            offset: { type: 'integer', description: '仅文档模式可用：正文字符起始偏移，默认 0' }
          }
        }
      }
    })
  }

  return tools
}

/** 本地执行只读工具，返回精简截断后的工具文本与友好中文状态标签 */
export function executeLectureTool(
  name: string,
  args: Record<string, unknown>,
  material: LectureMaterialContext
): { output: string; label: string } {
  if (name === 'search_transcript') {
    const query = String(args.query ?? '').trim()
    const limit = Math.min(25, Math.max(1, Number(args.limit) || 12))
    const label = query ? `检索逐字稿「${query.slice(0, 18)}」` : '检索本讲逐字稿'
    if (material.transcriptItems.length === 0) {
      return { output: '本讲暂无语音逐字稿。', label }
    }
    const keywords = query
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
    if (keywords.length === 0) {
      return { output: '请提供有效的检索关键词。', label }
    }
    const hits: string[] = []
    for (let i = 0; i < material.transcriptItems.length; i++) {
      const seg = material.transcriptItems[i]
      const lower = (seg.text || '').toLowerCase()
      if (keywords.some(kw => lower.includes(kw))) {
        hits.push(`#${i + 1} [${formatTimelineMs(seg.startTime)}] ${seg.text.trim()}`)
        if (hits.length >= limit) break
      }
    }
    if (hits.length === 0) {
      return {
        output: `在全部 ${material.transcriptItems.length} 段逐字稿中未找到包含「${query}」的内容。可尝试换近义词或用 read_transcript_range 通读。`,
        label
      }
    }
    return {
      output: `共命中 ${hits.length} 条逐字稿片段：\n${hits.join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS),
      label
    }
  }

  if (name === 'read_transcript_range') {
    const total = material.transcriptItems.length
    const startIdx = Math.max(1, Math.min(total || 1, Math.floor(Number(args.start_index) || 1)))
    const count = Math.min(80, Math.max(1, Math.floor(Number(args.count) || 40)))
    const endIdx = Math.min(total, startIdx + count - 1)
    const label = `查阅逐字稿第 ${startIdx}–${endIdx} 段`
    if (total === 0) return { output: '本讲暂无语音逐字稿。', label }
    const slice = material.transcriptItems.slice(startIdx - 1, endIdx)
    const lines = slice.map((seg, idx) => `#${startIdx + idx} [${formatTimelineMs(seg.startTime)}] ${seg.text.trim()}`)
    let body = `逐字稿第 ${startIdx}–${endIdx} 段（共 ${total} 段）：\n${lines.join('\n')}`
    if (body.length > MAX_TOOL_OUTPUT_CHARS) {
      body = `${body.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…（本段内容较长已截断，可缩小 count 继续分页读取）`
    }
    return { output: body, label }
  }

  if (name === 'read_ppt_pages') {
    const total = material.pptSlides.length
    const startPage = Math.max(1, Math.min(total || 1, Math.floor(Number(args.start_page) || 1)))
    const endPage = Math.max(startPage, Math.min(total || startPage, Math.floor(Number(args.end_page) || startPage + 14)))
    const label = startPage === endPage ? `查阅 PPT 第 ${startPage} 页` : `查阅 PPT 第 ${startPage}–${endPage} 页`
    if (total === 0) return { output: '本讲暂无 PPT 文字要点。', label }
    const matched = material.pptSlides.filter(s => s.page >= startPage && s.page <= endPage)
    const withText = matched.filter(s => s.text.trim().length > 0)
    if (withText.length === 0) {
      return {
        output: `第 ${startPage}–${endPage} 页 PPT 暂无提取到文字要点（可能为纯图页）。全讲共 ${total} 页。`,
        label
      }
    }
    let body = `PPT 第 ${startPage}–${endPage} 页要点（共 ${total} 页）：\n` +
      withText.map(s => `[第 ${s.page} 页] ${s.text.trim()}`).join('\n')
    if (body.length > MAX_TOOL_OUTPUT_CHARS) {
      body = `${body.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…（已截断，可缩小页码区间继续读取）`
    }
    return { output: body, label }
  }

  if (name === 'read_official_summary') {
    if (material.documentText) {
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0))
      const label = offset > 0 ? `查阅课件正文（第 ${offset} 字起）` : `查阅课件正文（${material.documentName || '文档'}）`
      const chunk = material.documentText.slice(offset, offset + MAX_TOOL_OUTPUT_CHARS)
      const remaining = Math.max(0, material.documentText.length - (offset + chunk.length))
      const suffix = remaining > 0 ? `\n…（后文还有约 ${remaining} 字，可传 offset=${offset + chunk.length} 续读）` : ''
      return { output: `${chunk}${suffix}`, label }
    }
    const label = '查阅官方概要与思维导图'
    const summaryData = material.officialSummary
    if (!summaryData) return { output: '本讲暂无学校官方概要与思维导图。', label }
    const parts: string[] = []
    if (summaryData.summary?.keyPoints?.length) {
      parts.push(`关键词：${summaryData.summary.keyPoints.join('、')}`)
    }
    if (summaryData.summary?.fullOverview) {
      parts.push(`内容概要：\n${summaryData.summary.fullOverview}`)
    }
    if (summaryData.summary?.documentSkims?.length) {
      parts.push(
        '章节导航：\n' +
          summaryData.summary.documentSkims
            .map(sk => {
              const ts = sk.timeRanges?.[0]?.start
              const prefix = typeof ts === 'number' ? `[${formatTimelineMs(ts)}] ` : ''
              return `- ${prefix}${sk.overview}${sk.content ? `：${sk.content}` : ''}`
            })
            .join('\n')
      )
    }
    if (summaryData.mindmap?.nodes?.length) {
      parts.push(`思维导图：\n${formatMindmapOutlineMarkdown(summaryData.mindmap.nodes)}`)
    }
    return {
      output: (parts.join('\n\n') || '本讲官方概要为空。').slice(0, MAX_TOOL_OUTPUT_CHARS),
      label
    }
  }

  return { output: `未知工具：${name}`, label: `调用工具 ${name}` }
}

/** 构造在“直注降级模式”或“极短素材内联模式”下使用的精简本讲资料包 */
export function buildCompactMaterialDigest(material: LectureMaterialContext, maxChars = 18_000): string {
  const sections: string[] = []
  if (material.officialSummary) {
    const { output } = executeLectureTool('read_official_summary', {}, material)
    if (output) sections.push(`【学校官方概要与导图】\n${output.slice(0, 4000)}`)
  }
  if (material.documentText) {
    sections.push(`【课件正文（${material.documentName || '文档'}）】\n${material.documentText.slice(0, 12_000)}`)
  }
  if (material.pptSlides.length > 0) {
    const ocrLines = material.pptSlides
      .filter(s => s.text.trim())
      .map(s => `[第${s.page}页] ${s.text.trim()}`)
      .join('\n')
    if (ocrLines) sections.push(`【PPT 课件要点】\n${ocrLines.slice(0, 6000)}`)
  }
  if (material.transcriptItems.length > 0) {
    const rawLines = material.transcriptItems
      .map(seg => `[${formatTimelineMs(seg.startTime)}] ${seg.text.trim()}`)
      .join('\n')
    const budget = Math.max(4000, maxChars - sections.reduce((s, p) => s + p.length, 0))
    if (rawLines.length <= budget) {
      sections.push(`【课堂语音逐字稿】\n${rawLines}`)
    } else {
      const head = rawLines.slice(0, Math.floor(budget * 0.65))
      const tail = rawLines.slice(-Math.floor(budget * 0.3))
      sections.push(`【课堂语音逐字稿（已按预算抽样首尾）】\n${head}\n…（中段略）…\n${tail}`)
    }
  }
  return sections.join('\n\n').slice(0, maxChars)
}

/** 生成课堂 Agent 系统提示词（轻量资料索引 + 风格指引 + 记忆注入） */
export function buildLectureAgentSystemPrompt(
  material: LectureMaterialContext,
  style: AiSummaryStyle = 'study_guide',
  customSystemPrompt?: string,
  compactedSummary?: string,
  opts: { inlineDigest?: boolean } = {}
): string {
  const styleHint =
    style === 'detailed'
      ? '用户偏好的笔记风格为「详尽笔记」：当用户要求整理全讲总结时，请给出完整的核心脉络、公式/概念速查表、详细推导与易错点。'
      : style === 'exam_cram'
        ? '用户偏好的笔记风格为「考前速览」：当用户要求整理全讲总结时，请高度凝练，突出必背公式、结论表与高频解题坑点。'
        : '用户偏好的笔记风格为「复习讲义」：当用户要求整理全讲总结时，请给出结构清晰的 Markdown 讲义（核心脉络、公式或概念速查表、重点推导思路、易错点）。'

  const transcriptCount = material.transcriptItems.length
  const durationLabel =
    transcriptCount > 0
      ? `${formatTimelineMs(material.transcriptItems[0].startTime)}–${formatTimelineMs(
          material.transcriptItems[transcriptCount - 1].endTime ||
            material.transcriptItems[transcriptCount - 1].startTime
        )}`
      : ''
  const pptTextCount = material.pptSlides.filter(s => s.text.trim()).length

  const inventoryLines: string[] = [
    `- 课程：${material.courseName || '未命名课程'}`,
    `- 讲次：${material.lectureTitle || '当前讲次'}`,
    transcriptCount > 0
      ? `- 语音逐字稿：共 ${transcriptCount} 段（${durationLabel}），可调用 search_transcript / read_transcript_range 查阅`
      : '- 语音逐字稿：暂无',
    material.pptSlides.length > 0
      ? `- PPT 课件：共 ${material.pptSlides.length} 页（其中 ${pptTextCount} 页含文字要点），可调用 read_ppt_pages 查阅`
      : '- PPT 课件：暂无文字要点',
    material.officialSummary
      ? '- 学校官方概要与思维导图：可用，可调用 read_official_summary 查阅'
      : material.documentText
        ? `- 课件正文（${material.documentName || '文档'}，共 ${material.documentPageCount ?? 1} 页，约 ${material.documentText.length} 字）：可调用 read_official_summary 查阅`
        : '- 学校官方概要：暂无'
  ]

  const parts: string[] = [
    customSystemPrompt?.trim()
      ? customSystemPrompt.trim()
      : '你是上海交通大学课程学习助手，正在与同学围绕当前讲次进行连续对话。请像一位清晰、严谨、直接的助教一样回答问题：用户追问具体概念时直接切题解答；用户要求整理本讲总结时按所选风格输出高质量 Markdown 讲义。',
    styleHint,
    `当前讲次资料索引：\n${inventoryLines.join('\n')}`,
    '工具使用原则：\n- 需要核查课堂内容时优先按需调用上述只读工具，一般 1–2 次即可精准拿到素材，不要重复调用相同参数。\n- 回答具体问题时优先用 search_transcript 或 read_ppt_pages；整理全讲总结时先读官方概要/PPT 要点，再按需补读逐字稿。\n- 如果上下文或前文记忆里已经包含足够信息，可直接作答，不必多余调用工具。',
    AGENT_LATEX_RULES
  ]

  if (opts.inlineDigest) {
    const digest = buildCompactMaterialDigest(material)
    if (digest) {
      parts.push(`以下是本讲资料内容，请据此回答：\n\n${digest}`)
    }
  }

  if (compactedSummary?.trim()) {
    parts.push(`【较早对话记忆摘要（已自动压缩，请保持上下文连续）】\n${compactedSummary.trim()}`)
  }

  return parts.join('\n\n')
}

function linkAbortSignals(
  externalSignal: AbortSignal | undefined,
  internalController: AbortController
): () => void {
  if (!externalSignal) return () => undefined
  if (externalSignal.aborted) {
    internalController.abort(externalSignal.reason)
    return () => undefined
  }
  const onAbort = (): void => internalController.abort(externalSignal.reason)
  externalSignal.addEventListener('abort', onAbort, { once: true })
  return () => externalSignal.removeEventListener('abort', onAbort)
}

function isToolUnsupportedError(status: number, errMsg: string): boolean {
  if (status < 400 || status >= 500) return false
  return /tool|function_call|functions|unsupported|not\s+support|unrecognized.*tools|invalid.*tools/i.test(errMsg)
}

async function callOpenAiStreamStep(opts: {
  endpointUrl: string
  model: string
  apiKey: string
  messages: OpenAiWorkingMessage[]
  tools?: OpenAiToolDefinition[]
  maxTokens?: number
  signal?: AbortSignal
  onThinking?: (chunk: string) => void
  onDelta?: (chunk: string) => void
}): Promise<{
  ok: boolean
  content: string
  thinking: string
  toolCalls: OpenAiToolCall[]
  finishReason: string | null
  httpStatus?: number
  error?: string
}> {
  const targetUrl = normalizeOpenAiCompletionsUrl(opts.endpointUrl)
  if (!targetUrl || !isValidAiEndpointUrl(targetUrl)) {
    return { ok: false, content: '', thinking: '', toolCalls: [], finishReason: null, error: '接口地址无效' }
  }
  const trimmedKey = opts.apiKey.trim()
  let isLoopbackTarget = false
  try {
    isLoopbackTarget = isLoopbackHostname(new URL(targetUrl).hostname)
  } catch {
    isLoopbackTarget = false
  }
  if (!trimmedKey && !isLoopbackTarget) {
    return { ok: false, content: '', thinking: '', toolCalls: [], finishReason: null, error: '请先配置并保存访问密钥' }
  }

  const controller = new AbortController()
  const unlink = linkAbortSignals(opts.signal, controller)
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const resetTimer = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, STREAM_IDLE_TIMEOUT_MS)
  }
  resetTimer()

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream'
    }
    if (trimmedKey) headers.Authorization = `Bearer ${trimmedKey}`

    const bodyObj: Record<string, unknown> = {
      model: opts.model.trim(),
      messages: opts.messages,
      max_tokens: opts.maxTokens ?? AGENT_MAX_TOKENS,
      temperature: 0.3,
      stream: true
    }
    if (opts.tools && opts.tools.length > 0) {
      bodyObj.tools = opts.tools
      bodyObj.tool_choice = 'auto'
    }

    const resp = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj),
      signal: controller.signal
    })

    if (!resp.ok) {
      const rawText = await resp.text()
      let apiErr = rawText.slice(0, 220)
      try {
        const parsed = JSON.parse(rawText) as OpenAiStreamPayload
        if (parsed?.error?.message) apiErr = parsed.error.message
      } catch {
        /* ignore */
      }
      return {
        ok: false,
        content: '',
        thinking: '',
        toolCalls: [],
        finishReason: null,
        httpStatus: resp.status,
        error: `模型接口返回 HTTP ${resp.status}: ${apiErr || '请求失败'}`
      }
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase()
    const isSse = Boolean(resp.body) && !contentType.includes('application/json')

    if (!isSse) {
      const rawText = await resp.text()
      const parsed = JSON.parse(rawText) as OpenAiStreamPayload
      const choice = parsed?.choices?.[0]
      const thinking = choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? ''
      const content = choice?.message?.content ?? ''
      const toolCalls = Array.isArray(choice?.message?.tool_calls) ? choice.message.tool_calls : []
      if (thinking) opts.onThinking?.(thinking)
      if (content) opts.onDelta?.(content)
      return {
        ok: true,
        content,
        thinking,
        toolCalls,
        finishReason: choice?.finish_reason ?? null
      }
    }

    const reader = resp.body!.getReader()
    const decoder = new TextDecoder('utf-8')
    let lineBuffer = ''
    let fullContent = ''
    let fullThinking = ''
    let finishReason: string | null = null
    const toolMap = new Map<number, { id: string; name: string; arguments: string }>()

    const processLine = (rawLine: string): boolean => {
      const line = rawLine.trim()
      if (!line || line.startsWith(':') || !line.startsWith('data:')) return false
      const payloadStr = line.slice(5).trim()
      if (payloadStr === '[DONE]') return true
      try {
        const chunk = JSON.parse(payloadStr) as OpenAiStreamPayload
        if (chunk.error?.message) throw new Error(chunk.error.message)
        const choice = chunk.choices?.[0]
        if (!choice) return false
        if (choice.finish_reason) finishReason = choice.finish_reason

        const reasoningPiece =
          choice.delta?.reasoning_content ??
          choice.delta?.reasoning ??
          choice.message?.reasoning_content ??
          choice.message?.reasoning ??
          ''
        if (reasoningPiece) {
          fullThinking += reasoningPiece
          opts.onThinking?.(reasoningPiece)
        }

        const deltaToolCalls = choice.delta?.tool_calls
        if (Array.isArray(deltaToolCalls)) {
          for (const tc of deltaToolCalls) {
            const idx = typeof tc.index === 'number' ? tc.index : 0
            const cur = toolMap.get(idx) || {
              id: tc.id || `call_${idx}_${Date.now()}`,
              name: '',
              arguments: ''
            }
            if (tc.id) cur.id = tc.id
            if (tc.function?.name) cur.name += tc.function.name
            if (tc.function?.arguments) cur.arguments += tc.function.arguments
            toolMap.set(idx, cur)
          }
        }

        const piece = choice.delta?.content ?? choice.message?.content ?? ''
        if (piece) {
          fullContent += piece
          opts.onDelta?.(piece)
        }
      } catch (err) {
        if (err instanceof SyntaxError) return false
        throw err
      }
      return false
    }

    let streamEnded = false
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) {
          streamEnded = true
          break
        }
        resetTimer()
        lineBuffer += decoder.decode(value, { stream: true })
        let nl = lineBuffer.indexOf('\n')
        while (nl >= 0) {
          const line = lineBuffer.slice(0, nl)
          lineBuffer = lineBuffer.slice(nl + 1)
          if (processLine(line)) {
            streamEnded = true
            await reader.cancel().catch(() => undefined)
            lineBuffer = ''
            break
          }
          nl = lineBuffer.indexOf('\n')
        }
        if (streamEnded) break
      }
      lineBuffer += decoder.decode()
      if (lineBuffer.trim()) {
        for (const rem of lineBuffer.split(/\r?\n/)) {
          if (processLine(rem)) break
        }
      }
    } finally {
      if (!streamEnded) {
        await reader.cancel().catch(() => undefined)
      }
      reader.releaseLock()
    }

    const toolCalls: OpenAiToolCall[] = Array.from(toolMap.entries())
      .sort((a, b) => a[0] - b[0])
      .filter(([, tc]) => tc.name.trim().length > 0)
      .map(([, tc]) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name.trim(), arguments: tc.arguments || '{}' }
      }))

    return {
      ok: true,
      content: fullContent,
      thinking: fullThinking,
      toolCalls,
      finishReason
    }
  } catch (err) {
    if (opts.signal?.aborted) {
      return { ok: false, content: '', thinking: '', toolCalls: [], finishReason: null, error: '已取消生成' }
    }
    if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
      return {
        ok: false,
        content: '',
        thinking: '',
        toolCalls: [],
        finishReason: null,
        error: '模型响应超时，请稍后重试'
      }
    }
    return {
      ok: false,
      content: '',
      thinking: '',
      toolCalls: [],
      finishReason: null,
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (timer) clearTimeout(timer)
    unlink()
  }
}

/** 自动压缩较早对话轮次为结构化记忆摘要 */
export async function compactLectureConversation(opts: {
  endpointUrl: string
  model: string
  apiKey: string
  messages: AiChatMessage[]
  existingSummary?: string
  existingUpToMessageId?: string
  signal?: AbortSignal
}): Promise<{ ok: boolean; summary?: string; upToMessageId?: string }> {
  const active = selectActiveWindowMessages(opts.messages, opts.existingUpToMessageId)
  if (active.length <= KEEP_RECENT_MESSAGES) {
    return { ok: false }
  }
  const toCompact = active.slice(0, active.length - KEEP_RECENT_MESSAGES)
  if (toCompact.length === 0) return { ok: false }

  const transcript = toCompact
    .map(m => `${m.role === 'user' ? '同学' : '助教'}：${m.content.slice(0, 2200)}`)
    .join('\n\n')

  const promptParts: string[] = []
  if (opts.existingSummary?.trim()) {
    promptParts.push(`【已有较早记忆】\n${opts.existingSummary.trim()}`)
  }
  promptParts.push(`【新增待整理对话】\n${transcript}`)

  const res = await callOpenAiStreamStep({
    endpointUrl: opts.endpointUrl,
    model: opts.model,
    apiKey: opts.apiKey,
    maxTokens: COMPACT_MAX_TOKENS,
    signal: opts.signal,
    messages: [
      {
        role: 'system',
        content:
          '请将以下课程对话整理成一份精炼的中文上下文记忆摘要（不超过 800 字），便于后续连续对话保持连贯。\n' +
          '请按要点提炼：\n' +
          '1. 已讨论的核心主题与关键结论/公式；\n' +
          '2. 同学明确提出的学习偏好或重点关注问题；\n' +
          '3. 尚未展开或可承接的后续方向。\n' +
          '只输出摘要正文，不要客套话。'
      },
      { role: 'user', content: promptParts.join('\n\n') }
    ]
  })

  if (!res.ok || !res.content.trim()) {
    return { ok: false }
  }

  return {
    ok: true,
    summary: normalizeMarkdownLatex(res.content.trim()),
    upToMessageId: toCompact[toCompact.length - 1].id
  }
}

/** 运行一轮课堂 Agent 对话（支持自动上下文压缩 + 多步只读工具调用 + 不支持 tool calling 自动降级） */
export async function runLectureAgentTurn(opts: {
  endpointUrl: string
  model: string
  apiKey: string
  material: LectureMaterialContext
  history: AiChatMessage[]
  userMessage: string
  compactedSummary?: string
  compactedUpToMessageId?: string
  summaryStyle?: AiSummaryStyle
  customSystemPrompt?: string
  signal?: AbortSignal
  onStatus?: (status: string) => void
  onThinking?: (chunk: string) => void
  onToolTrace?: (trace: AiToolTrace) => void
  onDelta?: (chunk: string) => void
  onCompacted?: (summary: string, upToMessageId: string) => void
}): Promise<{
  ok: boolean
  content?: string
  thinking?: string
  thinkingSec?: number
  toolTraces: AiToolTrace[]
  compactedSummary?: string
  compactedUpToMessageId?: string
  compactedJustNow?: boolean
  error?: string
}> {
  let activeCompactedSummary = opts.compactedSummary
  let activeCompactedUpToId = opts.compactedUpToMessageId
  let compactedJustNow = false

  // 1. 检查是否触发上下文自动压缩（Pi / Hermes Compaction）
  if (shouldCompactSession(opts.history, activeCompactedUpToId)) {
    opts.onStatus?.('正在整理较早对话记忆…')
    console.log(
      `[ai-agent] 触发自动上下文压缩 lecture="${cleanLogValue(opts.material.lectureTitle)}" messages=${opts.history.length}`
    )
    const compacted = await compactLectureConversation({
      endpointUrl: opts.endpointUrl,
      model: opts.model,
      apiKey: opts.apiKey,
      messages: opts.history,
      existingSummary: activeCompactedSummary,
      existingUpToMessageId: activeCompactedUpToId,
      signal: opts.signal
    })
    if (compacted.ok && compacted.summary && compacted.upToMessageId) {
      activeCompactedSummary = compacted.summary
      activeCompactedUpToId = compacted.upToMessageId
      compactedJustNow = true
      opts.onCompacted?.(compacted.summary, compacted.upToMessageId)
      console.log(`[ai-agent] 上下文压缩完成 summary=${compacted.summary.length}字`)
    }
  }

  const activeWindow = selectActiveWindowMessages(opts.history, activeCompactedUpToId)
  const tools = getLectureAgentTools(opts.material)
  // 若本讲素材总量很小（<= 5000 字），直接内联首份精简摘要，既支持快速直答，也允许工具二次查阅
  const totalRawChars =
    opts.material.transcriptItems.reduce((s, seg) => s + (seg.text?.length || 0), 0) +
    opts.material.pptSlides.reduce((s, p) => s + (p.text?.length || 0), 0) +
    (opts.material.documentText?.length || 0)
  const shouldInlineDirectly = tools.length === 0 || totalRawChars <= 5000

  const buildWorkingMessages = (inlineDigest: boolean): OpenAiWorkingMessage[] => {
    const msgs: OpenAiWorkingMessage[] = [
      {
        role: 'system',
        content: buildLectureAgentSystemPrompt(
          opts.material,
          opts.summaryStyle,
          opts.customSystemPrompt,
          activeCompactedSummary,
          { inlineDigest }
        )
      }
    ]
    for (const m of activeWindow) {
      msgs.push({ role: m.role, content: m.content })
    }
    msgs.push({ role: 'user', content: opts.userMessage })
    return msgs
  }

  const startedAt = Date.now()
  let firstContentAt: number | null = null
  let totalThinking = ''
  const toolTraces: AiToolTrace[] = []
  let workingMessages = buildWorkingMessages(shouldInlineDirectly)
  let useTools = tools.length > 0

  for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
    const allowToolsThisStep = useTools && step < MAX_TOOL_STEPS
    const stepRes = await callOpenAiStreamStep({
      endpointUrl: opts.endpointUrl,
      model: opts.model,
      apiKey: opts.apiKey,
      messages: workingMessages,
      tools: allowToolsThisStep ? tools : undefined,
      signal: opts.signal,
      onThinking: chunk => {
        totalThinking += chunk
        opts.onThinking?.(chunk)
      },
      onDelta: chunk => {
        if (firstContentAt === null) firstContentAt = Date.now()
        opts.onDelta?.(chunk)
      }
    })

    if (!stepRes.ok) {
      // 上游不支持 tool calling 时优雅降级为直注上下文模式
      if (allowToolsThisStep && step === 0 && isToolUnsupportedError(stepRes.httpStatus || 0, stepRes.error || '')) {
        console.warn(`[ai-agent] 模型不支持 tools，自动降级为直注上下文模式: ${cleanLogValue(stepRes.error)}`)
        useTools = false
        workingMessages = buildWorkingMessages(true)
        continue
      }
      return {
        ok: false,
        toolTraces,
        compactedSummary: activeCompactedSummary,
        compactedUpToMessageId: activeCompactedUpToId,
        compactedJustNow,
        error: stepRes.error || 'AI 生成失败'
      }
    }

    if (stepRes.toolCalls.length > 0 && allowToolsThisStep) {
      workingMessages.push({
        role: 'assistant',
        content: stepRes.content || null,
        tool_calls: stepRes.toolCalls
      })

      for (const tc of stepRes.toolCalls) {
        let parsedArgs: Record<string, unknown> = {}
        try {
          const raw = JSON.parse(tc.function.arguments || '{}') as unknown
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            parsedArgs = raw as Record<string, unknown>
          }
        } catch {
          parsedArgs = {}
        }

        const runningTrace: AiToolTrace = {
          id: tc.id,
          name: tc.function.name,
          label: `正在调用 ${tc.function.name}…`,
          status: 'running'
        }
        const exec = executeLectureTool(tc.function.name, parsedArgs, opts.material)
        runningTrace.label = exec.label
        opts.onToolTrace?.({ ...runningTrace })

        const doneTrace: AiToolTrace = {
          id: tc.id,
          name: tc.function.name,
          label: exec.label,
          status: 'done'
        }
        toolTraces.push(doneTrace)
        opts.onToolTrace?.(doneTrace)

        console.log(
          `[ai-agent] tool=${cleanLogValue(tc.function.name)} label="${cleanLogValue(exec.label)}" output=${exec.output.length}字`
        )

        workingMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: exec.output
        })
      }
      continue
    }

    const finalContent = normalizeMarkdownLatex(stepRes.content.trim())
    if (!finalContent) {
      return {
        ok: false,
        toolTraces,
        compactedSummary: activeCompactedSummary,
        compactedUpToMessageId: activeCompactedUpToId,
        compactedJustNow,
        error: '模型返回内容为空，请重试或切换其他模型'
      }
    }

    const thinkingSec =
      totalThinking.length > 0 && firstContentAt !== null
        ? Math.max(1, Math.round((firstContentAt - startedAt) / 1000))
        : undefined

    return {
      ok: true,
      content: finalContent,
      thinking: totalThinking || undefined,
      thinkingSec,
      toolTraces,
      compactedSummary: activeCompactedSummary,
      compactedUpToMessageId: activeCompactedUpToId,
      compactedJustNow
    }
  }

  return {
    ok: false,
    toolTraces,
    compactedSummary: activeCompactedSummary,
    compactedUpToMessageId: activeCompactedUpToId,
    compactedJustNow,
    error: '工具调用步数超出上限，请简化问题后重试'
  }
}
