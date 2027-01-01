import type { AiSummaryStyle, TranscriptSegment } from '../../shared/types'
export { cleanSummaryFileBaseName } from '../../shared/utils'

/**
 * 将用户填写的 OpenAI 兼容 Base URL 规范化为标准的 `/v1/chat/completions` 接口地址。
 */
export function normalizeOpenAiCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed
  if (/\/v\d+$/i.test(trimmed)) return `${trimmed}/chat/completions`
  return `${trimmed}/v1/chat/completions`
}

export const REMOTE_HTTP_ENDPOINT_ERROR =
  '为保护密钥与课堂内容，远程自定义接口必须使用 HTTPS（本机 127.0.0.1 / localhost 除外）'

export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase()
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]'
}

export function validateAiEndpointUrl(urlStr: string): { ok: boolean; error?: string } {
  const raw = (urlStr || '').trim()
  if (!raw) return { ok: false, error: '请填写自定义模型接口地址' }
  try {
    const u = new URL(raw)
    if (u.protocol === 'https:') return { ok: true }
    if (u.protocol === 'http:') {
      return isLoopbackHostname(u.hostname)
        ? { ok: true }
        : { ok: false, error: REMOTE_HTTP_ENDPOINT_ERROR }
    }
    return { ok: false, error: '接口地址协议无效，仅支持 HTTPS（或本机 HTTP）' }
  } catch {
    return { ok: false, error: '接口地址格式无效，请检查后重试' }
  }
}

export function isValidAiEndpointUrl(urlStr: string): boolean {
  return validateAiEndpointUrl(urlStr).ok
}

interface OpenAiChatResponse {
  choices?: Array<{
    finish_reason?: string | null
    message?: {
      content?: string
      reasoning_content?: string
      reasoning?: string
    }
    delta?: {
      content?: string
      reasoning_content?: string
      reasoning?: string
    }
  }>
  error?: {
    message?: string
  }
}

function cleanLogValue(val: unknown): string {
  return String(val ?? '')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 180)
}

export const PPT_BATCH_SIZE = 6
const PPT_BATCH_CONCURRENCY = 2
const BATCH_EXTRACT_MAX_TOKENS = 3200
const FINAL_SUMMARY_MAX_TOKENS = 8192
const MAX_AUTO_CONTINUE_ROUNDS = 2
const STREAM_IDLE_TIMEOUT_MS = 45_000
const NON_STREAM_TIMEOUT_MS = 90_000

const LATEX_FORMAT_RULES =
  '格式与准确性硬性要求：\n' +
  '- 所有数学与物理公式一律使用标准 Markdown LaTeX 语法：行内公式用 `$...$`，独立公式块用 `$$` 独占起止行，严禁使用 `\\(...\\)` 或 `\\[...\\]`。\n' +
  '- 凡写出推导结果或最终公式，必须与前一步积分/叠加式保持数学自洽，仔细核对分母、根号、系数、正负号与矢量方向，不要漏项。\n' +
  '- 仅依据提供的课堂资料整理，不得编造资料中未提及的结论。'

/**
 * 将模型偶尔输出的 `\(...\)` 与 `\[...\]` 转换为 Typora / Obsidian / VS Code / GitHub 通用渲染的 `$...$` 与 `$$...$$`，
 * 同时跳过 fenced code block 与行内代码，避免误改代码。
 */
