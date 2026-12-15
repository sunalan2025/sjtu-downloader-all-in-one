import type { TranscriptSegment } from '../../shared/types'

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
    message?: {
      content?: string
    }
  }>
  error?: {
    message?: string
  }
}

async function callOpenAiChat(
  endpointUrl: string,
  model: string,
  apiKey: string,
  messages: Array<{ role: 'system' | 'user'; content: unknown }>,
  maxTokens = 2000
): Promise<{ ok: boolean; content?: string; error?: string }> {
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

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 90_000)

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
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
        temperature: 0.3
      }),
      signal: controller.signal
    })

    const rawText = await resp.text()
    let parsed: OpenAiChatResponse | null = null
    try {
      parsed = JSON.parse(rawText) as OpenAiChatResponse
    } catch {
      parsed = null
    }

    if (!resp.ok) {
      const apiErr = parsed?.error?.message || rawText.slice(0, 200)
      return { ok: false, error: `模型接口返回 HTTP ${resp.status}: ${apiErr || '请求失败'}` }
    }

    const content = parsed?.choices?.[0]?.message?.content?.trim()
    if (!content) {
      return { ok: false, error: '模型返回内容为空，请检查模型名称或接口兼容性' }
    }
    return { ok: true, content }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, error: '模型请求超时，请检查网络连接或本地网关状态' }
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    clearTimeout(timer)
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

/**
 * 基于标准 OpenAI 兼容接口生成课堂重点总结 Markdown（支持逐字稿文本、自定义笔记或旁听 PPT 幻灯片图像列表）。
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
      .slice(0, 24_000)
    if (joined) sections.push(`【课堂语音逐字稿】\n${joined}`)
  }
  if (opts.customNotes?.trim()) {
    sections.push(`【补充讲义/笔记】\n${opts.customNotes.trim().slice(0, 12_000)}`)
  }

  const pptImages = (opts.pptImageUrls || []).filter(u => /^https?:\/\//i.test(u)).slice(0, 10)
  if (sections.length === 0 && pptImages.length === 0) {
    return { ok: false, error: '当前讲次缺少可用于总结的逐字稿、讲义文本或 PPT 幻灯片内容' }
  }

  const systemPrompt =
    '你是上海交通大学课程学习助手。请用清晰简洁的中文 Markdown 为同学整理这节课的核心内容，严格包含：\n' +
    '1. `### 核心摘要`（2-4 句话概括主旨）\n' +
    '2. `### 知识点大纲`（分条列出关键概念、公式逻辑或实验步骤）\n' +
    '3. `### 复习与重点提醒`（指出高频考点、易错点或课后建议）'

  const baseInstruction = `课程：${opts.courseName}\n讲次：${opts.lectureTitle}\n\n${sections.join('\n\n')}`

  const userContent: unknown =
    pptImages.length > 0
      ? [
          {
            type: 'text',
            text: `${baseInstruction}\n\n（以下附带本讲关键 PPT 幻灯片画面，请一并提炼重点）`
          },
          ...pptImages.map(url => ({
            type: 'image_url',
            image_url: { url }
          }))
        ]
      : baseInstruction

  const res = await callOpenAiChat(
    opts.endpointUrl,
    opts.model,
    opts.apiKey,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent }
    ],
    2000
  )

  return res.ok ? { ok: true, markdown: res.content } : { ok: false, error: res.error }
}