export function normalizeMarkdownLatex(markdown: string): string {
  if (!markdown) return ''
  const codePlaceholders: string[] = []
  const protectedText = markdown.replace(/```[\s\S]*?```|`[^`\n]+`/g, match => {
    const idx = codePlaceholders.push(match) - 1
    return `\u0000CODE_SLOT_${idx}\u0000`
  })

  const normalized = protectedText
    .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => {
      const body = inner.trim()
      return body ? `\n$$\n${body}\n$$\n` : ''
    })
    .replace(/\\\((.+?)\\\)/g, (_m, inner: string) => {
      const body = inner.trim()
      return body ? `$${body}$` : ''
    })
    .replace(/\n{3,}/g, '\n\n')

  return normalized.replace(/\u0000CODE_SLOT_(\d+)\u0000/g, (_m, idxStr: string) => {
    return codePlaceholders[Number(idxStr)] ?? ''
  })
}

export function buildSummarySystemPrompt(
  style: AiSummaryStyle = 'study_guide',
  customSystemPrompt?: string
): string {
  const custom = (customSystemPrompt || '').trim()
  if (custom) {
    return `${custom}\n\n${LATEX_FORMAT_RULES}`
  }
  if (style === 'detailed') {
    return (
      '你是上海交通大学课程学习助手。请用清晰、严谨的中文 Markdown 为同学整理这节课的详尽复习笔记，严格包含：\n' +
      '1. `### 核心脉络与本讲摘要`（2–4 句话概括主旨及与前后章节的联系）\n' +
      '2. `### 核心公式与概念速查表`（用 Markdown 表格汇总本讲关键模型/概念、核心公式或定义、适用条件与特例）\n' +
      '3. `### 知识点与例题详尽推导`（按主题分节，清晰呈现建模思路、关键推导步骤与完整结论）\n' +
      '4. `### 易错点与复习提醒`（指出高频考点、容易混淆的边界条件与课后复习建议）\n\n' +
      LATEX_FORMAT_RULES
    )
  }
  if (style === 'exam_cram') {
    return (
      '你是上海交通大学课程考前复习助手。请用高度凝练、直击考点的中文 Markdown 输出本讲速览，严格包含：\n' +
      '1. `### 一句话主旨`（1–2 句点明核心内容）\n' +
      '2. `### 必背公式与核心结论表`（用 Markdown 表格列出模型/概念、公式/结论、使用前提与极限特例）\n' +
      '3. `### 高频解题套路与易错坑点`（用简短要点列出题型判别条件、常见错法与避坑提醒）\n\n' +
      LATEX_FORMAT_RULES
    )
  }
  return (
    '你是上海交通大学高分课程复习助手。请将这节课整理成结构清晰、便于考前复习的中文 Markdown 讲义（避免机械流水账式逐行抄写平凡代入），严格包含：\n' +
    '1. `### 核心脉络与本讲摘要`（2–4 句话概括主旨、核心方法与章节衔接）\n' +
    '2. `### 核心公式与结论速查表`（用 Markdown 表格汇总本讲核心模型/概念、公式或核心结论、适用条件与重要特例；若本讲无公式则整理核心概念对比表）\n' +
    '3. `### 重点题型与推导思路`（按主题分节，提炼关键建模步骤、对称性/微元选取或方法对比与最终结论，跳过冗长机械代入）\n' +
    '4. `### 易错点与复习提醒`（指出易混淆公式、隐藏前提条件与高频考点）\n\n' +
    LATEX_FORMAT_RULES
  )
}

/**
 * 判断模型接口报错是否明确表示当前模型不支持看图 / 多模态输入。
 */
export function isVisionUnsupportedError(errorMsg: string): boolean {
  const lower = (errorMsg || '').toLowerCase()
  return (
    /image_url|multimodal|vision|does not support image|cannot read image|unsupported.*image|not support.*image/i.test(
      lower
    )
  )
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

async function callOpenAiChat(
  endpointUrl: string,
  model: string,
  apiKey: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: unknown }>,
  maxTokens = FINAL_SUMMARY_MAX_TOKENS,
  opts: {
    stream?: boolean
    signal?: AbortSignal
    idleTimeoutMs?: number
    onDelta?: (chunk: string) => void
    onThinking?: (chunk: string) => void
  } = {}
): Promise<{ ok: boolean; content?: string; finishReason?: string | null; error?: string }> {
  const targetUrl = normalizeOpenAiCompletionsUrl(endpointUrl)
  if (!targetUrl || !isValidAiEndpointUrl(targetUrl)) {
    return { ok: false, error: '请输入合法的 HTTP / HTTPS 接口地址' }
  }
  if (!model.trim()) {
    return { ok: false, error: '请填写模型名称' }
  }
  const trimmedKey = apiKey.trim()
  if (!trimmedKey && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(targetUrl)) {
    return { ok: false, error: '请先配置并保存访问密钥 (API Key)' }
  }

  const useStream = Boolean(opts.stream)
  const idleTimeoutMs = opts.idleTimeoutMs ?? (useStream ? STREAM_IDLE_TIMEOUT_MS : NON_STREAM_TIMEOUT_MS)
  const controller = new AbortController()
  const unlinkSignal = linkAbortSignals(opts.signal, controller)
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const startedAt = Date.now()
  let hostLabel = targetUrl
  try {
    hostLabel = new URL(targetUrl).host
  } catch {
    /* ignore */
  }
  console.log(
    `[ai] 发起模型请求 model=${cleanLogValue(model.trim())} host=${cleanLogValue(hostLabel)} stream=${useStream} max_tokens=${maxTokens}`
  )

  const resetIdleTimer = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, idleTimeoutMs)
  }
  resetIdleTimer()

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    }
    if (useStream) {
      headers.Accept = 'text/event-stream'
    }
    if (trimmedKey) {
      headers.Authorization = `Bearer ${trimmedKey}`
    }
    const resp = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: model.trim(),
        messages,
        max_tokens: maxTokens,
        temperature: 0.3,
        ...(useStream ? { stream: true } : {})
      }),
      signal: controller.signal
    })

    if (!resp.ok) {
      const rawText = await resp.text()
      let parsed: OpenAiChatResponse | null = null
      try {
        parsed = JSON.parse(rawText) as OpenAiChatResponse
      } catch {
        parsed = null
      }
      const apiErr = parsed?.error?.message || rawText.slice(0, 200)
      console.warn(
        `[ai] 模型请求失败 (${Date.now() - startedAt}ms) HTTP ${resp.status}: ${cleanLogValue(apiErr)}`
      )
      return { ok: false, error: `模型接口返回 HTTP ${resp.status}: ${apiErr || '请求失败'}` }
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase()
    const isSse = useStream && resp.body && !contentType.includes('application/json')

    if (!isSse) {
      const rawText = await resp.text()
      let parsed: OpenAiChatResponse | null = null
      try {
        parsed = JSON.parse(rawText) as OpenAiChatResponse
      } catch {
        parsed = null
      }
      const rawThinking =
        parsed?.choices?.[0]?.message?.reasoning_content ??
        parsed?.choices?.[0]?.message?.reasoning ??
        ''
      const rawContent = parsed?.choices?.[0]?.message?.content ?? ''
      const finishReason = parsed?.choices?.[0]?.finish_reason ?? null
      if (rawThinking) opts.onThinking?.(rawThinking)
      if (!rawContent.trim()) {
        return { ok: false, error: '模型返回内容为空，请检查模型名称或接口兼容性' }
      }
      console.log(
        `[ai] 非流式完成 total=${Date.now() - startedAt}ms content=${rawContent.length}字 thinking=${rawThinking.length}字 finish_reason=${cleanLogValue(finishReason || 'stop')}`
      )
      opts.onDelta?.(rawContent)
      return { ok: true, content: rawContent, finishReason }
    }

    const reader = resp.body!.getReader()
    const decoder = new TextDecoder('utf-8')
    let lineBuffer = ''
    let fullContent = ''
    let thinkingChars = 0
    let firstThinkingMs: number | null = null
    let firstTokenMs: number | null = null
    let finishReason: string | null = null

    const processSseLine = (rawLine: string): boolean => {
      const line = rawLine.trim()
      if (!line || line.startsWith(':')) return false
      if (!line.startsWith('data:')) return false
      const payloadStr = line.slice(5).trim()
      if (payloadStr === '[DONE]') return true
      try {
        const chunkObj = JSON.parse(payloadStr) as OpenAiChatResponse
        if (chunkObj.error?.message) {
          throw new Error(chunkObj.error.message)
        }
        const choice = chunkObj.choices?.[0]
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason
        }
        const reasoningPiece =
          choice?.delta?.reasoning_content ??
          choice?.delta?.reasoning ??
          choice?.message?.reasoning_content ??
          choice?.message?.reasoning ??
          ''
        if (reasoningPiece) {
          if (firstThinkingMs === null) {
            firstThinkingMs = Date.now() - startedAt
            console.log(`[ai] 收到思考首字 (${firstThinkingMs}ms, model=${cleanLogValue(model.trim())})`)
          }
          thinkingChars += reasoningPiece.length
          opts.onThinking?.(reasoningPiece)
        }
        const piece = choice?.delta?.content ?? choice?.message?.content ?? ''
        if (piece) {
          if (firstTokenMs === null) {
            firstTokenMs = Date.now() - startedAt
            console.log(
              `[ai] 收到正文首字 TTFT=${firstTokenMs}ms (思考=${thinkingChars}字, model=${cleanLogValue(model.trim())})`
            )
          }
          fullContent += piece
          opts.onDelta?.(piece)
        }
      } catch (err) {
        if (err instanceof SyntaxError) return false
        throw err
      }
      return false
    }

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      resetIdleTimer()
      lineBuffer += decoder.decode(value, { stream: true })
      let nlIdx = lineBuffer.indexOf('\n')
      while (nlIdx >= 0) {
        const line = lineBuffer.slice(0, nlIdx)
        lineBuffer = lineBuffer.slice(nlIdx + 1)
        const finished = processSseLine(line)
        if (finished) {
          try {
            await reader.cancel()
          } catch {
            /* ignore */
          }
          lineBuffer = ''
          break
        }
        nlIdx = lineBuffer.indexOf('\n')
      }
    }

    lineBuffer += decoder.decode()
    if (lineBuffer.trim()) {
      for (const rem of lineBuffer.split(/\r?\n/)) {
        if (processSseLine(rem)) break
      }
    }

    if (!fullContent.trim()) {
      console.warn(`[ai] 流式结束但正文为空 (${Date.now() - startedAt}ms, thinking=${thinkingChars}字)`)
      return { ok: false, error: '模型流式返回内容为空，请检查模型名称或接口兼容性' }
    }
    console.log(
      `[ai] 流式完成 total=${Date.now() - startedAt}ms ttft=${firstTokenMs ?? '-'}ms content=${fullContent.length}字 thinking=${thinkingChars}字 finish_reason=${cleanLogValue(finishReason || 'stop')}`
    )
    return { ok: true, content: fullContent, finishReason }
  } catch (err) {
    if (opts.signal?.aborted) {
      console.log(`[ai] 生成已取消 (${Date.now() - startedAt}ms)`)
      return { ok: false, error: '已取消生成' }
    }
    if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
      console.warn(`[ai] 模型响应超时 (${Date.now() - startedAt}ms)`)
      return { ok: false, error: '模型响应超时（长时间未收到数据），请检查网络连接或本地网关状态' }
    }
    const errMsg = err instanceof Error ? err.message : String(err)
    console.warn(`[ai] 请求异常 (${Date.now() - startedAt}ms): ${cleanLogValue(errMsg)}`)
    return { ok: false, error: errMsg }
  } finally {
    if (timer) clearTimeout(timer)
    unlinkSignal()
  }
}

export async function testAiConnection(opts: {
  endpointUrl: string
  model: string
  apiKey: string
}): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
  const check = validateAiEndpointUrl(opts.endpointUrl)
  if (!check.ok) {
    return { ok: false, error: check.error || REMOTE_HTTP_ENDPOINT_ERROR }
  }
  const t0 = Date.now()
  const r = await callOpenAiChat(
    opts.endpointUrl,
    opts.model,
    opts.apiKey,
    [{ role: 'user', content: '请只回复 OK' }],
    16
  )
  return r.ok
    ? { ok: true, latencyMs: Date.now() - t0 }
    : { ok: false, error: r.error }
}

async function resolveAllSlideDataUrls(
  urls: string[],
  resolver?: (url: string, signal?: AbortSignal) => Promise<string | null>,
  signal?: AbortSignal
): Promise<string[]> {
  const deduped: string[] = []
  const seen = new Set<string>()
  for (const raw of urls) {
    const trimmed = (raw || '').trim()
    if (!trimmed || (!/^https?:\/\//i.test(trimmed) && !/^data:image\//i.test(trimmed))) continue
    if (seen.has(trimmed)) continue
    seen.add(trimmed)
    deduped.push(trimmed)
  }
  if (deduped.length === 0) return []
  if (!resolver) return deduped

  const CONCURRENCY = 6
  const results = new Array<string | null>(deduped.length).fill(null)
  let nextIdx = 0

  const worker = async (): Promise<void> => {
    while (nextIdx < deduped.length) {
      if (signal?.aborted) return
      const idx = nextIdx++
      const url = deduped[idx]
      if (/^data:image\//i.test(url)) {
        results[idx] = url
        continue
      }
      try {
        results[idx] = await resolver(url, signal)
      } catch {
        results[idx] = null
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, deduped.length) }, () => worker()))
  return results.filter((item): item is string => Boolean(item))
}

async function callOpenAiChatWithAutoContinue(
  endpointUrl: string,
  model: string,
  apiKey: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: unknown }>,
  maxTokens: number,
  opts: {
    signal?: AbortSignal
    onDelta?: (chunk: string) => void
    onThinking?: (chunk: string) => void
    onStatus?: (status: string) => void
  } = {}
): Promise<{ ok: boolean; content?: string; error?: string }> {
  const first = await callOpenAiChat(endpointUrl, model, apiKey, messages, maxTokens, {
    stream: true,
    signal: opts.signal,
    onDelta: opts.onDelta,
    onThinking: opts.onThinking
  })
  if (!first.ok || !first.content) return first

  let accumulated = first.content
  let finishReason = first.finishReason

  for (let round = 1; round <= MAX_AUTO_CONTINUE_ROUNDS && finishReason === 'length'; round++) {
    if (opts.signal?.aborted) {
      return { ok: false, error: '已取消生成' }
    }
    console.log(`[ai] 触发自动续写 (第 ${round} 轮, 已累计 ${accumulated.length} 字)`)
    opts.onStatus?.(`内容较长，正在自动续写补全剩余部分（第 ${round} 次）…`)
    const contMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: unknown }> = [
      ...messages,
      { role: 'assistant', content: accumulated },
      {
        role: 'user',
        content:
          '请紧接上面中断处继续补全剩余内容，不要重复前文已输出的任何内容，保持相同的 Markdown 层级与标准 `$`/`$$` 公式语法。'
      }
    ]
    const nextRes = await callOpenAiChat(endpointUrl, model, apiKey, contMessages, maxTokens, {
      stream: true,
      signal: opts.signal,
      onDelta: opts.onDelta,
      onThinking: opts.onThinking
    })
    if (!nextRes.ok || !nextRes.content) {
      break
    }
    accumulated += nextRes.content
    finishReason = nextRes.finishReason
  }

  return { ok: true, content: normalizeMarkdownLatex(accumulated).trim() }
}

/**
 * 基于标准 OpenAI 兼容接口生成课堂重点总结 Markdown：
 * - 支持 SSE 实时流式输出（onDelta）、finish_reason=length 自动续写与进度回传（onStatus）
 * - 支持全量抓取旁听/Canvas PPT 幻灯片，超 6 页自动按 6 页/批 2 路并发高清提炼后再流式整合
 * - 统一将数学公式规范化为标准 `$` / `$$` 语法
 */
export async function summarizeLectureWithAi(opts: {
  endpointUrl: string
  model: string
  apiKey: string
  courseName: string
  lectureTitle: string
  transcriptItems?: TranscriptSegment[]
  pptImageUrls?: string[]
  customNotes?: string
  summaryStyle?: AiSummaryStyle
  customSystemPrompt?: string
  signal?: AbortSignal
  onDelta?: (chunk: string) => void
  onThinking?: (chunk: string) => void
  onStatus?: (status: string) => void
  resolveSlideDataUrl?: (url: string, signal?: AbortSignal) => Promise<string | null>
}): Promise<{ ok: boolean; markdown?: string; error?: string }> {
  const check = validateAiEndpointUrl(opts.endpointUrl)
  if (!check.ok) {
    return { ok: false, error: check.error || REMOTE_HTTP_ENDPOINT_ERROR }
  }
  const sections: string[] = []
  if (opts.transcriptItems && opts.transcriptItems.length > 0) {
    const joined = opts.transcriptItems
      .map(s => s.text.trim())
      .filter(Boolean)
      .join('\n')
      .slice(0, 40_000)
    if (joined) sections.push(`【课堂语音逐字稿】\n${joined}`)
  }
  if (opts.customNotes?.trim()) {
    sections.push(`【补充讲义/笔记】\n${opts.customNotes.trim().slice(0, 40_000)}`)
  }

  const rawSlideUrls = (opts.pptImageUrls || []).filter(
    u => /^https?:\/\//i.test(u) || /^data:image\//i.test(u)
  )
  let slideImages: string[] = []
  if (rawSlideUrls.length > 0) {
    opts.onStatus?.(`正在抓取整讲 ${rawSlideUrls.length} 页高清 PPT 幻灯片…`)
    slideImages = await resolveAllSlideDataUrls(
      rawSlideUrls,
      opts.resolveSlideDataUrl,
      opts.signal
    )
    if (opts.signal?.aborted) {
      return { ok: false, error: '已取消生成' }
    }
  }

  if (sections.length === 0 && slideImages.length === 0) {
    return {
      ok: false,
      error:
        rawSlideUrls.length > 0
          ? '未能读取本讲 PPT 幻灯片图片，请确认校园网连接或尝试在上方粘贴文本笔记'
          : '当前讲次缺少可用于总结的逐字稿、讲义文本或 PPT 幻灯片内容'
    }
  }

  const systemPrompt = buildSummarySystemPrompt(opts.summaryStyle, opts.customSystemPrompt)

  // 当 PPT 幻灯片页数超过单批上限（6 页）时，按 6 页/批 2 路并发高清提炼，兼顾公式识图精度与总速度
  if (slideImages.length > PPT_BATCH_SIZE) {
    const batches: string[][] = []
    for (let i = 0; i < slideImages.length; i += PPT_BATCH_SIZE) {
      batches.push(slideImages.slice(i, i + PPT_BATCH_SIZE))
    }

    const batchNotes = new Array<string>(batches.length).fill('')
    let nextBatchIdx = 0
    let finishedBatches = 0
    let fatalError: string | null = null
    const batchController = new AbortController()
    const unlinkBatch = linkAbortSignals(opts.signal, batchController)

    const runBatchWorker = async (): Promise<void> => {
      while (nextBatchIdx < batches.length) {
        if (fatalError || batchController.signal.aborted) return
        const b = nextBatchIdx++
        const startPage = b * PPT_BATCH_SIZE + 1
        const endPage = startPage + batches[b].length - 1
        opts.onStatus?.(
          `正在高清分析第 ${b + 1}/${batches.length} 批（第 ${startPage}–${endPage} / ${slideImages.length} 页 PPT）…`
        )
        const batchContent: unknown = [
          {
            type: 'text',
            text:
              `课程：${opts.courseName}\n讲次：${opts.lectureTitle}\n` +
              `请准确提取以下第 ${startPage}–${endPage} 页（共 ${slideImages.length} 页）PPT 中的全部知识点、公式（行内用 $...$，独立公式块用 $$...$$）与例题最终结论。` +
              `请特别仔细核对分母、根号、系数、上下标与矢量方向，确保推导结果前后数学自洽：`
          },
          ...batches[b].map(url => ({
            type: 'image_url',
            image_url: { url }
          }))
        ]
        const batchRes = await callOpenAiChat(
          opts.endpointUrl,
          opts.model,
          opts.apiKey,
          [
            {
              role: 'system',
              content:
                '你是严谨的高校理工/人文课程 PPT 视觉提取助手。只提取图片中真实出现的定义、定理、公式与例题结论；所有公式必须使用标准 `$` / `$$` 语法并核对代数自洽，严禁漏抄系数或分母。'
            },
            { role: 'user', content: batchContent }
          ],
          BATCH_EXTRACT_MAX_TOKENS,
          { stream: true, signal: batchController.signal }
        )
        if (!batchRes.ok || !batchRes.content) {
          if (fatalError || opts.signal?.aborted) return
          const errText = batchRes.error || '分批解析 PPT 失败'
          fatalError = isVisionUnsupportedError(errText)
            ? '当前所选模型不支持 PPT 图像识别，请前往「设置 → AI 服务」切换支持看图的多模态模型后重试'
            : errText
          batchController.abort()
          return
        }
        batchNotes[b] = `【第 ${startPage}–${endPage} 页要点】\n${normalizeMarkdownLatex(batchRes.content)}`
        finishedBatches++
        opts.onStatus?.(
          `已完成 ${finishedBatches}/${batches.length} 批 PPT 读取（共 ${slideImages.length} 页）…`
        )
      }
    }

    try {
      await Promise.all(
        Array.from({ length: Math.min(PPT_BATCH_CONCURRENCY, batches.length) }, () => runBatchWorker())
      )
    } finally {
      unlinkBatch()
    }

    if (opts.signal?.aborted) {
      return { ok: false, error: '已取消生成' }
    }
    if (fatalError) {
      return { ok: false, error: fatalError }
    }

    opts.onStatus?.(`已完成全部 ${slideImages.length} 页高清提取，正在实时生成整讲总结…`)
    const combinedSections = [...sections, batchNotes.filter(Boolean).join('\n\n')]
    const finalInstruction = `课程：${opts.courseName}\n讲次：${opts.lectureTitle}\n\n${combinedSections.join('\n\n')}`
    const finalRes = await callOpenAiChatWithAutoContinue(
      opts.endpointUrl,
      opts.model,
      opts.apiKey,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: finalInstruction }
      ],
      FINAL_SUMMARY_MAX_TOKENS,
      { signal: opts.signal, onDelta: opts.onDelta, onThinking: opts.onThinking, onStatus: opts.onStatus }
    )
    return finalRes.ok ? { ok: true, markdown: finalRes.content } : { ok: false, error: finalRes.error }
  }

  const baseInstruction = `课程：${opts.courseName}\n讲次：${opts.lectureTitle}\n\n${sections.join('\n\n')}`
  const userContent: unknown =
    slideImages.length > 0
      ? [
          {
            type: 'text',
            text: `${baseInstruction}\n\n（以下附带本讲全部 ${slideImages.length} 页高清 PPT 幻灯片画面，请仔细核对公式上下标与结论后提炼重点）`
          },
          ...slideImages.map(url => ({
            type: 'image_url',
            image_url: { url }
          }))
        ]
      : baseInstruction

  opts.onStatus?.(
    slideImages.length > 0
      ? `正在高清分析全部 ${slideImages.length} 页 PPT 并实时生成总结…`
      : 'AI 正在思考并整理课堂要点…'
  )

  const res = await callOpenAiChatWithAutoContinue(
    opts.endpointUrl,
    opts.model,
    opts.apiKey,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent }
    ],
    FINAL_SUMMARY_MAX_TOKENS,
    { signal: opts.signal, onDelta: opts.onDelta, onThinking: opts.onThinking, onStatus: opts.onStatus }
  )

  if (!res.ok && res.error && slideImages.length > 0 && isVisionUnsupportedError(res.error)) {
    return {
      ok: false,
      error: '当前所选模型不支持 PPT 图像识别，请前往「设置 → AI 服务」切换支持看图的多模态模型后重试'
    }
  }

  return res.ok ? { ok: true, markdown: res.content } : { ok: false, error: res.error }
}
